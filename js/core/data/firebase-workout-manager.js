// Firebase Workout Manager — js/core/data/firebase-workout-manager.js
// Templates, exercises, equipment, and locations CRUD against Firestore.

import { exerciseNameMatches } from '../utils/workout-helpers.js';
import {
    db,
    doc,
    setDoc,
    getDoc,
    updateDoc,
    deleteDoc,
    deleteField,
    collection,
    query,
    getDocs,
    getDocsFromServer,
    getDocsFromCache,
    orderBy,
    writeBatch,
} from './firebase-config.js';
import { readWithCacheFallback, isOnline } from './offline.js';
import { showNotification } from '../ui/ui-helpers.js';
import {
    validateExerciseData,
    validateEquipmentData,
    validateTemplateData,
    validateLocationData,
    validateWorkoutData,
} from '../utils/validation.js';
import { Config, debugLog } from '../utils/config.js';
import { reconcileRowEquipment } from './equipment-row.js';
import { resolveLocationId } from './location-id-resolver.js';
import { captureWarning } from '../utils/error-handler.js';
import { matchOwnedEquipment, parseEquipmentName, knownBrands, catalogMachineFacts } from './equipment-create.js';
import { resolveCatalogRef } from './equipment-catalog-helpers.js';
import { newMachineFields } from '../features/machine-finds.js';
import { getDateString } from '../utils/date-helpers.js';
import { mergeExerciseOverride, nameMatches, namesDone, usualExercises } from '../features/exercise-taxonomy.js';
import { muscleNameMatches } from '../features/muscle-map.js';
import { PATTERNS } from '../features/movement-patterns.js';
import { localizeBuiltIn } from './builtin-weights.js';
import { starterWorkouts } from './starter-workouts.js';
import { planTemplateIds } from '../features/plan-days.js';
import { exerciseKeysInOrder } from '../utils/template-helpers.js';

// LB-5 — the static catalog, augmented once, loaded only when a catalog-
// linked equipment write needs a pattern. Dynamic so the 1,300-machine seed
// stays off this module's static graph (it is preloaded anyway via the
// library UI, so the import resolves from memory).
let staticCatalogLoad = null;
function loadStaticCatalog() {
    if (!staticCatalogLoad) {
        staticCatalogLoad = Promise.all([import('./equipment-catalog.js'), import('./equipment-catalog-helpers.js')])
            .then(([{ EQUIPMENT_CATALOG }, helpers]) => ({ catalog: helpers.augmentStaticCatalog(EQUIPMENT_CATALOG), helpers }))
            .catch((err) => { staticCatalogLoad = null; throw err; });
    }
    return staticCatalogLoad;
}

/**
 * LB-5 — the movement pattern a catalog machine carries, or null: the loaded
 * (Firestore) catalog first, then the static seed — so a Firestore copy
 * seeded before the field existed still answers. Never throws.
 * @param {string|null} ref - catalogRef ("brand/line/machine")
 * @param {Array|null} [loadedCatalog] - AppState.equipmentCatalog
 * @returns {Promise<string|null>}
 */
export async function catalogPatternForRef(ref, loadedCatalog = null) {
    if (!ref) return null;
    try {
        const { catalog, helpers } = await loadStaticCatalog();
        const p = helpers.catalogPatternFor(ref, loadedCatalog, catalog);
        return PATTERNS.includes(p) ? p : null;
    } catch (err) {
        captureWarning('Catalog pattern lookup failed', 'catalogPatternForRef', { ref, message: err?.message });
        return null;
    }
}

// One-shot guard for the legacy `location` → `locations[]` write sweep in
// getUserEquipment. Module-scoped (not per-instance) because the manager is
// instantiated fresh at most call sites.
let legacyLocationSweepStarted = false;

// True when the most recent default-library read timed out and the bundled
// data/exercises.json stood in. That copy is a snapshot (73 entries) and
// lags the live `exercises` collection, so a session that fell back can be
// missing exercises the user logs every week — "nor was it in my library,
// I'm worried my library is fucked" (9/29). The init path reads this to
// schedule a retry instead of running stale all night.
let _defaultLibraryFellBack = false;
export function defaultLibraryFellBack() { return _defaultLibraryFellBack; }

/**
 * Wrap a promise with a timeout — rejects if it doesn't resolve within ms
 */
function withTimeout(promise, ms = Config.FIREBASE_TIMEOUT_MS) {
    return Promise.race([
        promise,
        new Promise((_, reject) => setTimeout(() => reject(new Error('Operation timed out')), ms)),
    ]);
}

/**
 * Query read that survives a gym with no signal: the server when it answers
 * within `ms`, else the device's Firestore cache (straight to the cache when
 * the device is offline). `fromServer` uses getDocsFromServer for the
 * primary read — the callers that must not see a stale cache (deleted docs,
 * Admin-SDK coach writes) — and still falls back to the cache offline:
 * slightly stale beats an empty history while the data sits on the device.
 */
function readDocs(q, { fromServer = false, ms = Config.FIREBASE_TIMEOUT_MS } = {}) {
    return readWithCacheFallback(
        () => (fromServer ? getDocsFromServer(q) : getDocs(q)),
        () => getDocsFromCache(q),
        // fromServer skips the "server missed an answer lately" shortcut: one
        // slow save on gym signal must not hide a coach-written template for a
        // minute. It still asks with the timeout, and still uses the cache
        // when the device is actually offline.
        fromServer ? { timeoutMs: ms, online: isOnline() } : { timeoutMs: ms },
    );
}

// ===================================================================
// EQUIPMENT NAME HELPERS (Phase 5 hardening)
//
// These pure helpers prevent near-duplicate equipment docs from being
// created when a user enters the same machine with slight name variations
// (e.g. "Hammer Strength — Chest Press" vs "Hammer Strength Chest Press").
// They are used inside getOrCreateEquipment to widen the match beyond
// strict case-insensitive equality.
// ===================================================================

// (normalizeEquipName / fuzzyEquipMatch / parseEquipmentName moved to
// equipment-create.js — AP-12: one set of dedupe and brand rules for every
// create path.)

/** Library fields that are only there for some exercises. */
const LIBRARY_LABELS = ['aka', 'learn', 'joints', 'setup', 'extra', 'addOn', 'like'];

/** The exercise, also findable by these other names (`aka`). */
function withOtherNames(exercise, aka) {
    if (!aka?.length) return exercise;
    return { ...exercise, aka: [...new Set([...(exercise.aka || []), ...aka])] };
}

export class FirebaseWorkoutManager {
    constructor(appState) {
        this.appState = appState;
        this.db = db;
        this.exerciseListeners = new Set();
        this.workoutListeners = new Set();
    }

    // ===== UNIVERSAL EXERCISE MANAGEMENT =====

    /**
     * Get complete exercise library with user overrides applied
     * This is the main method that replaces getExerciseLibrary()
     */
    async getExerciseLibrary() {
        try {
            if (!this.appState.currentUser) {
                return await this.getDefaultExercisesOnly();
            }

            // Load all exercise data in parallel
            const [defaultExercises, customExercises, userOverrides, hiddenExercises] = await Promise.all([
                this.getDefaultExercises(),
                this.getCustomExercises(),
                this.getUserExerciseOverrides(),
                this.getHiddenExercises(),
            ]);

            // 5. Apply overrides and filter hidden exercises
            let finalExercises = this.mergeExercisesWithOverrides(defaultExercises, customExercises, userOverrides);

            // 6. Filter out hidden exercises
            finalExercises = this.filterHiddenExercises(finalExercises, hiddenExercises);

            return finalExercises;
        } catch (error) {
            console.error('❌ Error loading universal exercise library:', error);
            showNotification('Error loading exercise library, using fallback', 'warning');
            return await this.getDefaultExercisesOnly();
        }
    }

    /**
     * Universal save method - handles all exercise types
     */
    async saveUniversalExercise(exerciseData, isEditing = false) {
        if (!this.appState.currentUser) {
            throw new Error('Must be signed in to save exercises');
        }

        exerciseData = validateExerciseData(exerciseData) || exerciseData;

        try {
            // Determine save strategy
            const isDefaultOverride = exerciseData.isDefault && isEditing && !exerciseData.isOverride;
            const isExistingOverride = exerciseData.isOverride && isEditing;
            const isCustomExercise = exerciseData.isCustom || (!exerciseData.isDefault && !exerciseData.isOverride);

            if (isDefaultOverride) {
                // Create user override for default exercise
                return await this.createUserOverride(exerciseData);
            } else if (isExistingOverride) {
                // Update existing override
                return await this.updateUserOverride(exerciseData);
            } else if (isCustomExercise) {
                // Handle custom exercise
                return await this.saveCustomExercise(exerciseData, isEditing);
            } else {
                // New custom exercise
                return await this.saveCustomExercise(exerciseData, false);
            }
        } catch (error) {
            console.error('❌ Error saving universal exercise:', error);
            showNotification(`Error saving "${exerciseData.name}"`, 'error');
            throw error;
        }
    }

    /**
     * Create user override for a default exercise
     */
    async createUserOverride(exerciseData) {
        try {
            const overrideId = exerciseData.id || exerciseData.name.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'exerciseOverrides', overrideId);

            const overrideData = {
                originalId: exerciseData.id,
                originalName: exerciseData.name,
                name: exerciseData.name,
                bodyPart: exerciseData.bodyPart,
                equipmentType: exerciseData.equipmentType,
                equipment: exerciseData.equipment || null,
                equipmentLocation: exerciseData.equipmentLocation || null,
                sets: exerciseData.sets,
                reps: exerciseData.reps,
                weight: exerciseData.weight,
                video: exerciseData.video,
                tags: exerciseData.tags || [],
                // LB-2 — the movement label survives an edit (null = inferred).
                pattern: exerciseData.pattern || null,
                isDefault: false,
                isCustom: false,
                isOverride: true,
                overrideCreated: new Date().toISOString(),
                lastUpdated: new Date().toISOString(),
                createdBy: this.appState.currentUser.uid,
            };

            await setDoc(docRef, overrideData);

            return overrideId;
        } catch (error) {
            console.error('❌ Error creating user override:', error);
            throw error;
        }
    }

    /**
     * Update existing user override
     */
    async updateUserOverride(exerciseData) {
        try {
            const overrideId = exerciseData.id;
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'exerciseOverrides', overrideId);

            const updateData = {
                ...exerciseData,
                lastUpdated: new Date().toISOString(),
                isOverride: true,
            };

            await setDoc(docRef, updateData, { merge: true });

            return overrideId;
        } catch (error) {
            console.error('❌ Error updating user override:', error);
            throw error;
        }
    }

    /**
     * Get user's exercise overrides
     */
    async getUserExerciseOverrides() {
        if (!this.appState.currentUser) {
            return [];
        }

        try {
            const overridesRef = collection(this.db, 'users', this.appState.currentUser.uid, 'exerciseOverrides');
            const querySnapshot = await readDocs(overridesRef);

            const overrides = [];
            querySnapshot.forEach((doc) => {
                overrides.push({
                    id: doc.id,
                    ...doc.data(),
                    isOverride: true,
                });
            });
            return overrides;
        } catch (error) {
            console.error('❌ Error loading user overrides:', error);
            return [];
        }
    }

    /**
     * Merge exercises with user overrides applied
     */
    mergeExercisesWithOverrides(defaultExercises, customExercises, userOverrides) {
        // Create lookup maps for overrides
        const overrideByOriginalId = new Map();
        const overrideByOriginalName = new Map();

        userOverrides.forEach((override) => {
            if (override.originalId) {
                overrideByOriginalId.set(override.originalId, override);
            }
            if (override.originalName) {
                overrideByOriginalName.set(override.originalName.toLowerCase(), override);
            }
        });

        // Apply overrides to default exercises
        const mergedDefaults = defaultExercises.map((exercise) => {
            const overrideById = overrideByOriginalId.get(exercise.id);
            const overrideByName = overrideByOriginalName.get(exercise.name?.toLowerCase());
            const override = overrideById || overrideByName;

            if (override) {
                // LB-2 — an override saved with `tags: []` (all of them, before
                // this) no longer erases the built-in's tags or pattern.
                return {
                    ...withOtherNames(mergeExerciseOverride(exercise, override), exercise.aka),
                    isOverridden: true,
                    originalData: exercise, // Keep reference to original
                };
            }
            // An unedited built-in: its weight is pounds with no unit.
            return exercise.isDefault ? localizeBuiltIn(exercise, this.appState.globalUnit || 'lbs') : exercise;
        });

        // Someone's own exercise with a built-in's name answers to that
        // built-in's other names too (they may have hidden the built-in).
        const akaByName = new Map(defaultExercises.map((e) => [e.name?.toLowerCase(), e.aka]));
        const customs = customExercises.map((e) => withOtherNames(e, akaByName.get(e.name?.trim().toLowerCase())));

        // Their own takes the built-in's place, so a name is listed once. Sets
        // are saved by name: nothing logged changes, whichever is shown.
        const own = new Set(customs.map((e) => e.name?.trim().toLowerCase()).filter(Boolean));
        return [...mergedDefaults.filter((e) => !own.has(e.name?.trim().toLowerCase())), ...customs];
    }

    /**
     * Universal delete method
     */
    async deleteUniversalExercise(exerciseId, exerciseData) {
        if (!this.appState.currentUser) {
            throw new Error('Must be signed in to delete exercises');
        }

        try {
            if (exerciseData.isOverride) {
                // Delete user override (reverts to default)
                await this.deleteUserOverride(exerciseId);
            } else if (exerciseData.isCustom) {
                // Delete custom exercise
                await this.deleteCustomExercise(exerciseId);
            } else if (exerciseData.isDefault) {
                // Hide default exercise
                await this.hideDefaultExercise(exerciseId, exerciseData);
            }

            return true;
        } catch (error) {
            console.error('❌ Error deleting exercise:', error);
            throw error;
        }
    }

    /**
     * Delete user override (reverts to default)
     */
    async deleteUserOverride(overrideId) {
        const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'exerciseOverrides', overrideId);
        await deleteDoc(docRef);
    }

    /**
     * Hide default exercise from user's view
     */
    async hideDefaultExercise(exerciseId, exerciseData) {
        const hideId = exerciseId || exerciseData.name.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
        const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'hiddenExercises', hideId);

        await setDoc(docRef, {
            originalId: exerciseId,
            originalName: exerciseData.name,
            hiddenAt: new Date().toISOString(),
            reason: 'user_hidden',
        });
    }

    /**
     * Get user's hidden exercises
     */
    async getHiddenExercises() {
        if (!this.appState.currentUser) {
            return [];
        }

        try {
            const hiddenRef = collection(this.db, 'users', this.appState.currentUser.uid, 'hiddenExercises');
            const querySnapshot = await readDocs(hiddenRef);

            const hidden = [];
            querySnapshot.forEach((doc) => {
                hidden.push(doc.data());
            });

            return hidden;
        } catch (error) {
            console.error('❌ Error loading hidden exercises:', error);
            return [];
        }
    }

    /**
     * Filter out hidden exercises
     */
    filterHiddenExercises(exercises, hiddenExercises) {
        if (hiddenExercises.length === 0) return exercises;

        const hiddenIds = new Set();
        const hiddenNames = new Set();

        hiddenExercises.forEach((hidden) => {
            if (hidden.originalId) hiddenIds.add(hidden.originalId);
            if (hidden.originalName) hiddenNames.add(hidden.originalName.toLowerCase());
        });

        return exercises.filter((exercise) => {
            const isHiddenById = hiddenIds.has(exercise.id);
            const isHiddenByName = hiddenNames.has(exercise.name?.toLowerCase());
            return !isHiddenById && !isHiddenByName;
        });
    }

    // ===== TRADITIONAL EXERCISE METHODS (for compatibility) =====

    async getDefaultExercises() {
        try {
            const exercisesRef = collection(this.db, 'exercises');
            const querySnapshot = await readDocs(exercisesRef);
            // First-ever launch offline: the cache has no library yet. Treat
            // that like a failed read so the bundled copy stands in.
            if (querySnapshot.size === 0 && querySnapshot.metadata?.fromCache) {
                throw new Error('Default exercise library not cached yet (offline)');
            }

            const exercises = [];
            const seen = new Map(); // One entry per name: the library has a few names twice

            querySnapshot.forEach((doc) => {
                if (doc.id !== 'default') {
                    // Skip metadata
                    const data = doc.data();
                    // Folded into another exercise: kept in the database, never listed.
                    if (data.retiredInto) return;
                    if (data.name || data.machine) {
                        // Validate exercise
                        const name = (data.name || data.machine).toLowerCase();

                        const labels = Object.fromEntries(LIBRARY_LABELS.filter(k => data[k] !== undefined && data[k] !== null).map(k => [k, data[k]]));
                        // Listed once, but a second copy still fills in labels the
                        // first is missing, or its other names can't be searched.
                        const first = seen.get(name);
                        if (first) {
                            for (const [k, v] of Object.entries(labels)) if (first[k] === undefined) first[k] = v;
                            return;
                        }

                        const entry = {
                            id: doc.id,
                            name: data.name || data.machine,
                            machine: data.machine || data.name,
                            bodyPart: data.bodyPart || 'General',
                            equipmentType: data.equipmentType || data.equipment || 'Machine',
                            sets: data.sets || 3,
                            reps: data.reps || 10,
                            weight: data.weight ?? 50,
                            video: data.video || '',
                            tags: data.tags || [],
                            ...labels,
                            // LB-2 — the CP-1 labels were dropped here, so the
                            // client never saw a stamped pattern.
                            pattern: data.pattern || null,
                            ...(data.role ? { role: data.role } : {}),
                            ...(data.progression ? { progression: data.progression } : {}),
                            isDefault: true,
                            isCustom: false,
                        };
                        seen.set(name, entry);
                        exercises.push(entry);
                    }
                }
            });
            _defaultLibraryFellBack = false;
            return exercises;
        } catch (error) {
            console.error('❌ Error loading default exercises from Firebase:', error);
            // Not silent any more: a fallback here shrinks the library for the
            // whole session, so it has to show up in the bug log.
            _defaultLibraryFellBack = true;
            captureWarning('Default exercise library read failed — using bundled copy',
                'getDefaultExercises', { error: String(error?.message || error) });
            return await this.getDefaultExercisesOnly();
        }
    }

    async getCustomExercises() {
        if (!this.appState.currentUser) {
            return [];
        }

        try {
            const customRef = collection(this.db, 'users', this.appState.currentUser.uid, 'customExercises');
            const querySnapshot = await readDocs(customRef);

            const customExercises = [];
            querySnapshot.forEach((doc) => {
                customExercises.push({
                    id: doc.id,
                    ...doc.data(),
                    isCustom: true,
                    isDefault: false,
                });
            });
            return customExercises;
        } catch (error) {
            console.error('❌ Error loading custom exercises:', error);
            return [];
        }
    }

    async saveCustomExercise(exerciseData, isEditing = false) {
        if (!this.appState.currentUser) {
            throw new Error('Must be signed in to save custom exercises');
        }

        exerciseData = validateExerciseData(exerciseData) || exerciseData;

        try {
            // Check for existing exercise with same name (to prevent duplicates)
            if (!isEditing) {
                const existingExercises = await this.getCustomExercises();
                const existingByName = existingExercises.find(
                    (ex) => ex.name?.toLowerCase() === exerciseData.name?.toLowerCase()
                );
                if (existingByName) {
                    // Update existing instead of creating duplicate
                    debugLog('📊 Found existing custom exercise, updating instead of creating duplicate');
                    return await this.saveCustomExercise({ ...exerciseData, id: existingByName.id }, true);
                }
            }

            const exerciseId =
                isEditing && exerciseData.id
                    ? exerciseData.id
                    : `custom_${exerciseData.name.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase()}_${Date.now()}`;

            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'customExercises', exerciseId);

            const exerciseToSave = {
                name: exerciseData.name,
                machine: exerciseData.machine || exerciseData.name,
                bodyPart: exerciseData.bodyPart,
                equipmentType: exerciseData.equipmentType,
                equipment: exerciseData.equipment || null,
                equipmentLocation: exerciseData.equipmentLocation || null,
                sets: exerciseData.sets,
                reps: exerciseData.reps,
                weight: exerciseData.weight,
                video: exerciseData.video || '',
                tags: exerciseData.tags || [],
                pattern: exerciseData.pattern || null,
                id: exerciseId,
                isCustom: true,
                isDefault: false,
                createdBy: this.appState.currentUser.uid,
                [isEditing ? 'lastUpdated' : 'createdAt']: new Date().toISOString(),
            };

            await setDoc(docRef, exerciseToSave);

            return exerciseId;
        } catch (error) {
            console.error('❌ Error saving custom exercise:', error);
            throw error;
        }
    }

    async updateCustomExercise(exerciseId, exerciseData) {
        return await this.saveCustomExercise({ ...exerciseData, id: exerciseId }, true);
    }

    async deleteCustomExercise(exerciseId) {
        if (!this.appState.currentUser) {
            throw new Error('Must be signed in to delete custom exercises');
        }

        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'customExercises', exerciseId);
            await deleteDoc(docRef);
        } catch (error) {
            console.error('❌ Error deleting custom exercise:', error);
            showNotification("Couldn't delete exercise", 'error');
            throw error;
        }
    }

    async getDefaultExercisesOnly() {
        // Fallback to JSON or hardcoded defaults
        try {
            const response = await fetch('./data/exercises.json');
            if (response.ok) {
                const exercises = await response.json();
                return exercises.map((ex) => ({
                    ...ex,
                    name: ex.name || ex.machine,
                    machine: ex.machine || ex.name,
                    isDefault: true,
                    isCustom: false,
                }));
            }
        } catch (error) {
            console.error('❌ Error loading fallback exercises:', error);
        }

        // Ultimate fallback
        return [
            {
                id: 'fallback_1',
                name: 'Bench Press',
                machine: 'Bench Press',
                bodyPart: 'Chest',
                equipmentType: 'Barbell',
                sets: 3,
                reps: 10,
                weight: 135,
                video: '',
                isDefault: true,
                isCustom: false,
                tags: ['chest', 'compound'],
            },
        ];
    }

    // ===== WORKOUT TEMPLATE MANAGEMENT =====

    async getWorkoutTemplates() {
        // For AppState.workoutPlans, we ONLY want global default templates
        const defaultTemplates = await this.getGlobalDefaultTemplates();
        return defaultTemplates;
    }

    /** The starters in the app, then the old database ones, marked `retired`. */
    async getGlobalDefaultTemplates() {
        return [...starterWorkouts(), ...await this.getOldStarters()];
    }

    // Named after weekdays and all machines. Only offered to someone whose week
    // plan still uses one; read so an edited copy is still known as a starter.
    async getOldStarters() {
        try {
            // Load from your existing 'workouts' collection
            const globalDefaultsRef = collection(this.db, 'workouts');
            const querySnapshot = await readDocs(globalDefaultsRef);

            const globalDefaults = [];
            querySnapshot.forEach((doc) => {
                const data = doc.data();

                // Normalize exercises to array format
                let exercises = data.exercises || [];
                if (!Array.isArray(exercises) && typeof exercises === 'object') {
                    // Convert object format {exercise_0: {...}, exercise_1: {...}} to array
                    const keys = exerciseKeysInOrder(exercises);
                    exercises = keys.map((key) => exercises[key]).filter((ex) => ex);
                }

                // Built-in weights are pounds with no unit — show them in the
                // user's (builtin-weights.js; relocalized when the unit changes).
                const unit = this.appState.globalUnit || 'lbs';
                exercises = exercises.map((ex) => localizeBuiltIn({ ...ex }, unit));

                globalDefaults.push({
                    id: doc.id,
                    ...data,
                    exercises: exercises, // Use normalized exercises array
                    // Ensure consistent naming
                    name: data.day || data.name || doc.id,
                    isDefault: true,
                    isCustom: false,
                    source: 'global-firebase',
                    retired: true,
                });
            });

            return globalDefaults;
        } catch (error) {
            console.error('❌ Error loading global default templates:', error);

            // Return empty array - no JSON fallback
            return [];
        }
    }
    async getTemplatesByCategory(category) {
        try {
            if (category === 'default') {
                // Load ONLY global default templates
                const defaultTemplates = await this.getGlobalDefaultTemplates();
                return defaultTemplates;
            } else if (category === 'custom') {
                // Load ONLY user-specific custom templates
                if (!this.appState.currentUser) {
                    return [];
                }

                const customTemplatesRef = collection(
                    this.db,
                    'users',
                    this.appState.currentUser.uid,
                    'workoutTemplates'
                );
                const querySnapshot = await getDocs(customTemplatesRef);

                const customTemplates = [];
                querySnapshot.forEach((doc) => {
                    const data = doc.data();
                    customTemplates.push({
                        id: doc.id,
                        ...data,
                        isCustom: true,
                        isDefault: false,
                        source: 'user-firebase',
                    });
                });
                return customTemplates;
            } else {
                // For workout categories (Push, Pull, Legs, etc.), load all and filter
                const allTemplates = await this.getUserWorkoutTemplates();
                const filteredTemplates = allTemplates.filter(
                    (template) =>
                        template.category === category ||
                        (template.day && this.getWorkoutCategory(template.day) === category)
                );
                return filteredTemplates;
            }
        } catch (error) {
            console.error(`❌ Error loading templates for category ${category}:`, error);
            return [];
        }
    }

    // Helper method to determine workout category from day name
    getWorkoutCategory(dayName) {
        if (!dayName) return 'Other';

        const dayLower = dayName.toLowerCase();

        if (dayLower.includes('push') || dayLower.includes('chest')) {
            return 'Push';
        } else if (dayLower.includes('pull') || dayLower.includes('back')) {
            return 'Pull';
        } else if (dayLower.includes('leg') || dayLower.includes('lower')) {
            return 'Legs';
        } else if (dayLower.includes('cardio') || dayLower.includes('core')) {
            return 'Cardio';
        } else {
            return 'Other';
        }
    }

    /** Workout ids the user's week plan points at. */
    async plannedTemplateIds() {
        if (!this.appState.currentUser) return new Set();
        let plan = this.appState._weekPlan;
        if (plan === undefined) {
            const { loadWeekPlan } = await import('../features/week-plan.js');
            plan = await loadWeekPlan();
        }
        return new Set(planTemplateIds(plan));
    }

    async getUserWorkoutTemplates({ fromServer = false } = {}) {
        try {
            // Load global defaults
            const defaultTemplates = await this.getGlobalDefaultTemplates();

            // Load user customs and overrides (only if signed in)
            const customTemplates = [];
            const overriddenDefaultIds = new Set();
            const defaultIds = new Set(defaultTemplates.map(t => t.id).filter(Boolean));
            // Workouts the user made (or the coach made) — not an edited starter.
            let ownWorkouts = 0;

            if (this.appState.currentUser) {
                const customTemplatesRef = collection(
                    this.db,
                    'users',
                    this.appState.currentUser.uid,
                    'workoutTemplates'
                );
                // fromServer bypasses the local Firestore cache. Needed after
                // coach writes: those happen via the Admin SDK, so the client
                // has no pending write and plain getDocs can hand back the
                // pre-edit templates from cache (same trap deleteTemplate hit).
                const customSnapshot = await readDocs(customTemplatesRef, { fromServer });
                // TP-6 j — did this reach the server? A cache fallback can't
                // know about a coach (Admin SDK) write; server-sync re-asks.
                this.lastTemplatesFromServer = customSnapshot.metadata ? customSnapshot.metadata.fromCache === false : true;
                if (this.lastTemplatesFromServer) this.appState._templatesServerAt = new Date().toISOString();

                customSnapshot.forEach((doc) => {
                    const data = doc.data();

                    // Skip hidden templates (they're just markers, not actual templates)
                    if (data.isHidden) {
                        // Track which defaults are hidden
                        if (data.overridesDefault) {
                            overriddenDefaultIds.add(data.overridesDefault);
                        }
                        return;
                    }

                    // Normalize exercises to array format
                    let exercises = data.exercises || [];
                    if (!Array.isArray(exercises) && typeof exercises === 'object') {
                        // Convert object format {exercise_0: {...}, exercise_1: {...}} to array
                        const keys = exerciseKeysInOrder(exercises);
                        exercises = keys.map((key) => exercises[key]).filter((ex) => ex);
                    }

                    // No name, no day, no exercises: not a workout. Starting a
                    // starter used to merge a use count under its id here, and
                    // that ghost hid every starter (Dec 2026) — skipping it
                    // also repairs accounts already affected.
                    if (!data.name && !data.day && exercises.length === 0) return;

                    customTemplates.push({
                        id: doc.id,
                        ...data,
                        exercises: exercises, // Use normalized exercises array
                        isCustom: true,
                        isDefault: false,
                        source: 'user-firebase',
                    });

                    // Track which defaults are overridden. An edited starter
                    // carries overridesDefault, or — after a second edit, which
                    // drops that field — the starter's own id. Either way it
                    // replaces only its own original.
                    const editsStarter = !!data.overridesDefault || defaultIds.has(doc.id);
                    if (data.overridesDefault) overriddenDefaultIds.add(data.overridesDefault);
                    if (defaultIds.has(doc.id)) overriddenDefaultIds.add(doc.id);
                    if (!editsStarter) ownWorkouts++;
                });
            }

            // Defaults exist to bootstrap an EMPTY library. Once the user has
            // a workout of their OWN, defaults are noise — and worse: the
            // name-based dedup below shadowed them only while user templates
            // kept the SAME names, so renaming a template resurrected its
            // stale day-named ghost in the list (owner report, 7/8). An edited
            // starter isn't "your own": editing one used to hide the other
            // five (Dec 2026).
            const planned = ownWorkouts > 0 ? new Set() : await this.plannedTemplateIds();
            const visibleDefaults = ownWorkouts > 0
                ? []
                : defaultTemplates.filter(
                    (template) => !overriddenDefaultIds.has(template.id || template.day)
                        && (!template.retired || planned.has(template.id))
                );

            const allTemplates = [...visibleDefaults, ...customTemplates];

            // Deduplicate by name AND id — keep custom over default, keep first of same source
            const seenNames = new Map();
            const seenIds = new Set();
            const deduplicated = [];
            for (const t of allTemplates) {
                // Dedup by doc id first
                if (t.id && seenIds.has(t.id)) continue;
                if (t.id) seenIds.add(t.id);

                // Dedup by name (case-insensitive, trimmed)
                const nameKey = (t.name || t.day || '').toLowerCase().trim();
                const dayKey = (t.day || '').toLowerCase().trim();
                const matchKey = nameKey || dayKey;
                if (!matchKey) { deduplicated.push(t); continue; }

                const existing = seenNames.get(matchKey);
                if (!existing) {
                    seenNames.set(matchKey, t);
                    // Also register the day key if different from name key
                    if (dayKey && dayKey !== matchKey) seenNames.set(dayKey, t);
                    deduplicated.push(t);
                } else if (t.isCustom && !existing.isCustom) {
                    // Custom overrides default — swap
                    const idx = deduplicated.indexOf(existing);
                    if (idx >= 0) deduplicated[idx] = t;
                    seenNames.set(matchKey, t);
                }
                // Otherwise skip the duplicate
            }

            return deduplicated;
        } catch (error) {
            console.error('❌ Error loading user workout templates:', error);
            return [];
        }
    }

    async getMigratedDefaultWorkouts() {
        // Simply return the global defaults
        return await this.getGlobalDefaultTemplates();
    }

    async saveWorkoutTemplate(templateData) {
        if (!this.appState.currentUser) {
            throw new Error('User must be signed in to save workout templates');
        }

        templateData = validateTemplateData(templateData) || templateData;

        try {
            const templateId = templateData.id || templateData.name.replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'workoutTemplates', templateId);

            const templateToSave = {
                ...templateData,
                id: templateId,
                lastUpdated: new Date().toISOString(),
                createdBy: this.appState.currentUser.uid,
                isCustom: true,
                isDefault: false,
            };

            // The machine's name and id move together (PR 3): stamp an id the
            // name clearly owns, swap one the name clearly disowns, drop one
            // a shared name can't settle. Exact names and aliases only.
            if (Array.isArray(templateToSave.exercises)) {
                const equipCache = this.appState._cachedEquipment || [];
                templateToSave.exercises = templateToSave.exercises.map((ex) => reconcileRowEquipment(ex, equipCache));
            }

            // Remove undefined fields (Firebase doesn't allow them)
            Object.keys(templateToSave).forEach((key) => {
                if (templateToSave[key] === undefined) {
                    delete templateToSave[key];
                }
            });

            await setDoc(docRef, templateToSave);

            return templateId;
        } catch (error) {
            console.error('❌ Error saving workout template:', error);
            showNotification("Couldn't save workout", 'error');
            throw error;
        }
    }

    async updateWorkoutTemplate(templateId, templateData) {
        if (!this.appState.currentUser) {
            throw new Error('User must be signed in to update workout templates');
        }

        templateData = validateTemplateData(templateData) || templateData;

        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'workoutTemplates', templateId);

            const updateData = {
                ...templateData,
                lastUpdated: new Date().toISOString(),
                isCustom: true,
            };
            // Same repair as saveWorkoutTemplate — this path stamped nothing,
            // so a changed name kept the old machine's id.
            if (Array.isArray(updateData.exercises)) {
                const equipCache = this.appState._cachedEquipment || [];
                updateData.exercises = updateData.exercises.map((ex) => reconcileRowEquipment(ex, equipCache));
            }

            await setDoc(docRef, updateData, { merge: true });

            return true;
        } catch (error) {
            console.error('❌ Error updating workout template:', error);
            showNotification("Couldn't update workout", 'error');
            throw error;
        }
    }

    async deleteWorkoutTemplate(templateId) {
        if (!this.appState.currentUser) {
            throw new Error('User must be signed in to delete workout templates');
        }

        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'workoutTemplates', templateId);
            await deleteDoc(docRef);

            return true;
        } catch (error) {
            console.error('❌ Error deleting workout template:', error);
            showNotification("Couldn't delete workout", 'error');
            throw error;
        }
    }

    // ===== WORKOUT MANAGEMENT =====

    async saveWorkout(workoutData) {
        if (!this.appState.currentUser) {
            throw new Error('User must be signed in to save workouts');
        }

        try {
            const validated = validateWorkoutData(workoutData) || workoutData;
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'workouts', workoutData.date);
            await withTimeout(setDoc(docRef, validated));
            return true;
        } catch (error) {
            console.error('❌ Error saving workout:', error);
            showNotification("Couldn't save workout — try again", 'error');
            throw error;
        }
    }

    async getUserWorkouts() {
        if (!this.appState.currentUser) {
            return [];
        }

        try {
            const workoutsRef = collection(this.db, 'users', this.appState.currentUser.uid, 'workouts');
            const q = query(workoutsRef, orderBy('date', 'desc'));
            // Server-first to bypass the Firestore cache (ensures deleted docs
            // don't reappear). Offline or no answer in 15 s → the local cache
            // instead of an empty history: getDocsFromServer throws offline.
            const querySnapshot = await readDocs(q, { fromServer: true, ms: 15000 });

            const workouts = [];
            querySnapshot.forEach((doc) => {
                const workoutData = { id: doc.id, ...doc.data() };
                // Filter out cancelled workouts - they shouldn't appear in history
                if (!workoutData.cancelledAt) {
                    workouts.push(workoutData);
                }
            });

            return workouts;
        } catch (error) {
            console.error('❌ Error loading user workouts:', error);
            return [];
        }
    }

    async getMostUsedExercises(topN = 8) {
        try {
            const workouts = await this.getUserWorkouts();
            const counts = new Map();

            for (const workout of workouts.slice(0, 50)) {
                const exercises = workout.exercises || {};
                for (const key of Object.keys(exercises)) {
                    const ex = exercises[key];
                    const name = ex.name || ex.machine;
                    if (!name) continue;
                    const entry = counts.get(name) || { name, equipment: ex.equipment || '', count: 0 };
                    entry.count++;
                    counts.set(name, entry);
                }
            }

            return Array.from(counts.values())
                .sort((a, b) => b.count - a.count)
                .slice(0, topN);
        } catch (error) {
            console.error('Error getting most used exercises:', error);
            return [];
        }
    }

    // Legacy method names for compatibility
    async createExercise(exerciseData) {
        return await this.saveCustomExercise(exerciseData);
    }

    searchExercises(exercises, searchQuery, filters = {}) {
        if (!exercises || exercises.length === 0) return [];

        let filtered = [...usualExercises(exercises, { search: searchQuery, done: namesDone(this.appState?.workouts), all: filters.all })];

        // Apply search query
        if (searchQuery && searchQuery.trim()) {
            const query = searchQuery.toLowerCase().trim();
            filtered = filtered.filter((ex) => {
                const bodyPart = (ex.bodyPart || '').toLowerCase();
                const equipment = (ex.equipmentType || '').toLowerCase();
                return nameMatches(ex, query) || exerciseNameMatches(ex, query) || muscleNameMatches(ex, query) || bodyPart.includes(query) || equipment.includes(query);
            });
        }

        // Apply body part filter
        if (filters.bodyPart) {
            filtered = filtered.filter((ex) => (ex.bodyPart || '').toLowerCase() === filters.bodyPart.toLowerCase());
        }

        // Apply equipment filter
        if (filters.equipment) {
            filtered = filtered.filter(
                (ex) => (ex.equipmentType || '').toLowerCase() === filters.equipment.toLowerCase()
            );
        }

        return filtered;
    }

    // REMOVED: swapExercise() method - Replaced by delete + add workflow

    // ===== EQUIPMENT MANAGEMENT =====

    /**
     * Save equipment to user's equipment collection
     * Used for tracking specific machines/equipment at gyms
     */
    async saveEquipment(equipmentData) {
        if (!this.appState.currentUser) {
            throw new Error('Must be signed in to save equipment');
        }

        try {
            const equipmentId =
                equipmentData.id || `equipment_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'equipment', equipmentId);

            const validated = validateEquipmentData(equipmentData) || equipmentData;

            // Accept legacy `model` as input but always write it under `line`.
            const line = equipmentData.line ?? equipmentData.model ?? null;

            // Accept legacy singular `location` + fold into `locations[]`.
            const locations = Array.isArray(equipmentData.locations) ? [...equipmentData.locations] : [];
            if (equipmentData.location && !locations.includes(equipmentData.location)) {
                locations.push(equipmentData.location);
            }

            // Accept legacy singular `video` + fold into exerciseVideos map under
            // the first exerciseType (best we can do without more context).
            // LB-5 — the movement the machine trains: passed in, else its
            // catalog entry's. Every catalog → equipment path (library
            // promote, quick-add, workout suggestion) lands here, so the copy
            // happens once.
            const pattern = PATTERNS.includes(equipmentData.pattern)
                ? equipmentData.pattern
                : await catalogPatternForRef(equipmentData.catalogRef, this.appState.equipmentCatalog);

            const exerciseVideos = { ...(equipmentData.exerciseVideos || {}) };
            if (equipmentData.video) {
                const firstEx = equipmentData.exerciseTypes?.[0];
                if (firstEx && !exerciseVideos[firstEx]) {
                    exerciseVideos[firstEx] = equipmentData.video;
                }
            }

            const equipmentToSave = {
                id: equipmentId,
                name: validated.name,
                brand: equipmentData.brand || null,
                line,
                function: equipmentData.function || null,
                equipmentType: equipmentData.equipmentType || 'Other',
                baseWeight: typeof equipmentData.baseWeight === 'number' ? equipmentData.baseWeight : 0,
                baseWeightUnit: equipmentData.baseWeightUnit || 'lbs',
                locations,
                // Stable location ids (Phase 8b step 4) — without this line the
                // whole create-path dual-write was a silent no-op (the field was
                // derived by callers but dropped by this whitelist).
                locationIds: Array.isArray(equipmentData.locationIds) ? equipmentData.locationIds : [],
                // Catalog identity when promoted from the catalog — lets the
                // owned/suggestion matchers dedupe by ref across reloads.
                catalogRef: equipmentData.catalogRef || null,
                ...(pattern ? { pattern } : {}),
                // Where the starting weight came from and what the machine does,
                // copied from its catalog entry (catalogMachineFacts).
                ...(equipmentData.startingWeight ? { startingWeight: equipmentData.startingWeight } : {}),
                ...(equipmentData.uses?.length ? { uses: equipmentData.uses } : {}),
                ...(equipmentData.listedFor?.length ? { listedFor: equipmentData.listedFor } : {}),
                ...(equipmentData.lookup ? { lookup: equipmentData.lookup } : {}),
                ...(equipmentData.findsNo?.length ? { findsNo: equipmentData.findsNo } : {}),
                exerciseTypes: equipmentData.exerciseTypes || [],
                exerciseVideos,
                // Per-exercise machine settings (Tier 3 3.2 / traveler D4):
                // { [exerciseName]: [{label, value}] } — "Seat 4", "Pin 13".
                exerciseSettings: equipmentData.exerciseSettings || {},
                notes: equipmentData.notes || '',
                // AP-12 — the unit this machine reads in (kg plates at an lbs
                // gym) and where the doc came from. Both used to be dropped
                // here, so photo-ID's createdVia silently vanished.
                ...(equipmentData.preferredUnit === 'kg' || equipmentData.preferredUnit === 'lbs'
                    ? { preferredUnit: equipmentData.preferredUnit } : {}),
                ...(equipmentData.createdVia ? { createdVia: String(equipmentData.createdVia).slice(0, 30) } : {}),
                createdAt: equipmentData.createdAt || new Date().toISOString(),
                lastUsed: new Date().toISOString(),
                version: 2,
            };

            await setDoc(docRef, equipmentToSave);
            // The shared equipment cache no longer matches Firestore — null it so
            // every consumer's lazy-load path refetches instead of serving stale data.
            this.appState._cachedEquipment = null;
            return equipmentId;
        } catch (error) {
            console.error('❌ Error saving equipment:', error);
            throw error;
        }
    }

    /**
     * Get all user's saved equipment.
     *
     * Normalizes the legacy singular `location` field into `locations[]` so
     * consumers only ever see one format — the dual-format read branches this
     * used to require dropped equipment whenever new code forgot the legacy
     * field. Docs still carrying it get a one-time background write sweep.
     */
    async getUserEquipment() {
        if (!this.appState.currentUser) {
            return [];
        }

        try {
            const equipmentRef = collection(this.db, 'users', this.appState.currentUser.uid, 'equipment');
            const q = query(equipmentRef, orderBy('lastUsed', 'desc'));
            const querySnapshot = await readDocs(q);

            const equipment = [];
            const legacyDocs = [];
            querySnapshot.forEach((doc) => {
                const data = { id: doc.id, ...doc.data() };
                if (data.location) {
                    const locations = Array.isArray(data.locations) ? [...data.locations] : [];
                    if (!locations.includes(data.location)) locations.push(data.location);
                    data.locations = locations;
                    data.location = null;
                    legacyDocs.push({ id: doc.id, locations });
                }
                equipment.push(data);
            });

            this._sweepLegacyLocationFields(legacyDocs);
            return equipment;
        } catch (error) {
            console.error('❌ Error loading user equipment:', error);
            return [];
        }
    }

    /**
     * One-time background migration: rewrite equipment docs that still carry
     * the legacy singular `location` field to `locations[]` only. Fire-and-
     * forget — readers already see normalized data via getUserEquipment.
     */
    _sweepLegacyLocationFields(legacyDocs) {
        if (legacyLocationSweepStarted || legacyDocs.length === 0 || !this.appState.currentUser) return;
        legacyLocationSweepStarted = true;
        const userId = this.appState.currentUser.uid;
        (async () => {
            try {
                const batch = writeBatch(this.db);
                for (const d of legacyDocs) {
                    batch.update(doc(this.db, 'users', userId, 'equipment', d.id), {
                        locations: d.locations,
                        location: deleteField(),
                    });
                }
                await batch.commit();
                debugLog(`Migrated ${legacyDocs.length} equipment doc(s) off legacy location field`);
            } catch (error) {
                legacyLocationSweepStarted = false; // retry on a later read
                console.error('❌ Legacy location sweep failed:', error);
            }
        })();
    }

    /**
     * Get equipment used for a specific exercise type
     */
    async getEquipmentForExercise(exerciseName) {
        if (!this.appState.currentUser) {
            return [];
        }

        try {
            const allEquipment = await this.getUserEquipment();

            // Filter equipment that has been used with this exercise
            return allEquipment.filter((eq) => eq.exerciseTypes && eq.exerciseTypes.includes(exerciseName));
        } catch (error) {
            console.error('❌ Error loading equipment for exercise:', error);
            return [];
        }
    }

    /**
     * Update equipment's last used timestamp and add exercise type if new
     */
    async updateEquipmentUsage(equipmentId, exerciseName) {
        if (!this.appState.currentUser || !equipmentId) {
            return;
        }

        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'equipment', equipmentId);
            const docSnap = await getDoc(docRef);

            if (docSnap.exists()) {
                const data = docSnap.data();
                const exerciseTypes = data.exerciseTypes || [];

                // Add exercise type if not already in list
                if (!exerciseTypes.includes(exerciseName)) {
                    exerciseTypes.push(exerciseName);
                }

                await setDoc(docRef, {
                    ...data,
                    exerciseTypes: exerciseTypes,
                    lastUsed: new Date().toISOString(),
                });
            }
        } catch (error) {
            console.error('❌ Error updating equipment usage:', error);
        }
    }

    /**
     * Delete equipment from user's collection
     */
    async deleteEquipment(equipmentId) {
        if (!this.appState.currentUser) {
            throw new Error('Must be signed in to delete equipment');
        }

        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'equipment', equipmentId);
            await deleteDoc(docRef);
            this.appState._cachedEquipment = null;
            return true;
        } catch (error) {
            console.error('❌ Error deleting equipment:', error);
            throw error;
        }
    }

    /**
     * Update equipment with new data
     * @param {string} equipmentId - Equipment document ID
     * @param {Object} updates - Fields to update (name, video, locations, etc.)
     */
    async updateEquipment(equipmentId, updates) {
        if (!this.appState.currentUser || !equipmentId) {
            throw new Error('Must be signed in to update equipment');
        }

        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'equipment', equipmentId);
            const docSnap = await getDoc(docRef);

            if (!docSnap.exists()) {
                throw new Error('Equipment not found');
            }

            const existingData = docSnap.data();

            // Merge updates with existing data
            const updatedData = {
                ...existingData,
                ...updates,
                lastUsed: new Date().toISOString(),
            };

            // LB-5 — linking (or re-linking) a machine to the catalog brings
            // the catalog's pattern with it; a doc linked before LB-5 picks it
            // up on its next link save. An explicit updates.pattern wins.
            if (updates.catalogRef && !('pattern' in updates)
                && (updates.catalogRef !== existingData.catalogRef || !existingData.pattern)) {
                const pattern = await catalogPatternForRef(updates.catalogRef, this.appState.equipmentCatalog);
                if (pattern) updatedData.pattern = pattern;
                else delete updatedData.pattern;
            }

            // Keep locationIds[] in sync when the caller changed the gym names
            // (Phase 8b step 4). An explicitly-passed updates.locationIds wins.
            // Otherwise derive from the names — gated on CACHE WARMTH, not on the
            // derived count: "zero ids derived" is a legitimate result when the
            // only remaining gyms are orphans (name-only, no doc), and keeping
            // the old ids in that case left removed gyms stuck on the id-union
            // readers ("remove from gym" didn't stick).
            if (Array.isArray(updates.locations) && !Array.isArray(updates.locationIds)) {
                if ((this.appState._cachedLocations || []).length) {
                    updatedData.locationIds = this._deriveLocationIds(updates.locations);
                } else if (updates.locations.length === 0) {
                    updatedData.locationIds = [];
                }
                // Cold cache + non-empty names: leave existing ids untouched
                // (can't distinguish resolvable from orphan without the docs).
            }

            await setDoc(docRef, updatedData);
            // Changed where it is, never emptied: with no list, the lift screen
            // takes a machine's starting weight for 0 and saves the plates alone.
            const cached = this.appState._cachedEquipment;
            if (Array.isArray(cached)) {
                this.appState._cachedEquipment = cached.map((e) => (e.id === equipmentId ? { ...updatedData, id: equipmentId } : e));
            }
            return true;
        } catch (error) {
            console.error('❌ Error updating equipment:', error);
            throw error;
        }
    }

    /**
     * Save the per-exercise settings list for one equipment doc (Tier 3 3.2).
     * `pairs` = [{label, value}]; empty/omitted removes the exercise's entry.
     * Read-modify-write on the whole map — exercise names can contain
     * characters that break Firestore field-path updates.
     */
    async saveEquipmentExerciseSettings(equipmentId, exerciseName, pairs) {
        if (!this.appState.currentUser || !equipmentId || !exerciseName) return false;
        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'equipment', equipmentId);
            const snap = await getDoc(docRef);
            if (!snap.exists()) return false;

            const exerciseSettings = { ...(snap.data().exerciseSettings || {}) };
            const clean = (Array.isArray(pairs) ? pairs : [])
                .map(p => ({ label: String(p.label || '').trim(), value: String(p.value || '').trim() }))
                .filter(p => p.label && p.value);
            if (clean.length > 0) exerciseSettings[exerciseName] = clean;
            else delete exerciseSettings[exerciseName];

            await updateDoc(docRef, { exerciseSettings });
            this.appState._cachedEquipment = null;
            return true;
        } catch (error) {
            console.error('❌ Error saving equipment settings:', error);
            return false;
        }
    }

    /**
     * Get or create equipment by name — THE equipment writer (AP-13): every
     * create path in the app lands here, so dedupe, brand parsing, gym/
     * exercise tagging and the cache are handled once.
     *
     * Matching is by name ignoring case, spacing and separators
     * ("Hammer Strength — Chest Press" = "hammer strength chest press"); a
     * merely SIMILAR name is the UI's question to ask (planInlineEquipment),
     * never a silent merge here. An existing match gets the requested gym and
     * exercise tags added.
     *
     * Options form: `{...docFields, knownEquipment?}` — pass the warm
     * equipment cache as knownEquipment to skip the full pre-read (AP-12).
     * `exerciseTypes` are exercises a person picked. Ones the app worked out
     * go in `suggestedExercises`: they fill in a machine that has none, and
     * are never added next to links it already has.
     */
    async getOrCreateEquipment(equipmentName, locationOrOptions = null, exerciseName = null, videoUrl = null) {
        if (!this.appState.currentUser || !equipmentName) {
            return null;
        }

        // Support both old signature (location string) and new (options object)
        let location = null;
        let extraFields = {};
        let suggested = [];
        let saidWeight = false; // read off the label: it stands over the list's
        if (typeof locationOrOptions === 'string') {
            location = locationOrOptions;
        } else if (locationOrOptions && typeof locationOrOptions === 'object') {
            const { knownEquipment: _known, sameCatalogMachineAt: _at, baseWeightSaid, suggestedExercises, ...rest } = locationOrOptions;
            extraFields = rest;
            saidWeight = baseWeightSaid === true;
            suggested = (suggestedExercises || []).filter(Boolean);
        }
        const known = locationOrOptions && typeof locationOrOptions === 'object'
            && Array.isArray(locationOrOptions.knownEquipment) && locationOrOptions.knownEquipment.length
            ? locationOrOptions.knownEquipment : null;

        try {
            const allEquipment = known || await this.getUserEquipment();

            const match = matchOwnedEquipment(equipmentName, allEquipment, { threshold: Infinity });
            // A pick from the catalog is also the machine you already added from
            // it, whatever you've renamed it to since. Yours at this gym first.
            const ref = locationOrOptions?.sameCatalogMachineAt !== undefined ? extraFields.catalogRef : null;
            const mine = ref ? allEquipment.filter((eq) => eq.catalogRef === ref) : [];
            const atGym = String(locationOrOptions?.sameCatalogMachineAt || '').toLowerCase();
            const renamed = mine.find((eq) => (eq.locations || []).some((l) => String(l).toLowerCase() === atGym)) || mine[0];
            const existing = renamed || match?.equipment || null;

            if (existing) {
                // Add location if provided and not already present
                if (location) {
                    await this.addLocationToEquipment(existing.id, location);
                }
                // Update usage if exercise name provided
                if (exerciseName) {
                    await this.updateEquipmentUsage(existing.id, exerciseName);
                }
                // Options form: the gym and exercise this call is FOR get tagged
                // onto the machine it turned out to be.
                const has = (list, v) => (list || []).some(x => String(x).toLowerCase() === String(v).toLowerCase());
                const addLocs = (extraFields.locations || []).filter(l => l && !has(existing.locations, l));
                const hasLinks = [existing.exerciseTypes, existing.uses, existing.confirmedFor].some((l) => l?.length);
                const picked = extraFields.exerciseTypes || [];
                const addEx = (picked.length || hasLinks || exerciseName ? picked : suggested).filter(n => n && !has(existing.exerciseTypes, n));
                // LB-5 — the catalog machine you already own (same name, same
                // or no ref) gets the catalog's pattern if it has none yet.
                const catalogRef = extraFields.catalogRef;
                const addPattern = catalogRef && !existing.pattern && (!existing.catalogRef || existing.catalogRef === catalogRef)
                    ? await catalogPatternForRef(catalogRef, this.appState.equipmentCatalog) : null;
                const listedFor = addEx.length && !picked.length
                    ? this._catalogFacts(catalogRef).listedFor : null;
                if (addLocs.length || addEx.length || addPattern) {
                    const updates = {};
                    if (addLocs.length) updates.locations = [...(existing.locations || []), ...addLocs];
                    if (addEx.length) updates.exerciseTypes = [...(existing.exerciseTypes || []), ...addEx];
                    if (addPattern) updates.pattern = addPattern;
                    if (listedFor) updates.listedFor = listedFor;
                    await this.updateEquipment(existing.id, updates);
                    Object.assign(existing, updates);
                }
                return existing;
            }

            // Quick-add path: when the caller didn't explicitly provide brand/function,
            // try to auto-parse a known brand prefix from the raw name.
            // Only applies when brand AND function are both unset — if the library UI
            // already split them out, trust that.
            const shouldAutoParse = extraFields.brand == null && extraFields.function == null;
            const parsed = shouldAutoParse
                ? parseEquipmentName(equipmentName, knownBrands(allEquipment, this.appState.equipmentCatalog || []))
                : { brand: null, function: null };

            // Create new equipment. Order: computed defaults → extraFields override →
            // exerciseVideos merged (so a videoUrl+exerciseName quick-add still lands
            // in the map even if extraFields.exerciseVideos is also provided).
            const newEquipment = {
                name: equipmentName,
                brand: parsed.brand,
                function: parsed.function,
                locations: location ? [location] : [],
                // Dual-write locationIds[] (Phase 8b step 4) — empty when the gym
                // has no doc yet; the name in locations[] stays the fallback.
                locationIds: location ? this._deriveLocationIds([location]) : [],
                exerciseTypes: exerciseName ? [exerciseName] : [],
                ...extraFields,
            };
            if (!newEquipment.exerciseTypes?.length && suggested.length) newEquipment.exerciseTypes = suggested;
            // A machine typed by name that can only be one in the list becomes that one.
            Object.assign(newEquipment, newMachineFields(newEquipment, this.appState.equipmentCatalog, {
                // Without the list, nothing says it isn't in there: its page asks later.
                owner: !!this.appState.equipmentCatalog && this.appState.currentUser?.uid === Config.ADMIN_UID,
                today: getDateString(),
                library: this.appState.exerciseDatabase || [],
            }));
            const typedWeight = extraFields.catalogRef && !saidWeight ? 0 : Number(newEquipment.baseWeight) || 0;
            // What the catalog knows about the machine comes along here, once,
            // for every way of adding one.
            Object.assign(newEquipment, this._catalogFacts(newEquipment.catalogRef, {
                linked: newEquipment.exerciseTypes || [],
                unit: newEquipment.baseWeightUnit,
            }), typedWeight > 0 ? { baseWeight: typedWeight } : {});
            // Options-form callers may pass locations[] (the active-workout
            // "Create <typed name>" path tags the session gym at creation);
            // keep locationIds[] dual-written for them like the string form.
            if (Array.isArray(extraFields.locations) && !extraFields.locationIds) {
                newEquipment.locationIds = this._deriveLocationIds(extraFields.locations);
            }

            const videoMap = { ...(newEquipment.exerciseVideos || {}), ...(extraFields.exerciseVideos || {}) };
            if (videoUrl && exerciseName && !videoMap[exerciseName]) {
                videoMap[exerciseName] = videoUrl;
            }
            newEquipment.exerciseVideos = videoMap;

            const equipmentId = await this.saveEquipment(newEquipment);
            const created = { id: equipmentId, ...newEquipment };
            // saveEquipment nulled the shared cache; allEquipment WAS the whole
            // list, so put it back with the new doc instead of making the next
            // reader re-fetch every machine.
            this.appState._cachedEquipment = [...allEquipment, created];
            return created;
        } catch (error) {
            console.error('❌ Error getting or creating equipment:', error);
            return null;
        }
    }

    /** What the catalog knows about one of its machines, for this person's exercises. */
    _catalogFacts(catalogRef, opts = {}) {
        return catalogMachineFacts(resolveCatalogRef(catalogRef, this.appState.equipmentCatalog)?.machine, {
            libraryNames: (this.appState.exerciseDatabase || []).map(ex => ex.name || ex.machine).filter(Boolean),
            ...opts,
        });
    }

    /**
     * Add a location to an equipment's locations array
     * Equipment can exist at multiple gyms
     */
    async addLocationToEquipment(equipmentId, locationName) {
        if (!this.appState.currentUser || !equipmentId || !locationName) {
            return;
        }

        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'equipment', equipmentId);
            const docSnap = await getDoc(docRef);

            if (docSnap.exists()) {
                const data = docSnap.data();
                // Migrate from single location to locations array if needed
                const locations = data.locations || [];
                if (data.location && !locations.includes(data.location)) {
                    locations.push(data.location);
                }
                // Add new location if not already present
                if (!locations.includes(locationName)) {
                    locations.push(locationName);
                }

                const writeData = {
                    ...data,
                    locations: locations,
                    location: null, // Clear old single location field
                    lastUsed: new Date().toISOString(),
                };
                // Dual-write locationIds[] (Phase 8b step 4). Only override when we
                // actually resolved ids — a cold cache leaves the existing ids (from
                // the spread) untouched rather than clobbering them with [].
                const derivedIds = this._deriveLocationIds(locations);
                if (derivedIds.length) writeData.locationIds = derivedIds;
                await setDoc(docRef, writeData);

                // Keep the shared cache coherent — this is an ADD, so patch the
                // cached entry in place rather than nulling the whole cache
                // (nulling mid-workout would blank base-weight/equip-line
                // renders until the next full refetch).
                const cached = (this.appState._cachedEquipment || []).find((e) => e.id === equipmentId);
                if (cached) {
                    cached.locations = locations;
                    if (derivedIds.length) cached.locationIds = derivedIds;
                }
            }
        } catch (error) {
            console.error('❌ Error adding location to equipment:', error);
        }
    }

    // ===== LOCATION MANAGEMENT =====

    /**
     * Save a gym location
     */
    async saveLocation(locationData) {
        if (!this.appState.currentUser) {
            throw new Error('Must be signed in to save location');
        }

        locationData = validateLocationData(locationData) || locationData;

        try {
            const locationId = locationData.id || `location_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;

            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'locations', locationId);

            const locationToSave = {
                id: locationId,
                name: locationData.name,
                latitude: locationData.latitude || null,
                longitude: locationData.longitude || null,
                radius: locationData.radius || 150, // Default 150 meters
                createdAt: locationData.createdAt || new Date().toISOString(),
                lastVisit: new Date().toISOString(),
                visitCount: (locationData.visitCount || 0) + 1,
            };
            // Preserve the reverse-geocoded address on save-after-load. (The old
            // location.equipment[] catalog-ref array is no longer written — Phase
            // 8b step 4 made the equipment collection the single source of truth.)
            if (locationData.address) locationToSave.address = locationData.address;
            if (locationData.placeId) locationToSave.placeId = locationData.placeId; // Apple's id for the gym (ui/gym-place.js)

            await setDoc(docRef, locationToSave);

            // Keep the shared locations cache coherent so the next
            // _deriveLocationIds call sees the just-created/updated gym —
            // otherwise equipment tagged to a brand-new gym mid-flow (quick-add)
            // gets the name but silently misses the id.
            if (Array.isArray(this.appState._cachedLocations)) {
                const idx = this.appState._cachedLocations.findIndex((l) => l.id === locationId);
                if (idx >= 0) this.appState._cachedLocations[idx] = { ...locationToSave };
                else this.appState._cachedLocations.push({ ...locationToSave });
            }
            return { id: locationId, ...locationToSave };
        } catch (error) {
            console.error('❌ Error saving location:', error);
            throw error;
        }
    }

    /**
     * Get all user's saved gym locations
     */
    async getUserLocations() {
        if (!this.appState.currentUser) {
            return [];
        }

        try {
            const locationsRef = collection(this.db, 'users', this.appState.currentUser.uid, 'locations');
            const q = query(locationsRef, orderBy('lastVisit', 'desc'));
            const querySnapshot = await readDocs(q);

            const locations = [];
            querySnapshot.forEach((doc) => {
                locations.push({ id: doc.id, ...doc.data() });
            });

            // Warm a lightweight cache so the locationIds[] dual-write (Phase 8b
            // step 4) can resolve gym name → stable location id without an extra
            // read on every equipment write.
            this.appState._cachedLocations = locations;
            return locations;
        } catch (error) {
            console.error('❌ Error loading user locations:', error);
            return [];
        }
    }

    /**
     * Resolve gym NAME strings → stable location-doc ids using the cached
     * locations (Phase 8b step 4). Names with no doc (orphan gyms) or ambiguous
     * names are simply skipped — `locations[]` (names) stays the fallback until
     * the id-collapse is complete, so nothing is lost. Returns a deduped id list.
     * `extraLocations` lets a caller pass a fresher list than the cache.
     */
    _deriveLocationIds(names, extraLocations = null) {
        const locs = extraLocations || this.appState._cachedLocations || [];
        if (!locs.length || !Array.isArray(names)) return [];
        const ids = [];
        for (const name of names) {
            const r = resolveLocationId(name, locs);
            if (r.id) ids.push(r.id);
        }
        return [...new Set(ids)];
    }

    /**
     * Update location's last visit timestamp and increment visit count
     */
    async updateLocationVisit(locationId) {
        if (!this.appState.currentUser || !locationId) {
            return;
        }

        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'locations', locationId);
            const docSnap = await getDoc(docRef);

            if (docSnap.exists()) {
                const data = docSnap.data();
                await setDoc(docRef, {
                    ...data,
                    lastVisit: new Date().toISOString(),
                    visitCount: (data.visitCount || 0) + 1,
                });
            }
        } catch (error) {
            console.error('❌ Error updating location visit:', error);
        }
    }

    /**
     * Delete a gym location, cascading the gym's removal onto every equipment
     * doc (by stable id AND name — without this the deleted gym "haunts" the
     * app: gym views re-derive gyms from equipment.locations[] names).
     *
     * Ordering is deliberate: equipment strips commit FIRST, the location doc
     * delete rides in the LAST batch. A mid-failure then leaves a consistent,
     * retryable state (gym still exists, partially untagged) instead of the
     * haunt bug (gym doc gone, names still on equipment).
     */
    async deleteLocation(locationId) {
        if (!this.appState.currentUser) {
            throw new Error('Must be signed in to delete location');
        }

        try {
            const uid = this.appState.currentUser.uid;
            // Grab the gym name first so we can strip it from equipment too.
            const locSnap = await getDoc(doc(this.db, 'users', uid, 'locations', locationId));
            const gymName = locSnap.exists() ? locSnap.data().name : null;

            // Fetch equipment docs DIRECTLY — not via getUserEquipment(), whose
            // fire-and-forget legacy-`location` sweep could race this cascade
            // and re-write the gym name we're stripping.
            const equipSnap = await getDocs(collection(this.db, 'users', uid, 'equipment'));
            const updates = [];
            equipSnap.forEach((d) => {
                const eq = d.data();
                const names = Array.isArray(eq.locations) ? eq.locations : [];
                const ids = Array.isArray(eq.locationIds) ? eq.locationIds : [];
                const hasName = gymName && names.includes(gymName);
                const hasId = ids.includes(locationId);
                if (!hasName && !hasId) return;
                const update = {};
                if (hasName) update.locations = names.filter((l) => l !== gymName);
                if (hasId) update.locationIds = ids.filter((id) => id !== locationId);
                updates.push({ id: d.id, update });
            });

            // Chunk under the 500-op batch limit; the location delete goes in
            // the final batch so it only commits after every strip has.
            const CHUNK = 400;
            for (let i = 0; i < updates.length; i += CHUNK) {
                const batch = writeBatch(this.db);
                for (const u of updates.slice(i, i + CHUNK)) {
                    batch.update(doc(this.db, 'users', uid, 'equipment', u.id), u.update);
                }
                if (i + CHUNK >= updates.length) {
                    batch.delete(doc(this.db, 'users', uid, 'locations', locationId));
                }
                await batch.commit();
            }
            if (updates.length === 0) {
                await deleteDoc(doc(this.db, 'users', uid, 'locations', locationId));
            }

            // Both caches are stale now.
            if (updates.length > 0) this.appState._cachedEquipment = null;
            if (Array.isArray(this.appState._cachedLocations)) {
                this.appState._cachedLocations = this.appState._cachedLocations.filter((l) => l.id !== locationId);
            }
            return true;
        } catch (error) {
            console.error('❌ Error deleting location:', error);
            throw error;
        }
    }

    /**
     * Update a gym location
     */
    async updateLocation(locationId, updates) {
        if (!this.appState.currentUser) {
            throw new Error('Must be signed in to update location');
        }

        try {
            const docRef = doc(this.db, 'users', this.appState.currentUser.uid, 'locations', locationId);
            const docSnap = await getDoc(docRef);

            if (docSnap.exists()) {
                const data = docSnap.data();
                // Renaming a gym must cascade to equipment docs BEFORE the
                // location doc changes — equipment↔gym links are by name, so
                // a rename without the cascade silently empties the gym's
                // equipment view. Cascade-first: if it throws, the rename
                // doesn't happen and the two stay consistent.
                if (updates.name && data.name && updates.name !== data.name) {
                    await this.renameLocationOnEquipment(data.name, updates.name);
                }
                const merged = {
                    ...data,
                    ...updates,
                    updatedAt: new Date().toISOString(),
                };
                await setDoc(docRef, merged);
                // Keep the shared locations cache coherent (a renamed gym must
                // resolve to its id under the NEW name immediately).
                if (Array.isArray(this.appState._cachedLocations)) {
                    const idx = this.appState._cachedLocations.findIndex((l) => l.id === locationId);
                    if (idx >= 0) this.appState._cachedLocations[idx] = { id: locationId, ...merged };
                }
                return true;
            }
            return false;
        } catch (error) {
            console.error('Error updating location:', error);
            throw error;
        }
    }

    /**
     * Swap a gym name inside every equipment doc's `locations[]`.
     * Case-insensitive match, since auto-associate and manual tags may not
     * agree on casing. Returns the number of docs updated.
     */
    async renameLocationOnEquipment(oldName, newName) {
        if (!this.appState.currentUser || !oldName || !newName || oldName === newName) return 0;

        const oldLC = oldName.toLowerCase();
        const equipment = await this.getUserEquipment();
        const affected = equipment.filter((eq) =>
            (eq.locations || []).some((l) => (l || '').toLowerCase() === oldLC)
        );
        if (affected.length === 0) return 0;

        const batch = writeBatch(this.db);
        for (const eq of affected) {
            const locations = (eq.locations || []).map((l) =>
                (l || '').toLowerCase() === oldLC ? newName : l
            );
            batch.update(
                doc(this.db, 'users', this.appState.currentUser.uid, 'equipment', eq.id),
                { locations }
            );
        }
        await batch.commit();
        // Equipment↔gym tags changed — force every consumer to refetch.
        this.appState._cachedEquipment = null;
        return affected.length;
    }

    /**
     * Find location by name
     */
    async getLocationByName(name) {
        if (!this.appState.currentUser || !name) {
            return null;
        }

        try {
            const locations = await this.getUserLocations();
            return locations.find((loc) => loc.name === name) || null;
        } catch (error) {
            console.error('❌ Error finding location by name:', error);
            return null;
        }
    }

    /**
     * Get or create a location by name and coordinates
     */
    async getOrCreateLocation(name, coords = null) {
        if (!this.appState.currentUser || !name) {
            return null;
        }

        try {
            // Check if location already exists
            const existing = await this.getLocationByName(name);

            if (existing) {
                // Update visit count
                await this.updateLocationVisit(existing.id);
                return existing;
            }

            // Create new location
            const newLocation = {
                name: name,
                latitude: coords?.latitude || null,
                longitude: coords?.longitude || null,
                visitCount: 0,
            };

            return await this.saveLocation(newLocation);
        } catch (error) {
            console.error('❌ Error getting or creating location:', error);
            return null;
        }
    }
}

// For backward compatibility
export { FirebaseWorkoutManager as WorkoutManager };

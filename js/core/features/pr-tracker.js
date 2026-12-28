// PR Tracking Module - core/pr-tracker.js
// Tracks personal records with equipment-specific and location-aware tracking

import { AppState } from '../utils/app-state.js';
import { db, doc, setDoc, getDoc } from '../data/firebase-config.js';
import { getDateString } from '../utils/date-helpers.js';
import { Config } from '../utils/config.js';
import { getSetTotalWeight } from '../utils/weight-calculations.js';
import { formatSet, unitLabel } from '../ui/ui-helpers.js';

// ===================================================================
// PR CUTOFF DATE - Only count PRs from this date onwards
// ===================================================================
const PR_CUTOFF_DATE = Config.PR_CUTOFF_DATE;

// ===================================================================
// PR TRACKING STATE
// ===================================================================

/**
 * PR Data Structure (stored in Firebase per user).
 *
 * MIXED-KEY equipment level (since the 2026-07 8b re-key): an exercise's inner
 * keys are EITHER a stable equipment doc id (`equipment_…`, preferred — survives
 * renames) OR a legacy equipment NAME string. Id-keyed entries carry a
 * denormalized `equipmentName` for display. Reads resolve id → exact name →
 * denormalized-name scan (resolvePrEquipKey); new entries prefer the id.
 * {
 *   exercisePRs: {
 *     "Bench Press": {
 *       bodyPart: "Chest",                             // sibling label, not equipment
 *       "equipment_1765..._abc": {                     // id-keyed (post re-key)
 *         equipmentName: "Hammer Strength Flat Press", // denormalized display label
 *         maxWeight: { weight: 225, reps: 5, date: "2025-01-20", location: "Gym A", unit: "lbs" },
 *         maxReps:   { weight: 185, reps: 15, date: "2025-01-18", location: "Gym A", unit: "lbs" },
 *         maxVolume: { weight: 205, reps: 10, volume: 2050, date: "2025-01-19", location: "Gym A", unit: "lbs" }
 *       },
 *       "Barbell": {                                   // legacy name-keyed (pre re-key / unresolved)
 *         maxWeight: { weight: 200, reps: 8, date: "2025-01-15", location: "Gym B" }
 *       }
 *     }
 *   },
 *   locations: {
 *     "Gym A": { name: "Gym A", lastVisit: "2025-01-20", visitCount: 45 }
 *   },
 *   currentLocation: "Gym A"
 * }
 */

let _rebuildingInProgress = false;
// True once the PR store has been read (server or device cache). Until then
// prData is an empty placeholder — recording PRs into it and saving would
// replace the real store with this one workout's records when the write syncs
// (an offline first launch with nothing cached yet).
let _prDataLoaded = false;
// Whose store prData holds — a sign-out / sign-in on a shared phone must not
// record user B's sets into user A's loaded store.
let _prDataUid = null;
const prDataLoadedFor = (uid) => _prDataLoaded && _prDataUid === uid;
let prData = {
    exercisePRs: {},
    locations: {},
    currentLocation: null,
};

// ===================================================================
// FIREBASE OPERATIONS
// ===================================================================

/**
 * Load PR data from Firebase. PF-2 — once per user per session: every PR
 * write goes through this module (prData is kept current), and no server job
 * writes the doc, so the dashboard no longer re-reads it on every visit.
 * `force` reads the server copy again (the ?debug tools after a manual re-key).
 */
export async function loadPRData({ force = false } = {}) {
    if (!AppState.currentUser) {
        return null;
    }
    if (!force && prDataLoadedFor(AppState.currentUser.uid)) return prData;

    try {
        const prDocRef = doc(db, 'users', AppState.currentUser.uid, 'stats', 'personalRecords');
        const prDoc = await getDoc(prDocRef);

        if (prDoc.exists()) {
            prData = prDoc.data();
            _prDataLoaded = true;
            _prDataUid = AppState.currentUser.uid;
            // A past workout changed offline: catch up in the background.
            if (prData.needsRebuild) refreshRecords();
            return prData;
        } else {
            prData = {
                exercisePRs: {},
                locations: {},
                currentLocation: null,
            };
            _prDataLoaded = true;
            _prDataUid = AppState.currentUser.uid;
            return prData;
        }
    } catch (error) {
        console.error('❌ Error loading PR data:', error);
        if (_prDataUid !== AppState.currentUser.uid) _prDataLoaded = false;
        return null;
    }
}

/**
 * Save PR data to Firebase
 */
export async function savePRData() {
    if (!AppState.currentUser) {
        console.warn('⚠️ Cannot save PR data - no user logged in');
        return false;
    }

    try {
        const prDocRef = doc(db, 'users', AppState.currentUser.uid, 'stats', 'personalRecords');
        await setDoc(prDocRef, {
            ...prData,
            lastUpdated: new Date().toISOString(),
        });
        return true;
    } catch (error) {
        console.error('❌ Error saving PR data:', error);
        return false;
    }
}

/**
 * Migrate PR records when an equipment is reassigned from one exercise to another.
 * Moves every entry for that equipment (id-keyed AND legacy name-keyed — a split
 * store can hold both) from exercisePRs[oldExerciseName] → exercisePRs[newExerciseName],
 * merging with any existing records on the destination by keeping the better metric
 * (max weight, max reps, max volume).
 *
 * Returns { migrated, mergedConflicts } where migrated is 1 if any records were moved,
 * and mergedConflicts is the number of metrics where both source and destination had a record.
 */
export async function renamePREquipmentExercise(equipmentName, oldExerciseName, newExerciseName, equipmentId = null) {
    if (!AppState.currentUser) return { migrated: 0, mergedConflicts: 0 };
    if (!equipmentName || !oldExerciseName || !newExerciseName) return { migrated: 0, mergedConflicts: 0 };
    if (oldExerciseName === newExerciseName) return { migrated: 0, mergedConflicts: 0 };

    const prDocRef = doc(db, 'users', AppState.currentUser.uid, 'stats', 'personalRecords');
    const prDoc = await getDoc(prDocRef);
    if (!prDoc.exists()) return { migrated: 0, mergedConflicts: 0 };

    const data = prDoc.data();
    const oldExEntry = data.exercisePRs?.[oldExerciseName];
    if (!oldExEntry) return { migrated: 0, mergedConflicts: 0 };

    // Collect every key this equipment lives under in the old exercise: the
    // stable id, the exact name, and any id-keyed entry whose denormalized
    // equipmentName matches (mixed-key store).
    const nameLC = equipmentName.toLowerCase();
    const sourceKeys = [...new Set(Object.keys(oldExEntry).filter((k) => {
        if (k === 'bodyPart') return false;
        if (equipmentId && k === equipmentId) return true;
        if (k === equipmentName) return true;
        const entry = oldExEntry[k];
        return entry && typeof entry === 'object'
            && (entry.equipmentName || '').toLowerCase() === nameLC;
    }))];
    if (sourceKeys.length === 0) return { migrated: 0, mergedConflicts: 0 };

    if (!data.exercisePRs[newExerciseName]) {
        data.exercisePRs[newExerciseName] = {};
        if (oldExEntry.bodyPart) data.exercisePRs[newExerciseName].bodyPart = oldExEntry.bodyPart;
    } else if (!data.exercisePRs[newExerciseName].bodyPart && oldExEntry.bodyPart) {
        data.exercisePRs[newExerciseName].bodyPart = oldExEntry.bodyPart;
    }

    let mergedConflicts = 0;
    for (const sourceKey of sourceKeys) {
        const oldEquipPRs = oldExEntry[sourceKey];
        // Land on the same key in the destination (id stays id, name stays name).
        const destEquipPRs = data.exercisePRs[newExerciseName][sourceKey] || {};
        const merged = { ...destEquipPRs };

        const compareAndKeep = (metric, valueKey) => {
            const oldRec = oldEquipPRs[metric];
            if (!oldRec) return;
            const destRec = merged[metric];
            if (!destRec) {
                merged[metric] = oldRec;
            } else {
                mergedConflicts++;
                // Number() both sides — legacy records store reps as strings,
                // and '15' > '8' is false lexicographically.
                if ((Number(oldRec[valueKey]) || 0) > (Number(destRec[valueKey]) || 0)) {
                    merged[metric] = oldRec;
                }
            }
        };

        compareAndKeep('maxWeight', 'weight');
        compareAndKeep('maxReps', 'reps');
        compareAndKeep('maxVolume', 'volume');
        if (oldEquipPRs.equipmentName && !merged.equipmentName) {
            merged.equipmentName = oldEquipPRs.equipmentName;
        }

        data.exercisePRs[newExerciseName][sourceKey] = merged;
        delete data.exercisePRs[oldExerciseName][sourceKey];
    }

    const remainingEquip = Object.keys(data.exercisePRs[oldExerciseName]).filter(k => k !== 'bodyPart');
    if (remainingEquip.length === 0) {
        delete data.exercisePRs[oldExerciseName];
    }

    await setDoc(prDocRef, { ...data, lastUpdated: new Date().toISOString() });

    if (prData && prData.exercisePRs) {
        prData = data;
    }

    return { migrated: 1, mergedConflicts };
}

// ===================================================================
// LOCATION MANAGEMENT
// ===================================================================

/**
 * Get current location or prompt user to set one
 */
export function getCurrentLocation() {
    return prData.currentLocation;
}

/**
 * Set current workout location
 */
export async function setCurrentLocation(locationName) {
    if (!locationName) return;

    // Update or create location
    if (!prData.locations[locationName]) {
        prData.locations[locationName] = {
            name: locationName,
            lastVisit: new Date().toISOString(),
            visitCount: 1,
        };
    } else {
        prData.locations[locationName].lastVisit = new Date().toISOString();
        prData.locations[locationName].visitCount++;
    }

    prData.currentLocation = locationName;
    await savePRData();
}

/**
 * Get list of all saved locations
 */
export function getLocations() {
    return Object.values(prData.locations).sort((a, b) => b.visitCount - a.visitCount);
}

/**
 * Suggest location based on workout history
 */
export function suggestLocation() {
    const locations = getLocations();
    if (locations.length === 0) return null;

    // Return most frequently visited location
    return locations[0].name;
}

// ===================================================================
// PR CALCULATION AND DETECTION
// ===================================================================

/**
 * Calculate volume for a set (reps × weight)
 * Exported for unit tests only — nothing in the app imports it.
 */
export function calculateVolume(reps, weight) {
    return reps * weight;
}

/**
 * A weight (or volume) in lb, for comparing records logged in different units.
 * Records keep the unit they were logged in; only the comparison converts.
 * 95 kg against 180 lb was compared as 95 < 180, so a kg set never won (Dec 2026).
 * Not convertWeight: that rounds and returns 0 above 1000, and volumes are bigger.
 * A record with no unit is from before units were stored, when everything was lb.
 */
export function inLbs(value, unit) {
    const n = Number(value) || 0;
    return unit === 'kg' ? n * 2.20462 : n;
}

// Hundredths of a lb: 100 kg logged again isn't a new record over itself
// because of floating point.
const heavier = (a, b) => Math.round(a * 100) > Math.round(b * 100);
const atLeast = (a, b) => Math.round(a * 100) >= Math.round(b * 100);

/**
 * Get exercise equipment from exercise library
 */
function getExerciseEquipment(exerciseName) {
    // Look up exercise in exercise database
    const exercise = AppState.exerciseDatabase?.find((ex) => ex.name === exerciseName);
    return exercise?.equipment || 'Unknown Equipment';  // copy-ok: stored fallback key — matched against saved data
}

/**
 * Get exercise body part from exercise library
 */
function getExerciseBodyPart(exerciseName) {
    // Look up exercise in exercise database
    const exercise = AppState.exerciseDatabase?.find((ex) => ex.name === exerciseName);
    return exercise?.bodyPart || 'Other';
}

/**
 * Resolve which key an exercise's PRs live under, tolerating the equipment
 * name→id transition. Resolution order:
 *   1. existing entry under the stable equipment id
 *   2. existing entry under the equipment NAME key (legacy)
 *   3. existing ID-KEYED entry whose denormalized `equipmentName` matches —
 *      this is the load-bearing step for name-only callers: without it, a
 *      caller that only has the name would miss the machine's id-keyed entry,
 *      read null, and recordPR would create a parallel name key (a split) plus
 *      a fake "first PR". Case-insensitive: names drift in casing.
 *   4. brand-new entry → the stable id when we have one, else the name.
 *
 * For an existing entry we keep its current key (never split it). The human
 * name is denormalized onto each entry (`equipmentName`) so the PR list still
 * shows a label when the key is a raw id.
 */
function resolvePrEquipKey(exerciseData, equipmentId, equipmentName) {
    if (equipmentId && exerciseData && exerciseData[equipmentId]) return equipmentId;
    if (equipmentName && exerciseData && exerciseData[equipmentName]) return equipmentName;
    if (equipmentName && exerciseData) {
        const nameLC = equipmentName.toLowerCase();
        for (const key of Object.keys(exerciseData)) {
            if (key === 'bodyPart') continue;
            const entry = exerciseData[key];
            if (entry && typeof entry === 'object'
                && (entry.equipmentName || '').toLowerCase() === nameLC) {
                return key;
            }
        }
    }
    return equipmentId || equipmentName || 'Unknown Equipment';  // copy-ok: stored fallback key — matched against saved data
}

/**
 * Get PRs for a specific exercise and equipment. `equipmentId` (optional) is the
 * stable equipment id; when present it's tried before the name key.
 */
export function getExercisePRs(exerciseName, equipment = null, equipmentId = null) {
    if (!equipment) {
        equipment = getExerciseEquipment(exerciseName);
    }

    const exerciseData = prData.exercisePRs[exerciseName];
    if (!exerciseData) return null;

    const key = resolvePrEquipKey(exerciseData, equipmentId, equipment);
    return exerciseData[key] || null;
}

/**
 * Check if a set is a new PR
 * `unit` is the set's unit; records in the other unit are compared in lb.
 * Returns: { isNewPR: boolean, prType: 'maxWeight'|'maxReps'|'maxVolume'|null, previousPR: object|null }
 */
export function checkForNewPR(exerciseName, reps, weight, equipment = null, equipmentId = null, unit = 'lbs') {
    reps = Number(reps) || 0; // text in 2025 workouts, see recordPR
    if (!reps || !weight) return { isNewPR: false, prType: null, previousPR: null };

    if (!equipment) {
        equipment = getExerciseEquipment(exerciseName);
    }

    const currentPRs = getExercisePRs(exerciseName, equipment, equipmentId);
    const weightLbs = inLbs(weight, unit);
    const volumeLbs = inLbs(calculateVolume(reps, weight), unit);

    let isNewPR = false;
    let prType = null;
    let previousPR = null;

    if (!currentPRs) {
        // First time doing this exercise with this equipment
        return { isNewPR: true, prType: 'first', previousPR: null };
    }

    // Check max weight PR
    const { maxWeight, maxReps, maxVolume } = currentPRs;
    if (!maxWeight || heavier(weightLbs, inLbs(maxWeight.weight, maxWeight.unit))) {
        isNewPR = true;
        prType = 'maxWeight';
        previousPR = currentPRs.maxWeight;
    }
    // Check max reps PR (at same or higher weight)
    else if (maxReps && atLeast(weightLbs, inLbs(maxReps.weight, maxReps.unit)) && reps > maxReps.reps) {
        isNewPR = true;
        prType = 'maxReps';
        previousPR = currentPRs.maxReps;
    }
    // Check max volume PR
    else if (!maxVolume || heavier(volumeLbs, inLbs(maxVolume.volume, maxVolume.unit))) {
        isNewPR = true;
        prType = 'maxVolume';
        previousPR = currentPRs.maxVolume;
    }

    return { isNewPR, prType, previousPR };
}

/**
 * Record a new PR
 */
export async function recordPR(
    exerciseName,
    reps,
    weight,
    equipment = null,
    location = null,
    date = null,
    bodyPart = null,
    unit = null,
    equipmentId = null
) {
    // Workouts from 2025 hold reps as text, and '9' > '10' as text, so "most
    // reps" stopped at 9 (Dec 2026).
    reps = Number(reps) || 0;

    if (!equipment) {
        equipment = getExerciseEquipment(exerciseName);
    }

    if (!location) {
        location = prData.currentLocation || 'Unknown Location';  // copy-ok: stored fallback key — matched against saved data
    }

    // Get body part from exercise library if not provided
    if (!bodyPart) {
        bodyPart = getExerciseBodyPart(exerciseName);
    }

    const volume = calculateVolume(reps, weight);

    // Use provided date or default to today
    if (!date) {
        date = getDateString(new Date());
    }

    // Check cutoff date - only record PRs from cutoff date onwards
    if (date < PR_CUTOFF_DATE) {
        return; // Don't record PRs before cutoff
    }

    // Initialize exercise PRs if needed
    if (!prData.exercisePRs[exerciseName]) {
        prData.exercisePRs[exerciseName] = {
            bodyPart: bodyPart,
        };
    } else {
        // Update body part if it changed
        prData.exercisePRs[exerciseName].bodyPart = bodyPart;
    }

    // Key by stable id when available (and no legacy name entry to preserve),
    // else by name — so a rebuild produces an id-keyed store while incremental
    // writes never split an existing name-keyed entry.
    const equipKey = resolvePrEquipKey(prData.exercisePRs[exerciseName], equipmentId, equipment);

    if (!prData.exercisePRs[exerciseName][equipKey]) {
        prData.exercisePRs[exerciseName][equipKey] = {};
    }

    const equipmentPRs = prData.exercisePRs[exerciseName][equipKey];

    // Denormalize the human-readable equipment name onto the entry so the PR
    // list can render a label even when the entry is keyed by a stable id.
    if (equipment && equipment !== 'Unknown Equipment') {  // copy-ok: stored fallback key — matched against saved data
        equipmentPRs.equipmentName = equipment;
    }

    // Update max weight PR. Capture `unit` so dashboard / history can render
    // the value in the unit it was actually typed in, instead of guessing.
    // Compared in lb, so a record in the other unit is beaten fairly.
    unit = unit || 'lbs';
    const { maxWeight, maxVolume } = equipmentPRs;
    if (!maxWeight || heavier(inLbs(weight, unit), inLbs(maxWeight.weight, maxWeight.unit))) {
        equipmentPRs.maxWeight = { weight, reps, date, location, unit };
    }

    // Update max reps PR
    if (!equipmentPRs.maxReps || reps > equipmentPRs.maxReps.reps) {
        equipmentPRs.maxReps = { weight, reps, date, location, unit };
    }

    // Update max volume PR
    if (!maxVolume || heavier(inLbs(volume, unit), inLbs(maxVolume.volume, maxVolume.unit))) {
        equipmentPRs.maxVolume = { weight, reps, volume, date, location, unit };
    }

    // Skip per-set saves during bulk rebuild (save once at the end)
    if (!_rebuildingInProgress) {
        await savePRData();
    }
}

/**
 * Process workout completion and update PRs
 */
export async function processWorkoutForPRs(workoutData) {
    if (!AppState.currentUser || !workoutData.exercises) {
        return;
    }

    // Never record into the empty placeholder (see _prDataLoaded). Offline with
    // the store cached, loadPRData reads it from the device; with nothing to
    // read, skip — a later rebuild from history catches these sets up.
    if (!prDataLoadedFor(AppState.currentUser.uid) && !(await loadPRData())) {
        return [];
    }

    // Get the workout date
    const workoutDate = workoutData.date || getDateString(new Date());

    // Check cutoff date - don't process workouts before cutoff
    if (workoutDate < PR_CUTOFF_DATE) {
        return;
    }

    // Get the workout's saved location (from when the workout was done)
    const workoutLocation = workoutData.location || prData.currentLocation || 'Unknown Location';  // copy-ok: stored fallback key — matched against saved data

    const newPRs = [];

    // Iterate through all exercises in the workout
    for (const exerciseKey in workoutData.exercises) {
        const exerciseData = workoutData.exercises[exerciseKey];
        const exerciseName = workoutData.exerciseNames?.[exerciseKey];

        if (!exerciseName || !exerciseData.sets) continue;

        // Equipment: what was LOGGED first, then the plan's. The plan's alone
        // filed a machine switched mid-workout under the planned machine (Dec 2026).
        const exerciseIndex = exerciseKey.replace('exercise_', '');
        const originalExercise = workoutData.originalWorkout?.exercises?.[exerciseIndex];
        const equipment = exerciseData.equipment || originalExercise?.equipment || 'Unknown Equipment';  // copy-ok: stored fallback key — matched against saved data
        // Stable equipment id (backfilled/dual-written) keys PRs so they survive an
        // equipment rename; falls back to the name key when absent (see getExercisePRs).
        const equipmentId = exerciseData.equipmentId || originalExercise?.equipmentId || null;
        const bodyPart = originalExercise?.bodyPart || getExerciseBodyPart(exerciseName);

        // Check each set for PRs (skip warmup sets)
        for (const set of exerciseData.sets) {
            if (!set.reps || !set.weight) continue;
            if (set.type === 'warmup') continue;

            const prCheck = checkForNewPR(exerciseName, set.reps, set.weight, equipment, equipmentId, set.originalUnit || 'lbs');

            if (prCheck.isNewPR) {
                // Use the workout's location, not the current location
                await recordPR(exerciseName, set.reps, set.weight, equipment, workoutLocation, workoutDate, bodyPart, set.originalUnit || 'lbs', equipmentId);
                newPRs.push({
                    exercise: exerciseName,
                    weight: set.weight,
                    reps: set.reps,
                    type: prCheck.prType,
                    unit: set.originalUnit || 'lbs',
                });
            }
        }
    }

    return newPRs;
}

// ===================================================================
// PR DISPLAY HELPERS
// ===================================================================

/**
 * Get formatted PR display for an exercise
 */
export function getPRDisplayText(exerciseName, equipment = null) {
    if (!equipment) {
        equipment = getExerciseEquipment(exerciseName);
    }

    const prs = getExercisePRs(exerciseName, equipment);
    if (!prs) return null;

    const displays = [];
    // In the PR's own unit — the volume is stored unconverted, so the set beside it stays unconverted too.
    const asLogged = (pr) => formatSet({ ...pr, originalUnit: pr.unit || 'lbs' }, pr.unit || 'lbs', { effort: false });

    if (prs.maxWeight) {
        displays.push(`Max weight: ${asLogged(prs.maxWeight)}`);
    }

    if (prs.maxReps && prs.maxReps !== prs.maxWeight) {
        displays.push(`Max reps: ${asLogged(prs.maxReps)}`);
    }

    if (prs.maxVolume) {
        displays.push(`Max volume: ${prs.maxVolume.volume} ${unitLabel(prs.maxVolume.unit)} (${asLogged(prs.maxVolume)})`);
    }

    return displays.join(' | ');
}

/**
 * Display label for a PR entry. Prefers the denormalized `equipmentName`; if
 * absent and the key is a stable equipment id, resolves the current name from
 * the equipment cache; otherwise falls back to the key itself. This keeps
 * id-keyed entries from ever rendering a raw `equipment_…` id — including
 * older entries stamped before the name-denormalization, and gear whose name
 * changed since.
 */
function prEquipLabel(key, prs) {
    if (prs && prs.equipmentName) return prs.equipmentName;
    if (typeof key === 'string' && key.startsWith('equipment_')) {
        const eq = (AppState._cachedEquipment || []).find(e => e.id === key);
        if (eq) return eq.function || eq.name || '';
        // No cache hit (deleted gear, or cache not warmed yet — the dashboard
        // can render before any equipment screen loads it). A raw
        // `equipment_1776…` string is never an acceptable label: leave it blank.
        return '';
    }
    return key;
}

/**
 * Get all PRs for display (grouped by exercise and equipment)
 */
export function getAllPRs() {
    const prList = [];

    for (const exerciseName in prData.exercisePRs) {
        const exerciseData = prData.exercisePRs[exerciseName];
        const bodyPart = exerciseData.bodyPart || 'Other';

        for (const equipment in exerciseData) {
            // Skip the bodyPart property
            if (equipment === 'bodyPart') continue;

            const prs = exerciseData[equipment];

            prList.push({
                exercise: exerciseName,
                // `equipment` may be a stable id key — show the resolved name.
                equipment: prEquipLabel(equipment, prs),
                bodyPart: bodyPart,
                prs: prs,
            });
        }
    }

    return prList;
}

/**
 * Get PRs grouped by body part for the PR browser
 * Returns: { bodyPart: { exerciseName: { equipment: PRs } } }
 */
export function getPRsByBodyPart() {
    const grouped = {};

    for (const exerciseName in prData.exercisePRs) {
        const exerciseData = prData.exercisePRs[exerciseName];
        const bodyPart = exerciseData.bodyPart || 'Other';

        if (!grouped[bodyPart]) {
            grouped[bodyPart] = {};
        }

        if (!grouped[bodyPart][exerciseName]) {
            grouped[bodyPart][exerciseName] = {};
        }

        for (const equipment in exerciseData) {
            // Skip the bodyPart property
            if (equipment === 'bodyPart') continue;

            const prs = exerciseData[equipment];
            // Key by the display name (entry may be keyed by a stable id).
            grouped[bodyPart][exerciseName][prEquipLabel(equipment, prs)] = prs;
        }
    }

    return grouped;
}

/**
 * Get recent PRs (most recent first, limited count)
 * Only returns maxWeight PRs with 5+ reps for display
 */
export function getRecentPRs(count = 5) {
    const prsWithDates = [];

    for (const exerciseName in prData.exercisePRs) {
        const exerciseData = prData.exercisePRs[exerciseName];
        const bodyPart = exerciseData.bodyPart || 'Other';

        for (const equipment in exerciseData) {
            if (equipment === 'bodyPart') continue;

            const prs = exerciseData[equipment];

            // Only include max weight PRs with 5+ reps
            if (prs.maxWeight && prs.maxWeight.reps >= 5) {
                prsWithDates.push({
                    exercise: exerciseName,
                    // `equipment` may be a stable id key — show the resolved name.
                    equipment: prEquipLabel(equipment, prs),
                    bodyPart: bodyPart,
                    type: 'maxWeight',
                    weight: prs.maxWeight.weight,
                    reps: prs.maxWeight.reps,
                    date: prs.maxWeight.date,
                    location: prs.maxWeight.location,
                    unit: prs.maxWeight.unit || 'lbs',
                });
            }
        }
    }

    // Sort by date descending
    prsWithDates.sort((a, b) => b.date.localeCompare(a.date));

    return prsWithDates.slice(0, count);
}

/**
 * Get total PR count
 */
export function getTotalPRCount() {
    let count = 0;

    for (const exerciseName in prData.exercisePRs) {
        const exerciseData = prData.exercisePRs[exerciseName];

        for (const equipment in exerciseData) {
            if (equipment === 'bodyPart') continue;
            count++;
        }
    }

    return count;
}

/**
 * Clear all PRs (for fresh start)
 */
export async function clearAllPRs() {
    prData.exercisePRs = {};
    await savePRData();
}

/**
 * Rebuild all PRs from workout history
 * This reprocesses all workouts to fix incorrect dates/locations
 */
export async function rebuildPRsFromHistory() {
    if (!AppState.currentUser) {
        console.error('❌ Cannot rebuild PRs - no user logged in');
        return { success: false, error: 'Not logged in' };
    }

    // The saved document also holds the gyms, and a save replaces all of it.
    const { uid } = AppState.currentUser;
    if (!prDataLoadedFor(uid) && !(await loadPRData())) {
        return { success: false, error: 'Records could not be read' };
    }

    let before = null;
    try {
        // Load all workouts from Firebase
        const { collection, getDocs, query, orderBy } = await import('../data/firebase-config.js');
        const workoutsRef = collection(db, 'users', AppState.currentUser.uid, 'workouts');
        const workoutsQuery = query(workoutsRef, orderBy('date', 'asc'));
        const snapshot = await getDocs(workoutsQuery);
        // The phone's own copy can be missing workouts, and records rebuilt
        // from part of the history would be too low.
        if (snapshot.metadata?.fromCache) return { success: false, offline: true, error: 'Offline' };
        if (AppState.currentUser?.uid !== uid) return { success: false, error: 'Signed out' };

        // Only now: clearing first left no records at all when the read failed.
        before = prData.exercisePRs;
        prData.exercisePRs = {};
        _rebuildingInProgress = true;  // one save at the end, not one per set

        let processedCount = 0;
        let prCount = 0;

        for (const docSnap of snapshot.docs) {
            const workoutData = docSnap.data();

            // Skip cancelled or incomplete workouts
            if (!workoutData.completedAt || workoutData.cancelledAt) continue;

            // Skip workouts before cutoff date
            const workoutDate = workoutData.date;
            if (!workoutDate || workoutDate < PR_CUTOFF_DATE) continue;

            // Get the workout's location
            const workoutLocation = workoutData.location || 'Unknown Location';  // copy-ok: stored fallback key — matched against saved data

            // Process each exercise
            if (workoutData.exercises && workoutData.exerciseNames) {
                for (const exerciseKey in workoutData.exercises) {
                    const exerciseData = workoutData.exercises[exerciseKey];
                    const exerciseName = workoutData.exerciseNames[exerciseKey];

                    if (!exerciseName || !exerciseData.sets) continue;

                    // Get equipment from original workout
                    const exerciseIndex = exerciseKey.replace('exercise_', '');
                    const originalExercise = workoutData.originalWorkout?.exercises?.[exerciseIndex];
                    // Logged machine first, then the plan's (same as processWorkoutForPRs).
                    const equipment = exerciseData.equipment || originalExercise?.equipment || 'Unknown Equipment';  // copy-ok: stored fallback key — matched against saved data
                    const equipmentId = exerciseData.equipmentId || originalExercise?.equipmentId || null;
                    const bodyPart = originalExercise?.bodyPart || getExerciseBodyPart(exerciseName);

                    // Process each set (skip warmup sets)
                    for (const set of exerciseData.sets) {
                        if (!set.reps) continue;
                        // Use total weight (handles bodyweight + added weight)
                        const totalWeight = getSetTotalWeight(set);
                        if (!totalWeight && !set.isBodyweight) continue;
                        if (set.type === 'warmup') continue;

                        // Record PR with correct date, location, and unit
                        await recordPR(
                            exerciseName,
                            set.reps,
                            totalWeight,
                            equipment,
                            workoutLocation,
                            workoutDate,
                            bodyPart,
                            set.originalUnit || 'lbs',
                            equipmentId
                        );
                        prCount++;
                    }
                }
            }
            processedCount++;
        }

        _rebuildingInProgress = false;
        delete prData.needsRebuild;
        await savePRData();
        return { success: true, workoutsProcessed: processedCount, setsProcessed: prCount };
    } catch (error) {
        _rebuildingInProgress = false;
        if (before) prData.exercisePRs = before;
        console.error('❌ Error rebuilding PRs:', error);
        return { success: false, error: error.message };
    }
}

let _refresh = null;
let _refreshAgain = false;

/**
 * A past workout was edited, deleted, added or imported: work the records out
 * again. They used to change only when a live workout finished, so a mistyped
 * weight stayed a record after it was corrected (Dec 2026). One at a time, and
 * once more if something changed meanwhile. Offline it's noted on the records
 * and done at the next launch with signal. Never throws.
 */
export function refreshRecords() {
    if (_refresh) {
        _refreshAgain = true;
        return _refresh;
    }
    _refresh = (async () => {
        let result;
        do {
            _refreshAgain = false;
            result = await rebuildPRsFromHistory();
        } while (_refreshAgain);
        if (result.success) {
            if (typeof window !== 'undefined') window.dispatchEvent?.(new CustomEvent('bigsurf:data-changed', { detail: { what: 'records' } }));
        } else if (AppState.currentUser && prDataLoadedFor(AppState.currentUser.uid) && !prData.needsRebuild) {
            prData.needsRebuild = true;
            await savePRData();
        }
    })().catch((e) => console.error('❌ Refreshing records failed:', e)).finally(() => { _refresh = null; });
    return _refresh;
}

/**
 * Get the cutoff date
 */
export function getPRCutoffDate() {
    return PR_CUTOFF_DATE;
}

// ===================================================================
// EXPORTS
// ===================================================================

export const PRTracker = {
    loadPRData,
    savePRData,
    getCurrentLocation,
    setCurrentLocation,
    getLocations,
    suggestLocation,
    getExercisePRs,
    checkForNewPR,
    recordPR,
    processWorkoutForPRs,
    getPRDisplayText,
    getAllPRs,
    getPRsByBodyPart,
    getRecentPRs,
    getTotalPRCount,
    clearAllPRs,
    rebuildPRsFromHistory,
    refreshRecords,
    getPRCutoffDate,
};

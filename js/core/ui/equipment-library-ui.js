// Equipment Library UI Module - core/ui/equipment-library-ui.js
// Gym-centric equipment management page

import { AppState } from '../utils/app-state.js';
import { showNotification, escapeHtml, escapeAttr, displayWeight, formatSet, unitLabel, escapeJsArg } from './ui-helpers.js';
import { formatRelative, getDateString } from '../utils/date-helpers.js';
import { exerciseSorter, groupMachines, machinesAtGym, isFor, musclesHere, musclesOf, searchMachines, SORTS } from '../features/machines-list.js';
import { muscleKey, muscleName } from '../features/muscle-map.js';
import { drawMuscleStrip, pickMuscle, pickPart } from './muscle-pictures.js';
import { moveMachineWorkouts, pickExerciseFor } from './move-exercise-sheet.js';
import { confirmSheet } from './confirm-sheet.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { navigateBack, isGoingBack } from './navigation.js';
import { db, doc, updateDoc, arrayUnion, arrayRemove, deleteField, writeBatch } from '../data/firebase-config.js';
import { FirebaseWorkoutManager, catalogPatternForRef } from '../data/firebase-workout-manager.js';
import { pastWorkoutsChanged } from '../data/data-manager.js';
import { EQUIPMENT_CATALOG } from '../data/equipment-catalog.js';
import { findMachines } from '../data/catalog-search.js';
import {
    loadEquipmentCatalog,
    resolveCatalogRef,
    augmentStaticCatalog,
} from '../data/equipment-catalog-firestore.js';
import { getSessionLocation, geoErrorText } from '../features/location-service.js';
import { isGymBeingDeleted } from '../features/location-ui.js';
import { reverseGeocode } from '../features/geocoding.js';
import { getExercisePRs, inLbs } from '../features/pr-tracker.js';
import { findBestMatch } from '../features/fuzzy-match.js';
import { suggestExercisesForMachine, exercisesForGear } from '../features/machine-exercise-matcher.js';
import { machineTypeLabel } from '../features/machine-display.js';
import { findsLine, likelyExercises, lineToSay, listMatches, loadFields, MACHINE_TYPES, twinOf, weightFor } from '../features/machine-finds.js';
import { composeEquipmentName } from '../utils/equipment-name.js';
import { catalogExercises } from '../data/equipment-catalog-helpers.js';
import { catalogMachineFacts, suggestedBaseWeight, planInlineEquipment } from '../data/equipment-create.js';
import { resolveLocationId } from '../data/location-id-resolver.js';
import { normalizeEquipName } from '../data/equipment-id-resolver.js';
import { unmappedEquipment } from '../features/equipment-discovery.js';
import { BODY_PARTS, labelLine } from '../features/exercise-taxonomy.js';
import { once } from './busy.js';
import { getSessionGym, locateGym } from '../features/gym-session-context.js';
import { machineVideos } from '../workout/form-video.js';
import { loadGuideIndex } from '../features/exercise-guides.js';
import { guideThumbHtml } from './exercise-guide-ui.js';
import { sharedMachinesAt, sendWaiting } from '../data/shared-gyms-data.js';
import { machinesListed } from '../features/gym-list.js';
import { askToShare, canOfferSharing, offerToTellOthers, openSharedMachine } from './shared-gym-ui.js';
import { Config } from '../utils/config.js';

let workoutManager = null;
let allEquipment = [];
let allLocations = [];        // user's saved gym locations (cached on open)

// Resolve gym NAME strings → stable location-doc ids from the cached locations
// (Phase 8b step 4 dual-write). Names with no doc are skipped — the name stays in
// locations[] as the fallback. Deduped.
function deriveLocationIdsFromNames(names) {
    if (!Array.isArray(names) || allLocations.length === 0) return [];
    const ids = [];
    for (const name of names) {
        const r = resolveLocationId(name, allLocations);
        if (r.id) ids.push(r.id);
    }
    return [...new Set(ids)];
}
let currentLocationFilter = null; // All machines: one gym's
let libraryPick = { part: '', muscle: '' }; // All machines: one body part's or muscle's
let currentSearchTerm = '';

// Pocket Inventory redesign — three-tab IA on the Equipment Library landing.
// 'gyms'    : My gyms — gym cards + stat strip + orphan banner (default)
// 'library' : Library — body-part grouped compact rows (the existing personal list)
// 'catalog' : Catalog — global brand tile grid + popular-at-current-gym
let currentTab = 'gyms';

// Gym detail state — when non-null, renderEquipmentLibrary renders the gym
// detail view (search, sorting, muscle pictures + grouped rows) instead of the tabs.
// `currentGymDetail` is { name, id } where id may be null for derived gyms
// (a gym name that only appears on equipment.locations[] with no doc).
let currentGymDetail = null;
let gymPick = { part: '', muscle: '' };
let gymSearchTerm = '';
let gymListings = []; // what others have added at this gym, when it's shared
let listingsAre = ''; // '', 'loading' or 'failed'
const listedAt = new Map(); // shared gym id → its list, for the counts on the cards

// Brand catalog drill-down — { slug, name } when active, null otherwise.
// Renders inside the Catalog tab when set; back returns to the tab.
let currentBrandCatalog = null;

// Catalog tab search term (filters across all brands + machines). Persists
// across renders so toggling tabs doesn't drop the user's query.
let catalogSearchTerm = '';

// The Library tab is body-part grouped. (A legacy "By Brand" sub-view existed
// but was never surfaced in the redesigned UI; its dead render/toggle path was
// removed rather than carried forward.)

// Phase 6: scan-history state. unlinkedEquipment is populated lazily on the
// first library open (background scan); the review view rebuilds from it.
// dismissedUnlinked is per-session — names the user said "ignore" to. The
// banner hides automatically when (unlinked - dismissed) is empty.
let unlinkedEquipment = null;       // Map<name, {exercises, locations, count}> | null
const dismissedUnlinked = new Set(); // names dismissed this session
let scanReviewActive = false;       // when true, library shows the review list instead of the normal grid
// When set, the next openEquipmentLibrary() paint renders THIS equipment's
// detail instead of the list. Lets callers (e.g. quick-edit "Full details")
// route to a detail page without racing the list's async Firestore reads.
let _pendingDetailId = null;

/** Ask the library's next paint to open a specific equipment's detail page
 *  instead of the list. Race-free replacement for the old setTimeout guess. */
export function setPendingEquipmentDetail(id) {
    _pendingDetailId = id || null;
}

// SH-6 — the detail / add-equipment screen was opened from ANOTHER page
// (the exercise editor, quick-edit "Full details"), so its back and its
// save return there via navigateBack instead of landing on the library
// list. Reset whenever the list view is restored.
let _detailFromElsewhere = false;
// Exercise the add flow pre-assigns the new equipment to (exercise editor).
let _addFlowAssignTo = null;

function getManager() {
    if (!workoutManager) workoutManager = new FirebaseWorkoutManager(AppState);
    return workoutManager;
}

// Equipment-type icons. The `color` field here is documentary — actual colors
// come from the .equip-row__icon--{type} modifier classes in equipment-library.css
// which read --equip-{type} tokens. Keep "Machine" for legacy data; v3 migration
// reclassifies most to Plate-Loaded / Selectorized via catalog match.
const EQUIPMENT_TYPE_ICONS = {
    'Plate-Loaded': { icon: 'fa-weight-hanging', color: 'var(--equip-plate-loaded)' },
    Selectorized:   { icon: 'fa-th-list',       color: 'var(--equip-selectorized)' },
    Machine:        { icon: 'fa-cog',           color: 'var(--equip-machine)' },
    Cable:          { icon: 'fa-link',          color: 'var(--equip-cable)' },
    Barbell:        { icon: 'fa-dumbbell',      color: 'var(--equip-barbell)' },
    Dumbbell:       { icon: 'fa-dumbbell',      color: 'var(--equip-dumbbell)' },
    Bench:          { icon: 'fa-couch',         color: 'var(--equip-bench)' },
    Rack:           { icon: 'fa-border-all',    color: 'var(--equip-rack)' },
    Cardio:         { icon: 'fa-heartbeat',     color: 'var(--equip-cardio)' },
    Bodyweight:     { icon: 'fa-child',         color: 'var(--equip-bodyweight)' },
    Other:          { icon: 'fa-wrench',        color: 'var(--equip-other)' },
};

// Body part classification + display config
const BODY_PART_CONFIG = {
    'Chest':     { icon: 'fas fa-compress-arrows-alt', color: 'var(--cat-push)' },
    'Back':      { icon: 'fas fa-arrows-alt-v',        color: 'var(--cat-pull)' },
    'Shoulders': { icon: 'fas fa-arrow-up',             color: 'var(--cat-push)' },
    'Arms':      { icon: 'fas fa-hand-rock',            color: 'var(--cat-pull)' },
    'Legs':      { icon: 'fas fa-shoe-prints',          color: 'var(--cat-legs)' },
    'Glutes':    { icon: 'fas fa-person-running',       color: 'var(--cat-legs)' },
    'Core':      { icon: 'fas fa-bullseye',             color: 'var(--cat-core)' },
    'Cardio':    { icon: 'fas fa-heartbeat',            color: 'var(--danger)' },
    'Multi-Use': { icon: 'fas fa-th',                   color: 'var(--text-secondary)' },
};

// LB-3 — the eight body parts from the one taxonomy, plus the catalog's
// catch-all for machines that train several.
const BODY_PART_ORDER = [...BODY_PARTS, 'Multi-Use'];

// ===================================================================
// EQUIPMENT LIST PAGE
// ===================================================================

export async function openEquipmentLibrary() {
    const section = document.getElementById('equipment-library-section');
    if (!section) return;

    section.classList.remove('hidden');
    _landingEntrance = true;
    scanReviewActive = false; // always land on the normal list, not the review view
    _detailFromElsewhere = false; // a standalone open is the library's own list
    _addFlowAssignTo = null;
    const goingBack = isGoingBack(); // read before the first await

    // First paint is a skeleton, not an empty section. The reads below can
    // take seconds on a slow connection and until they landed the page was
    // blank — worst when routed straight to a detail ("opened equipment to
    // edit and just got a blank page", 9/29). Only when nothing is showing.
    const contentEl = document.getElementById('equipment-library-content');
    if (contentEl && !contentEl.innerHTML.trim()) {
        contentEl.innerHTML = `
            <div class="skeleton skeleton-card"></div>
            <div class="skeleton skeleton-card"></div>
            <div class="skeleton skeleton-card"></div>
        `;
    }

    // Parallel-load equipment + locations + catalog so the My gyms tab has
    // everything it needs on first paint. Catalog has its own internal cache,
    // so the second call (if any) is a no-op.
    const [equipment, locations] = await Promise.all([
        getManager().getUserEquipment(),
        getManager().getUserLocations(),
    ]);
    allEquipment = equipment;
    allLocations = locations;
    // Cache for cross-module access (plate calculator, weight calculations)
    AppState._cachedEquipment = allEquipment;
    // Back from Gym details: the gym may have a new name, or be gone.
    if (currentGymDetail?.id) {
        const gym = allLocations.find((l) => l.id === currentGymDetail.id);
        currentGymDetail = gym && !isGymBeingDeleted(gym.name) ? { ...currentGymDetail, name: gym.name } : null;
    }

    // Routed here to open a specific equipment's detail (e.g. quick-edit "Full
    // details")? Render it via this same async path so the list can never paint
    // over it — the equipment cache is already warm above, so no extra read.
    if (_pendingDetailId) {
        const id = _pendingDetailId;
        _pendingDetailId = null;
        await openEquipmentDetail(id, { fromElsewhere: true });
        return;
    }

    // Catalog: prefer AppState (populated by app-init) but kick off a load if
    // it isn't there yet. Render immediately with augmented-static fallback.
    if (!AppState.equipmentCatalog) {
        loadEquipmentCatalog()
            .then((cat) => {
                AppState.equipmentCatalog = cat;
                renderEquipmentLibrary();
            })
            .catch((err) => console.error('Catalog load failed:', err));
    }

    renderEquipmentLibrary();
    if (currentGymDetail) loadGymListings();
    countListed();
    if (!goingBack) findMyGym();

    // Background scan for workout-history equipment names that don't appear in
    // the library. Non-blocking — banner appears on the next render once the
    // scan completes.
    scanForUnlinkedEquipment().then(() => {
        if (!scanReviewActive) renderEquipmentLibrary();
    }).catch((err) => {
        console.error('❌ Equipment scan failed:', err);
    });
}

/**
 * Synchronous getter for the equipment catalog. Returns the Firestore-loaded
 * catalog if available; otherwise an in-memory augmentation of the static
 * fallback so My gyms / Catalog rendering never has to wait.
 */
function getCatalogSync() {
    return AppState.equipmentCatalog || augmentStaticCatalog(EQUIPMENT_CATALOG);
}

/**
 * Phase 6 — scan workout history for equipment name strings that don't match
 * any record in the user's equipment library. Stores results in module-scoped
 * `unlinkedEquipment` for the banner + review view to render.
 *
 * Names are compared after normalization (lowercase, collapsed whitespace) so
 * trivial casing differences don't trigger false positives.
 */
async function scanForUnlinkedEquipment() {
    const norm = (s) => (s || '').toLowerCase().trim().replace(/\s+/g, ' ');

    // Build the "known" set from EVERY identity string an equipment record
    // exposes: display name, function alone (catalog-promoted equipment's
    // canonical link value is often just the function), and every alias
    // the user has attached via prior link operations. Without alias +
    // function awareness, successfully-linked orphans re-appeared on the
    // next scan because linkOrphanToSuggestion rewrites workout equipment
    // to `equipment.function || equipment.name` — which didn't match the
    // scan's name-only lookup for records where those differ (e.g., Pec
    // Deck with name "Hammer Strength Select — Pec Deck" and function
    // "Pec Deck"). The user was stuck in a link-then-reappear loop.
    const knownNorm = new Set();
    for (const e of allEquipment || []) {
        if (e.name) knownNorm.add(norm(e.name));
        if (e.function) knownNorm.add(norm(e.function));
        for (const alias of e.aliases || []) {
            if (alias) knownNorm.add(norm(alias));
        }
    }
    const workouts = await getManager().getUserWorkouts();
    const found = new Map();

    for (const w of workouts) {
        const exercises = w.exercises || {};
        for (const key of Object.keys(exercises)) {
            const ex = exercises[key];
            const equipName = ex?.equipment;
            if (!equipName) continue;
            if (knownNorm.has(norm(equipName))) continue;

            if (!found.has(equipName)) {
                found.set(equipName, {
                    // Map of exerciseName → usage count so we can show the
                    // user where each orphan was actually used (most-used
                    // first). Multiple exercise names can share an orphan
                    // when the user renamed across sessions.
                    exerciseCounts: new Map(),
                    locations: new Set(),
                    lastDate: null,
                    lastWorkoutId: null,   // for the "View last session" link
                    lastSets: null,        // sample sets from the most recent session
                    count: 0,
                });
            }
            const entry = found.get(equipName);
            const exName = ex.name || ex.machine;
            if (exName) {
                entry.exerciseCounts.set(exName, (entry.exerciseCounts.get(exName) || 0) + 1);
            }
            if (w.location) entry.locations.add(w.location);
            if (w.date && (!entry.lastDate || w.date > entry.lastDate)) {
                entry.lastDate = w.date;
                entry.lastWorkoutId = w.id;
                // Snapshot up to 3 sets from this exercise on the most
                // recent session — concrete numbers help the user recall
                // what machine they were actually using.
                const sets = (ex.sets || [])
                    .filter(s => s && (s.reps || s.weight))
                    .slice(0, 3)
                    .map(s => formatSet(s, AppState.globalUnit || 'lbs', { effort: false }));
                entry.lastSets = sets.length > 0 ? sets.join(' · ') : null;
            }
            entry.count++;
        }
    }

    unlinkedEquipment = found;
}

function getUnlinkedActive() {
    if (!unlinkedEquipment) return [];
    return [...unlinkedEquipment.entries()]
        .filter(([name]) => !dismissedUnlinked.has(name))
        .map(([name, meta]) => ({ name, ...meta }));
}

/** Switch the library content area to the scan review list. */
export function reviewDiscoveredEquipment() {
    scanReviewActive = true;
    renderEquipmentLibrary();
}

/** Render the review list — one row per unlinked name with Add / Link / Skip. */
function renderScanReview() {
    const container = document.getElementById('equipment-library-content');
    if (!container) return;

    const items = getUnlinkedActive();
    // Compute fuzzy-match suggestions once per render. Threshold 0.6 to surface
    // a suggestion; 0.85 is the auto-link confidence floor (matches handoff).
    const itemsWithSuggestions = items.map((item) => ({
        ...item,
        suggestion: findBestSuggestion(item.name, allEquipment, 0.6),
    }));
    const autoLinkable = itemsWithSuggestions.filter((it) => it.suggestion && it.suggestion.score >= 0.85);

    // Rewrite the page header for the review view (back + title + Auto-link).
    const section = document.getElementById('equipment-library-section');
    const staticHeader = section?.querySelector('.page-header');
    if (staticHeader) {
        const subtitle = `${items.length} orphan name${items.length !== 1 ? 's' : ''} · ${items.reduce((s, i) => s + i.count, 0)} sessions affected`;
        staticHeader.innerHTML = `
            <div class="page-header__left">
                <button class="page-header__back" onclick="exitScanReview()" aria-label="Back">
                    <i class="fas fa-chevron-left"></i>
                </button>
                <div class="page-header__title-block">
                    <div class="page-header__title">Reconcile history</div>
                    <div class="page-header__subtitle">${escapeHtml(subtitle)}</div>
                </div>
            </div>
            ${autoLinkable.length > 0 ? `
                <button class="page-header__save" onclick="autoLinkAllOrphans()">
                    Auto-link ${autoLinkable.length}
                </button>
            ` : ''}
        `;
        staticHeader.dataset.mutated = '1';
    }

    if (items.length === 0) {
        container.innerHTML = `
            <div class="empty-state-compact">
                <i class="fas fa-check-circle"></i>
                <p>All caught up</p>
                <p class="empty-state-hint">Every machine in your workout history is in the library.</p>
            </div>
        `;
        return;
    }

    const rowsHTML = itemsWithSuggestions.map((item) => {
        // exerciseCounts is a Map<name, count> from scanForUnlinkedEquipment;
        // sort most-used first so the user sees the dominant exercise.
        const exerciseEntries = item.exerciseCounts
            ? [...item.exerciseCounts.entries()].sort((a, b) => b[1] - a[1])
            : [];
        const locationStr = [...item.locations].join(', ');
        const metaParts = [
            `${item.count} session${item.count !== 1 ? 's' : ''}`,
            item.lastDate ? `last used ${formatRelative(item.lastDate, { dense: true })}` : null,
            locationStr,
        ].filter(Boolean).join(' · ');

        // Most-used exercise gets the "primary" treatment with its session
        // count — secondary exercises follow as small chips. This is what
        // the user actually needs to identify the orphan: "oh right, that's
        // the cable I used for 4 face pull sessions".
        const exercisesHTML = exerciseEntries.length > 0
            ? `<div class="scan-review-row__exercises">
                    <i class="fas fa-dumbbell"></i>
                    <span class="scan-review-row__exercise-primary">${escapeHtml(exerciseEntries[0][0])}</span>
                    <span class="scan-review-row__exercise-count">×${exerciseEntries[0][1]}</span>
                    ${exerciseEntries.slice(1).map(([n, c]) => `
                        <span class="scan-review-row__exercise-chip">${escapeHtml(n)} ×${c}</span>
                    `).join('')}
                </div>`
            : `<div class="scan-review-row__exercises scan-review-row__exercises--empty">
                    <i class="fas fa-question-circle"></i>
                    <span>No exercise name recorded for this machine in any workout</span>
                </div>`;

        // Sample sets from the most recent session help concretize the
        // identity — concrete numbers like "10 × 135 lb" make it easy to
        // remember which machine.
        const lastSetsHTML = item.lastSets
            ? `<div class="scan-review-row__sets">
                    <i class="fas fa-history"></i>
                    <span>${escapeHtml(item.lastSets)}</span>
                </div>`
            : '';

        // Primary action: Link-to-suggestion when present; otherwise plain Link
        // which opens the manual picker. Add and Skip are always available.
        const hasSuggestion = !!item.suggestion;
        const primaryAction = hasSuggestion
            ? `<button class="btn btn-primary btn-small" onclick="linkOrphanToSuggestion('${escapeJsArg(item.name)}', '${escapeJsArg(item.suggestion.id)}')">
                   <i class="fas fa-link"></i> Link
               </button>`
            : `<button class="btn btn-primary btn-small" onclick="openManualLinkPicker('${escapeJsArg(item.name)}')">
                   <i class="fas fa-link"></i> Link…
               </button>`;

        // Secondary "Other…" only meaningful when a suggestion exists (lets
        // user override the auto-match with a manually-picked target).
        const otherAction = hasSuggestion ? `
            <button class="btn btn-text btn-small" onclick="openManualLinkPicker('${escapeJsArg(item.name)}')">Other…</button>
        ` : '';

        const suggestionPreview = hasSuggestion ? `
            <div class="scan-review-row__suggest">
                <i class="fas fa-wand-magic-sparkles"></i>
                <span class="scan-review-row__suggest-name">→ ${escapeHtml(item.suggestion.name)}</span>
                <span class="scan-review-row__suggest-score">${Math.round(item.suggestion.score * 100)}%</span>
            </div>
        ` : '';

        return `
            <div class="row-card row-card--static scan-review-row">
                <div class="scan-review-row__info">
                    <div class="scan-review-row__name">"${escapeHtml(item.name)}"</div>
                    ${exercisesHTML}
                    ${lastSetsHTML}
                    <div class="scan-review-row__meta">${escapeHtml(metaParts)}</div>
                    ${suggestionPreview}
                </div>
                <div class="scan-review-row__actions">
                    ${primaryAction}
                    ${otherAction}
                    <button class="btn btn-text btn-small" onclick="addUnlinkedEquipment('${escapeJsArg(item.name)}')">Add new</button>
                    <button class="btn btn-text btn-small" onclick="dismissUnlinkedEquipment('${escapeJsArg(item.name)}')">Skip</button>
                    <button class="btn btn-text btn-small scan-review-row__delete" onclick="deleteOrphanFromHistory('${escapeJsArg(item.name)}')" aria-label="Delete from history"><i class="fas fa-trash"></i></button>
                </div>
            </div>
        `;
    }).join('');

    container.innerHTML = `
        <div class="scan-review">
            <div class="scan-review__hint">
                These machine names appear in your workout history but aren't in your library.
                <strong>Link</strong> joins a name from your history to a machine you have and updates past sessions. <strong>Add</strong> creates a new entry. <strong>Skip</strong> ignores it for this session.
            </div>
            <div class="scan-review__list">${rowsHTML}</div>
        </div>
    `;
}

/**
 * Find the best library-match suggestion for an orphan name. Wraps the generic
 * `findBestMatch` from fuzzy-match.js with the equipment-record shape.
 */
function findBestSuggestion(orphanName, equipment, threshold) {
    if (!Array.isArray(equipment)) return null;
    const candidates = equipment.map((eq) => ({ ...eq, name: eq.function || eq.name }));
    const best = findBestMatch(orphanName, candidates, threshold);
    if (!best) return null;
    return { id: best.candidate.id, name: best.candidate.name, score: best.score };
}

/**
 * Link an orphan name to an existing equipment record. Adds the orphan as an
 * alias on the equipment doc AND rewrites workout history (exercise.equipment
 * string) so historical sessions correctly reference the canonical name.
 *
 * Batched: Firestore batch can hold 500 writes — chunks accordingly.
 */
export async function linkOrphanToSuggestion(orphanName, equipmentId) {
    try {
        const equipment = allEquipment.find((e) => e.id === equipmentId);
        if (!equipment) throw new Error(`Equipment ${equipmentId} not found`);

        const userId = AppState.currentUser.uid;
        const canonicalName = equipment.function || equipment.name;

        // 1. Add the orphan as an alias on the equipment doc
        const aliases = Array.isArray(equipment.aliases) ? [...equipment.aliases] : [];
        if (!aliases.includes(orphanName)) aliases.push(orphanName);
        await updateDoc(doc(db, 'users', userId, 'equipment', equipmentId), { aliases });

        // 2. Rewrite workout history — for every workout that references the
        // orphan name in exercise.equipment, swap to canonicalName. Batched.
        const workouts = await getManager().getUserWorkouts();
        const affected = workouts.filter((w) => {
            const exs = w.exercises || {};
            return Object.keys(exs).some((k) => exs[k]?.equipment === orphanName);
        });

        // Firestore batch limit is 500; chunk safely. Track how many commits
        // actually landed — a mid-sequence failure used to leave history
        // half-migrated behind a success-looking toast. The operation is
        // re-runnable: rewritten workouts drop out of the `affected` filter,
        // so running the link again finishes only the remainder.
        const CHUNK = 400;
        let rewritten = 0;
        let batchError = null;
        try {
            for (let i = 0; i < affected.length; i += CHUNK) {
                const chunk = affected.slice(i, i + CHUNK);
                const batch = writeBatch(db);
                for (const w of chunk) {
                    const exs = { ...(w.exercises || {}) };
                    let touched = false;
                    for (const k of Object.keys(exs)) {
                        if (exs[k]?.equipment === orphanName) {
                            exs[k] = { ...exs[k], equipment: canonicalName };
                            touched = true;
                        }
                    }
                    if (touched) {
                        batch.set(doc(db, 'users', userId, 'workouts', w.id), { ...w, exercises: exs, lastUpdated: new Date().toISOString() });
                    }
                }
                await batch.commit();
                rewritten += chunk.length;
            }
        } catch (err) {
            batchError = err;
            console.error('❌ Orphan-link batch failed mid-sequence:', err);
        }
        // Rewrote workout docs — downstream loadAllWorkouts consumers (dashboard,
        // history) must not serve the pre-rewrite cache for the next 5 minutes.
        if (rewritten > 0) await pastWorkoutsChanged(AppState);

        // 3. Refresh state
        allEquipment = await getManager().getUserEquipment();
        AppState._cachedEquipment = allEquipment;
        if (batchError) {
            showNotification(
                `Linked "${orphanName}" — updated ${rewritten} of ${affected.length} sessions. Link again to finish the rest`,
                'warning'
            );
        } else {
            if (unlinkedEquipment) unlinkedEquipment.delete(orphanName);
            showNotification(`Linked "${orphanName}" to ${canonicalName} · ${affected.length} session${affected.length !== 1 ? 's' : ''} updated`, 'success');
        }
        renderEquipmentLibrary();
    } catch (err) {
        console.error('❌ Link failed:', err);
        showNotification(`Couldn't link — try again`, 'error');
    }
}

// ===================================================================
// MANUAL LINK PICKER — pick a library equipment to link an orphan to
// ===================================================================
let manualLinkState = null; // { orphanName, search }

/**
 * Open the manual link picker for an orphan. Lists all of the user's library
 * equipment (search-filterable). Tapping one commits the link.
 */
export function openManualLinkPicker(orphanName) {
    if (!orphanName) return;
    manualLinkState = { orphanName, search: '' };
    renderManualLinkSheet();
}

// SH-3b — chrome from the sheet primitive (js/core/ui/sheet.js); the search
// is pinned above the list, so typing re-renders only the rows.
function renderManualLinkSheet() {
    if (!manualLinkState) return;
    openSheet({
        id: 'mlp-sheet',
        title: 'Link to existing',
        subtitle: `Map "${manualLinkState.orphanName}" to a machine in your library`,
        size: 'tall',
        bodyId: 'mlp-sheet-body',
        bodyHTML: renderManualLinkBody(),
        search: {
            placeholder: 'Search your library…',
            value: manualLinkState.search,
            onInput: (value) => setManualLinkSearch(value),
        },
        actions: [{ label: 'Close', onClick: 'closeManualLinkPicker()' }],
        // Every dismiss (Close, backdrop, Escape, swipe) ends the session.
        onClose: () => { manualLinkState = null; },
    });
}

function renderManualLinkBody() {
    if (!manualLinkState) return '';
    const term = manualLinkState.search.trim().toLowerCase();

    let filtered = allEquipment;
    if (term) {
        filtered = filtered.filter((eq) =>
            (eq.name || '').toLowerCase().includes(term) ||
            (eq.function || '').toLowerCase().includes(term) ||
            (eq.brand || '').toLowerCase().includes(term) ||
            (eq.line || '').toLowerCase().includes(term)
        );
    }

    // Sort by best-similarity to orphan name (most likely match first)
    const orphan = manualLinkState.orphanName;
    filtered = [...filtered].sort((a, b) => {
        const sa = findBestMatch(orphan, [{ name: a.function || a.name }], 0)?.score || 0;
        const sb = findBestMatch(orphan, [{ name: b.function || b.name }], 0)?.score || 0;
        return sb - sa;
    });

    const countHTML = `<div class="qa-sheet__result-count">${filtered.length} result${filtered.length !== 1 ? 's' : ''}</div>`;

    if (filtered.length === 0) {
        return countHTML + `<div class="qa-sheet__empty">No matches in your library.</div>`;
    }

    const rowsHTML = filtered.map((eq) => {
        const type = eq.equipmentType || 'Other';
        const typeInfo = EQUIPMENT_TYPE_ICONS[type] || EQUIPMENT_TYPE_ICONS.Other;
        const typeColorClass = `equip-row__icon--${slugType(type)}`;
        const displayName = eq.function || eq.name;
        const subtitleParts = [eq.brand, eq.line].filter(Boolean).join(' · ');
        const score = findBestMatch(orphan, [{ name: displayName }], 0)?.score || 0;
        const scoreBadge = score >= 0.5 ? `<span class="mlp-row__score">${Math.round(score * 100)}%</span>` : '';
        return `
            <div class="qa-row" onclick="selectManualLinkTarget('${escapeJsArg(eq.id)}')"
                 role="button">
                <span></span>
                <span class="qa-row__icon ${typeColorClass}"><i class="fas ${typeInfo.icon}"></i></span>
                <div class="qa-row__info">
                    <div class="qa-row__name">${escapeHtml(displayName)}</div>
                    <div class="qa-row__meta">${escapeHtml(subtitleParts || type)}</div>
                </div>
                ${scoreBadge}
            </div>
        `;
    }).join('');

    return countHTML + rowsHTML;
}

export function setManualLinkSearch(term) {
    if (!manualLinkState) return;
    manualLinkState.search = term;
    const body = document.getElementById('mlp-sheet-body');
    if (body) body.innerHTML = renderManualLinkBody();
}

/**
 * Commit a manually-picked link. Same backend operation as the suggested
 * link path — adds the alias + rewrites workout history.
 */
export async function selectManualLinkTarget(equipmentId) {
    if (!manualLinkState) return;
    const orphan = manualLinkState.orphanName;
    closeManualLinkPicker();
    // Reuse the same link routine
    await linkOrphanToSuggestion(orphan, equipmentId);
}

export function closeManualLinkPicker() {
    closeSheet('mlp-sheet'); // onClose clears manualLinkState
    manualLinkState = null;
}

/**
 * Auto-link every orphan whose suggestion score is ≥ 0.85. Sequential so we
 * surface partial progress + can abort cleanly on error.
 */
export async function autoLinkAllOrphans() {
    const items = getUnlinkedActive().map((it) => ({
        ...it,
        suggestion: findBestSuggestion(it.name, allEquipment, 0.6),
    }));
    const targets = items.filter((it) => it.suggestion && it.suggestion.score >= 0.85);

    if (targets.length === 0) {
        showNotification('No high-confidence matches to auto-link', 'info');
        return;
    }

    const confirmed = await confirmSheet({
        title: `Link ${targets.length} name${targets.length !== 1 ? 's' : ''} to your machines?`,
        message: 'Only matches with at least 85% confidence get linked.',
        confirmLabel: 'Auto-link', cancelLabel: 'Not now',
    });
    if (!confirmed) return;

    for (const t of targets) {
        await linkOrphanToSuggestion(t.name, t.suggestion.id);
    }
}

/** Exit the review view and return to the normal library list. */
export function exitScanReview() {
    scanReviewActive = false;
    // Restore the standard page header
    // B13 — one restore, the index.html header (camera + "Add equipment").
    restoreLibraryHeader();
    renderEquipmentLibrary();
}

/** Create an equipment doc for a discovered name, then refresh + remove from list. */
/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function addUnlinkedEquipment(...args) {
    return once('equipment-add-unlinked', () => addUnlinkedEquipmentNow(...args));
}

async function addUnlinkedEquipmentNow(name) {
    try {
        const result = await getManager().getOrCreateEquipment(name);
        if (result) {
            // Re-read library so the new doc shows up everywhere
            allEquipment = await getManager().getUserEquipment();
            AppState._cachedEquipment = allEquipment;
            // Drop from the unlinked map (now linked) — also rescan in case more changed
            if (unlinkedEquipment) unlinkedEquipment.delete(name);
            showNotification(`${name} added to library`, 'success', 1500);
            renderEquipmentLibrary();
        }
    } catch (err) {
        console.error('❌ Failed to add unlinked equipment:', err);
        showNotification("Couldn't add that machine", 'error');
    }
}

/** Hide the row for this session. Doesn't persist (next session re-prompts). */
export function dismissUnlinkedEquipment(name) {
    dismissedUnlinked.add(name);
    if (getUnlinkedActive().length === 0) {
        // Auto-exit review when nothing remains
        exitScanReview();
    } else {
        renderEquipmentLibrary();
    }
}

/**
 * Permanently strip an orphan equipment name from workout history. Useful when
 * the user has typo / duplicate / test-data names they never want to map.
 * Walks every workout that referenced the orphan and clears the `equipment`
 * field on those exercises; the workout itself stays so set/rep data isn't lost.
 */
export async function deleteOrphanFromHistory(orphanName) {
    if (!orphanName) return;
    const sessionCount = unlinkedEquipment?.get(orphanName)?.count || 0;
    const confirmed = await confirmSheet({
        title: `Delete "${orphanName}" from ${sessionCount} workout session${sessionCount !== 1 ? 's' : ''}?`,
        message: 'This only clears which machine it was. Your sets and reps stay.',
        confirmLabel: 'Delete label',
        cancelLabel: 'Keep label',
        destructive: true,
    });
    if (!confirmed) {
        return;
    }
    try {
        const userId = AppState.currentUser.uid;
        const workouts = await getManager().getUserWorkouts();
        const affected = workouts.filter((w) => {
            const exs = w.exercises || {};
            return Object.keys(exs).some((k) => exs[k]?.equipment === orphanName);
        });

        const CHUNK = 400;
        for (let i = 0; i < affected.length; i += CHUNK) {
            const batch = writeBatch(db);
            for (const w of affected.slice(i, i + CHUNK)) {
                const exs = { ...(w.exercises || {}) };
                let touched = false;
                for (const k of Object.keys(exs)) {
                    if (exs[k]?.equipment === orphanName) {
                        const { equipment, ...rest } = exs[k];
                        exs[k] = rest;
                        touched = true;
                    }
                }
                if (touched) {
                    batch.set(
                        doc(db, 'users', userId, 'workouts', w.id),
                        { ...w, exercises: exs, lastUpdated: new Date().toISOString() }
                    );
                }
            }
            await batch.commit();
        }
        if (affected.length > 0) await pastWorkoutsChanged(AppState);

        if (unlinkedEquipment) unlinkedEquipment.delete(orphanName);
        showNotification(`Removed "${orphanName}" from ${affected.length} workout${affected.length !== 1 ? 's' : ''}`, 'success', 2000);
        if (getUnlinkedActive().length === 0) {
            exitScanReview();
        } else {
            renderEquipmentLibrary();
        }
    } catch (err) {
        console.error('❌ Failed to delete orphan from history:', err);
        showNotification("Couldn't delete that name — try again", 'error');
    }
}

function renderEquipmentLibrary() {
    const container = document.getElementById('equipment-library-content');
    if (!container) return;

    // Phase 6: when the user is in the review view, render that instead of the list.
    if (scanReviewActive) {
        renderScanReview();
        return;
    }

    // Gym detail view (Phase 1 step 6) — drilled-down view of one gym.
    if (currentGymDetail) {
        renderGymDetail(container);
        return;
    }

    // Brand catalog drill-down — invoked from the Catalog tab.
    if (currentBrandCatalog) {
        renderBrandCatalog(container);
        return;
    }

    // Ensure the static page-header is restored if we just exited a sub-view.
    restoreLibraryHeader();

    // Pocket Inventory IA (Landing v2): the one search + the scan button,
    // then the compact tabs, then the tab. Where you are now leads the Gyms
    // tab as its hero card (UD-5 gym-first).
    const tabsHTML = renderLandingSearch() + renderCompactTabs();
    let tabBody;
    if (currentTab === 'gyms') {
        tabBody = renderMyGymsTab();
    } else if (currentTab === 'catalog') {
        tabBody = renderCatalogTab();
    } else {
        tabBody = renderLibraryTab();
    }

    container.innerHTML = tabsHTML + tabBody;
    if (currentTab === 'library') renderEquipmentLibraryList();

    // Post-render: walk mix segments to set their flexGrow from the data
    // attribute, avoiding inline `style=` (design audit constraint).
    applyGymMixBarFlex(container);

    // Landing v2 §5 — the Gyms tab rises in once per open, not on every
    // re-render (the catalog load and the history scan both repaint it).
    if (_landingEntrance && currentTab === 'gyms') {
        _landingEntrance = false;
        playRise(container, '.eq-rise');
    }
}

let _landingEntrance = false;
const motionOK = () => !!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches;

function playRise(container, selector) {
    if (!motionOK()) return;
    container.querySelectorAll(selector).forEach((el, i) => el.style.setProperty('--rise-i', String(i)));
    container.classList.add('is-entering');
    setTimeout(() => container.classList.remove('is-entering'), 1200);
}

// Gym card → Gym Detail (Landing v2 §5): the detail page grows out of the
// tapped card's rect. The card is noted on the way down (capture phase runs
// before the card's own onclick), so openGymDetail knows where it came from.
let _gymOrigin = null;      // DOMRect of the tapped gym card | null
let _listScrollTop = 0;     // the machine list's scroll, restored on Back from a machine
let _landingScrollTop = 0;  // the landing's scroll, restored on Back
if (typeof document !== 'undefined') {
    document.addEventListener('click', (e) => {
        const card = e.target?.closest?.('#equipment-library-content [data-gym-card]');
        _gymOrigin = card ? card.getBoundingClientRect() : null;
    }, true);
}

function animateGymDetailIn() {
    const section = document.getElementById('equipment-library-section');
    const origin = _gymOrigin;
    _gymOrigin = null;
    if (!section || !motionOK() || typeof section.animate !== 'function') return;
    const easing = 'cubic-bezier(.2,.8,.2,1)';
    if (origin) {
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const inset = `inset(${Math.max(0, origin.top)}px ${Math.max(0, vw - origin.right)}px ${Math.max(0, vh - origin.bottom)}px ${Math.max(0, origin.left)}px round 16px)`;
        section.animate(
            [{ clipPath: inset, opacity: 0.5 }, { clipPath: 'inset(0 round 0px)', opacity: 1 }],
            { duration: 440, easing },
        );
    } else {
        const content = document.getElementById('equipment-library-content');
        content?.animate(
            [{ opacity: 0, transform: 'translateX(28px)' }, { opacity: 1, transform: 'none' }],
            { duration: 280, easing },
        );
    }
}

/**
 * Restore the static page-header to its index.html state. Used when exiting
 * the gym detail view back to the tabs.
 */
function restoreLibraryHeader() {
    const section = document.getElementById('equipment-library-section');
    const header = section?.querySelector('.page-header');
    if (!header || header.dataset.mutated !== '1') return;
    header.innerHTML = `
        <div class="page-header__left">
            <button class="page-header__back" onclick="navigateBack()" aria-label="Back">
                <i class="fas fa-chevron-left"></i>
            </button>
            <h1 class="page-header__title">Library</h1>
        </div>
    `;
    delete header.dataset.mutated;
}

/**
 * Render the gym detail screen: page header (back + gym name + "+ Add"),
 * search, the three ways to sort, the muscle pictures, and the machines here.
 */
function renderGymDetail(container) {
    const { name, id } = currentGymDetail;
    const items = gymItems();

    // Page header mutation: back button returns to My gyms tab; Add button
    // will open the Quick-add sheet (Phase 2 step 7). Until then it's a stub.
    const section = document.getElementById('equipment-library-section');
    const header = section?.querySelector('.page-header');
    if (header) {
        const machineCount = items.length;
        const listed = gymListings.length > 0 && !items.some((it) => !it.listing); // none are yours yet
        const brandSet = new Set();
        items.forEach((it) => { if (it.brand && it.brand !== 'Unknown') brandSet.add(it.brand); });
        const lastVisit = currentGymDetail.lastVisit
            ? `· ${formatRelative(currentGymDetail.lastVisit, { dense: true })}`
            : '';
        const subtitle = `${machineCount} machine${machineCount !== 1 ? 's' : ''}${listed ? ' listed' : ''} · ${brandSet.size} brand${brandSet.size !== 1 ? 's' : ''} ${lastVisit}`.trim();
        header.innerHTML = `
            <div class="page-header__left">
                <button class="page-header__back" onclick="closeGymDetail()" aria-label="Back to My gyms">
                    <i class="fas fa-chevron-left"></i>
                </button>
                <div class="page-header__title-block">
                    <div class="page-header__title">${escapeHtml(name)}</div>
                    <div class="page-header__subtitle">${escapeHtml(subtitle)}</div>
                </div>
            </div>
            <button class="page-header__save" onclick="openQuickAddSheet('${escapeJsArg(name)}')" aria-label="Add a machine">
                <i class="fas fa-plus"></i> Add from catalog
            </button>
        `;
        header.dataset.mutated = '1';
    }

    const detailsHTML = id ? `
        <div class="group eq-gym-details">
        <button type="button" class="row-card" onclick="openGymDetails('${escapeJsArg(id)}')">
            <div class="row-card__content">
                <div class="row-card__title">Gym details</div>
                <div class="row-card__subtitle">Name, map, size and who sees it</div>
            </div>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>
        ${canOfferSharing(savedGym()) ? `
        <button type="button" class="row-card" onclick="shareThisGym()">
            <div class="row-card__content">
                <div class="row-card__title">Share this gym's machines</div>
                <div class="row-card__subtitle">See what others found here, and add yours</div>
            </div>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>` : ''}
        </div>` : '';

    // The blank slate is the make-or-break moment for a new gym — give it real
    // starting points (catalog quick-add, clone another gym), not a bare hint.
    if (items.length === 0 && listingsAre) {
        container.innerHTML = detailsHTML + `
            <div class="empty-state-compact">
                <p>${listingsAre === 'loading' ? 'Getting its machines…' : "Couldn't load this gym's machines"}</p>
                ${listingsAre === 'failed' ? '<div class="empty-state-actions"><button type="button" class="btn btn-secondary btn-small" onclick="retryGymListings()">Try again</button></div>' : ''}
            </div>`;
        return;
    }
    if (items.length === 0) {
        // Not at a shared gym: its list is what's really there.
        const sourceGyms = savedGym()?.sharedGymId ? [] : gymsWithEquipment(name);
        container.innerHTML = detailsHTML + `
            <div class="empty-state-compact">
                <i class="fas fa-wrench"></i>
                <p>No machines yet</p>
                <p class="empty-state-hint">Add machines as you use them, or start from another gym.</p>
                <div class="empty-state-actions">
                    <button class="btn btn-primary btn-small" onclick="openQuickAddSheet('${escapeJsArg(name)}')">
                        <i class="fas fa-plus"></i> Add from catalog
                    </button>
                    ${sourceGyms.length > 0 ? `
                        <button class="btn btn-secondary btn-small" onclick="openCopyFromGymSheet('${escapeJsArg(name)}')">
                            <i class="fas fa-copy"></i> Copy from another gym
                        </button>
                    ` : ''}
                </div>
                ${hiddenButton()}
            </div>
        `;
        return;
    }

    container.innerHTML = detailsHTML + `
        <div class="field-search machine-search">
            <i class="fas fa-search" aria-hidden="true"></i>
            <input type="search" aria-label="Search this gym's machines" placeholder="Find a machine, maker or exercise…"
                   value="${escapeAttr(gymSearchTerm)}" oninput="searchGymMachines(this.value)">
        </div>
        ${machineToolsHTML()}
        <div class="machine-list" id="gym-machine-list"></div>`;
    renderGymMachines();
}

const savedGym = () => allLocations.find((l) => l.id === currentGymDetail?.id) || null;

/** What a listed machine is used for: what the list says, or what its catalog entry does. */
const exercisesOfListing = (l) => l.exercises
    || suggestMachineExercises(l.name, resolveCatalogRef(l.catalogRef, getCatalogSync())?.machine || null);

/** Your machines here, then the ones others have added. */
function gymItems() {
    const mine = machinesAtGym(allEquipment, currentGymDetail);
    return gymListings.length
        ? machinesListed(mine, gymListings, { hidden: savedGym()?.hiddenMachines, exercisesOf: exercisesOfListing }) : mine;
}

function hiddenButton() {
    const n = gymListings.filter((l) => savedGym()?.hiddenMachines?.includes(l.id)).length;
    return n ? `<button type="button" class="btn-text" onclick="showHiddenMachines()">Show the ${n === 1 ? 'one' : n} you hid</button>` : '';
}

/** "Not here" hides a machine for you. This shows them all again, and what you told the others stays. */
export async function showHiddenMachines() {
    const gym = savedGym();
    if (!gym) return;
    try {
        await getManager().updateLocation(gym.id, { hiddenMachines: [] });
        gym.hiddenMachines = [];
        const cached = (AppState._cachedLocations || []).find((l) => l.id === gym.id);
        if (cached) cached.hiddenMachines = [];
        // The page has no list yet when all of them were hidden.
        const content = document.getElementById('equipment-library-content');
        if (document.getElementById('gym-machine-list')) renderGymMachines();
        else if (content) renderGymDetail(content);
    } catch (error) {
        console.error('❌ Showing hidden machines failed:', error);
        showNotification("Couldn't save that — try again", 'error');
    }
}
if (typeof window !== 'undefined') window.showHiddenMachines = showHiddenMachines;

/** From Gym details: this gym's own page. */
export function openGymMachines(locationId) {
    if (currentGymDetail?.id !== locationId) {
        gymListings = [];
        listingsAre = '';
        gymPick = { part: '', muscle: '' };
        gymSearchTerm = '';
    }
    const { name = '', lastVisit = null } = (AppState._cachedLocations || allLocations).find((l) => l.id === locationId) || {};
    currentGymDetail = { id: locationId, name, lastVisit };
    currentTab = 'gyms';
    window.navigateTo('equipment');
}

/** The shared list arrives after the page: your own machines never wait for it. */
async function loadGymListings() {
    const gym = savedGym();
    if (!Config.SHARED_GYMS_ENABLED || !gym?.sharedGymId) return;
    const paint = () => {
        const content = document.getElementById('equipment-library-content');
        if (content && currentGymDetail?.id === gym.id) renderGymDetail(content);
    };
    listingsAre = gymListings.length ? '' : 'loading';
    if (listingsAre && !gymItems().length) paint();
    try {
        const listings = await sharedMachinesAt(gym.sharedGymId);
        if (currentGymDetail?.id !== gym.id) return;
        gymListings = listings;
        listingsAre = '';
    } catch (error) {
        console.error('❌ Shared list failed to load:', error);
        if (currentGymDetail?.id !== gym.id) return;
        listingsAre = 'failed';
    }
    paint();
}

/** For the cards: a shared gym has what others listed too, so the card says what its page does. */
async function countListed() {
    const todo = Config.SHARED_GYMS_ENABLED ? allLocations.filter((l) => l.sharedGymId) : [];
    let changed = false;
    await Promise.all(todo.map((l) => sharedMachinesAt(l.sharedGymId).then((m) => {
        if (listedAt.get(l.sharedGymId) === m) return;
        listedAt.set(l.sharedGymId, m);
        changed = true;
    }).catch(() => {})));
    if (changed && document.querySelector('#equipment-library-content .add-gym-btn')) renderEquipmentLibrary();
}

export function shareThisGym() {
    const gym = savedGym();
    return gym && askToShare(gym, {
        onDone: () => {
            const content = document.getElementById('equipment-library-content');
            // The list may have been read again meanwhile: keep what was just chosen.
            allLocations = allLocations.map((l) => (l.id === gym.id ? { ...l, ...gym } : l));
            if (currentGymDetail?.id !== gym.id || !content) return;
            renderGymDetail(content);
            loadGymListings();
        },
    });
}

/** A machine others added: a tap says what it is, and nothing is saved until you use it. */
export function openListedMachine(listingId) {
    const l = gymListings.find((x) => x.id === listingId);
    const gym = savedGym();
    if (!l || !gym) return;
    openSharedMachine(l, {
        gym,
        exercises: exercisesOfListing(l),
        onUse: async () => {
            const had = new Set(allEquipment.map((e) => e.id));
            const machine = resolveCatalogRef(l.catalogRef, getCatalogSync())
                ? await promoteCatalogToEquipment(l.catalogRef, gym.name)
                : await addListedMachine(l, gym.name);
            return machine && { ...machine, isNew: !had.has(machine.id) };
        },
        onChange: () => refreshEquipmentCaches().catch(() => {}).then(loadGymListings),
    });
}

/** One that isn't in the catalog: made from what the list says. */
async function addListedMachine(l, gymName) {
    const type = l.loads || 'Other';
    const made = await getManager().getOrCreateEquipment(composeEquipmentName({ brand: l.maker, line: l.line, function: l.name }), {
        brand: l.maker, line: l.line || null, function: l.name, model: l.model || null, equipmentType: type,
        baseWeight: suggestedBaseWeight(type, 'lbs'), baseWeightUnit: 'lbs',
        exerciseTypes: exercisesOfListing(l), listedFor: exercisesOfListing(l), locations: [gymName],
    });
    if (made) await refreshEquipmentCaches();
    return made;
}

/** The gym's pictures and list, without touching the search field. */
function renderGymMachines() {
    const list = document.getElementById('gym-machine-list');
    if (!list) return;
    const items = gymItems();
    const sortOf = exerciseSorter(AppState.exerciseDatabase || []);
    gymPick = drawMachineTools(items, sortOf, gymPick, 'setGymBpFilter', 'setGymMuscle');
    const found = searchMachines(items, gymSearchTerm);
    const { groups, count } = groupMachines(found, { sortOf, by: machineSort(), pick: gymPick, atGym: true });
    const top = gymPick.part || gymSearchTerm.trim() ? `<div class="machine-list__top">${machineCountText(count, gymPick)}</div>` : '';
    const foot = gymListings.length ? `<p class="machine-list__foot">Only the ones you use go in your own library.</p>
        ${hiddenButton()}` : '';
    list.innerHTML = count ? top + machineGroupsHTML(groups) + foot : `
        <div class="empty-state-compact"><p>No machines match</p><p class="empty-state-hint">Try the maker, or part of the name.</p></div>`;
}

/** Typing in a gym's own search. */
export function searchGymMachines(term) {
    gymSearchTerm = term;
    renderGymMachines();
}

// ===================================================================
// MACHINE ROWS — the same on All machines and on a gym's page
// ===================================================================

/** How they're sorted: the last way somebody picked, on both pages. */
const machineSort = () => (SORTS.some((s) => s.key === AppState.settings?.machineSort) ? AppState.settings.machineSort : 'part');

function machineToolsHTML() {
    return `
        <div class="segmented machine-sort" role="group" aria-label="Sort by">${SORTS.map((s) => `
            <button type="button" data-sort="${s.key}" onclick="sortMachines('${s.key}')">${s.label}</button>`).join('')}
        </div>
        <div class="muscle-row machine-muscles" role="group" aria-label="Muscle"></div>`;
}

/** Mark the sorting and draw the pictures. Returns the pick, or none when no machine here is for it anymore. */
function drawMachineTools(machines, sortOf, pick, onPart, onMuscle) {
    const { parts, muscles } = musclesHere(machines, sortOf);
    if (pick.part && !parts.includes(pick.part)) pick = { part: '', muscle: '' };
    if (pick.muscle && !muscles.has(pick.muscle)) pick = { part: pick.part, muscle: '' };
    document.querySelector('.machine-sort')?.classList.toggle('hidden', !machines.length);
    document.querySelectorAll('.machine-sort button').forEach((button) => {
        const on = button.dataset.sort === machineSort();
        button.classList.toggle('active', on);
        button.setAttribute('aria-pressed', String(on));
    });
    const strip = document.querySelector('.machine-muscles');
    if (strip) {
        strip.classList.toggle('hidden', !parts.length);
        drawMuscleStrip(strip, { pick, parts, has: (m) => muscles.has(m), onPart, onMuscle });
    }
    return pick;
}

/** Body part, maker or exercise type. */
export function sortMachines(by) {
    import('./settings-ui.js').then((m) => m.updateSetting('machineSort', by)).then(redrawMachines).catch(() => {});
}

const redrawMachines = () => (currentGymDetail ? renderGymMachines() : renderEquipmentLibraryList());

const machineCountText = (n, { part, muscle }) => {
    const what = (muscle ? muscleName(muscle) : part).toLowerCase();
    return `${n} ${what ? `${what} ` : ''}machine${n === 1 ? '' : 's'}`;
};

/** Each group folds away with a tap on its name. */
function machineGroupsHTML(groups) {
    return groups.map(({ title, rows }) => `
        <details class="machine-group" open>
        <summary class="group-label"><span class="group-label__name">${escapeHtml(title)}</span><span class="group-label__count">${rows.length}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></summary>
        <div class="group">${rows.map((m) => `
            <button type="button" class="row-card row-card--flat machine-line" onclick="${m.shared ? 'openListedMachine' : 'openEquipmentDetail'}('${escapeJsArg(m.id)}')">
                <span class="row-card__content">
                    <span class="row-card__title">${escapeHtml(m.name)}</span>
                    ${m.about ? `<span class="row-card__subtitle">${escapeHtml(m.about)}</span>` : ''}
                    ${m.note ? `<span class="machine-line__note${m.doubted ? ' machine-line__note--doubt' : ''}">${escapeHtml(m.note)}</span>` : ''}
                </span>
                <i class="fas fa-chevron-right" aria-hidden="true"></i>
            </button>`).join('')}
        </div>
        </details>`).join('');
}

/**
 * Suggest exerciseTypes for a machine: what its catalog entry says it does,
 * else a guess from its name against the in-memory exercise library.
 * Conservative by design — see machine-exercise-matcher.js.
 */
function suggestMachineExercises(machineName, type, machine = null) {
    const names = (AppState.exerciseDatabase || [])
        .map((ex) => ex.name || ex.machine)
        .filter(Boolean);
    const known = catalogExercises(machine, names);
    return known.length ? known : suggestExercisesForMachine(machineName, exercisesForGear(AppState.exerciseDatabase, { name: machineName, type }));
}

/**
 * Find-or-create a legacy equipment record (users/{uid}/equipment) that
 * represents a catalog machine. This is the unification point: the rest of
 * the app — active-workout equipment picker, exercise assignment, form
 * videos, base weight — all read from `users/{uid}/equipment`, not from
 * the catalog. Promoting on first touch means catalog-added equipment
 * actually shows up when the user goes to assign it during a workout.
 *
 * When `gymName` is provided, the location is appended to the record's
 * `locations[]` array so the gym view still includes it.
 *
 * Returns the equipment record (or null on failure).
 */
async function promoteCatalogToEquipment(catalogRef, gymName = null, { refresh = true } = {}) {
    const catalog = getCatalogSync();
    const resolved = resolveCatalogRef(catalogRef, catalog);
    if (!resolved) return null;

    const { brand, line, machine } = resolved;
    // composeEquipmentName is THE composer (AP-13).
    const name = composeEquipmentName({ brand: brand.name, line: line.name, function: machine.name });
    const type = machine.type || line.type || 'Other';
    const baseWeight = suggestedBaseWeight(type, 'lbs');

    try {
        const result = await getManager().getOrCreateEquipment(
            name,
            {
                brand: brand.name,
                line: line.name,
                function: machine.name,
                equipmentType: type,
                baseWeight,
                baseWeightUnit: 'lbs',
                catalogRef,
                // Linked exercises make the promoted doc show up under "For
                // <exercise>" in the workout picker and count toward planner
                // compatibility. The starting weight and video come along in
                // getOrCreateEquipment.
                suggestedExercises: suggestMachineExercises(machine.name, type, machine),
                sameCatalogMachineAt: gymName,
            },
            null,
        );
        if (!result) return null;

        // Tag the location AFTER the create so getOrCreateEquipment's exact-
        // name short-circuit returns the existing record cleanly. Skip if the
        // location is already present.
        if (gymName && !(result.locations || []).includes(gymName)) {
            await getManager().addLocationToEquipment(result.id, gymName);
            result.locations = [...(result.locations || []), gymName];
        }

        // Refresh the module-level cache so the rest of the page sees the new
        // record without forcing a full reload. Batch callers (quick-add)
        // pass refresh:false and reload once after the loop instead.
        if (refresh) {
            await refreshEquipmentCaches();
        }

        return allEquipment.find((e) => e.id === result.id) || result;
    } catch (err) {
        console.error('promoteCatalogToEquipment failed:', err);
        return null;
    }
}

/**
 * Reload the module-level equipment cache AND the app-wide cache the
 * active-workout picker reads (AppState._cachedEquipment). Every write path
 * that changes equipment↔gym tags must end here, otherwise a workout started
 * right after the change sees stale equipment.
 */
async function refreshEquipmentCaches() {
    const allRefreshed = await getManager().getUserEquipment();
    allEquipment = allRefreshed;
    AppState._cachedEquipment = allRefreshed;
    return allRefreshed;
}

/**
 * After a render that includes gym cards, walk all `.gym-card__mix-seg`
 * elements and set their flex-grow from `data-mix-flex`. Truly-dynamic styling
 * is allowed via element.style.* per CLAUDE.md design rule #8.
 */
function applyGymMixBarFlex(root) {
    const segs = root.querySelectorAll('.gym-card__mix-seg[data-mix-flex]');
    segs.forEach((seg) => {
        const flex = parseFloat(seg.dataset.mixFlex) || 1;
        seg.style.flexGrow = String(flex);
    });
}

/**
 * More → Gyms & machines: the page's Gyms tab, whatever tab, gym or brand it
 * was left on last time.
 */
export function openGymsAndMachines({ replace = false } = {}) {
    currentTab = 'gyms';
    currentGymDetail = null;
    currentBrandCatalog = null;
    currentSearchTerm = '';
    currentLocationFilter = null;
    libraryPick = { part: '', muscle: '' };
    window.navigateTo('equipment', { replace });
}

/**
 * Switch the active library tab. No-op if the tab is already active.
 */
export function setEquipmentTab(tab) {
    if (tab === currentTab) return;
    if (!['gyms', 'library', 'catalog'].includes(tab)) return;
    currentTab = tab;
    renderEquipmentLibrary();
    if (!gymStatus) findMyGym();
}

// Where the phone says you are, on the Gyms tab: null until it's looked.
let gymStatus = null;

/** Looks for the gym you're at when the Gyms tab is showing. `asked`: they tapped for it. */
async function findMyGym({ asked = false } = {}) {
    if (gymStatus?.state === 'looking' || !document.getElementById('gym-status')) return;
    if (!asked && AppState.settings?.autoDetectLocation === false) {
        gymStatus = { state: 'off' };
    } else {
        gymStatus = { state: 'looking' };
        paintGymStatus();
        const before = getSessionGym();
        gymStatus = await locateGym(allLocations.filter((l) => !isGymBeingDeleted(l.name)));
        // The gym you're at leads the list. Another page may be showing by now.
        if (getSessionGym() !== before && document.getElementById('gym-status')) {
            renderEquipmentLibrary();
            return;
        }
    }
    paintGymStatus();
}

export function retryFindMyGym() {
    return findMyGym({ asked: true });
}

function gymStatusHTML() {
    const { state, gym, error } = gymStatus || {};
    const line = (kind, icon, text, button = '') => `
        <div class="location-gps-status location-gps-status--${kind}">
            <i class="fas ${icon}" aria-hidden="true"></i><span>${escapeHtml(text)}</span>
            ${button ? `<button type="button" class="location-gps-status__retry" onclick="retryFindMyGym()">${button}</button>` : ''}
        </div>`;
    if (state === 'looking') return line('detecting', 'fa-spinner fa-spin', 'Finding where you are…');
    if (state === 'off') return line('detecting', 'fa-location-crosshairs', 'Auto-detect gym is off', 'Find me');
    if (state === 'failed') return line('err', 'fa-exclamation-triangle', geoErrorText(error), 'Try again');
    if (state === 'unmatched') return line('detecting', 'fa-location-crosshairs', 'Not near a saved gym', 'Try again');
    // The card under this already says "You're here" for the gym you're at.
    if (state === 'matched' && gym !== getSessionGym()) return line('ok', 'fa-check-circle', `You're near ${gym}`);
    return '';
}

function paintGymStatus() {
    const el = document.getElementById('gym-status');
    if (el) el.innerHTML = gymStatusHTML();
}

/** A gym was added, linked, deleted or brought back: read again. @returns {Promise<boolean>} is the page showing? */
export async function refreshGymsPage({ look = false } = {}) {
    const content = '#equipment-library-content';
    const showing = () => document.querySelector(`${content} .add-gym-btn`);
    const onGym = () => currentGymDetail && document.querySelector(`${content} .eq-gym-details`);
    if (!showing() && !onGym()) return false;
    const [equipment, locations] = await Promise.all([getManager().getUserEquipment(), getManager().getUserLocations()]);
    allEquipment = equipment;
    allLocations = locations;
    AppState._cachedEquipment = allEquipment;
    if (onGym()) { // opened while this was reading: it may only now have a list
        renderEquipmentLibrary();
        loadGymListings();
        return true;
    }
    if (!showing()) return false;
    renderEquipmentLibrary();
    countListed();
    if (look) findMyGym();
    return true;
}

/**
 * Open the gym detail screen for a specific gym. `locationIdOrNull` is the
 * users/{uid}/locations/{id} doc id; if no doc exists (gym name only appears
 * on equipment records), pass null + fallbackName.
 */
export function openGymDetail(locationIdOrNull, fallbackName) {
    const loc = locationIdOrNull
        ? allLocations.find((l) => l.id === locationIdOrNull)
        : null;
    const gymName = loc?.name || fallbackName;
    if (!gymName) return;
    const content = document.getElementById('equipment-library-content');
    if (!currentGymDetail && content) _landingScrollTop = content.scrollTop;
    currentGymDetail = {
        name: gymName,
        id: loc?.id || null,
        lastVisit: loc?.lastVisit || null,
    };
    gymPick = { part: '', muscle: '' };
    gymSearchTerm = '';
    gymListings = [];
    listingsAre = '';
    renderEquipmentLibrary();
    loadGymListings();
    sendWaiting();
    if (content) content.scrollTop = 0;
    animateGymDetailIn();
}

/**
 * Exit the gym detail screen and return to the My gyms tab.
 */
export function closeGymDetail() {
    currentGymDetail = null;
    gymPick = { part: '', muscle: '' };
    gymSearchTerm = '';
    currentTab = 'gyms';
    renderEquipmentLibrary();
    // Back lands where you left the list, not at the top.
    const content = document.getElementById('equipment-library-content');
    if (content) content.scrollTop = _landingScrollTop;
    if (!gymStatus) findMyGym();
}

/**
 * Switch the body-part filter on the gym detail page.
 */
export function setGymBpFilter(bp) {
    gymPick = pickPart(gymPick, bp);
    renderGymMachines();
}

/** One muscle inside it. */
export function setGymMuscle(muscle) {
    gymPick = pickMuscle(gymPick, muscle);
    renderGymMachines();
}
if (typeof window !== 'undefined') {
    window.setGymMuscle = setGymMuscle;
    window.searchGymMachines = searchGymMachines;
    window.shareThisGym = shareThisGym;
    window.retryGymListings = loadGymListings;
    window.openListedMachine = openListedMachine;
    window.sortMachines = sortMachines;
}

/**
 * Catalog machine tap. Unified detail flow: promote the catalog ref to a
 * legacy equipment record (find-or-create), then route to the rich
 * openEquipmentDetail page so the user sees ONE consistent surface across
 * the library, gym view, catalog, and active workout. The legacy record
 * is what every other part of the app (active-workout picker, exercise
 * assignment, form videos) reads from.
 */
export async function openCatalogMachine(catalogRef) {
    const catalog = getCatalogSync();
    const resolved = resolveCatalogRef(catalogRef, catalog);
    if (!resolved) {
        showNotification('Catalog machine not found', 'error');
        return;
    }

    // Make sure caches are warm before promotion (so we find existing records
    // by name) and the rich detail page can render.
    try {
        const locs = await getManager().getUserLocations();
        if (Array.isArray(locs)) allLocations = locs;
    } catch { /* fall back to whatever's already cached */ }

    // B14 — browsing the catalog writes nothing. A machine you already have
    // opens its page; one you don't opens a read-only sheet with an explicit
    // "Add" (at the gym you're at, when there is one).
    const owned = findOwnedForCatalogMachine(resolved.machine);
    if (owned?.id) {
        await openEquipmentDetail(owned.id);
        return;
    }
    const { brand, line, machine } = resolved;
    const gym = getSessionGym();
    const ref = escapeJsArg(catalogRef);
    const gymArg = gym ? `'${escapeJsArg(gym)}'` : 'null';
    openSheet({
        id: 'catalog-machine',
        title: machine.name,
        subtitle: [brand.name, line.name].filter(Boolean).join(' · '),
        bodyHTML: `
            <div class="group">
                <div class="srow"><div class="srow-info"><div class="srow-name">Type</div></div><span class="srow-value">${escapeHtml(machine.type || line.type || 'Other')}</span></div>
                ${machine.bodyPart ? `<div class="srow"><div class="srow-info"><div class="srow-name">Works</div></div><span class="srow-value">${escapeHtml(machine.bodyPart)}</span></div>` : ''}
            </div>`,
        actions: [
            { label: 'Close', onClick: 'closeCatalogMachineSheet()' },
            { label: gym ? `Add at ${escapeHtml(gym)}` : 'Add to my machines', onClick: `addCatalogMachine('${ref}', ${gymArg})`, primary: true },
        ],
    });
}

/** B14 — the catalog sheet's Add: create the machine (at the gym, if given), then open it. */
export function addCatalogMachine(catalogRef, gymName = null) {
    return once(`catalog-add-${catalogRef}`, async () => {
        const resolved = resolveCatalogRef(catalogRef, getCatalogSync());
        const equipment = await promoteCatalogToEquipment(catalogRef, gymName || null);
        if (!equipment) {
            showNotification("Couldn't add that machine — try again", 'error');
            return;
        }
        closeSheet('catalog-machine', { immediate: true });
        showNotification(`Added ${resolved?.machine?.name || 'the machine'}${gymName ? ` at ${gymName}` : ''}`, 'success', 2000);
        await openEquipmentDetail(equipment.id);
    });
}
export function closeCatalogMachineSheet() {
    closeSheet('catalog-machine');
}
if (typeof window !== 'undefined') {
    window.addCatalogMachine = addCatalogMachine;
    window.closeCatalogMachineSheet = closeCatalogMachineSheet;
}

// (The old standalone catalog-machine detail screen + per-gym toggle list were
// deleted 2026-07-06: their gating ref was never set anywhere, making the whole
// surface unreachable — catalog taps route through openCatalogMachine to the
// real editable equipment detail instead.)

// ===================================================================
// QUICK-ADD SHEET — bulk-tag catalog machines to a gym (Phase 2 step 7)
// ===================================================================
//
// Module-local state for the active quick-add session. The sheet is global
// (one open at a time) so state lives outside any per-render scope.
let quickAddState = null;
// Shape: { gymName, gymId, selected: Set<catalogRef>, search, pick,
//          alreadyTagged: Set<catalogRef>, allMachines: Array<flatMachine> }

/**
 * Open the Quick-add sheet for `gymName`. If a location doc exists for the
 * gym, prefill alreadyTagged from its `equipment[]` array.
 *
 * `onDone(addedEquipment)` — optional callback fired after a successful
 * commit with the promoted equipment docs, instead of re-rendering the
 * library. With it, the sheet is a picker: one tap on a row hands that
 * machine back, and closing without a pick calls it with [].
 * `initialSearch` — what was typed in the picker, so it isn't typed twice.
 */
export async function openQuickAddSheet(gymName, { onDone = null, initialSearch = '' } = {}) {
    if (!gymName) return;

    // Mid-workout callers reach this before the library has ever rendered.
    // Fetch locations so we find the existing gym doc — commitQuickAdd would
    // otherwise create a duplicate location for a gym that already exists.
    if (allLocations.length === 0) {
        try {
            const locs = await getManager().getUserLocations();
            if (Array.isArray(locs)) allLocations = locs;
        } catch { /* proceed; commitQuickAdd creates the doc if truly missing */ }
    }

    const loc = allLocations.find((l) => l.name === gymName);
    const gymId = loc?.id || null;
    const allMachines = flattenCatalogMachines();

    // Which catalog machines are already owned at this gym — derived from the
    // equipment collection alone (Phase 8b step 4; no more location.equipment[]).
    // A catalog machine is "already tagged" if an equipment doc at this gym (by
    // stable id OR name) matches it by catalogRef / NORMALIZED name / function —
    // exact-string matching missed wording drift and let a tap create a dupe.
    // A picker must hand back the very machine that was tapped, so there only
    // the same catalog entry or full name counts: owning one brand's Leg Press
    // doesn't make every Leg Press yours. (It also opens mid-workout, before
    // this page loaded its list.)
    const picking = typeof onDone === 'function';
    const mine = picking ? (AppState._cachedEquipment || allEquipment) : allEquipment;
    const atGym = mine.filter((eq) =>
        (eq.locations || []).includes(gymName)
        || (gymId && Array.isArray(eq.locationIds) && eq.locationIds.includes(gymId))
    );
    const atGymNorm = atGym.map((eq) => ({
        catalogRef: eq.catalogRef,
        nameNorm: normalizeEquipName(eq.name || ''),
        funcNorm: normalizeEquipName(eq.function || ''),
    }));
    const alreadyTagged = new Set();
    for (const m of allMachines) {
        const mNorm = normalizeEquipName(m.name || '');
        const fullNorm = normalizeEquipName(composeEquipmentName({ brand: m.brandName, line: m.lineName, function: m.name }));
        const owned = atGymNorm.some((eq) =>
            eq.catalogRef === m.catalogRef
            || eq.nameNorm === fullNorm
            || (!picking && mNorm && (eq.nameNorm === mNorm || eq.funcNorm === mNorm))
        );
        if (owned) alreadyTagged.add(m.catalogRef);
    }

    quickAddState = {
        gymName,
        gymId,
        selected: new Set(),
        search: String(initialSearch || '').trim(),
        pick: { part: '', muscle: '' },
        alreadyTagged,
        allMachines,
        customOpen: false,
        customName: '',
        customType: 'Plate-Loaded',
        onDone: picking ? onDone : null,
    };

    renderQuickAddSheet();
}

/**
 * Build a flat list of all catalog machines for filtering. Each entry carries
 * its full context (brand, line) so search + grouping is efficient.
 */
function flattenCatalogMachines() {
    const catalog = getCatalogSync();
    const flat = [];
    for (const brand of catalog) {
        for (const line of brand.lines || []) {
            for (const machine of line.machines || []) {
                flat.push({
                    catalogRef: machine.id,
                    name: machine.name,
                    brandName: brand.name,
                    lineName: line.name,
                    type: machine.type || line.type || 'Other',
                    bodyPart: machine.bodyPart || 'Multi-Use',
                    part: machine.bodyPart,
                    muscle: muscleKey(machine.name, machine.bodyPart || ''),
                });
            }
        }
    }
    return flat;
}

/**
 * Filter and group the catalog by the active search and the muscle picked.
 * Returns Map<bodyPart, machine[]> ordered by BODY_PART_ORDER.
 */
function filterQuickAddCatalog() {
    if (!quickAddState) return new Map();
    const { allMachines, search, pick } = quickAddState;
    const shown = allMachines.filter((m) => isFor(m, pick));
    const filtered = findMachines(shown, search, (m) => `${m.brandName} ${m.lineName} ${m.name} ${m.type}`);

    // With something picked, one list under its name.
    const picked = pick.muscle ? muscleName(pick.muscle) : pick.part;
    const grouped = new Map();
    for (const m of filtered) {
        const bp = picked || m.bodyPart;
        if (!grouped.has(bp)) grouped.set(bp, []);
        grouped.get(bp).push(m);
    }
    for (const list of grouped.values()) {
        list.sort((a, b) => {
            const brCmp = a.brandName.localeCompare(b.brandName);
            if (brCmp !== 0) return brCmp;
            return a.name.localeCompare(b.name);
        });
    }
    if (picked) return grouped;
    return new Map(
        BODY_PART_ORDER.filter((bp) => grouped.has(bp)).map((bp) => [bp, grouped.get(bp)])
    );
}

/**
 * Mount the Quick-add sheet through the sheet primitive (SH-3b). The search
 * is the primitive's pinned field (outside the scrolling body), so typing
 * re-renders only the chips + results, never the input.
 */
function renderQuickAddSheet() {
    if (!quickAddState) return;
    openSheet({
        id: 'qa-sheet',
        keepFooter: true, // the Add button carries the selection count
        title: quickAddState.onDone ? 'Browse by body part' : 'Add a machine',
        subtitle: quickAddState.onDone ? 'Tap the one you use' : `at ${quickAddState.gymName}`,
        size: 'tall',
        bodyId: 'qa-sheet-body',
        bodyHTML: renderQuickAddBody(),
        // The old sheet focused the search on open so the keyboard rose at once.
        search: {
            placeholder: 'Search catalog…',
            value: quickAddState.search,
            onInput: (value) => setQuickAddSearch(value),
        },
        footerHTML: `
            <button type="button" class="sheet__action" onclick="closeQuickAddSheet()">Close</button>
            ${quickAddState.onDone ? '' : `<button type="button" class="sheet__action sheet__action--primary" id="qa-add-btn" onclick="commitQuickAdd()" disabled>
                <span class="qa-sheet__action-counter" id="qa-counter">0</span>
                <span id="qa-add-label">Add to gym</span>
            </button>`}
        `,
        // Every dismiss (Close, backdrop, Escape, swipe) ends the session.
        // Commit paths read what they need from the state before closing.
        onClose: ({ leaving = false } = {}) => {
            const s = quickAddState;
            quickAddState = null;
            // Closed without picking: back to the picker it came from, unless
            // the whole screen is going away.
            if (s?.onDone && !s.picked && !leaving) s.onDone([]);
        },
    });
    drawQuickAddMuscles();
}

/**
 * Render just the scrollable body — called on search/chip/check changes to
 * avoid recreating the whole sheet (preserves animation + scroll position).
 */
function renderQuickAddBody() {
    const { selected, alreadyTagged } = quickAddState;
    const grouped = filterQuickAddCatalog();
    const totalResults = [...grouped.values()].reduce((s, list) => s + list.length, 0);

    const countHTML = `<div class="qa-sheet__result-count">${totalResults} result${totalResults !== 1 ? 's' : ''}</div>`;

    let resultsHTML;
    if (totalResults === 0) {
        resultsHTML = `<div class="qa-sheet__empty">No machines match. Try the maker or part of the name.</div>`;
    } else {
        resultsHTML = [...grouped.entries()].map(([bp, machines]) => `
            <div class="qa-sheet__group-header">
                <span class="qa-sheet__group-name">${escapeHtml(bp)}</span>
                <span class="qa-sheet__group-count">${machines.length}</span>
            </div>
            ${machines.map((m) => renderQuickAddRow(m, selected.has(m.catalogRef), alreadyTagged.has(m.catalogRef))).join('')}
        `).join('');
    }

    // "Can't find it?" — create a custom equipment inline when the catalog is
    // missing a machine. Saved as a standalone equipment doc tagged to this gym
    // (locations[]), so it shows in the gym detail alongside catalog items.
    // Opened from an equipment picker (onDone): that sheet's own Add row is
    // the custom path, so this one doesn't offer a second (AP-11).
    const { customOpen, customName, customType, onDone: pickerCallback } = quickAddState;
    const customHTML = pickerCallback ? '' : customOpen
        ? `
        <div class="qa-custom">
            <div class="qa-custom__title">Add your own</div>
            <!-- DS-1 — the same fields, chips and buttons as the active workout's add-machine form. -->
            <div class="field">
                <div class="field-label">Name</div>
                <input type="text" id="qa-custom-name" class="field-input" autocomplete="off" enterkeyhint="done"
                       placeholder="Name on the machine" value="${escapeAttr(customName)}"
                       oninput="setQuickAddCustomName(this.value)">
            </div>
            <div class="field">
                <div class="field-label">Type</div>
                <div class="chips qa-custom__types">
                    ${EQUIPMENT_TYPES_LIST.map((t) => `
                        <button type="button" class="chip chip--sm${customType === t ? ' active' : ''}"
                                onclick="setQuickAddCustomType('${escapeJsArg(t)}')"
                                aria-pressed="${customType === t}">${escapeHtml(t)}</button>
                    `).join('')}
                </div>
            </div>
            <div class="qa-custom__actions">
                <button type="button" class="btn btn-ghost" onclick="toggleQuickAddCustom()">Back to results</button>
                <button type="button" class="btn btn-primary" onclick="commitQuickAddCustom()">Add ${escapeHtml(customType)}</button>
            </div>
        </div>`
        : `<button class="qa-custom__open" onclick="toggleQuickAddCustom()"><i class="fas fa-plus"></i> Can't find it? Add your own</button>`;

    return '<div class="muscle-row" id="qa-muscles" role="group" aria-label="Muscle"></div>' + countHTML + resultsHTML + customHTML;
}

/**
 * Render a single check-row for a catalog machine.
 */
function renderQuickAddRow(machine, isChecked, isDisabled) {
    const typeInfo = EQUIPMENT_TYPE_ICONS[machine.type] || EQUIPMENT_TYPE_ICONS.Other;
    const typeColorClass = `equip-row__icon--${slugType(machine.type)}`;
    const picking = !!quickAddState?.onDone;
    const classes = ['qa-row'];
    if (isChecked && !isDisabled) classes.push('is-checked');
    if (isDisabled && !picking) classes.push('is-disabled');

    const clickHandler = isDisabled && !picking
        ? ''
        : `onclick="toggleQuickAddRow('${escapeJsArg(machine.catalogRef)}')"`;

    const meta = isDisabled
        ? 'Already at this gym'
        : `${escapeHtml(machine.brandName)} · ${escapeHtml(machine.lineName)}`;

    if (picking) {
        return `
        <div class="${classes.join(' ')}" ${clickHandler} role="button" tabindex="0">
            <span class="qa-row__icon ${typeColorClass}"><i class="fas ${typeInfo.icon}"></i></span>
            <div class="qa-row__info">
                <div class="qa-row__name">${escapeHtml(machine.name)}</div>
                <div class="qa-row__meta">${meta}</div>
                <div class="qa-row__meta">${escapeHtml(machineTypeLabel(machine.type))}</div>
            </div>
        </div>
    `;
    }

    return `
        <div class="${classes.join(' ')}" ${clickHandler}
             role="checkbox" aria-checked="${isChecked}" aria-disabled="${isDisabled}">
            <span class="qa-row__check"></span>
            <span class="qa-row__icon ${typeColorClass}"><i class="fas ${typeInfo.icon}"></i></span>
            <div class="qa-row__info">
                <div class="qa-row__name">${escapeHtml(machine.name)}</div>
                <div class="qa-row__meta">${meta}</div>
            </div>
            <span class="equip-row__type-pill ${typeColorClass} qa-row__pill">${escapeHtml(machine.type)}</span>
        </div>
    `;
}

/**
 * Toggle a row's checked state. Re-renders the body so the row visually
 * flips, and updates the counter + Add-button enabled state.
 */
export function toggleQuickAddRow(catalogRef) {
    if (!quickAddState) return undefined;
    // Opened from a picker: the tap is the answer.
    if (quickAddState.onDone) {
        quickAddState.selected = new Set([catalogRef]);
        rerenderQuickAddBody(); // marks the row while it saves
        return commitQuickAdd();
    }
    if (quickAddState.alreadyTagged.has(catalogRef)) return undefined;
    if (quickAddState.selected.has(catalogRef)) {
        quickAddState.selected.delete(catalogRef);
    } else {
        quickAddState.selected.add(catalogRef);
    }
    rerenderQuickAddBody();
    updateQuickAddActionBar();
    return undefined;
}

/**
 * Update the search filter on the Quick-add sheet.
 */
export function setQuickAddSearch(term) {
    if (!quickAddState) return;
    quickAddState.search = term;
    rerenderQuickAddBody();
}

/**
 * Update the body-part filter on the Quick-add sheet.
 */
export function setQuickAddBp(bp) {
    if (!quickAddState) return;
    quickAddState.pick = pickPart(quickAddState.pick, bp);
    rerenderQuickAddBody();
}

/** One muscle inside it. */
export function setQuickAddMuscle(muscle) {
    if (!quickAddState) return;
    quickAddState.pick = pickMuscle(quickAddState.pick, muscle);
    rerenderQuickAddBody();
}
if (typeof window !== 'undefined') window.setQuickAddMuscle = setQuickAddMuscle;

/**
 * Toggle the inline "add custom equipment" form at the bottom of the sheet.
 */
export function toggleQuickAddCustom() {
    if (!quickAddState) return;
    quickAddState.customOpen = !quickAddState.customOpen;
    rerenderQuickAddBody();
}

/**
 * Store the custom equipment name WITHOUT re-rendering, so typing keeps focus.
 */
export function setQuickAddCustomName(name) {
    if (!quickAddState) return;
    quickAddState.customName = name;
}

/**
 * Pick the custom equipment type (re-renders to reflect the active chip + the
 * "Add <type>" button label).
 */
export function setQuickAddCustomType(type) {
    if (!quickAddState) return;
    quickAddState.customType = type;
    rerenderQuickAddBody();
}

/**
 * Create a custom (non-catalog) equipment tagged to this gym and refresh.
 */
export async function commitQuickAddCustom() {
    if (!quickAddState) return;
    const name = (quickAddState.customName || '').trim();
    if (!name) { showNotification('Add a name', 'warning'); return; }
    const type = quickAddState.customType || 'Other';

    try {
        const { gymName, onDone } = quickAddState;
        let { gymId } = quickAddState;
        if (!gymId) {
            const newLoc = await getManager().saveLocation({ name: gymName });
            gymId = newLoc.id;
            allLocations.push(newLoc);
        }
        // Standalone equipment doc tagged to the gym via locations[] — the gym
        // detail merges these with catalog refs, so it shows there right away.
        // Through the one writer (AP-13): this used to call saveEquipment
        // directly, so a name you already owned became a second machine.
        const created = await getManager().getOrCreateEquipment(name, {
            equipmentType: type,
            baseWeight: suggestedBaseWeight(type, AppState.globalUnit || 'lbs'),
            baseWeightUnit: AppState.globalUnit === 'kg' ? 'kg' : 'lbs',
            preferredUnit: AppState.globalUnit === 'kg' ? 'kg' : 'lbs',
            locations: [gymName],
            suggestedExercises: suggestMachineExercises(name, type),
            createdVia: 'quick-add',
        });
        if (!created) throw new Error('equipment write failed');
        await refreshEquipmentCaches();

        closeQuickAddSheet();
        showNotification(`${created.name} added to ${gymName}`, 'success');
        if (onDone) {
            const fresh = allEquipment.find((e) => e.id === created.id) || created;
            try { await onDone([fresh]); } catch (e) { console.error('Quick-add onDone threw:', e); }
        } else {
            renderEquipmentLibrary();
        }
    } catch (err) {
        console.error('❌ Custom equipment add failed:', err);
        showNotification(`Couldn't save — try again`, 'error');
    }
}

function rerenderQuickAddBody() {
    // The search lives outside the body now, so its focus and caret survive
    // this re-render on their own.
    const body = document.getElementById('qa-sheet-body');
    if (!body) return;
    const strip = document.getElementById('qa-muscles'); // the same row again, so it stays where it was scrolled
    const wasAt = strip?.scrollLeft || 0;
    body.innerHTML = renderQuickAddBody();
    if (strip) {
        document.getElementById('qa-muscles').replaceWith(strip);
        strip.scrollLeft = wasAt;
    }
    drawQuickAddMuscles();
}

/** Only what the catalog has machines for. */
function drawQuickAddMuscles() {
    const strip = document.getElementById('qa-muscles');
    if (!strip) return;
    const { parts, muscles } = musclesOf(quickAddState.allMachines || []);
    drawMuscleStrip(strip, { pick: quickAddState.pick, parts, has: (m) => muscles.has(m), onPart: 'setQuickAddBp', onMuscle: 'setQuickAddMuscle' });
}

function updateQuickAddActionBar() {
    const counter = document.getElementById('qa-counter');
    const btn = document.getElementById('qa-add-btn');
    const label = document.getElementById('qa-add-label');
    if (!counter || !btn || !label) return;
    const count = quickAddState?.selected.size || 0;
    counter.textContent = String(count);
    btn.disabled = count === 0;
    label.textContent = count === 0 ? 'Add to gym' : `Add to ${quickAddState.gymName}`;
}

/**
 * Promote the selected catalog machines to equipment docs tagged at this gym
 * (the single source of truth). Creates the location doc first if needed so
 * derived gyms become first-class (stable id for locationIds).
 */
export function commitQuickAdd() {
    return once('quick-add', commitQuickAddNow);
}

async function commitQuickAddNow() {
    const state = quickAddState;
    if (!state) return;
    const selected = [...state.selected];
    if (selected.length === 0) return;

    const btn = document.getElementById('qa-add-btn');
    if (btn) btn.disabled = true;

    try {
        // Ensure a location doc exists for this gym so it's a first-class saved
        // gym (stable id, resolvable for locationIds). Equipment is tagged by
        // name/id below, so we don't need the id here beyond creating the doc.
        if (!state.gymId) {
            const newLoc = await getManager().saveLocation({ name: state.gymName });
            allLocations.push(newLoc);
        }

        // Promote each machine to a real equipment doc tagged at this gym — the
        // single source of truth (Phase 8b step 4; no more location.equipment[]).
        // This is what makes quick-added machines show up in the active-workout
        // picker immediately — the whole point of adding equipment at a new gym.
        const { gymName, onDone } = state;
        const promoted = [];
        for (const catalogRef of selected) {
            const eq = await promoteCatalogToEquipment(catalogRef, gymName, { refresh: false });
            if (eq) promoted.push(eq);
        }
        await refreshEquipmentCaches();

        // Refresh local locations cache so the gym detail / My gyms reflect the change
        const refreshed = await getManager().getUserLocations();
        allLocations = refreshed;

        if (onDone && promoted.length === 0) throw new Error('machine write failed');
        // Went back while it was saving: the machine is in their list now, but
        // they didn't wait for it, so don't pick it for them.
        if (onDone && quickAddState !== state) return;
        state.picked = true;
        closeQuickAddSheet();
        if (!onDone) showNotification(`Added ${promoted.length} machine${promoted.length !== 1 ? 's' : ''} to ${gymName}`, 'success');
        if (onDone) {
            // Opened from another surface (active workout) — hand the promoted
            // docs back instead of re-rendering the hidden library section.
            try { await onDone(promoted); } catch (e) { console.error('Quick-add onDone threw:', e); }
        } else {
            renderEquipmentLibrary();
        }
    } catch (err) {
        console.error('❌ Quick-add commit failed:', err);
        showNotification(`Couldn't save — try again`, 'error');
        if (btn) btn.disabled = false;
    }
}

/**
 * Dismiss the Quick-add sheet without saving.
 */
export function closeQuickAddSheet() {
    closeSheet('qa-sheet'); // onClose clears quickAddState
    quickAddState = null;
}

/**
 * Drill into a brand from the Catalog tab. Sets state and re-renders into the
 * brand-detail view (lines + machines, with an Add-to-gym affordance per row).
 */
export function openBrandCatalog(brandSlug) {
    const catalog = getCatalogSync();
    const brand = catalog.find((b) => b.slug === brandSlug);
    if (!brand) {
        showNotification('Brand not found in catalog', 'error');
        return;
    }
    currentBrandCatalog = { slug: brand.slug, name: brand.name };
    renderEquipmentLibrary();
}

/**
 * Exit the brand catalog drill-down back to the Catalog tab.
 */
export function closeBrandCatalog() {
    currentBrandCatalog = null;
    currentTab = 'catalog';
    renderEquipmentLibrary();
}

/**
 * Render the brand-detail view: header (back + brand name + machine count),
 * then lines + machines as compact rows. Tapping a machine offers to add it
 * to the current GPS gym (or prompts for a gym pick when no GPS).
 */
function renderBrandCatalog(container) {
    const catalog = getCatalogSync();
    const brand = catalog.find((b) => b.slug === currentBrandCatalog.slug);
    if (!brand) {
        closeBrandCatalog();
        return;
    }

    const machineCount = (brand.lines || []).reduce((s, l) => s + (l.machines?.length || 0), 0);
    const lineCount = brand.lines?.length || 0;

    // Mutate the page-header for the brand-detail view (back returns to Catalog).
    const section = document.getElementById('equipment-library-section');
    const header = section?.querySelector('.page-header');
    if (header) {
        header.innerHTML = `
            <div class="page-header__left">
                <button class="page-header__back" onclick="closeBrandCatalog()" aria-label="Back to Catalog">
                    <i class="fas fa-chevron-left"></i>
                </button>
                <div class="page-header__title-block">
                    <div class="page-header__title">${escapeHtml(brand.name)}</div>
                    <div class="page-header__subtitle">${lineCount} line${lineCount !== 1 ? 's' : ''} · ${machineCount} machine${machineCount !== 1 ? 's' : ''}</div>
                </div>
            </div>
        `;
        header.dataset.mutated = '1';
    }

    // Lines + machines as compact rows
    const linesHTML = (brand.lines || []).map((line) => {
        const machinesHTML = (line.machines || []).map((m) => {
            const type = m.type || line.type || 'Other';
            const typeInfo = EQUIPMENT_TYPE_ICONS[type] || EQUIPMENT_TYPE_ICONS.Other;
            const typeColorClass = `equip-row__icon--${slugType(type)}`;
            const owned = findOwnedForCatalogMachine(m);
            // Owned → its editable detail directly. Unowned → openCatalogMachine,
            // which adds it to your library AND opens the same editable detail
            // (edit identity, add exercises, tag gyms optionally) — no more
            // dead-ending at a gym picker.
            const onClick = owned
                ? `openEquipmentDetail('${escapeJsArg(owned.id)}')`
                : `openCatalogMachine('${escapeJsArg(m.id)}')`;
            return `
                <div class="row-card row-card--flat equip-row equip-row--compact" onclick="${onClick}">
                    <div class="equip-row__icon ${typeColorClass}">
                        <i class="fas ${typeInfo.icon}"></i>
                    </div>
                    <div class="equip-row__info">
                        <div class="equip-row__name">${escapeHtml(m.name)}</div>
                        <div class="equip-row__meta">${owned ? 'In your machines' : escapeHtml(m.bodyPart || 'Multi-Use')}</div>
                    </div>
                    <span class="equip-row__type-pill ${typeColorClass}">${escapeHtml(type)}</span>
                    <i class="fas ${owned ? 'fa-pen' : 'fa-chevron-right'} equip-row__last" aria-hidden="true" title="${owned ? 'Owned — edit' : 'Open / add to library'}"></i>
                </div>
            `;
        }).join('');

        return `
            <div class="line-header">
                <div class="line-header__name">
                    <i class="fas fa-layer-group"></i>
                    ${escapeHtml(line.name)}
                </div>
                <div class="line-header__count">${line.machines?.length || 0} machine${line.machines?.length !== 1 ? 's' : ''}</div>
            </div>
            ${machinesHTML}
        `;
    }).join('');

    container.innerHTML = `<div class="equip-lib-list">${linesHTML}</div>`;
}

/**
 * The user's owned equipment doc matching a catalog machine, or null. Matches
 * by catalogRef or NORMALIZED name/function (lowercase, punctuation/spacing
 * collapsed) — exact-string matching missed manually-added machines whose
 * wording drifted from the catalog's canonical name, and a miss here creates a
 * duplicate doc. Lets catalog browse + search rows offer "edit" for machines
 * you already own instead of only "add to gym".
 */
function findOwnedForCatalogMachine(machine) {
    if (!machine) return null;
    const nameNorm = normalizeEquipName(machine.name || '');
    if (!nameNorm && !machine.id) return null;
    return allEquipment.find((eq) =>
        eq.catalogRef === machine.id
        || (nameNorm && (normalizeEquipName(eq.name || '') === nameNorm
            || normalizeEquipName(eq.function || '') === nameNorm))
    ) || null;
}

// ===================================================================
// GYM PICKER SHEET — tap-to-select gym list (no text input, no typos)
// ===================================================================
let gymPickerOnSelect = null;

/**
 * Open the gym picker bottom sheet. Single-select, GPS-detected gym is
 * highlighted at the top with a "Here" badge when present.
 *
 * Args: { title, subtitle, gyms: string[], currentGym: string|null,
 *         onSelect: (gymName) => void }
 */
/**
 * Names of gyms (other than `excludeGym`) that have at least one equipment
 * doc — the candidate sources for copy-from-gym.
 */
function gymsWithEquipment(excludeGym) {
    const exclude = (excludeGym || '').toLowerCase();
    const names = new Set();
    for (const eq of allEquipment) {
        for (const l of (eq.locations || [])) {
            if (l && l.toLowerCase() !== exclude) names.add(l);
        }
    }
    return [...names].sort();
}

/**
 * "Copy from another gym" (Tier 2.1): pick a source gym, then clone its
 * equipment list onto `targetGym` — one tap instead of re-adding machine by
 * machine at a hotel/second gym.
 */
export function openCopyFromGymSheet(targetGym) {
    if (!targetGym) return;
    const sources = gymsWithEquipment(targetGym);
    if (sources.length === 0) {
        showNotification('No other gym has machines to copy', 'info');
        return;
    }
    openGymPickerSheet({
        title: 'Copy machines',
        subtitle: `Every machine at the gym you pick is added to ${targetGym}`,
        gyms: sources,
        currentGym: null,
        onSelect: (sourceGym) => commitCopyFromGym(sourceGym, targetGym),
    });
}

async function commitCopyFromGym(sourceGym, targetGym) {
    try {
        const srcLC = sourceGym.toLowerCase();
        const tgtLC = targetGym.toLowerCase();
        const source = allEquipment.filter((eq) =>
            (eq.locations || []).some((l) => (l || '').toLowerCase() === srcLC)
        );
        const toAdd = source.filter((eq) =>
            !(eq.locations || []).some((l) => (l || '').toLowerCase() === tgtLC)
        );
        if (toAdd.length === 0) {
            showNotification(`Everything at ${sourceGym} is already at ${targetGym}`, 'info');
            return;
        }

        const n = `${toAdd.length} machine${toAdd.length === 1 ? '' : 's'}`;
        if (!(await confirmSheet({
            title: `Copy ${n} to ${targetGym}?`,
            message: `Only if ${targetGym} really has them. If you share this gym, others see a copied machine once you've used it there.`,
            confirmLabel: `Copy ${n}`,
            cancelLabel: "Don't copy",
        }))) return;

        // Ensure the target gym is a first-class saved location (stable id)
        // BEFORE the writes, so the copied equipment's locationIds[] resolve.
        if (!allLocations.some((l) => l.name === targetGym)) {
            const newLoc = await getManager().saveLocation({ name: targetGym });
            allLocations.push(newLoc);
        }

        const userId = AppState.currentUser.uid;
        const target = allLocations.find((l) => l.name === targetGym)?.id;
        const batch = writeBatch(db);
        for (const eq of toAdd) {
            const newLocations = [...(eq.locations || []), targetGym];
            const update = { locations: newLocations };
            // Dual-write locationIds[] (Phase 8b step 4 — single source of truth;
            // the old location.equipment[] catalogRef mirror is gone).
            const ids = deriveLocationIdsFromNames(newLocations);
            if (ids.length) update.locationIds = ids;
            // Copied, not seen there: it isn't shared until it's used (functions/shared-library.js).
            if (target) update.copiedTo = [...new Set([...(eq.copiedTo || []), target])];
            batch.update(doc(db, 'users', userId, 'equipment', eq.id), update);
        }
        await batch.commit();

        await refreshEquipmentCaches();
        showNotification(`Copied ${toAdd.length} machine${toAdd.length !== 1 ? 's' : ''} from ${sourceGym}`, 'success');
        renderEquipmentLibrary();
    } catch (err) {
        console.error('❌ Copy from gym failed:', err);
        showNotification("Couldn't copy — try again", 'error');
    }
}

/** `allLabel` puts a choice for every gym on top; it picks ''. */
export function openGymPickerSheet({ title, subtitle, gyms, currentGym, allLabel = '', onSelect }) {
    // Re-opening replaces an open picker in place (no onClose), so setting
    // the callback first is safe.
    gymPickerOnSelect = onSelect;

    // Sort: current gym first if known, then alphabetical
    const sorted = [...gyms].sort((a, b) => {
        if (a === currentGym) return -1;
        if (b === currentGym) return 1;
        return a.localeCompare(b);
    });

    const rowsHTML = [...(allLabel ? [''] : []), ...sorted].map((g) => {
        const isHere = !!g && g === currentGym;
        return `
            <button type="button" class="srow srow--button srow--clickable" onclick="commitGymPick('${escapeJsArg(g)}')">
                <span class="srow-info"><span class="srow-name">${escapeHtml(g || allLabel)}${isHere ? '<span class="gym-card__here-pill">Here</span>' : ''}</span></span>
                <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i>
            </button>
        `;
    }).join('');

    openSheet({
        id: 'gp-sheet',
        title: title || 'Pick a gym',
        subtitle: subtitle || '',
        bodyHTML: `<div class="group">${rowsHTML}</div>`,
        actions: [{ label: 'Close', onClick: 'closeGymPickerSheet()' }],
        onClose: () => { gymPickerOnSelect = null; },
    });
}

export function commitGymPick(gymName) {
    const cb = gymPickerOnSelect;
    closeGymPickerSheet();
    if (cb) cb(gymName);
}

export function closeGymPickerSheet() {
    closeSheet('gp-sheet'); // onClose clears gymPickerOnSelect
    gymPickerOnSelect = null;
}

/**
 * Render the three-tab strip (My gyms / Library / Catalog) with live counts.
 */
function renderCompactTabs() {
    const totalCatalog = catalogMachineCount();

    const tabs = [
        { id: 'gyms',    label: 'Gyms', count: allLocations.length },
        { id: 'library', label: 'All machines', count: allEquipment.length },
        { id: 'catalog', label: 'Catalog', count: formatCount(totalCatalog) },
    ];
    return `
        <div class="compact-tabs" role="tablist" aria-label="Gyms and machines">
            ${tabs.map((t) => `
                <button class="compact-tabs__tab${currentTab === t.id ? ' is-active' : ''}"
                        role="tab" aria-selected="${currentTab === t.id}"
                        onclick="setEquipmentTab('${t.id}')">
                    ${escapeHtml(t.label)}
                    <span class="compact-tabs__count">${escapeHtml(String(t.count))}</span>
                </button>
            `).join('')}
        </div>
    `;
}

function catalogMachineCount() {
    return getCatalogSync().reduce((sum, b) => sum + (b.lines || []).reduce((s, l) => s + (l.machines?.length || 0), 0), 0);
}

/**
 * Landing v2 §4 — ONE search field under the header, plus the scan button
 * (identify a machine by photo). On All machines it searches yours (and
 * offers to add what you typed); on Gyms and Catalog it searches the catalog,
 * where machines you already have are marked — so typing on Gyms moves you
 * to the Catalog's results.
 */
function renderLandingSearch() {
    const onLibrary = currentTab === 'library';
    const term = onLibrary ? currentSearchTerm : catalogSearchTerm;
    const placeholder = onLibrary ? 'Find or add a machine…' : `Search ${formatCount(catalogMachineCount())} machines…`;
    return `
        <div class="equip-landing-search">
            <div class="field-search equip-landing-search__field${term ? ' field-search--with-clear' : ''}">
                <i class="fas fa-search" aria-hidden="true"></i>
                <input type="search" id="equip-landing-search-input" aria-label="${escapeAttr(placeholder)}"
                       placeholder="${escapeAttr(placeholder)}" value="${escapeAttr(term)}"
                       oninput="setLandingSearch(this.value)">
                ${term ? LANDING_CLEAR_HTML : ''}
            </div>
            <button class="equip-landing-search__scan" onclick="openMachineIdCamera()" aria-label="Identify a machine by photo">
                <i class="fas fa-camera" aria-hidden="true"></i>
            </button>
        </div>`;
}

const LANDING_CLEAR_HTML = `<button class="field-search__clear" onclick="setLandingSearch('')" aria-label="Clear search"><i class="fas fa-times" aria-hidden="true"></i></button>`;

export function setLandingSearch(term) {
    if (currentTab === 'library') {
        // List-only re-render keeps the field (and the iOS keyboard) alive.
        filterEquipmentBySearch(term);
        syncLandingSearchField(term);
        return;
    }
    if (currentTab === 'gyms' && term.trim()) currentTab = 'catalog';
    setCatalogSearch(term);
}
if (typeof window !== 'undefined') window.setLandingSearch = setLandingSearch;

/** Keep the field's value and its clear button in step without rebuilding it. */
function syncLandingSearchField(term) {
    const wrap = document.querySelector('.equip-landing-search__field');
    if (!wrap) return;
    const input = wrap.querySelector('input');
    if (input && input.value !== term) input.value = term;
    const clear = wrap.querySelector('.field-search__clear');
    wrap.classList.toggle('field-search--with-clear', !!term);
    if (term && !clear) wrap.insertAdjacentHTML('beforeend', LANDING_CLEAR_HTML);
    if (!term && clear) clear.remove();
    if (!term) input?.focus();
}

/**
 * Format a large count like 1364 as "1.3k" for the tab pill.
 */
function formatCount(n) {
    if (n < 1000) return String(n);
    return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k';
}

/**
 * Render the My gyms tab — stat strip + orphan banner + gym cards.
 */
function renderMyGymsTab() {
    const stats = computeGymStats();
    const unlinked = getUnlinkedActive();
    const n = unlinked.length;

    // The whole row is the tap target (Landing v2 — not just "Review →").
    const scanBannerHTML = n > 0 ? `
        <button class="scan-banner eq-rise" onclick="reviewDiscoveredEquipment()">
            <i class="fas fa-circle-exclamation scan-banner__icon" aria-hidden="true"></i>
            <span class="scan-banner__text">${n} name${n === 1 ? '' : 's'} from your history ${n === 1 ? "isn't" : "aren't"} in your library</span>
            <span class="scan-banner__link">Review →</span>
        </button>
    ` : '';

    const addGymBtn = `
        <button class="add-gym-btn" onclick="addGymPrompt()">
            <i class="fas fa-plus"></i> Add a gym
        </button>
    `;

    if (stats.length === 0) {
        return scanBannerHTML + `
            <div class="empty-state-compact">
                <i class="fas fa-map-marker-alt"></i>
                <p>No gyms saved yet</p>
                <p class="empty-state-hint">Add one now, or it saves automatically when you start a workout there.</p>
                ${addGymBtn}
            </div>
        `;
    }

    // Kick off background reverse-geocoding for any gym with lat/long but no
    // saved address. Non-blocking — the cards render now with
    // no subtitle and refresh when the address resolves.
    backfillGymAddresses(stats);

    // Landing v2 §2 — the gym you're at is the hero, and isn't repeated below.
    const current = stats.find((g) => g.isCurrent) || null;
    const others = current ? stats.filter((g) => g !== current) : stats;
    const label = current && others.length ? '<div class="group-label gym-card-list__label eq-rise">Other gyms</div>' : '';
    return `<div id="gym-status" role="status">${gymStatusHTML()}</div>` + scanBannerHTML + `
        <div class="gym-card-list">
            ${current ? renderGymHero(current) : ''}
            ${label}
            ${others.length ? `<div class="group">${others.map(renderGymCard).join('')}</div>` : ''}
        </div>
        ${addGymBtn}
    `;
}

/** "3 machines" are yours; "3 listed" are what others added. */
const gymCountLabel = ({ count, listed }) => (listed ? 'listed' : `machine${count === 1 ? '' : 's'}`);

/** Type-mix bar: one segment per equipment type, sized by its count. */
function gymMixBarHTML(gym) {
    // Mix segments carry their proportion as a data attribute. Inline `style=`
    // would blow the design-audit budget; instead applyGymMixBarFlex() walks
    // the rendered DOM and sets `element.style.flexGrow` (allowed per the
    // truly-dynamic-values exception in CLAUDE.md design rule #8).
    const segs = gym.typeMix.length > 0
        ? gym.typeMix.map((m) =>
            `<div class="gym-card__mix-seg gym-card__mix-seg--${slugType(m.type)}" data-mix-flex="${m.count}"></div>`
        ).join('')
        : '<div class="gym-card__mix-seg gym-card__mix-seg--other" data-mix-flex="1"></div>';
    return `<div class="gym-card__mix gym-card__mix--hero" aria-hidden="true">${segs}</div>`;
}

/**
 * Landing v2 §2 — the current gym's hero: "You're here", the machine count,
 * the type mix with its legend, and two doors: View machines and Add machine
 * (quick-add bound to this gym — it doesn't also open the gym).
 */
function renderGymHero(gym) {
    const openArg = gym.id ? `'${escapeJsArg(gym.id)}'` : `null, '${escapeJsArg(gym.name)}'`;
    const legend = gym.typeMix.slice(0, 4).map((m) => `
        <span class="gym-card__legend-item">
            <span class="gym-card__legend-dot gym-card__legend-dot--${slugType(m.type)}"></span>
            <span class="gym-card__legend-label">${escapeHtml(typeShortLabel(m.type))}</span>
            <span class="gym-card__legend-count">${m.count}</span>
        </span>
    `).join('');
    return `
        <div class="gym-hero eq-rise" data-gym-card onclick="openGymDetail(${openArg})">
            <div class="gym-hero__eyebrow">
                <i class="fas fa-location-dot" aria-hidden="true"></i>You're here
                ${gym.locationStr ? `<span class="gym-hero__city">· ${escapeHtml(gym.locationStr)}</span>` : ''}
            </div>
            <div class="gym-hero__name">${escapeHtml(gym.name)}</div>
            <div class="gym-hero__count-line">
                <span class="gym-hero__count">${gym.count || gym.listed}</span>
                <span class="gym-hero__count-label">${gymCountLabel(gym)}</span>
                ${gym.lastVisit ? `<span class="gym-hero__visited">Visited ${escapeHtml(formatRelative(gym.lastVisit))}</span>` : ''}
            </div>
            ${gymMixBarHTML(gym)}
            <div class="gym-card__legend gym-hero__legend">${legend}</div>
            <div class="gym-hero__actions">
                <button class="gym-hero__action" onclick="event.stopPropagation(); openGymDetail(${openArg})">View machines</button>
                <button class="gym-hero__action gym-hero__action--add" onclick="event.stopPropagation(); openQuickAddSheet('${escapeJsArg(gym.name)}')">
                    <i class="fas fa-plus" aria-hidden="true"></i> Add machine
                </button>
            </div>
        </div>
    `;
}

/**
 * Pre-create a gym by name (Phase 8a) — closes the chicken-and-egg where gyms
 * only existed as a side effect of GPS-stamping a workout, so you couldn't set
 * one up to tag equipment to it before training there. Name-only; GPS gets
 * stamped naturally on the first workout at that gym.
 */
/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function addGymPrompt(...args) {
    return once('gym-add-prompt', () => addGymPromptNow(...args));
}

// UD-5 — one add-gym flow (GPS, address or map → name) for every door; the
// name-only prompt that lived here made gyms without a pin.
async function addGymPromptNow() {
    if (typeof window.detectAndAddLocation === 'function') await window.detectAndAddLocation();
}

/**
 * For any gym lacking an `address` but carrying lat/long, fetch a city/state
 * via Nominatim and persist back to the location doc. Throttled internally by
 * the geocoding module (1 req/sec, single in-flight queue, in-memory cached).
 */
function backfillGymAddresses(stats) {
    for (const gym of stats) {
        if (!gym.id) continue;
        const loc = allLocations.find((l) => l.id === gym.id);
        if (!loc) continue;
        if (loc.address) continue;
        if (loc._geocodeAttempted) continue;
        if (loc.latitude == null || loc.longitude == null) continue;

        loc._geocodeAttempted = true;
        reverseGeocode(loc.latitude, loc.longitude)
            .then(async (res) => {
                if (!res || !res.displayString) return;
                try {
                    await getManager().updateLocation(loc.id, { address: res.displayString });
                    loc.address = res.displayString;
                    // Re-render if we're still on My gyms so the new address shows up
                    if (currentTab === 'gyms' && !currentGymDetail && !currentBrandCatalog) {
                        renderEquipmentLibrary();
                    }
                } catch (err) {
                    console.warn('Failed to persist geocoded address:', err);
                }
            })
            .catch((err) => console.warn('Geocode failed:', err));
    }
}

/**
 * Compute per-gym summary stats: machine count, type mix, lastVisit, isCurrent.
 * Combines legacy `equipment.locations[]` (each equipment doc carries gym names)
 * with the new `location.equipment[]` catalog refs introduced by Phase 0.
 */
function computeGymStats() {
    const currentGym = getSessionGym();

    // Union of all gym names: saved location docs + any gym name referenced
    // by an equipment record's `locations[]` (covers gyms that have equipment
    // but no canonical location doc yet — common before locations were added
    // as first-class).
    const gymNames = new Set();
    allLocations.forEach((loc) => gymNames.add(loc.name));
    allEquipment.forEach((eq) => (eq.locations || []).forEach((l) => l && gymNames.add(l)));

    const locByName = new Map(allLocations.map((l) => [l.name, l]));

    const stats = [];
    for (const name of gymNames) {
        if (isGymBeingDeleted(name)) continue;
        const loc = locByName.get(name);
        const gymId = loc?.id || null;

        // The same rule as the gym's own page, so the card and the list agree.
        const atGym = machinesAtGym(allEquipment, { name, id: gymId });

        const listings = listedAt.get(loc?.sharedGymId);
        const all = listings ? machinesListed(atGym, listings, { hidden: loc.hiddenMachines, exercisesOf: () => [] }) : atGym;

        const typeCounts = new Map();
        const bump = (type) => {
            const t = type || 'Other';
            typeCounts.set(t, (typeCounts.get(t) || 0) + 1);
        };
        all.forEach((e) => bump(e.equipmentType));

        const typeMix = [...typeCounts.entries()]
            .map(([type, count]) => ({ type, count }))
            .sort((a, b) => b.count - a.count);

        // The place in words, once the reverse-geocoder has it; the meta line
        // skips it until then.
        const locationStr = loc?.address || null;

        stats.push({
            name,
            locationStr,
            lastVisit: loc?.lastVisit || null,
            count: atGym.length ? all.length : 0,
            listed: atGym.length ? 0 : all.length, // none of yours yet, but others listed some
            typeMix,
            isCurrent: !!currentGym && currentGym === name,
            id: gymId,
        });
    }

    // Sort: current gym first, then by count desc, then alphabetical
    stats.sort((a, b) => {
        if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
        if (b.count !== a.count) return b.count - a.count;
        return a.name.localeCompare(b.name);
    });

    return stats;
}

/**
 * One gym in the list (Landing v2 §2): name + meta, the machine count with
 * its label.
 */
function renderGymCard(gym) {
    // Only include parts we actually have — never fall back to a "no address"
    // placeholder when the data isn't there.
    const metaParts = [
        gym.locationStr,
        gym.lastVisit ? `Last visit ${formatRelative(gym.lastVisit)}` : null,
    ].filter(Boolean).join(' · ');

    const onclickArg = gym.id ? `'${escapeJsArg(gym.id)}'` : `null, '${escapeJsArg(gym.name)}'`;

    return `
        <button class="gym-card${gym.isCurrent ? ' is-here' : ''} eq-rise" data-gym-card
                onclick="openGymDetail(${onclickArg})"
                aria-label="${escapeAttr(gym.name)}, ${gym.count || gym.listed} ${gymCountLabel(gym)}${gym.isCurrent ? ', you are here' : ''}">
            <div class="gym-card__head">
                <div class="gym-card__info">
                    <span class="gym-card__name">${escapeHtml(gym.name)}${gym.isCurrent ? '<span class="gym-card__here-pill">Here</span>' : ''}</span>
                    ${metaParts ? `<span class="gym-card__meta">${escapeHtml(metaParts)}</span>` : ''}
                </div>
                <span class="gym-card__count-block">
                    <span class="gym-card__count">${gym.count || gym.listed}</span>
                    <span class="gym-card__count-label">${gymCountLabel(gym)}</span>
                </span>
                <i class="fas fa-chevron-right gym-card__chev" aria-hidden="true"></i>
            </div>
        </button>
    `;
}

/** All machines: the sorting, the muscle pictures, then the list. */
function renderLibraryTab() {
    return `${machineToolsHTML()}<div class="machine-list" id="equip-lib-list-wrap"></div>`;
}

/** What the search, gym and muscle leave, with how many and the gym menu above it. */
function libraryListHTML(sortOf) {
    if (!allEquipment.length && !currentSearchTerm) {
        return `
            <div class="empty-state-compact">
                <i class="fas fa-wrench"></i>
                <p>No machines yet</p>
                <p class="empty-state-hint">Machines are saved as you log sets on them — or type one in the search to add it.</p>
            </div>`;
    }
    const gyms = [...new Set(allEquipment.flatMap((eq) => eq.locations || []))].filter(Boolean);
    if (currentLocationFilter && !gyms.includes(currentLocationFilter)) currentLocationFilter = null;

    let machines = searchMachines(allEquipment, currentSearchTerm);
    if (currentLocationFilter) machines = machinesAtGym(machines, { name: currentLocationFilter });
    // With nothing picked, the ones without an exercise are under Tidy up at the end.
    const everything = !currentSearchTerm && !currentLocationFilter && !libraryPick.part;
    if (everything) machines = machines.filter((eq) => eq.exerciseTypes?.length);

    const { groups, count } = groupMachines(machines, {
        sortOf, by: machineSort(), pick: libraryPick, atGym: !!currentLocationFilter,
    });
    const gymMenu = gyms.length > 1 ? `
        <button type="button" class="machine-list__gym" onclick="openMachineGymMenu()" aria-haspopup="dialog">
            <span>${escapeHtml(currentLocationFilter || 'All gyms')}</span> <i class="fas fa-chevron-down" aria-hidden="true"></i>
        </button>` : '';
    return searchAddRowHTML()
        + `<div class="machine-list__top"><span>${machineCountText(count, libraryPick)}</span>${gymMenu}</div>`
        + machineGroupsHTML(groups)
        + (everything ? renderTidyUp() : '');
}

/** "All gyms": pick one, or all of them again. */
export function openMachineGymMenu() {
    openGymPickerSheet({
        title: 'Show machines at',
        gyms: [...new Set(allEquipment.flatMap((eq) => eq.locations || []))].filter(Boolean),
        currentGym: getSessionLocation(),
        allLabel: 'All gyms',
        onSelect: (gym) => filterEquipmentByLocation(gym || null),
    });
}
if (typeof window !== 'undefined') window.openMachineGymMenu = openMachineGymMenu;

/**
 * Machines no exercise is linked to, folded away at the end of the list. They
 * can't be offered in a workout, but nothing is wrong with leaving them.
 */
function renderTidyUp() {
    const loose = unmappedEquipment(allEquipment);
    if (!loose.length) return '';
    return `
        <details class="eq-tidy">
            <summary>Tidy up (${loose.length})</summary>
            <p class="eq-tidy__hint">${loose.length === 1 ? 'This machine has' : 'These machines have'} no exercise yet, so workouts can't offer ${loose.length === 1 ? 'it' : 'them'}. Tap one to link an exercise.</p>
            <div class="group">${loose.map((u) => `
                <div class="row-card" onclick="discoveryOpenUnmapped('${escapeJsArg(u.id)}')" role="button" tabindex="0">
                    <div class="row-card__content">
                        <div class="row-card__title">${u.name ? escapeHtml(u.name) : 'Unnamed machine'}</div>
                        <div class="row-card__subtitle">${u.reason === 'no name' ? 'No name' : 'No exercise yet'}</div>
                    </div>
                    <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
                </div>`).join('')}</div>
        </details>
    `;
}

export function discoveryOpenUnmapped(id) {
    if (id) openEquipmentDetail(id);
}

/**
 * Render the Catalog tab — sticky search at the top, then either the brand
 * tile grid + "Popular at <gym>" (default) or flat search results when the
 * user is typing.
 */
function renderCatalogTab() {
    const term = catalogSearchTerm.trim();
    const catalog = getCatalogSync();

    // Search mode — flat machine results across all brands
    if (term) {
        return renderCatalogSearchResults(catalog, term);
    }

    // Browse mode — brand tile grid + popular-at-current-gym
    const tilesHTML = catalog.map((brand) => {
        const lineCount = brand.lines?.length || 0;
        const machineCount = (brand.lines || []).reduce((s, l) => s + (l.machines?.length || 0), 0);
        return `
            <button class="brand-tile" onclick="openBrandCatalog('${escapeJsArg(brand.slug)}')">
                <div class="brand-tile__name">${escapeHtml(brand.name)}</div>
                <div class="brand-tile__meta">${lineCount} line${lineCount !== 1 ? 's' : ''} · ${machineCount}</div>
            </button>
        `;
    }).join('');

    const currentGym = getSessionLocation();
    const popularHTML = currentGym ? renderPopularAtGym(currentGym) : '';

    return `
        <div class="brand-tile-grid">${tilesHTML}</div>
        ${popularHTML}
    `;
}

/**
 * Render flat catalog search results — machines that match `term` across
 * name, brand, line, body-part, or type. Grouped by body part to keep dense
 * lists scannable.
 */
function renderCatalogSearchResults(catalog, term) {
    const all = catalog.flatMap((brand) => (brand.lines || []).flatMap((line) => (line.machines || []).map((machine) => ({
        brand,
        line,
        machine,
        type: machine.type || line.type || 'Other',
    }))));
    const matches = findMachines(all, term, (m) => `${m.brand.name} ${m.line.name} ${m.machine.name} ${m.machine.bodyPart || ''} ${m.type}`);

    if (matches.length === 0) {
        return `<div class="empty-state-compact catalog-search__empty">
            <i class="fas fa-search"></i>
            <p>No matches for "${escapeHtml(term)}"</p>
            <p class="empty-state-hint">Try a brand name, machine type, or body part.</p>
        </div>`;
    }

    // Group by body part for scannability
    const grouped = new Map();
    for (const m of matches) {
        const bp = m.machine.bodyPart || 'Multi-Use';
        if (!grouped.has(bp)) grouped.set(bp, []);
        grouped.get(bp).push(m);
    }

    const groupsHTML = BODY_PART_ORDER
        .filter((bp) => grouped.has(bp))
        .map((bp) => {
            const items = grouped.get(bp);
            const config = BODY_PART_CONFIG[bp] || BODY_PART_CONFIG['Multi-Use'];
            const rowsHTML = items.map((m) => {
                const typeInfo = EQUIPMENT_TYPE_ICONS[m.type] || EQUIPMENT_TYPE_ICONS.Other;
                const typeColorClass = `equip-row__icon--${slugType(m.type)}`;
                const owned = findOwnedForCatalogMachine(m.machine);
                const onClick = owned
                    ? `openEquipmentDetail('${escapeJsArg(owned.id)}')`
                    : `openCatalogMachine('${escapeJsArg(m.machine.id)}')`;
                return `
                    <div class="row-card row-card--flat equip-row equip-row--compact" onclick="${onClick}">
                        <div class="equip-row__icon ${typeColorClass}">
                            <i class="fas ${typeInfo.icon}"></i>
                        </div>
                        <div class="equip-row__info">
                            <div class="equip-row__name">${escapeHtml(m.machine.name)}</div>
                            <div class="equip-row__meta">${owned ? 'In your machines' : `${escapeHtml(m.brand.name)} · ${escapeHtml(m.line.name)}`}</div>
                        </div>
                        <span class="equip-row__type-pill ${typeColorClass}">${escapeHtml(m.type)}</span>
                        <i class="fas ${owned ? 'fa-pen' : 'fa-chevron-right'} equip-row__last" aria-hidden="true" title="${owned ? 'Owned — edit' : 'Open / add to library'}"></i>
                    </div>
                `;
            }).join('');
            return `
                <div class="group-label group-label--band">
                    <i class="${config.icon}"></i>
                    <span class="group-label__name">${escapeHtml(bp)}</span>
                    <span class="group-label__count">${items.length}</span>
                </div>
                ${rowsHTML}
            `;
        }).join('');

    return `
        <div class="catalog-search__summary">${matches.length} match${matches.length !== 1 ? 'es' : ''} across ${grouped.size} body part${grouped.size !== 1 ? 's' : ''}</div>
        <div class="equip-lib-list">${groupsHTML}</div>
    `;
}

/**
 * Update the Catalog tab search term. Preserves keyboard focus + caret on the
 * search input across re-renders so typing isn't interrupted.
 */
export function setCatalogSearch(term) {
    catalogSearchTerm = term;
    renderEquipmentLibrary();
    // Restore focus + caret on the search input after re-render
    const input = document.getElementById('equip-landing-search-input');
    if (input && document.activeElement !== input) {
        input.focus();
        const len = input.value.length;
        try { input.setSelectionRange(len, len); } catch { /* ignore */ }
    }
}

/**
 * Render the "Popular at <gym>" section — top equipment at the current gym
 * sorted by descending use count across workout history.
 */
function renderPopularAtGym(gymName) {
    const equipAtGym = allEquipment.filter((e) => (e.locations || []).includes(gymName));
    if (equipAtGym.length === 0) return '';

    // Sort by lastUsed desc (proxy for popular until we count workouts)
    const top = [...equipAtGym]
        .sort((a, b) => String(b.lastUsed || '').localeCompare(String(a.lastUsed || '')))
        .slice(0, 8);

    const rowsHTML = top.map((eq) => {
        const typeInfo = EQUIPMENT_TYPE_ICONS[eq.equipmentType] || EQUIPMENT_TYPE_ICONS.Other;
        const typeColorClass = `equip-row__icon--${(eq.equipmentType || 'Other').toLowerCase()}`;
        const displayName = eq.function || eq.name || '—';
        return `
            <div class="row-card row-card--flat equip-row equip-row--compact" onclick="openEquipmentDetail('${escapeJsArg(eq.id)}')">
                <div class="equip-row__icon ${typeColorClass}">
                    <i class="fas ${typeInfo.icon}"></i>
                </div>
                <div class="equip-row__info">
                    <div class="equip-row__name">${escapeHtml(displayName)}</div>
                    <div class="equip-row__meta">${escapeHtml(eq.brand || 'Unknown')}${eq.line ? ' · ' + escapeHtml(eq.line) : ''}</div>
                </div>
                <span class="equip-row__last">${eq.lastUsed ? formatRelative(eq.lastUsed, { dense: true }) : ''}</span>
            </div>
        `;
    }).join('');

    return `
        <div class="popular-at-gym">
            <div class="popular-at-gym__head">
                <i class="fas fa-map-marker-alt"></i>
                Popular at ${escapeHtml(gymName)}
            </div>
            ${rowsHTML}
        </div>
    `;
}

/**
 * Convert an equipment type name to a CSS class slug ("Plate-Loaded" → "plate-loaded").
 */
function slugType(type) {
    return String(type || 'Other').toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/**
 * Short legend label for an equipment type. Keeps the legend compact.
 */
function typeShortLabel(type) {
    const map = {
        'Plate-Loaded': 'Plate',
        Selectorized: 'Stack',
        Machine: 'Machine',
        Cable: 'Cable',
        Rack: 'Rack',
        Bench: 'Bench',
        Cardio: 'Cardio',
        Barbell: 'Barbell',
        Dumbbell: 'Dumbbell',
        Bodyweight: 'Body',
        Other: 'Other',
    };
    return map[type] || 'Other';
}

/**
 * Format an ISO timestamp as a relative time like "3d" / "2 wk" / "1 mo".
 */
/**
 * Compute Pocket Inventory machine-detail stat-grid values: total sessions,
 * heaviest PR across all exercises this equipment supports, and the relative
 * lastUsed timestamp.
 */
export function computeEquipmentDetailStats(equipment) {
    const workouts = Array.isArray(AppState.workouts) ? AppState.workouts : [];
    const eqName = equipment.name;
    let sessions = 0;
    for (const w of workouts) {
        const exs = w.exercises || {};
        // Match by stable id OR name — old workouts keep the old name after a
        // rename, but their backfilled equipmentId still points here.
        const hit = Object.keys(exs).some((k) =>
            exs[k]?.equipment === eqName || exs[k]?.equipmentId === equipment.id);
        if (hit) sessions += 1;
    }

    let pr = null;
    const exTypes = Array.isArray(equipment.exerciseTypes) ? equipment.exerciseTypes : [];
    for (const exName of exTypes) {
        // id-first — the PR store is id-keyed for most machines now.
        const prs = getExercisePRs(exName, eqName, equipment.id);
        if (!prs || !prs.maxWeight) continue;
        // Compared in lb: one exercise's record can be in kg, another's in lb.
        if (!pr || inLbs(prs.maxWeight.weight, prs.maxWeight.unit) > inLbs(pr.weight, pr.unit)) {
            pr = { weight: prs.maxWeight.weight, reps: prs.maxWeight.reps, unit: prs.maxWeight.unit, exercise: exName };
        }
    }

    return {
        sessions,
        pr,
        lastRel: equipment.lastUsed ? formatRelative(equipment.lastUsed, { dense: true }) : '',
    };
}

/** Redraw the list and leave the search field alone, so the phone's keyboard stays up. */
function renderEquipmentLibraryList() {
    const wrap = document.getElementById('equip-lib-list-wrap');
    if (!wrap) { renderEquipmentLibrary(); return; }
    const sortOf = exerciseSorter(AppState.exerciseDatabase || []);
    libraryPick = drawMachineTools(allEquipment, sortOf, libraryPick, 'filterEquipmentByMuscle', 'filterEquipmentByOneMuscle');
    wrap.innerHTML = libraryListHTML(sortOf);
}

/** The add plan for what's typed in the search (the workout picker's planner). */
function planSearchAdd() {
    return planInlineEquipment({
        query: currentSearchTerm,
        gymName: getSessionGym(),
        unit: AppState.globalUnit || 'lbs',
        owned: allEquipment,
        catalog: getCatalogSync(),
        createdVia: 'equipment-search',
    });
}

/**
 * UD-5 — the search IS the add: when what's typed isn't a machine you have,
 * the first row offers to add it (at the gym you're at). Identity details
 * (brand / line / function) are refined on the machine's page afterwards.
 */
function searchAddRowHTML() {
    if ((currentSearchTerm || '').trim().length < 2) return '';
    const plan = planSearchAdd();
    if (plan.action !== 'create') return '';
    const gym = getSessionGym();
    return `
        <div class="row-card equip-search-add" onclick="addMachineFromSearch()" role="button" tabindex="0">
            <div class="row-card__icon"><i class="fas fa-plus" aria-hidden="true"></i></div>
            <div class="row-card__content">
                <div class="row-card__title">Add “${escapeHtml(plan.doc.name)}”${gym ? ` at ${escapeHtml(gym)}` : ''}</div>
                <div class="row-card__subtitle">${escapeHtml(plan.doc.equipmentType || 'Machine')}${plan.similar ? ` · you have ${escapeHtml(plan.similar.equipment?.name || 'a similar one')}` : ''}</div>
            </div>
        </div>`;
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function addMachineFromSearch() {
    return once('equipment-search-add', async () => {
        const plan = planSearchAdd();
        if (plan.action === 'invalid') { showNotification(plan.error, 'warning'); return; }
        if (plan.action === 'use-existing') { await openEquipmentDetail(plan.existing.id); return; }
        const eq = await getManager().getOrCreateEquipment(plan.doc.name, { ...plan.doc, knownEquipment: allEquipment });
        if (!eq) { showNotification("Couldn't add that machine — try again", 'error'); return; }
        if (!allEquipment.some((e) => e.id === eq.id)) allEquipment.push(eq);
        currentSearchTerm = '';
        const gym = getSessionGym();
        showNotification(`${eq.name} added${gym ? ` at ${gym}` : ''}`, 'success', 2000);
        await openEquipmentDetail(eq.id);
    });
}
if (typeof window !== 'undefined') window.addMachineFromSearch = addMachineFromSearch;

export function filterEquipmentByLocation(location) {
    currentLocationFilter = location;
    renderEquipmentLibraryList();
}

/** A body part on All machines ('' = all). */
export function filterEquipmentByMuscle(part) {
    libraryPick = pickPart(libraryPick, part);
    renderEquipmentLibraryList();
}

/** One muscle inside it. */
export function filterEquipmentByOneMuscle(muscle) {
    libraryPick = pickMuscle(libraryPick, muscle);
    renderEquipmentLibraryList();
}
if (typeof window !== 'undefined') {
    window.filterEquipmentByMuscle = filterEquipmentByMuscle;
    window.filterEquipmentByOneMuscle = filterEquipmentByOneMuscle;
}

export function filterEquipmentBySearch(term) {
    currentSearchTerm = term;
    // CRITICAL: only re-render the results list, NOT the search input.
    // Previously this called renderEquipmentLibrary() which rebuilt the
    // entire DOM including the input, blowing away focus on every keystroke.
    // On iOS that closed the keyboard between characters, making the search
    // unusable.
    renderEquipmentLibraryList();
}

// ===================================================================
// EQUIPMENT DETAIL VIEW
// ===================================================================

export async function openEquipmentDetail(equipmentId, { fromElsewhere = false } = {}) {
    if (fromElsewhere) _detailFromElsewhere = true;
    // Find equipment from cache or reload
    let equipment = allEquipment.find(e => e.id === equipmentId);
    if (!equipment) {
        allEquipment = await getManager().getUserEquipment();
        equipment = allEquipment.find(e => e.id === equipmentId);
    }
    if (!equipment) {
        // Land on the list, not on whatever was (or wasn't) painted — a
        // skeleton or an empty container read as "a blank page" (9/29).
        showNotification('That machine is gone', 'error');
        restoreEquipmentLibraryListView();
        return;
    }

    const typeInfo = EQUIPMENT_TYPE_ICONS[equipment.equipmentType] || EQUIPMENT_TYPE_ICONS.Other;
    const exercises = (equipment.exerciseTypes || []).map(name => ({
        name,
        // LB-4 — "Glutes · Hinge": this machine decides the movement (a back
        // extension on a 45° bench is a hinge).
        labels: labelLine(name, { library: AppState.exerciseDatabase || [], equipment }),
    }));
    const listed = listedExercisesFor(equipment);
    const locations = equipment.locations || [];
    const notes = equipment.notes || '';

    const container = document.getElementById('equipment-library-content');
    if (!container) return;

    // Update the static header for detail view (page-header BEM structure).
    // Selector was previously .equip-lib-header which never matched any real
    // element — fixed to target the canonical .page-header in index.html.
    const section = document.getElementById('equipment-library-section');
    const staticHeader = section?.querySelector('.page-header');
    // One exit only: back. The old "Done" button was a second exit dressed as
    // a save action — everything on this page autosaves, so it lied twice.
    // The hero owns the name; the header stays generic (no truncated repeat).
    if (staticHeader) {
        staticHeader.innerHTML = `
            <div class="page-header__left">
                <button class="page-header__back" onclick="backToEquipmentList()" aria-label="Back">
                    <i class="fas fa-chevron-left"></i>
                </button>
                <div class="page-header__title">${gearWord(equipment, true)}</div>
            </div>
        `;
        staticHeader.dataset.mutated = '1';
    }

    const currentType = equipment.equipmentType || 'Other';
    const heroFunction = equipment.function || equipment.name || '—';
    const heroSubtitleParts = [equipment.brand, equipment.line].filter(Boolean);
    const heroSubtitle = heroSubtitleParts.join(' · ');
    const heroTypeClass = `equip-row__icon--${currentType.toLowerCase()}`;

    // Compute Pocket Inventory stat grid values (Sessions / PR / Last).
    const detailStats = computeEquipmentDetailStats(equipment);
    const sessionGym = getSessionLocation();

    // Preserve scroll across in-place re-renders so a sheet save doesn't fling
    // the page back to the top — the old full-innerHTML reset's worst tic.
    // A machine opened from a list starts at its top, and Back returns to the row.
    const shown = container.querySelector('.equipment-detail');
    if (!shown) _listScrollTop = container.scrollTop;
    const prevScroll = shown?.dataset.equipmentId === equipmentId ? container.scrollTop : 0;

    // PR in the user's display unit, honestly labeled — the raw stored number
    // could be kg shown to an lbs user with no unit at all.
    let prVal = '—';
    let prSub = '';
    if (detailStats.pr) {
        const dw = displayWeight(detailStats.pr.weight, detailStats.pr.unit || 'lbs', AppState.globalUnit || 'lbs');
        prVal = `${dw.value} <span class="detail-stat-grid__unit">${unitLabel(dw.label)}</span>`;
        prSub = `<div class="detail-stat-grid__sub">× ${detailStats.pr.reps} reps</div>`;
    }

    container.innerHTML = `
        <div class="equipment-detail" data-equipment-id="${escapeAttr(equipmentId)}">
            <div class="equip-detail-body">
                <!-- 1. HERO — text-first (V3 crisp pass): the name is the hero, not a
                     type glyph. Identity editing lives behind ONE explicit button. -->
                <div class="equip-detail-hero">
                    <div class="equip-detail-hero__info">
                        <div class="equip-detail-hero__name">${escapeHtml(heroFunction)}</div>
                        ${heroSubtitle ? `<div class="equip-detail-hero__subtitle">${escapeHtml(heroSubtitle)}</div>` : ''}
                        <div class="equip-detail-hero__chips">
                            <span class="equip-detail-hero__type-pill ${heroTypeClass}"><i class="fas ${typeInfo.icon}" aria-hidden="true"></i> ${escapeHtml(currentType)}</span>
                            ${BASE_WEIGHT_TYPES.includes(currentType) ? `
                            <button class="chip chip--sm"
                                    onclick="openEquipmentBaseWeightSheet('${escapeJsArg(equipmentId)}')"
                                    aria-haspopup="dialog" aria-label="Edit starting weight">
                                Starting weight ${equipment.baseWeight || 0} ${unitLabel(equipment.baseWeightUnit || 'lbs')}
                            </button>` : ''}
                        </div>
                    </div>
                    <button class="btn btn-sm btn-secondary"
                            onclick="openEquipmentIdentitySheet('${escapeJsArg(equipmentId)}')"
                            aria-haspopup="dialog" aria-label="Edit its name and kind">Edit</button>
                </div>

                <!-- 2. STAT STRIP — Sessions / PR / Last used -->
                <div class="detail-stat-grid">
                    <div class="detail-stat-grid__card">
                        <div class="detail-stat-grid__label">Sessions</div>
                        <div class="detail-stat-grid__value">${detailStats.sessions}</div>
                    </div>
                    <div class="detail-stat-grid__card">
                        <div class="detail-stat-grid__label">PR</div>
                        <div class="detail-stat-grid__value">${prVal}</div>
                        ${prSub}
                    </div>
                    <div class="detail-stat-grid__card">
                        <div class="detail-stat-grid__label">Last used</div>
                        <div class="detail-stat-grid__value">${detailStats.lastRel || '—'}</div>
                    </div>
                </div>

                ${machineFindsHTML(equipment)}

                <!-- 3. LOCATIONS — quiet rows; remove is the row's ONE real action -->
                <div class="sec-head">
                    <h4>Gyms <span class="count">${locations.length}</span></h4>
                    <button class="sec-head__action" onclick="addEquipmentLocation('${escapeJsArg(equipmentId)}')">+ Add</button>
                </div>
                ${locations.length ? `<div class="group">${locations.map((loc) => `
                    <div class="row-card row-card--static">
                        <div class="row-card__content"><div class="row-card__title">${escapeHtml(loc)}</div></div>
                        ${sessionGym === loc ? '<span class="gym-card__here-pill">Here</span>' : ''}
                        <button type="button" class="btn-icon"
                                onclick="removeEquipmentLocation('${escapeJsArg(equipmentId)}', '${escapeJsArg(loc)}')"
                                aria-label="Remove from ${escapeAttr(loc)}">
                            <i class="fas fa-times" aria-hidden="true"></i>
                        </button>
                    </div>`).join('')}</div>` : '<div class="empty-state-compact"><p>Not at a gym yet</p></div>'}

                <!-- 4. THIS MACHINE — its own footage only -->
                ${machineVideosHTML(equipment)}

                <!-- 5. USED FOR — row opens the per-exercise sheet; the picture opens
                     that exercise's "How to do it". The library's default video
                     isn't offered here: it can show a different machine. -->
                <div class="sec-head">
                    <h4>Used for <span class="count">${exercises.length} exercise${exercises.length !== 1 ? 's' : ''}</span></h4>
                    <button class="sec-head__action" onclick="assignExerciseToEquipment('${escapeJsArg(equipmentId)}')">+ Add</button>
                </div>
                ${exercises.length || listed ? `<div class="group">
                ${exercises.map(ex => `
                    <div class="row-card" role="button" tabindex="0"
                         onclick="openEquipmentExerciseSheet('${escapeJsArg(equipmentId)}', '${escapeJsArg(ex.name)}')" aria-haspopup="dialog">
                        <span class="equip-uf-pic" data-guide-pic="${escapeAttr(ex.name)}">${guideThumbHtml(ex.name)}</span>
                        <div class="row-card__content">
                            <div class="row-card__title">${escapeHtml(ex.name)}</div>
                            ${ex.labels ? `<div class="row-card__subtitle">${escapeHtml(ex.labels)}</div>` : ''}
                        </div>
                        <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
                    </div>
                `).join('')}
                ${listed ? `
                <button type="button" class="row-card" onclick="addListedExercises('${escapeJsArg(equipmentId)}')">
                    <div class="row-card__content">
                        <div class="row-card__title">Add ${escapeHtml(listed.exerciseTypes.join(', ').replace(/, ([^,]*)$/, ' and $1'))}</div>
                        <div class="row-card__subtitle">${listed.byName ? 'Going by its name' : 'What this machine is for, from the machine list'}</div>
                    </div>
                    <i class="fas fa-plus row-card__action" aria-hidden="true"></i>
                </button>` : ''}
                ${exercises.length ? `
                <button type="button" class="row-card" onclick="moveMachineToExercise('${escapeJsArg(equipmentId)}')">
                    <div class="row-card__content">
                        <div class="row-card__title">Move to a different exercise</div>
                        <div class="row-card__subtitle">If you logged the wrong exercise on it</div>
                    </div>
                    <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
                </button>` : ''}
                </div>` : '<div class="empty-state-compact"><p>No exercises yet. Tap “Add” to say what it\'s for.</p></div>'}

                <!-- 6. NOTES — inline (the one edit-often field on the page) -->
                <div class="sec-head"><h4>Notes</h4></div>
                <textarea class="field-input equip-notes"
                          placeholder="Setting 5 for chest fly, setting 8 for pushdown"
                          oninput="saveEquipmentNotes('${escapeJsArg(equipmentId)}', this.value)">${escapeHtml(notes)}</textarea>

                <!-- 7. DELETE — red words, like everything that throws something away -->
                <div class="equip-delete">
                    <button type="button" class="btn btn-danger btn-block"
                            onclick="deleteEquipmentFromLibrary('${escapeJsArg(equipmentId)}')">Delete ${gearWord(equipment)}</button>
                    <p>The workouts you logged on it stay in your history.</p>
                </div>
            </div>
        </div>
    `;

    container.scrollTop = prevScroll;
    hydrateGuidePics(container);
}

// ── What we found out about it (machine-finds.js) ──

const matchesToAsk = (equipment) => (['list', 'unsure'].some((no) => equipment.findsNo?.includes(no)) ? [] : listMatches(equipment, getCatalogSync()).fits);
const listedAs = (equipment) => resolveCatalogRef(equipment.catalogRef, getCatalogSync())?.machine || null;
const inMyUnit = (lb) => {
    const w = displayWeight(lb, 'lbs', AppState.globalUnit || 'lbs');
    return `${w.value} ${unitLabel(w.label)}`;
};
/** Nothing logged on it, also not in the workout that is open now. */
const neverLogged = (equipment, sessions) => sessions === 0
    && !Object.values(AppState.savedData?.exercises || {}).some((ex) => ex?.equipmentId === equipment.id || ex?.equipment === equipment.name);

/** Questions about which machine it is, what we found, and where from. '' when there's nothing to say. */
function machineFindsHTML(equipment) {
    if (!MACHINE_TYPES.includes(equipment.equipmentType)) return '';
    const id = escapeJsArg(equipment.id);
    const no = (what, label) => `
        <button type="button" class="btn-icon" onclick="sayNoToFind('${id}', '${escapeJsArg(what)}')" aria-label="${escapeAttr(label)}">
            <i class="fas fa-times" aria-hidden="true"></i>
        </button>`;
    const ask = matchesToAsk(equipment);
    const parts = [];
    if (ask.length) {
        const has = new Set(allEquipment.map((e) => e.catalogRef).filter(Boolean));
        parts.push(`
            <div class="sec-head"><h4>${ask.length > 1 ? 'Is it one of these?' : 'Is it this one?'}</h4></div>
            <div class="group">${ask.map(({ catalogRef, machine, line }) => `
                <div class="row-card row-card--static">
                    <div class="row-card__content" role="button" tabindex="0" onclick="pickListMachine('${id}', '${escapeJsArg(catalogRef)}')">
                        <div class="row-card__title">${escapeHtml(machine.name)}</div>
                        <div class="row-card__subtitle">${escapeHtml([
        has.has(catalogRef) ? 'You already have this one' : '',
        // How to tell it from the others by looking at it.
        machine.tell || line.name,
        machine.startingWeight?.lb > 0 ? `Starts at ${inMyUnit(machine.startingWeight.lb)}` : '',
    ].filter(Boolean).join(' · '))}</div>
                    </div>
                    ${machine.videos?.[0] ? `<button type="button" class="btn-icon" onclick="awShowFormVideo('${escapeJsArg(machine.videos[0])}', '${escapeJsArg(machine.name)}')" aria-label="Watch ${escapeAttr(machine.name)}">
                        <i class="fas fa-play" aria-hidden="true"></i>
                    </button>` : ''}
                </div>`).join('')}
                <button type="button" class="row-card" onclick="sayNoToFind('${id}', 'unsure')">
                    <div class="row-card__content"><div class="row-card__title">Not sure</div></div>
                </button>
                <button type="button" class="row-card" onclick="sayNoToFind('${id}', 'list')">
                    <div class="row-card__content"><div class="row-card__title">${ask.length > 1 ? 'None of these' : 'No, another one'}</div></div>
                </button>
            </div>`);
    }
    const unsure = !equipment.catalogRef && equipment.findsNo?.includes('unsure') && !equipment.findsNo.includes('list')
        && listMatches(equipment, getCatalogSync()).fits.length > 0;
    if (unsure) {
        parts.push(`<div class="group equip-finds"><button type="button" class="row-card" onclick="askWhichMachine('${id}')">
            <div class="row-card__content">
                <div class="row-card__title">Which one is it?</div>
                <div class="row-card__subtitle">Its starting weight and video depend on that</div>
            </div>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button></div>`);
    }
    const twin = twinOf(equipment, allEquipment);
    if (twin) {
        parts.push(`
            <div class="sec-head"><h4>Do you have it twice?</h4></div>
            <div class="group"><div class="row-card row-card--static">
                <div class="row-card__content" role="button" tabindex="0" onclick="openEquipmentDetail('${escapeJsArg(twin.id)}')">
                    <div class="row-card__title">${escapeHtml(twin.name)}</div>
                    <div class="row-card__subtitle">${twin.locations?.length ? `At ${escapeHtml(twin.locations.join(', '))}` : 'Not at a gym yet'}</div>
                </div>
                ${no(twin.id, "They're different machines")}
            </div></div>
            <p class="field-helper">If it's the same machine, add this gym to the one you use and delete the other. If not, tap the cross.</p>`);
    }
    const weight = weightFor(equipment, listedAs(equipment));
    const lookable = Config.ADMIN_UID === AppState.currentUser?.uid && !equipment.catalogRef && !ask.length && !unsure && !equipment.lookup
        && equipment.brand && equipment.brand !== 'Unknown'
        && (!machineVideos(equipment).length || (equipment.equipmentType === 'Plate-Loaded' && !(equipment.baseWeight > 0)));
    if (weight || lookable) {
        parts.push(`<div class="group equip-finds">${weight ? `
            <div class="row-card row-card--static">
                <div class="row-card__content" role="button" tabindex="0" onclick="takeFoundWeight('${id}')">
                    <div class="row-card__title">Use starting weight ${inMyUnit(weight.lb)}</div>
                    <div class="row-card__subtitle">${weight.from === 'list' ? 'From the machine list' : "From the maker's page"}${weight.perArmStated ? '' : ", which doesn't say if that's one arm or both"}</div>
                </div>
                ${no('weight', 'Leave the starting weight as it is')}
            </div>` : ''}${lookable ? `
            <button type="button" class="row-card" onclick="lookUpMachineOnline('${id}')">
                <div class="row-card__content">
                    <div class="row-card__title">Look it up online</div>
                    <div class="row-card__subtitle">It isn't in the machine list. We can search for a video, and for some makers the starting weight.</div>
                </div>
                <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
            </button>` : ''}</div>`);
    }
    const said = findsLine(equipment, listedAs(equipment));
    if (said) parts.push(`<p class="field-helper">${escapeHtml(said)}</p>`);
    return parts.join('');
}

/** Save fields on a machine and redraw its page. */
async function saveFinds(equipment, fields) {
    await updateDoc(doc(db, 'users', AppState.currentUser.uid, 'equipment', equipment.id), fields);
    // Whoever cached the machines (a workout, the picker) sees it too.
    [equipment, (AppState._cachedEquipment || []).find((e) => e.id === equipment.id)].forEach((e) => { if (e) Object.assign(e, fields); });
    if (document.querySelector('.equipment-detail')?.dataset.equipmentId === equipment.id) await openEquipmentDetail(equipment.id);
}

const withFinds = (equipmentId, fn) => once(`finds-${equipmentId}`, async () => {
    const equipment = allEquipment.find((e) => e.id === equipmentId);
    if (!equipment) return;
    try { await fn(equipment); } catch (error) {
        console.error('Error saving what was found about a machine:', error);
        showNotification("Couldn't save that. Try again", 'error');
    }
});

/** "It's this one": link it to the list and fill in what's still empty. Undo puts back exactly what was there. */
window.pickListMachine = (equipmentId, catalogRef) => withFinds(equipmentId, async (equipment) => {
    const hit = resolveCatalogRef(catalogRef, getCatalogSync());
    if (!hit?.machine || equipment.catalogRef) return;
    const facts = catalogMachineFacts(hit.machine, {
        libraryNames: (AppState.exerciseDatabase || []).map((ex) => ex.name || ex.machine).filter(Boolean),
        linked: equipment.exerciseTypes || [],
        unit: equipment.baseWeightUnit === 'kg' ? 'kg' : 'lbs',
    });
    const load = loadFields(equipment, hit.machine.type || hit.line?.type);
    const untouched = neverLogged(equipment, computeEquipmentDetailStats(equipment).sessions);
    if (!untouched) delete load.baseWeight; // logged sets count it
    const fresh = untouched && !((load.baseWeight ?? equipment.baseWeight) > 0);
    const pattern = equipment.pattern ? null : await catalogPatternForRef(catalogRef, AppState.equipmentCatalog);
    const mine = Object.fromEntries(Object.entries(equipment.exerciseVideos || {}).filter(([, url]) => url));
    const fields = {
        catalogRef,
        lookup: { state: 'list', on: getDateString() },
        ...load,
        ...(!equipment.line && lineToSay(hit.line, equipment) ? { line: lineToSay(hit.line, equipment) } : {}),
        ...(pattern ? { pattern } : {}),
        ...(facts.uses && !equipment.uses?.length ? { uses: facts.uses } : {}),
        ...(facts.listedFor ? { listedFor: facts.listedFor } : {}),
        ...(facts.exerciseTypes ? { exerciseTypes: facts.exerciseTypes } : {}),
        // Its own general video, if there is one, already shows for every exercise.
        ...(facts.exerciseVideos && !equipment.video ? { exerciseVideos: { ...facts.exerciseVideos, ...mine } } : {}),
        // Sets logged before would read differently with it, so then it is offered instead.
        ...(fresh && facts.baseWeight ? { baseWeight: facts.baseWeight, baseWeightUnit: equipment.baseWeightUnit === 'kg' ? 'kg' : 'lbs', startingWeight: facts.startingWeight } : {}),
    };
    const before = Object.fromEntries(Object.keys(fields).map((k) => [k, equipment[k]]));
    await saveFinds(equipment, fields);
    showNotification('Filled in from the machine list', 'success', 8000, { label: 'Undo', onClick: () => withFinds(equipmentId, async (eq) => {
        if (fields.baseWeight && !neverLogged(eq, computeEquipmentDetailStats(eq).sessions)) { showNotification('A set is logged on it now. Change it under Edit', 'info'); return; }
        await updateDoc(doc(db, 'users', AppState.currentUser.uid, 'equipment', equipmentId), Object.fromEntries(Object.entries(before).map(([k, v]) => [k, v === undefined ? deleteField() : v])));
        [eq, (AppState._cachedEquipment || []).find((e) => e.id === equipmentId)].forEach((e) => { if (e) Object.assign(e, before); });
        await openEquipmentDetail(equipmentId);
    }) });
});

/** The cross, "Not sure" or "None of these". The owner's machine then waits for an online search. */
window.sayNoToFind = (equipmentId, what) => withFinds(equipmentId, (equipment) => saveFinds(equipment, {
    findsNo: [...new Set([...(equipment.findsNo || []), what])],
    ...(what === 'list' && !equipment.lookup && Config.ADMIN_UID === AppState.currentUser?.uid ? { lookup: { state: 'waiting', on: getDateString() } } : {}),
}));

/** After "Not sure": show the choices again. */
window.askWhichMachine = (equipmentId) => withFinds(equipmentId, (equipment) => saveFinds(equipment, { findsNo: (equipment.findsNo || []).filter((no) => no !== 'unsure') }));

window.lookUpMachineOnline = (equipmentId) => withFinds(equipmentId, (equipment) => saveFinds(equipment, { lookup: { state: 'waiting', on: getDateString() } }));

/** Logged sets follow it, and Undo puts both back (starting-weight.js). */
window.takeFoundWeight = (equipmentId) => {
    const equipment = allEquipment.find((e) => e.id === equipmentId);
    const found = equipment && weightFor(equipment, listedAs(equipment));
    if (!found) return;
    const unit = AppState.globalUnit === 'kg' ? 'kg' : 'lbs';
    saveEquipmentBaseWeight({ equipmentId, weight: displayWeight(found.lb, 'lbs', unit).value, unit });
};

/** "Move to a different exercise" on the machine's page. */
window.moveMachineToExercise = (id) => moveMachineWorkouts({
    equipment: allEquipment.find((e) => e.id === id),
    // Its list of exercises changed on the server: read it again before redrawing.
    onDone: async () => {
        allEquipment = await getManager().getUserEquipment();
        if (document.querySelector('.equipment-detail')?.dataset.equipmentId === id) openEquipmentDetail(id);
    },
});

/** The machine's own footage, one row per video. '' when it has none. */
function machineVideosHTML(equipment) {
    const videos = machineVideos(equipment);
    if (!videos.length) return '';
    return `
        <div class="sec-head"><h4>This machine</h4></div>
        <div class="group">${videos.map(v => `
            <button type="button" class="row-card" onclick="awShowFormVideo('${escapeJsArg(v.url)}', '${escapeJsArg(equipment.name || 'This machine')}')">
                <div class="row-card__content">
                    <div class="row-card__title">Watch this machine</div>
                    ${v.shows.length ? `<div class="row-card__subtitle">Shows ${escapeHtml(v.shows.join(', '))}</div>` : ''}
                </div>
                <i class="fas fa-play row-card__action" aria-hidden="true"></i>
            </button>`).join('')}</div>`;
}

/** First page of a session: the pictures may land after it was drawn. */
async function hydrateGuidePics(container) {
    if (!(await loadGuideIndex())) return;
    container.querySelectorAll('[data-guide-pic]').forEach(el => {
        if (!el.innerHTML.trim()) el.innerHTML = guideThumbHtml(el.dataset.guidePic);
    });
}

// ── Identity sheet — name / brand / line / function / type behind one tap ──

function renderIdentitySheetBody(equipment) {
    const id = equipment.id;
    const currentType = equipment.equipmentType || 'Other';
    const hasBrand = equipment.brand && equipment.brand !== 'Unknown';
    const brandLabel = hasBrand ? equipment.brand : 'Add';
    const lineLabel = equipment.line || (hasBrand ? 'Add' : 'Pick brand first');
    const funcLabel = equipment.function || 'Add';
    return `
        <div class="field">
            <div class="field-label">Name</div>
            <input class="field-input" value="${escapeAttr(equipment.name)}"
                   onchange="saveEquipmentField('${escapeJsArg(id)}', 'name', this.value)">
        </div>
        <div class="field-label">Details</div>
        <div class="group">${[['brand', 'Brand', brandLabel], ['line', 'Line', lineLabel], ['function', 'What it is', funcLabel]].map(([field, label, value]) => `
            <button type="button" class="srow srow--button srow--clickable" onclick="identitySheetPickField('${escapeJsArg(id)}', '${field}')">
                <span class="srow-info"><span class="srow-name">${label}</span></span>
                <span class="srow-right"><span class="srow-value">${escapeHtml(value)}</span> <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i></span>
            </button>`).join('')}</div>
        <div class="field-label">Type</div>
        <div class="chips chips--wrap">
            ${EQUIPMENT_TYPES_LIST.map(t => `
                <div class="chip ${currentType === t ? 'active' : ''}"
                     onclick="identitySheetSetType('${escapeJsArg(id)}', '${t}')">${t}</div>
            `).join('')}
        </div>
    `;
}

export function openEquipmentIdentitySheet(equipmentId) {
    const equipment = allEquipment.find(e => e.id === equipmentId);
    if (!equipment) return;
    mountEquipSheet('equip-identity', {
        title: `Edit ${gearWord(equipment)}`,
        body: `<div id="equip-identity-body">${renderIdentitySheetBody(equipment)}</div>`,
        actions: [{ label: 'Done', onClick: `closeEquipmentIdentitySheet(true, '${escapeJsArg(equipmentId)}')`, primary: true }],
        // Done, backdrop, Escape and swipe all land back on a fresh detail page.
        onDismiss: () => openEquipmentDetail(equipmentId),
    });
}

export function identitySheetSetType(equipmentId, type) {
    saveEquipmentField(equipmentId, 'equipmentType', type);
    // saveEquipmentField updates the in-memory cache synchronously, so
    // re-rendering the sheet body immediately reflects the new active chip.
    const body = document.getElementById('equip-identity-body');
    const eq = allEquipment.find(e => e.id === equipmentId);
    if (body && eq) body.innerHTML = renderIdentitySheetBody(eq);
}

export function identitySheetPickField(equipmentId, field) {
    // Close the identity sheet first — the field picker (a modal) reopens the
    // detail page on save, so a still-mounted sheet would strand a stale copy
    // over the fresh page.
    closeEquipmentIdentitySheet(false, equipmentId);
    if (field === 'brand') openBrandPicker(equipmentId);
    else if (field === 'line') openLinePicker(equipmentId);
    else openFunctionPicker(equipmentId);
    // After the pick, come back to this sheet — not the bare detail page.
    fieldPickerState.returnToIdentity = true;
}

export function closeEquipmentIdentitySheet(refresh, equipmentId) {
    // refresh=false (a field picker takes over) skips the detail re-render.
    const closed = dismissEquipSheet('equip-identity', { silent: !refresh });
    if (!closed && refresh && equipmentId) openEquipmentDetail(equipmentId);
}

// ── Base-weight sheet ──

// What's in the open sheet. Nothing is saved until it closes: a number and its
// unit are one change, and the logged sets follow it (starting-weight.js).
let baseWeightDraft = null;

export function openEquipmentBaseWeightSheet(equipmentId) {
    const equipment = allEquipment.find(e => e.id === equipmentId);
    if (!equipment) return;
    const unit = equipment.baseWeightUnit === 'kg' ? 'kg' : 'lbs';
    baseWeightDraft = { equipmentId, weight: Number(equipment.baseWeight) || 0, unit };
    mountEquipSheet('equip-bw', {
        title: 'Starting weight',
        subtitle: 'What it weighs with no plates on',
        body: `
            <div class="equip-base-weight-row">
                <input type="number" inputmode="decimal" step="0.5" min="0"
                       class="equip-base-weight-input" id="equip-bw-input" aria-label="Starting weight"
                       value="${baseWeightDraft.weight}"
                       oninput="draftEquipmentBaseWeight(this.value)">
                <div class="segmented" role="group" aria-label="Weight unit">
                    <button type="button" data-unit="lbs" class="${unit === 'lbs' ? 'active' : ''}"
                            onclick="draftEquipmentBaseWeightUnit('lbs', this)">lb</button>
                    <button type="button" data-unit="kg" class="${unit === 'kg' ? 'active' : ''}"
                            onclick="draftEquipmentBaseWeightUnit('kg', this)">kg</button>
                </div>
            </div>
            <div class="equip-base-weight-hint">Added to the plates you type. Sets you've already logged here are updated to match.</div>
        `,
        actions: [{ label: 'Done', onClick: `closeEquipmentBaseWeightSheet('${escapeJsArg(equipmentId)}')`, primary: true }],
        onDismiss: () => {
            const draft = baseWeightDraft;
            baseWeightDraft = null;
            openEquipmentDetail(equipmentId);
            if (draft) saveEquipmentBaseWeight(draft);
        },
    });
}

export function closeEquipmentBaseWeightSheet(equipmentId) {
    // The sheet's onDismiss saves and re-renders the detail page.
    const closed = dismissEquipSheet('equip-bw');
    if (!closed && equipmentId) openEquipmentDetail(equipmentId);
}

// ── Used-for sheet — Remove / edit form video / open video ──

export function openEquipmentExerciseSheet(equipmentId, exerciseName) {
    const equipment = allEquipment.find(e => e.id === equipmentId);
    if (!equipment) return;
    const own = equipment.exerciseVideos?.[exerciseName] || '';
    mountEquipSheet('equip-uf', {
        title: exerciseName,
        subtitle: `On ${equipment.name || 'this machine'}`,
        body: `
            <div class="field">
                <div class="field-label">Video of this machine</div>
                <input type="url" class="field-input" id="equip-uf-video"
                       placeholder="Paste a video link"
                       value="${escapeAttr(own)}"
                       onchange="saveEquipmentExerciseVideoFromLib('${escapeJsArg(equipmentId)}', '${escapeJsArg(exerciseName)}', this.value)">
            </div>
            <div class="group">
                ${own ? `<button type="button" class="srow srow--button srow--clickable" onclick="awShowFormVideo('${escapeJsArg(own)}', '${escapeJsArg(equipment.name || exerciseName)}')"><span class="srow-info"><span class="srow-name">Play video</span></span><i class="fas fa-play srow-chev" aria-hidden="true"></i></button>` : ''}
                <button type="button" class="srow srow--button srow--clickable srow--danger" onclick="removeExerciseFromEquipSheet('${escapeJsArg(equipmentId)}', '${escapeJsArg(exerciseName)}')"><span class="srow-info"><span class="srow-name">Take it off this ${gearWord(equipment)}</span></span></button>
            </div>
        `,
        actions: [{ label: 'Done', onClick: `closeEquipmentExerciseSheet('${escapeJsArg(equipmentId)}')`, primary: true }],
        onDismiss: () => openEquipmentDetail(equipmentId),
    });
}

export function removeExerciseFromEquipSheet(equipmentId, exerciseName) {
    // Close the sheet first; unassignExercise runs its own confirm and then
    // re-renders the detail page — so no re-render on this dismiss.
    dismissEquipSheet('equip-uf', { silent: true });
    unassignExercise(equipmentId, exerciseName);
}

export function closeEquipmentExerciseSheet(equipmentId) {
    // The sheet's onDismiss re-renders the detail page.
    const closed = dismissEquipSheet('equip-uf');
    if (!closed && equipmentId) openEquipmentDetail(equipmentId);
}

// ── Shared mount/dismiss for the equipment-detail sheets (SH-3b) ──
// Chrome, backdrop, Escape, swipe, focus and the page lock come from the
// sheet primitive. `onDismiss` is what EVERY close does (Done, backdrop,
// Escape, swipe) — a silent dismiss skips it, for the paths that hand off to
// something else (a field picker, the remove confirm).

const EQUIP_SHEET_BASES = ['equip-identity', 'equip-bw', 'equip-uf'];
const equipSheetDismiss = new Map(); // sheet id → onDismiss

function mountEquipSheet(idBase, { title, subtitle, body, actions, onDismiss = null, search = null, size = 'auto', bodyId = '' }) {
    // Never stack two detail sheets: drop any other one now, without its
    // onDismiss (the new sheet takes over). The same id re-renders in place.
    for (const base of EQUIP_SHEET_BASES) {
        if (base === idBase) continue;
        equipSheetDismiss.delete(`${base}-sheet`);
        closeSheet(`${base}-sheet`, { immediate: true });
    }
    const id = `${idBase}-sheet`;
    equipSheetDismiss.set(id, onDismiss);
    return openSheet({
        id, title, subtitle: subtitle || '', size, bodyId, search,
        bodyHTML: body,
        actions,
        onClose: () => {
            const cb = equipSheetDismiss.get(id);
            equipSheetDismiss.delete(id);
            if (typeof cb === 'function') cb();
        },
    });
}

/** Close a detail sheet; `silent` skips its onDismiss. Returns whether one was open. */
function dismissEquipSheet(idBase, { silent = false } = {}) {
    const id = `${idBase}-sheet`;
    if (silent) equipSheetDismiss.delete(id);
    return closeSheet(id);
}

export function backToEquipmentList() {
    const returnElsewhere = _detailFromElsewhere;
    // Always restore the canonical header + list view so a future standalone
    // open of the library shows a clean state.
    restoreEquipmentLibraryListView();
    // SH-6 — opened from another page: back returns there (its route
    // refreshes whatever it shows), not to the library list.
    if (returnElsewhere) navigateBack();
}

function restoreEquipmentLibraryListView() {
    _detailFromElsewhere = false;
    _addFlowAssignTo = null;

    // Restore the canonical .page-header for the list view (matches the
    // markup in index.html so the DOM snaps back to its original shape).
    // B13 — one restore, the index.html header (camera + "Add equipment").
    restoreLibraryHeader();

    renderEquipmentLibrary();
    const content = document.getElementById('equipment-library-content');
    if (content) content.scrollTop = _listScrollTop;
}

// ===================================================================
// EQUIPMENT ACTIONS
// ===================================================================

let notesSaveTimeout = null;

export async function saveEquipmentNotes(equipmentId, notes) {
    if (notesSaveTimeout) clearTimeout(notesSaveTimeout);
    notesSaveTimeout = setTimeout(async () => {
        try {
            const userId = AppState.currentUser.uid;
            await updateDoc(doc(db, 'users', userId, 'equipment', equipmentId), { notes });
            // Update cache
            const eq = allEquipment.find(e => e.id === equipmentId);
            if (eq) eq.notes = notes;
            showNotification('Saved', 'success', 900);
        } catch (error) {
            console.error('Error saving notes:', error);
        }
    }, 800);
}


/** "+ Add" under Used for. */
export function assignExerciseToEquipment(equipmentId) {
    const equipment = allEquipment.find(e => e.id === equipmentId);
    if (!equipment) return;
    pickExerciseFor({
        title: 'What is it for?',
        subtitle: equipment.name || '',
        machine: equipment,
        exclude: equipment.exerciseTypes || [],
        onPick: (name) => assignExercise(equipment, name),
    });
}

async function assignExercise(equipment, exerciseName) {
    try {
        await updateDoc(doc(db, 'users', AppState.currentUser.uid, 'equipment', equipment.id), {
            exerciseTypes: arrayUnion(exerciseName),
        });
        equipment.exerciseTypes = [...(equipment.exerciseTypes || []), exerciseName];
        showNotification(`Added ${exerciseName}`, 'success', 1500);
        openEquipmentDetail(equipment.id);
    } catch (error) {
        console.error('Error adding an exercise to a machine:', error);
        showNotification("Couldn't add it. Try again", 'error');
    }
}

/**
 * What the machine list says a machine with no exercises is for. Machines added
 * before the list knew have none. Offered, never filled in: an exercise taken
 * off on purpose leaves no trace.
 */
function listedExercisesFor(equipment) {
    if (!equipment || equipment.exerciseTypes?.length) return null;
    if (!equipment.catalogRef) {
        const likely = likelyExercises(equipment, getCatalogSync(), AppState.exerciseDatabase || []);
        return likely && { exerciseTypes: likely.names, listedFor: likely.names, byName: likely.from === 'name' };
    }
    const facts = catalogMachineFacts(resolveCatalogRef(equipment.catalogRef, getCatalogSync())?.machine, {
        libraryNames: (AppState.exerciseDatabase || []).map(ex => ex.name || ex.machine).filter(Boolean),
    });
    return facts.exerciseTypes?.length ? facts : null;
}

/** Add what the machine list says, on a tap. The starting weight stays: sets may be logged on it. */
export function addListedExercises(equipmentId) {
    return once(`listed-${equipmentId}`, async () => {
        const equipment = allEquipment.find(e => e.id === equipmentId);
        const facts = listedExercisesFor(equipment);
        if (!facts) return;
        const extra = {
            ...(facts.uses && !equipment.uses?.length ? { uses: facts.uses } : {}),
            ...(facts.listedFor ? { listedFor: facts.listedFor } : {}),
            exerciseVideos: { ...(facts.exerciseVideos || {}), ...(equipment.exerciseVideos || {}) },
        };
        try {
            await updateDoc(doc(db, 'users', AppState.currentUser.uid, 'equipment', equipmentId), {
                exerciseTypes: arrayUnion(...facts.exerciseTypes), ...extra,
            });
            Object.assign(equipment, extra, { exerciseTypes: [...facts.exerciseTypes] });
            showNotification(facts.exerciseTypes.length > 1 ? 'Exercises added' : 'Exercise added', 'success', 1500);
            openEquipmentDetail(equipmentId);
        } catch (error) {
            console.error('Error adding listed exercises:', error);
            showNotification("Couldn't add. Try again", 'error');
        }
    });
}

export async function unassignExercise(equipmentId, exerciseName) {
    const confirmed = await confirmSheet({
        title: `Remove "${exerciseName}" from this machine?`,
        message: "Past workouts won't be affected.",
        confirmLabel: 'Remove exercise',
        cancelLabel: 'Keep exercise',
        destructive: true,
    });
    if (!confirmed) return;

    try {
        const userId = AppState.currentUser.uid;
        const updates = {
            exerciseTypes: arrayRemove(exerciseName),
        };
        // Also remove exercise-specific video if any
        const equipment = allEquipment.find(e => e.id === equipmentId);
        if (equipment?.exerciseVideos?.[exerciseName]) {
            updates[`exerciseVideos.${exerciseName}`] = deleteField();
        }

        await updateDoc(doc(db, 'users', userId, 'equipment', equipmentId), updates);

        // Update cache
        if (equipment) {
            equipment.exerciseTypes = (equipment.exerciseTypes || []).filter(t => t !== exerciseName);
            if (equipment.exerciseVideos) delete equipment.exerciseVideos[exerciseName];
        }

        showNotification('Exercise removed', 'success', 1500);
        openEquipmentDetail(equipmentId);
    } catch (error) {
        console.error('Error unassigning exercise:', error);
        showNotification("Couldn't remove exercise", 'error');
    }
}

/**
 * Save video URL from inline input in equipment detail view
 */
export async function saveEquipmentExerciseVideoFromLib(equipmentId, exerciseName, newUrl) {
    const equipment = allEquipment.find(e => e.id === equipmentId);
    try {
        const userId = AppState.currentUser.uid;
        const equipRef = doc(db, 'users', userId, 'equipment', equipmentId);

        if (!newUrl || newUrl.trim() === '') {
            await updateDoc(equipRef, { [`exerciseVideos.${exerciseName}`]: deleteField() });
            if (equipment?.exerciseVideos) delete equipment.exerciseVideos[exerciseName];
        } else {
            await updateDoc(equipRef, { [`exerciseVideos.${exerciseName}`]: newUrl.trim() });
            if (!equipment.exerciseVideos) equipment.exerciseVideos = {};
            equipment.exerciseVideos[exerciseName] = newUrl.trim();
        }
    } catch (error) {
        console.error('Error saving video:', error);
        showNotification("Couldn't save video", 'error');
    }
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function deleteEquipmentFromLibrary(...args) {
    return once('equipment-delete', () => deleteEquipmentFromLibraryNow(...args));
}

async function deleteEquipmentFromLibraryNow(equipmentId) {
    const equipment = allEquipment.find(e => e.id === equipmentId);
    const confirmed = await confirmSheet({
        title: `Delete "${equipment?.name || 'this machine'}"?`,
        message: "This can't be undone.",
        confirmLabel: 'Delete machine',
        cancelLabel: 'Keep it',
        destructive: true,
    });
    if (!confirmed) return;

    try {
        await getManager().deleteEquipment(equipmentId);
        allEquipment = allEquipment.filter(e => e.id !== equipmentId);

        showNotification('Deleted', 'success', 1500);
        backToEquipmentList();
    } catch (error) {
        console.error('Error deleting equipment:', error);
        showNotification("Couldn't delete that machine", 'error');
    }
}

// ===================================================================
// ADD EQUIPMENT FLOW — 3-step state machine (Phase 3)
//
// Step 1: Pick Brand (existing + catalog + "New Brand")
// Step 2: Pick Line (existing + catalog + "New Line" + "Skip")
// Step 3: Name Function + Type + live preview
//
// The catalog provides a large initial pool of brands/lines; the user's own
// equipment augments it. State lives in `addFlowState` so back/forward and
// "Add Another" preserve the selection.
// ===================================================================

// Type vocabulary matches the v3 spec (EQUIPMENT-OVERHAUL-IMPLEMENTATION.md L60).
// "Machine" stays in the list for legacy records that haven't been reclassified
// yet by the catalog migration; new equipment should pick Plate-Loaded or
// Selectorized instead.
const EQUIPMENT_TYPES_LIST = [
    'Plate-Loaded', 'Selectorized', 'Machine',
    'Cable', 'Barbell', 'Dumbbell', 'Bench', 'Rack',
    'Cardio', 'Bodyweight', 'Other',
];

/** Equipment types that have a meaningful base/bar weight */
/** What to call it: "machine", or "equipment" for a bar, a bench and the like. */
function gearWord(equipment, title = false) {
    const word = ['Barbell', 'Dumbbell', 'Bench', 'Rack', 'Bodyweight', 'Other'].includes(equipment?.equipmentType) ? 'equipment' : 'machine';
    return title ? word[0].toUpperCase() + word.slice(1) : word;
}
const BASE_WEIGHT_TYPES = ['Plate-Loaded', 'Machine', 'Barbell', 'Cable', 'Bench', 'Rack'];

/** Suggested default base weights when switching type */
// (BASE_WEIGHT_SUGGESTIONS moved to data/equipment-create.js#suggestedBaseWeight.)

const addFlowState = {
    brand: null,    // selected brand name
    line: null,     // selected line name (null = skipped)
    func: '',       // typed function name
    type: 'Machine',
    name: null,     // user-edited override; null = use addFlowGeneratedName()
};

// Add-flow suggestion helpers removed — the cascading picker (fieldPickerState
// with mode='add') now calls getDetail{Brand,Line,Function}Suggestions directly
// via computeFieldPickerScope, so there's one code path for both modes.

// ---------------------------------------------------------------------------
// Detail-view datalist suggestions — give the Brand/Line/Function inputs the
// same catalog-backed dropdowns the Add flow has, so users editing existing
// equipment can pick from known options instead of typing free-form (which
// risked typos like "M1" instead of "M-1").
// ---------------------------------------------------------------------------

/**
 * Suggestion-helper return shape: `[{ name, source }]` where `source` is
 * `'catalog'` (from EQUIPMENT_CATALOG) or `'user'` (derived from the user's
 * own equipment records). Catalog entries take priority when a value exists
 * in both — prevents a user's old record with the same name from being
 * labelled as their own custom entry.
 */
function mergeSuggestions(catalogNames, userNames) {
    const catalogSet = new Set(catalogNames.map(n => n.toLowerCase()));
    const out = catalogNames.map(name => ({ name, source: 'catalog' }));
    for (const name of userNames) {
        if (!catalogSet.has(name.toLowerCase())) {
            out.push({ name, source: 'user' });
        }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
}

function getDetailBrandSuggestions() {
    const userBrands = [...new Set(
        (allEquipment || [])
            .map(e => e.brand)
            .filter(b => b && b !== 'Unknown')
    )];
    const catalogBrands = EQUIPMENT_CATALOG.map(b => b.brand);
    return mergeSuggestions(catalogBrands, userBrands);
}

function getDetailLineSuggestions(brand) {
    if (!brand) return [];
    const brandLC = brand.toLowerCase();
    const userLines = [...new Set(
        (allEquipment || [])
            .filter(e => e.brand?.toLowerCase() === brandLC && e.line)
            .map(e => e.line)
    )];
    const catalogEntry = EQUIPMENT_CATALOG.find(b => b.brand.toLowerCase() === brandLC);
    const catalogLines = catalogEntry ? catalogEntry.lines.map(l => l.name) : [];
    return mergeSuggestions(catalogLines, userLines);
}

/**
 * Returns the machine options shown in the Function picker. Strictly scoped to
 * the given brand + line so the user doesn't get a wall of unrelated machines.
 *   - Both brand + line match catalog → that line's machines.
 *   - Only brand matches → that brand's machines across all its lines.
 *   - Neither matches → user's own custom functions for this combo (no catalog
 *     noise). The picker UI also shows a hint when this happens.
 */
/**
 * Look up the catalog parent brand/line/type for a given machine (function) name,
 * scoped by whatever brand/line context the user has already chosen. Used by the
 * function picker to auto-fill the upstream pickers when the catalog can prove
 * the relationship — picking "Iso-Lateral Bench Press" from the picker should
 * fill in "Hammer Strength · Plate-Loaded" without the user having to back-track.
 *
 * Resolution rules:
 *   - If currentBrand + currentLine match a catalog entry that owns this
 *     machine, no auto-fill is needed (the scope already matches).
 *   - If only currentBrand is set, we look for exactly one line under that
 *     brand that owns the machine. Multiple matches → ambiguous, return null.
 *   - If neither is set, we look across the whole catalog. If exactly one
 *     {brand, line} pair owns the name, return it. Otherwise ambiguous.
 *
 * Returns null when no match is found, when the match is ambiguous, or when
 * the user picked a name that came from their own equipment (not the catalog).
 */
function findCatalogParentsForMachine(machineName, currentBrand, currentLine) {
    const nameLC = (machineName || '').toLowerCase();
    if (!nameLC) return null;
    const brandLC = (currentBrand || '').toLowerCase();
    const lineLC = (currentLine || '').toLowerCase();

    const matches = [];
    for (const brandEntry of EQUIPMENT_CATALOG) {
        if (brandLC && brandLC !== 'unknown' && brandEntry.brand.toLowerCase() !== brandLC) continue;
        for (const lineEntry of brandEntry.lines) {
            if (lineLC && lineEntry.name.toLowerCase() !== lineLC) continue;
            const machine = lineEntry.machines.find(m => m.name.toLowerCase() === nameLC);
            if (machine) {
                matches.push({
                    brand: brandEntry.brand,
                    line: lineEntry.name,
                    type: machine.type || lineEntry.type,
                });
            }
        }
    }

    return matches.length === 1 ? matches[0] : null;
}

function getDetailFunctionSuggestions(brand, line) {
    const brandLC = (brand || '').toLowerCase();
    const lineLC = (line || '').toLowerCase();

    const userFns = [...new Set(
        (allEquipment || [])
            .filter(e =>
                e.brand?.toLowerCase() === brandLC &&
                (e.line || '').toLowerCase() === lineLC &&
                e.function
            )
            .map(e => e.function)
    )];

    let catalogFns = [];
    const brandEntry = brandLC && brandLC !== 'unknown'
        ? EQUIPMENT_CATALOG.find(b => b.brand.toLowerCase() === brandLC)
        : null;

    if (brandEntry) {
        const lineEntry = line
            ? brandEntry.lines.find(l => l.name.toLowerCase() === lineLC)
            : null;
        if (lineEntry) {
            catalogFns = lineEntry.machines.map(m => m.name);
        } else if (!line) {
            catalogFns = brandEntry.lines.flatMap(l => l.machines.map(m => m.name));
        }
    }

    return mergeSuggestions(catalogFns, userFns);
}

// ---------------------------------------------------------------------------
// Generic field picker — one bottom-sheet modal drives selection for Brand,
// Line, and Function. The three openBrandPicker/openLinePicker/openFunctionPicker
// entry points below all delegate here. Cascading clear: changing brand clears
// line + function; changing line clears function.
// ---------------------------------------------------------------------------

const fieldPickerState = {
    mode: 'edit',         // 'edit' | 'add'
    equipmentId: null,    // only used in edit mode
    field: null,          // 'brand' | 'line' | 'function'
    searchTerm: '',
    customMode: false,
    returnToIdentity: false, // opened from the identity ("Edit equipment") sheet
};

// Edit-mode entry points — open the picker scoped to an existing equipment doc.
export function openBrandPicker(equipmentId)    { openFieldPicker(equipmentId, 'brand', 'edit'); }
export function openLinePicker(equipmentId)     { openFieldPicker(equipmentId, 'line', 'edit'); }
export function openFunctionPicker(equipmentId) { openFieldPicker(equipmentId, 'function', 'edit'); }

// Add-mode entry points — open the picker scoped to the in-progress addFlowState draft.
export function openAddFlowBrandPicker()    { openFieldPicker(null, 'brand', 'add'); }
export function openAddFlowLinePicker()     { openFieldPicker(null, 'line', 'add'); }
export function openAddFlowFunctionPicker() { openFieldPicker(null, 'function', 'add'); }

function openFieldPicker(equipmentId, field, mode = 'edit') {
    if (mode === 'edit' && !allEquipment.find(e => e.id === equipmentId)) return;
    fieldPickerState.mode = mode;
    fieldPickerState.equipmentId = mode === 'edit' ? equipmentId : null;
    fieldPickerState.field = field;
    fieldPickerState.searchTerm = '';
    fieldPickerState.customMode = false;
    fieldPickerState.returnToIdentity = false;
    renderFieldPicker();
}

/**
 * Which identity fields an edit-mode update empties that HAD a value — the
 * brand → line + function cascade (Dec 2026: changing Brand erased Line and
 * Function without a word). Pure; exported for tests. → e.g. ['line', 'function'].
 */
export function cascadeClearedFields(before = {}, update = {}) {
    return ['line', 'function'].filter(f => f in update && update[f] == null && before[f]);
}

/**
 * Build the {options, currentValue, title, scopeLabel, scopeHint, placeholder}
 * for whichever field we're editing. Separating this from the render lets the
 * same modal chrome handle all three pickers.
 */
function computeFieldPickerScope() {
    const { equipmentId, field, mode } = fieldPickerState;
    // In add mode, read from the in-progress addFlowState draft. addFlowState
    // uses `func` for the function field — translate here so downstream logic
    // is identical across both modes.
    const eq = mode === 'add'
        ? { brand: addFlowState.brand, line: addFlowState.line, function: addFlowState.func }
        : (allEquipment.find(e => e.id === equipmentId) || {});

    if (field === 'brand') {
        return {
            options: getDetailBrandSuggestions(),
            currentValue: eq.brand && eq.brand !== 'Unknown' ? eq.brand : null,
            title: 'Select brand',
            scopeLabel: 'All makers and your own',
            scopeHint: null,
            placeholder: 'e.g., Hammer Strength',
        };
    }

    if (field === 'line') {
        const hasBrand = eq.brand && eq.brand !== 'Unknown';
        return {
            options: hasBrand ? getDetailLineSuggestions(eq.brand) : [],
            currentValue: eq.line || null,
            title: 'Select line',
            scopeLabel: hasBrand ? eq.brand : 'No brand set',
            scopeHint: hasBrand ? null : 'Set a brand first so we can filter the line list.',
            placeholder: 'e.g., Fit Evo, Plate-Loaded',
        };
    }

    // field === 'function'
    const brand = eq.brand;
    const line = eq.line;
    const brandLC = (brand || '').toLowerCase();
    const brandEntry = brandLC && brandLC !== 'unknown'
        ? EQUIPMENT_CATALOG.find(b => b.brand.toLowerCase() === brandLC)
        : null;
    const lineEntry = brandEntry && line
        ? brandEntry.lines.find(l => l.name.toLowerCase() === line.toLowerCase())
        : null;

    let scopeLabel;
    let scopeHint = null;
    if (brandEntry && lineEntry) {
        scopeLabel = `${brandEntry.brand} · ${lineEntry.name}`;
    } else if (brandEntry && line) {
        scopeLabel = brandEntry.brand;
        scopeHint = `Line "${line}" isn't in the catalog — showing all ${brandEntry.brand} machines.`;
    } else if (brandEntry) {
        scopeLabel = brandEntry.brand;
        scopeHint = 'No line selected — showing every machine for this brand.';
    } else if (brand && brand !== 'Unknown') {
        scopeLabel = brand;
        scopeHint = `Brand "${brand}" isn't in the catalog — showing your custom entries only.`;
    } else {
        scopeLabel = 'No brand set';
        scopeHint = 'Set the maker to see their machines.';
    }

    return {
        options: getDetailFunctionSuggestions(brand, line),
        currentValue: eq.function || null,
        title: 'Select function',
        scopeLabel,
        scopeHint,
        placeholder: 'e.g., Leg Extension',
    };
}

// UD-5 — the brand / line / function picker is an openSheet (it was the last
// dialog.modal on this page). Re-renders replace the body in place.
const FIELD_PICKER_ID = 'field-picker';

function renderFieldPicker() {
    const { equipmentId, field, searchTerm, customMode } = fieldPickerState;
    const { options, currentValue, title, scopeLabel, scopeHint, placeholder } = computeFieldPickerScope();

    const term = searchTerm.trim().toLowerCase();
    const filtered = term
        ? options.filter(o => o.name.toLowerCase().includes(term))
        : options;

    const rowsHTML = filtered.length > 0
        ? filtered.map(opt => `
            <button class="function-picker__row ${opt.name === currentValue ? 'is-current' : ''}"
                    onclick="selectFieldValue('${escapeJsArg(equipmentId)}', '${escapeJsArg(field)}', '${escapeJsArg(opt.name)}')">
                <span class="function-picker__row-name">${escapeHtml(opt.name)}</span>
                ${opt.source === 'user' ? '<span class="function-picker__row-source">yours</span>' : ''}
                ${opt.name === currentValue ? '<i class="fas fa-check function-picker__row-check"></i>' : ''}
            </button>
        `).join('')
        : `<div class="function-picker__empty">No matches — use Custom below to enter a new one.</div>`;

    const customHTML = customMode
        ? `
            <div class="function-picker__custom-row">
                <input type="text" class="function-picker__custom-input" id="function-picker-custom-input"
                       placeholder="${escapeAttr(placeholder || 'Enter a custom name…')}"
                       value="${escapeAttr(searchTerm)}"
                       onkeydown="if(event.key==='Enter') selectFieldValue('${escapeJsArg(equipmentId)}', '${escapeJsArg(field)}', this.value.trim())">
                <button class="btn btn-primary function-picker__custom-btn"
                        onclick="selectFieldValue('${escapeJsArg(equipmentId)}', '${escapeJsArg(field)}', document.getElementById('function-picker-custom-input').value.trim())">
                    Use
                </button>
            </div>
        `
        : `
            <button class="function-picker__custom-toggle" onclick="showFieldPickerCustom()">
                <i class="fas fa-pen"></i> Custom name…
            </button>
        `;

    const bodyHTML = `
        <div class="function-picker">
            ${scopeHint ? `<div class="function-picker__hint">${escapeHtml(scopeHint)}</div>` : ''}
            <div class="field-search field-search--sticky">
                <i class="fas fa-search" aria-hidden="true"></i>
                <input type="text" placeholder="Search…"
                       value="${escapeAttr(searchTerm)}"
                       oninput="filterFieldPicker(this.value)">
            </div>
            <div class="function-picker__list" id="function-picker-list">${rowsHTML}</div>
            ${customHTML}
        </div>
    `;
    const open = sheetById(FIELD_PICKER_ID);
    if (open) open.setBody(bodyHTML);
    else openSheet({ id: FIELD_PICKER_ID, title, subtitle: scopeLabel, bodyHTML, size: 'full' });

    if (customMode) {
        setTimeout(() => {
            const input = document.getElementById('function-picker-custom-input');
            input?.focus();
            input?.setSelectionRange(input.value.length, input.value.length);
        }, 30);
    }
}

/**
 * Re-render JUST the result rows of the function picker — leaves the
 * search input untouched. Previously this re-rendered the whole modal
 * content, blowing away the input on every keystroke and dismissing the
 * iOS keyboard.
 */
function renderFieldPickerList() {
    const list = document.getElementById('function-picker-list');
    if (!list) {
        renderFieldPicker();
        return;
    }
    const { equipmentId, field, searchTerm } = fieldPickerState;
    const { options, currentValue } = computeFieldPickerScope();
    const term = (searchTerm || '').trim().toLowerCase();
    const filtered = term
        ? options.filter(o => o.name.toLowerCase().includes(term))
        : options;
    list.innerHTML = filtered.length > 0
        ? filtered.map(opt => `
            <button class="function-picker__row ${opt.name === currentValue ? 'is-current' : ''}"
                    onclick="selectFieldValue('${escapeJsArg(equipmentId)}', '${escapeJsArg(field)}', '${escapeJsArg(opt.name)}')">
                <span class="function-picker__row-name">${escapeHtml(opt.name)}</span>
                ${opt.source === 'user' ? '<span class="function-picker__row-source">yours</span>' : ''}
                ${opt.name === currentValue ? '<i class="fas fa-check function-picker__row-check"></i>' : ''}
            </button>
        `).join('')
        : `<div class="function-picker__empty">No matches — use Custom below to enter a new one.</div>`;
}

export function filterFieldPicker(term) {
    fieldPickerState.searchTerm = term || '';
    // Only update the result rows — leaves the search input intact so iOS
    // keeps the keyboard open and focus stays in the field.
    renderFieldPickerList();
}

export function showFieldPickerCustom() {
    fieldPickerState.customMode = true;
    renderFieldPicker();
}

/**
 * Save the picked value for the active field. Cascading clear: changing
 * `brand` nulls both `line` and `function`; changing `line` nulls `function`.
 * Updates Firestore + the local cache, closes the modal, and re-renders the
 * detail page so all three picker rows show the new state.
 */
export async function selectFieldValue(equipmentId, field, value) {
    const v = (value || '').trim();
    if (!v) {
        showNotification('Enter a value', 'error', 1500);
        return;
    }

    // Add mode — route the selection to the in-progress addFlowState draft.
    // addFlowState uses `func` for the function field; cascade clears apply
    // identically (brand → clear line + func; line → clear func).
    if (fieldPickerState.mode === 'add') {
        if (field === 'brand') {
            addFlowState.brand = v;
            addFlowState.line = null;
            addFlowState.func = '';
        } else if (field === 'line') {
            addFlowState.line = v;
            addFlowState.func = '';
        } else {
            addFlowState.func = v;
            // Catalog auto-fill: if the chosen machine name uniquely maps to a
            // brand/line in the catalog, populate the upstream pickers so the
            // user doesn't have to back out and refill them.
            const parents = findCatalogParentsForMachine(v, addFlowState.brand, addFlowState.line);
            if (parents) {
                if (!addFlowState.brand || addFlowState.brand === 'Unknown') addFlowState.brand = parents.brand;
                if (!addFlowState.line) addFlowState.line = parents.line;
                if (parents.type) addFlowState.type = parents.type;
            }
        }
        closeSheet(FIELD_PICKER_ID, { immediate: true });
        renderAddFlow();
        return;
    }

    // Edit mode — persist to Firestore + the local cache, then re-render the
    // detail page. Cascade clears are applied in a single update object.
    const doc0 = allEquipment.find(e => e.id === equipmentId) || {};
    const update = { [field]: v };
    if (field === 'brand') { update.line = null; update.function = null; }
    if (field === 'line')  { update.function = null; }
    if (field === 'function') {
        // Catalog auto-fill — same logic as add mode but reads the existing doc
        // so we only fill fields the user hasn't already set.
        const parents = findCatalogParentsForMachine(v, doc0.brand, doc0.line);
        if (parents) {
            if (!doc0.brand || doc0.brand === 'Unknown') update.brand = parents.brand;
            if (!doc0.line) update.line = parents.line;
            if (parents.type && !doc0.equipmentType) update.equipmentType = parents.type;
        }
    }

    // Regenerate the composed display name from the resulting identity fields so
    // a brand/line/function edit never leaves a stale `name` — but ONLY when the
    // current name was itself auto-derived (matches what the old fields compose
    // to) or empty. A hand-typed custom name is the user's word: silently
    // replacing it because they fixed a brand typo reads as the app eating
    // their edit.
    const finalBrand = ('brand' in update) ? update.brand : doc0.brand;
    const finalLine = ('line' in update) ? update.line : doc0.line;
    const finalFunc = ('function' in update) ? update.function : doc0.function;
    const composedName = composeEquipmentName({ brand: finalBrand, line: finalLine, function: finalFunc });
    const prevComposed = composeEquipmentName({ brand: doc0.brand, line: doc0.line, function: doc0.function });
    const nameWasDerived = !doc0.name || doc0.name === prevComposed;
    if (composedName && nameWasDerived) update.name = composedName;

    try {
        const userId = AppState.currentUser.uid;
        await updateDoc(doc(db, 'users', userId, 'equipment', equipmentId), update);

        const eq = allEquipment.find(e => e.id === equipmentId);
        if (eq) Object.assign(eq, update);

        const backToIdentity = fieldPickerState.returnToIdentity;
        closeSheet(FIELD_PICKER_ID, { immediate: true });
        await reopenAfterFieldEdit(equipmentId, backToIdentity);

        // Say what the cascade emptied, with Undo — restores every field
        // this pick changed, including a regenerated name.
        const cleared = cascadeClearedFields(doc0, update);
        if (cleared.length) {
            const previous = Object.fromEntries(Object.keys(update).map(k => [k, doc0[k] ?? null]));
            const what = cleared.length === 2 ? 'Line and function' : (cleared[0] === 'line' ? 'Line' : 'Function');
            showNotification(`${what} cleared`, 'info', null, {
                label: 'Undo',
                onClick: () => undoFieldEdit(equipmentId, previous, backToIdentity),
            });
        }
    } catch (err) {
        console.error(`Error saving ${field}:`, err);
        showNotification(`Couldn't save ${field}`, 'error');
    }
}

async function reopenAfterFieldEdit(equipmentId, backToIdentity) {
    await openEquipmentDetail(equipmentId);
    if (backToIdentity) openEquipmentIdentitySheet(equipmentId);
}

async function undoFieldEdit(equipmentId, previous, backToIdentity) {
    try {
        await updateDoc(doc(db, 'users', AppState.currentUser.uid, 'equipment', equipmentId), previous);
        const eq = allEquipment.find(e => e.id === equipmentId);
        if (eq) Object.assign(eq, previous);
        await reopenAfterFieldEdit(equipmentId, backToIdentity);
        showNotification('Restored', 'success');
    } catch (err) {
        console.error('Undo of equipment edit failed:', err);
        showNotification("Couldn't undo — try again", 'error');
    }
}

function addFlowGeneratedName() {
    // addFlowState uses `func` for the function field.
    return composeEquipmentName({
        brand: addFlowState.brand,
        line: addFlowState.line,
        function: addFlowState.func,
    });
}

/**
 * Open the catalog-aware Add Equipment flow.
 *
 * `{ assignToExercise, fromElsewhere }` (the exercise editor): the new
 * equipment is auto-associated with that exercise on save, and save / back
 * return to the calling page (navigateBack) instead of opening the detail.
 */
export function showAddEquipmentFlow(opts = {}) {
    addFlowState.brand = null;
    addFlowState.line = null;
    addFlowState.func = '';
    addFlowState.type = 'Machine';
    addFlowState.name = null;
    _addFlowAssignTo = opts.assignToExercise || null;
    _detailFromElsewhere = !!opts.fromElsewhere;
    renderAddFlow();
}

/**
 * Single-page Add Equipment form. Uses the same cascading Brand → Line →
 * Function picker as the detail view (opened via openAddFlow*Picker entry
 * points that set fieldPickerState.mode = 'add'). Type is a chip row below
 * the pickers; preview string shows the generated display name.
 */
function renderAddFlow() {
    const container = document.getElementById('equipment-library-content');
    if (!container) return;

    // Page header — back always returns to the list (no more steps).
    const section = document.getElementById('equipment-library-section');
    const staticHeader = section?.querySelector('.page-header');
    if (staticHeader) {
        staticHeader.innerHTML = `
            <div class="page-header__left">
                <button class="page-header__back" onclick="backToEquipmentList()" aria-label="Back">
                    <i class="fas fa-chevron-left"></i>
                </button>
                <div class="page-header__title">Add a machine</div>
            </div>
        `;
        staticHeader.dataset.mutated = '1';
    }

    const { brand, line, func, type, name } = addFlowState;
    const displayedName = name ?? (addFlowGeneratedName() || '');
    const hintHidden = name !== null;

    container.innerHTML = `
        <div class="add-flow">
            <div class="add-step__label">New machine</div>
            <div class="add-step__hint">Pick a brand, its product line, then the specific machine.</div>

            <div class="field">
                <div class="field-label">Brand</div>
                <button class="field-picker-row" onclick="openAddFlowBrandPicker()" aria-haspopup="dialog">
                    <span class="field-picker-row__value ${!brand ? 'field-picker-row__value--placeholder' : ''}">
                        ${escapeHtml(brand || 'Select a brand…')}
                    </span>
                    <i class="fas fa-chevron-down field-picker-row__chevron"></i>
                </button>
            </div>

            <div class="field">
                <div class="field-label">Line</div>
                <button class="field-picker-row" onclick="openAddFlowLinePicker()" aria-haspopup="dialog">
                    <span class="field-picker-row__value ${!line ? 'field-picker-row__value--placeholder' : ''}">
                        ${escapeHtml(line || (brand ? 'Select a line…' : 'Pick brand first'))}
                    </span>
                    <i class="fas fa-chevron-down field-picker-row__chevron"></i>
                </button>
            </div>

            <div class="field">
                <div class="field-label">Function</div>
                <button class="field-picker-row" onclick="openAddFlowFunctionPicker()" aria-haspopup="dialog">
                    <span class="field-picker-row__value ${!func ? 'field-picker-row__value--placeholder' : ''}">
                        ${escapeHtml(func || 'What it does — optional')}
                    </span>
                    <i class="fas fa-chevron-down field-picker-row__chevron"></i>
                </button>
            </div>

            <div class="add-field">
                <div class="add-field__label">Type</div>
                <div class="add-type-chips">
                    ${EQUIPMENT_TYPES_LIST.map((t) => `
                        <button class="add-type-chip ${type === t ? 'is-active' : ''}"
                                onclick="addFlowSetType('${t}')">
                            ${t}
                        </button>
                    `).join('')}
                </div>
            </div>

            <div class="add-field">
                <div class="add-field__label">Name</div>
                <input type="text" class="add-field__input" id="add-flow-name"
                       value="${escapeAttr(displayedName)}"
                       oninput="addFlowSetName(this.value)">
                <div class="add-step__hint" id="add-flow-name-hint"${hintHidden ? ' hidden' : ''}>Auto-named from your picks — edit if needed</div>
            </div>

            <div class="add-step__actions">
                <button class="btn btn-primary" onclick="confirmAddEquipment()">
                    <i class="fas fa-plus"></i> Add machine
                </button>
                ${line ? `
                    <button class="btn btn-secondary" onclick="confirmAddEquipment(true)">
                        Add another to ${escapeHtml(line)}
                    </button>
                ` : ''}
            </div>
        </div>
    `;
}

export function addFlowSetType(type) {
    if (!EQUIPMENT_TYPES_LIST.includes(type)) return;
    addFlowState.type = type;
    renderAddFlow();
}

// Update the user's name override as they type. Skip the re-render — the input
// holds its own value during typing (full re-renders drop focus on iOS). The
// hint visibility is toggled directly so the "auto-named" affordance vanishes
// the moment the user starts customizing.
export function addFlowSetName(value) {
    const trimmed = (value || '').trim();
    addFlowState.name = trimmed === '' ? null : trimmed;
    const hint = document.getElementById('add-flow-name-hint');
    if (hint) hint.hidden = addFlowState.name !== null;
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function confirmAddEquipment(...args) {
    return once('equipment-add', () => confirmAddEquipmentNow(...args));
}

async function confirmAddEquipmentNow(addAnother = false) {
    const { brand, line, func, type } = addFlowState;
    const cleanFunc = (func || '').trim();

    // A typed name is enough on its own. Requiring "function" blocked adding
    // anything that isn't a single-purpose machine — 7/28: "I wanted to add a
    // multi functional rack, why is it telling me to choose an exercise type?"
    const typedName = (addFlowState.name || '').trim();
    if (!cleanFunc && !typedName) {
        showNotification('Add a name, or pick what the machine does', 'error', 2500);
        return;
    }

    const name = (addFlowState.name && addFlowState.name.trim()) || addFlowGeneratedName();
    const defaultBW = suggestedBaseWeight(type, 'lbs');

    // When opened with `assignToExercise`, the new equipment's exerciseTypes
    // gets pre-populated so the caller's exercise picks it up immediately.
    const assignTo = _addFlowAssignTo;

    try {
        const result = await getManager().getOrCreateEquipment(
            name,
            {
                brand: brand || null,
                line: line || null,
                function: cleanFunc,
                equipmentType: type,
                baseWeight: defaultBW,
                baseWeightUnit: 'lbs',
            },
            assignTo,
        );
        if (!result) {
            showNotification("Couldn't add that machine", 'error');
            return;
        }
        allEquipment = await getManager().getUserEquipment();
        AppState._cachedEquipment = allEquipment;

        if (addAnother) {
            showNotification(`Added — ${name}`, 'success', 1200);
            // Stay on step 3, keep brand+line+type, clear function and name override
            // so the next entry generates a fresh name from the new function.
            addFlowState.func = '';
            addFlowState.name = null;
            renderAddFlow();
            setTimeout(() => {
                document.getElementById('add-flow-func')?.focus();
            }, 30);
        } else {
            showNotification('Added', 'success', 1500);
            if (_detailFromElsewhere) {
                // Back to the calling page (SH-6); reset the library to its
                // list so a future standalone open isn't stuck on this form.
                restoreEquipmentLibraryListView();
                navigateBack();
            } else {
                openEquipmentDetail(result.id);
            }
        }
    } catch (error) {
        console.error('Error adding equipment:', error);
        showNotification("Couldn't add that machine", 'error');
    }
}

// ===================================================================
// BASE WEIGHT ACTIONS
// ===================================================================

const fieldSaveTimeouts = new Map(); // `${equipmentId}:${field}` → timer

export async function removeEquipmentLocation(equipmentId, locationName) {
    try {
        const eq = allEquipment.find(e => e.id === equipmentId);
        if (!eq) return;
        const locations = (eq.locations || []).filter(l => l !== locationName);
        const userId = AppState.currentUser.uid;
        const payload = { locations };
        // Dual-write locationIds[] (Phase 8b step 4) — always set here (removal),
        // resolving the remaining names to ids.
        payload.locationIds = deriveLocationIdsFromNames(locations);
        await updateDoc(doc(db, 'users', userId, 'equipment', equipmentId), payload);
        eq.locations = locations;
        eq.locationIds = payload.locationIds;
        AppState._cachedEquipment = allEquipment;
        // Re-render detail page
        openEquipmentDetail(equipmentId);
        offerToTellOthers(eq, allLocations.find(l => l.name === locationName));
    } catch (error) {
        console.error('Error removing location:', error);
    }
}

/**
 * Add a gym to this equipment's locations[]. Reuses the tap-to-select gym
 * picker (no typos), excluding gyms the equipment is already in. Mirrors
 * removeEquipmentLocation — writes the locations array, mutates the cache,
 * and re-renders the detail page.
 */
export function addEquipmentLocation(equipmentId) {
    const eq = allEquipment.find(e => e.id === equipmentId);
    if (!eq) return;

    // Gather every known gym (saved locations + any name already on equipment),
    // then drop the ones this equipment is already tagged to.
    const current = new Set(eq.locations || []);
    const gymNames = new Set();
    allLocations.forEach((l) => l?.name && gymNames.add(l.name));
    allEquipment.forEach((e) => (e.locations || []).forEach((l) => l && gymNames.add(l)));
    const available = [...gymNames].filter((g) => !current.has(g)).sort();

    if (available.length === 0) {
        const msg = gymNames.size === 0
            ? "Add a gym first — start a workout there and it's saved"
            : `Already at every gym`;
        showNotification(msg, 'info');
        return;
    }

    openGymPickerSheet({
        title: `Add ${eq.name || 'equipment'} to a gym`,
        subtitle: 'Pick the gym to add it to',
        gyms: available,
        currentGym: getSessionLocation(),
        onSelect: (gymName) => commitEquipmentLocation(equipmentId, gymName),
    });
}

async function commitEquipmentLocation(equipmentId, gymName) {
    try {
        const eq = allEquipment.find(e => e.id === equipmentId);
        if (!eq) return;
        if ((eq.locations || []).includes(gymName)) {
            showNotification(`Already at ${gymName}`, 'info');
            return;
        }
        const locations = [...(eq.locations || []), gymName];
        const userId = AppState.currentUser.uid;
        const payload = { locations };
        const derivedIds = deriveLocationIdsFromNames(locations);
        if (derivedIds.length) { payload.locationIds = derivedIds; }
        await updateDoc(doc(db, 'users', userId, 'equipment', equipmentId), payload);
        eq.locations = locations;
        if (derivedIds.length) eq.locationIds = derivedIds;
        AppState._cachedEquipment = allEquipment;
        showNotification(`Added to ${gymName}`, 'success', 1200);
        openEquipmentDetail(equipmentId);
    } catch (error) {
        console.error('Error adding location:', error);
        showNotification("Couldn't save — try again", 'error');
    }
}

export async function saveEquipmentField(equipmentId, field, value) {
    // Optimistic local update — mutate the in-memory cache FIRST so any
    // re-render triggered alongside this save (e.g., onchange cascades)
    // sees the new value. The Firestore write is still debounced.
    const eq = allEquipment.find(e => e.id === equipmentId);
    if (eq) eq[field] = value;

    // One timer PER machine + field (Dec 2026): a shared timer meant renaming
    // and then tapping a Type within 600 ms saved the type and dropped the
    // new name — the screen showed it, Firestore kept the old one.
    const key = `${equipmentId}:${field}`;
    clearTimeout(fieldSaveTimeouts.get(key));
    fieldSaveTimeouts.set(key, setTimeout(async () => {
        fieldSaveTimeouts.delete(key);
        try {
            const userId = AppState.currentUser.uid;
            await updateDoc(doc(db, 'users', userId, 'equipment', equipmentId), { [field]: value });
            showNotification('Saved', 'success', 900);
        } catch (error) {
            console.error(`Error saving equipment ${field}:`, error);
            showNotification("Couldn't save — try again", 'error');
        }
    }, 600));
}

export function draftEquipmentBaseWeight(value) {
    if (baseWeightDraft) baseWeightDraft.weight = Math.max(0, parseFloat(value) || 0);
}

export function draftEquipmentBaseWeightUnit(unit, btn) {
    if (!baseWeightDraft) return;
    baseWeightDraft.unit = unit;
    btn.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
}

/** Save a starting weight and the sets logged on that machine. Undo puts both back. */
async function saveEquipmentBaseWeight({ equipmentId, weight, unit }) {
    const eq = allEquipment.find(e => e.id === equipmentId);
    if (!eq) return;
    const sameUnit = (eq.baseWeightUnit === 'kg' ? 'kg' : 'lbs') === unit;
    if ((Number(eq.baseWeight) || 0) === weight && (sameUnit || !weight)) return;
    const { sets, unread, undo } = await runStartingWeight(equipmentId, async () => {
        const { saveStartingWeight } = await import('../data/starting-weight-save.js');
        return saveStartingWeight(eq, { weight, unit }, allEquipment);
    }) || {};
    if (!undo) return;
    const count = (n) => `${n} logged ${n === 1 ? 'set' : 'sets'}`;
    showNotification(
        [sets ? `${count(sets)} updated` : 'Saved', unread ? `${count(unread)} left as they were` : ''].filter(Boolean).join(', '),
        'success', 8000,
        { label: 'Undo', onClick: () => runStartingWeight(equipmentId, async () => { await undo(); showNotification('Put back', 'success'); }) },
    );
}

/** One at a time: a second save would read sets the first is still writing. */
function runStartingWeight(equipmentId, fn) {
    if (navigator.onLine === false) {
        showNotification('Go online to change the starting weight', 'warning');
        return Promise.resolve();
    }
    return once('starting-weight', async () => {
        try {
            const result = await fn();
            const shown = document.querySelector('.equipment-detail[data-equipment-id]');
            if (shown?.dataset.equipmentId === equipmentId) openEquipmentDetail(equipmentId);
            return result;
        } catch (error) {
            console.error('Error saving starting weight:', error);
            showNotification("Couldn't save the starting weight. Try again.", 'error');
            return undefined;
        }
    });
}

// Cleanup: autoParseEquipmentName was deleted — it referenced a
// KNOWN_BRANDS constant that was never defined and the function had
// no callers, so calling it would have crashed with ReferenceError.
// Re-add with a real KNOWN_BRANDS table if equipment-name parsing
// becomes a feature.

// Same-file window wiring for handlers rendered only by this module's own
// template strings — immune to main.js version skew (prod caches JS 1 year).
window.openCopyFromGymSheet = openCopyFromGymSheet;

// Equipment-detail read-first sheets (UX-4c).
window.openEquipmentIdentitySheet = openEquipmentIdentitySheet;
window.closeEquipmentIdentitySheet = closeEquipmentIdentitySheet;
window.identitySheetPickField = identitySheetPickField;
window.identitySheetSetType = identitySheetSetType;
window.openEquipmentBaseWeightSheet = openEquipmentBaseWeightSheet;
window.closeEquipmentBaseWeightSheet = closeEquipmentBaseWeightSheet;
window.openEquipmentExerciseSheet = openEquipmentExerciseSheet;
window.closeEquipmentExerciseSheet = closeEquipmentExerciseSheet;
window.removeExerciseFromEquipSheet = removeExerciseFromEquipSheet;
window.addGymPrompt = addGymPrompt;
window.retryFindMyGym = retryFindMyGym;
window.refreshGymsPage = refreshGymsPage;
// Tidy up — referenced only from this module's templates.
window.discoveryOpenUnmapped = discoveryOpenUnmapped;

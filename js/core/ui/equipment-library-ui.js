// The Machines page's frame and one machine's own page: its details, gyms, exercises and videos. The list is ui/machines-page-ui.js - core/ui/equipment-library-ui.js

import { AppState } from '../utils/app-state.js';
import { showNotification, escapeHtml, escapeAttr, displayWeight, formatSet, unitLabel, escapeJsArg } from './ui-helpers.js';
import { formatRelative, getDateString } from '../utils/date-helpers.js';
import { isFor, machinesAtGym, musclesOf } from '../features/machines-list.js';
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
import { getSessionLocation } from '../features/location-service.js';
import { getExercisePRs, inLbs } from '../features/pr-tracker.js';
import { findBestMatch } from '../features/fuzzy-match.js';
import { machineTypeLabel } from '../features/machine-display.js';
import { findsLine, likelyExercises, lineToSay, listedRef, loadFields, MACHINE_TYPES, toAsk, twinOf, weightFor } from '../features/machine-finds.js';
import { composeEquipmentName } from '../utils/equipment-name.js';
import { catalogMachineFacts } from '../data/equipment-create.js';
import { resolveLocationId } from '../data/location-id-resolver.js';
import { normalizeEquipName } from '../data/equipment-id-resolver.js';
import { BODY_PARTS, labelLine } from '../features/exercise-taxonomy.js';
import { once } from './busy.js';
import { machineVideos } from '../workout/form-video.js';
import { loadGuideIndex } from '../features/exercise-guides.js';
import { guideThumbHtml } from './exercise-guide-ui.js';
import { sendWaiting, shareAdded } from '../data/shared-gyms-data.js';
import { addFromList } from '../data/machine-add.js';
import { dropPhotoOf, removePhoto } from '../data/machine-photos-data.js';
import { loadLabel } from '../features/find-machine.js';
import { fillMachineShot, machineShotHTML, openedFrom } from './machine-more-ui.js';
import { lookHTML } from './machine-look.js';
import { makerTagHTML, whichOneHTML } from './machine-row.js';
import '../utils/phone-app.js';
import { drawMachines, findMyGym, gymOnShow, loadListings, settleGym } from './machines-page-ui.js';
import { offerToTellOthers } from './shared-gym-ui.js';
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
let _pendingGym = null; // the gym whose machines were searched, if that's where it was picked
let _detailGym = null;

/** Ask the library's next paint to open a specific equipment's detail page
 *  instead of the list. Race-free replacement for the old setTimeout guess.
 *  @param {string|Function} id - or what draws the page of one that isn't theirs yet */
export function setPendingEquipmentDetail(id, { gym = null } = {}) {
    _pendingDetailId = id || null;
    _pendingGym = gym;
}

// SH-6 — the detail / add-equipment screen was opened from ANOTHER page
// (the exercise editor, quick-edit "Full details"), so its back and its
// save return there via navigateBack instead of landing on the library
// list. Reset whenever the list view is restored.
let _detailFromElsewhere = false;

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
    scanReviewActive = false; // always land on the normal list, not the review view
    _detailFromElsewhere = false; // a standalone open is the library's own list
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
    settleGym();

    // Routed here to open a specific equipment's detail (e.g. quick-edit "Full
    // details")? Render it via this same async path so the list can never paint
    // over it — the equipment cache is already warm above, so no extra read.
    if (_pendingDetailId) {
        const id = _pendingDetailId;
        _pendingDetailId = null;
        if (typeof id === 'function') {
            _detailFromElsewhere = true;
            id();
            return;
        }
        await openEquipmentDetail(id, { fromElsewhere: true, gym: _pendingGym });
        return;
    }

    // Catalog: prefer AppState (populated by app-init) but kick off a load if
    // it isn't there yet. Render immediately with augmented-static fallback.
    if (!AppState.equipmentCatalog) {
        loadEquipmentCatalog()
            .then((cat) => {
                AppState.equipmentCatalog = cat;
                redrawList();
            })
            .catch((err) => console.error('Catalog load failed:', err));
    }

    renderEquipmentLibrary();
    loadListings();
    sendWaiting();
    if (!goingBack) findMyGym();

    // Background scan for workout-history equipment names that don't appear in
    // the library. Non-blocking — banner appears on the next render once the
    // scan completes.
    scanForUnlinkedEquipment().then(() => {
        redrawList();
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

/** The list, or the review of old names. A machine's own page makes room for it. */
function renderEquipmentLibrary() {
    if (scanReviewActive) { renderScanReview(); return; }
    restoreLibraryHeader();
    // Whatever changed on a machine's page is in this list; adding one elsewhere is in the other.
    if (AppState._cachedEquipment) allEquipment = AppState._cachedEquipment;
    else AppState._cachedEquipment = allEquipment;
    drawMachines({ names: getUnlinkedActive().length });
}

/** Something arrived for the list: only if it's what's showing. */
const redrawList = () => { if (document.querySelector('#equipment-library-content .gym-switch')) renderEquipmentLibrary(); };

let _listScrollTop = 0; // the machine list's scroll, restored on Back from a machine

/**
 * Restore the static page-header to its index.html state.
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

// ===================================================================
// "BROWSE BY BODY PART" — picking a machine from the big list in a workout
// ===================================================================

let quickAddState = null;
// Shape: { gymName, search, pick, alreadyTagged: Set<catalogRef>, chosen, allMachines, onDone, picked }

/**
 * One tap on a row adds that machine at `gymName` and hands it to `onDone`.
 * Closing without a pick calls it with [].
 * `initialSearch` — what was typed in the picker, so it isn't typed twice.
 */
export function openQuickAddSheet(gymName, { onDone, initialSearch = '' } = {}) {
    if (!gymName || typeof onDone !== 'function') return;
    const allMachines = flattenCatalogMachines();
    // Only the same catalog entry or full name counts as already here: owning
    // one brand's Leg Press doesn't make every Leg Press yours.
    const atGym = machinesAtGym(AppState._cachedEquipment || allEquipment, (AppState._cachedLocations || []).find((l) => l.name === gymName) || { name: gymName });
    const refs = new Set(atGym.map((eq) => eq.catalogRef));
    const names = new Set(atGym.map((eq) => normalizeEquipName(eq.name || '')));
    quickAddState = {
        gymName, onDone, allMachines,
        search: String(initialSearch || '').trim(),
        pick: { part: '', muscle: '' },
        chosen: null,
        alreadyTagged: new Set(allMachines.filter((m) => refs.has(m.catalogRef)
            || names.has(normalizeEquipName(composeEquipmentName({ brand: m.brandName, line: m.lineName, function: m.name })))).map((m) => m.catalogRef)),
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
        title: 'Browse by body part',
        subtitle: 'Tap the one you use',
        size: 'tall',
        bodyId: 'qa-sheet-body',
        bodyHTML: renderQuickAddBody(),
        // The old sheet focused the search on open so the keyboard rose at once.
        search: {
            placeholder: 'Search catalog…',
            value: quickAddState.search,
            onInput: (value) => setQuickAddSearch(value),
        },
        footerHTML: '<button type="button" class="sheet__action" onclick="closeQuickAddSheet()">Close</button>',
        // Every dismiss (Close, backdrop, Escape, swipe) ends the session.
        // Commit paths read what they need from the state before closing.
        onClose: ({ leaving = false } = {}) => {
            const s = quickAddState;
            quickAddState = null;
            // Closed without picking: back to the picker it came from, unless
            // the whole screen is going away.
            if (s && !s.picked && !leaving) s.onDone([]);
        },
    });
    drawQuickAddMuscles();
}

/**
 * Render just the scrollable body — called on search/chip/check changes to
 * avoid recreating the whole sheet (preserves animation + scroll position).
 */
function renderQuickAddBody() {
    const { chosen, alreadyTagged } = quickAddState;
    const grouped = filterQuickAddCatalog();
    const totalResults = [...grouped.values()].reduce((s, list) => s + list.length, 0);

    const countHTML = `<div class="qa-sheet__result-count">${totalResults} result${totalResults !== 1 ? 's' : ''}</div>`;

    let resultsHTML;
    if (totalResults === 0) {
        resultsHTML = `<div class="qa-sheet__empty">No machines match. Try the brand or part of the name.</div>`;
    } else {
        resultsHTML = [...grouped.entries()].map(([bp, machines]) => `
            <div class="qa-sheet__group-header">
                <span class="qa-sheet__group-name">${escapeHtml(bp)}</span>
                <span class="qa-sheet__group-count">${machines.length}</span>
            </div>
            ${machines.map((m) => renderQuickAddRow(m, chosen === m.catalogRef, alreadyTagged.has(m.catalogRef))).join('')}
        `).join('');
    }

    return '<div class="muscle-row" id="qa-muscles" role="group" aria-label="Muscle"></div>' + countHTML + resultsHTML;
}

/** One machine in it. */
function renderQuickAddRow(machine, isChosen, isHere) {
    const typeInfo = EQUIPMENT_TYPE_ICONS[machine.type] || EQUIPMENT_TYPE_ICONS.Other;
    return `
        <div class="qa-row${isChosen ? ' is-checked' : ''}" onclick="toggleQuickAddRow('${escapeJsArg(machine.catalogRef)}')" role="button" tabindex="0">
            <span class="qa-row__icon equip-row__icon--${slugType(machine.type)}"><i class="fas ${typeInfo.icon}"></i></span>
            <div class="qa-row__info">
                <div class="qa-row__name">${escapeHtml(machine.name)}</div>
                <div class="qa-row__meta">${isHere ? 'Already at this gym' : `${escapeHtml(machine.brandName)} · ${escapeHtml(machine.lineName)}`}</div>
                <div class="qa-row__meta">${escapeHtml(machineTypeLabel(machine.type))}</div>
            </div>
        </div>
    `;
}

/** The tap is the answer. */
export function toggleQuickAddRow(catalogRef) {
    if (!quickAddState) return undefined;
    quickAddState.chosen = catalogRef;
    rerenderQuickAddBody(); // marks the row while it saves
    return once('quick-add', async () => {
        const state = quickAddState;
        const added = await addFromList(state.chosen, { gym: state.gymName }).catch((err) => { console.error('❌ Adding a machine failed:', err); return null; });
        // Went back while it was saving: the machine is in their list now, but
        // they didn't wait for it, so don't pick it for them.
        if (quickAddState !== state) return;
        if (!added) {
            state.chosen = null;
            rerenderQuickAddBody();
            showNotification("Couldn't save — try again", 'error');
            return;
        }
        state.picked = true;
        closeQuickAddSheet();
        try { await state.onDone([added.equipment]); } catch (e) { console.error('Quick-add onDone threw:', e); }
    });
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

/**
 * Dismiss the Quick-add sheet without saving.
 */
export function closeQuickAddSheet() {
    closeSheet('qa-sheet'); // onClose clears quickAddState
    quickAddState = null;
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
export function gymsWithEquipment(excludeGym) {
    const exclude = (excludeGym || '').toLowerCase();
    const names = new Set();
    for (const eq of AppState._cachedEquipment || allEquipment) {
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

export function openGymPickerSheet({ title, subtitle, gyms, currentGym, onSelect }) {
    // Re-opening replaces an open picker in place (no onClose), so setting
    // the callback first is safe.
    gymPickerOnSelect = onSelect;

    // Sort: current gym first if known, then alphabetical
    const sorted = [...gyms].sort((a, b) => {
        if (a === currentGym) return -1;
        if (b === currentGym) return 1;
        return a.localeCompare(b);
    });

    const rowsHTML = sorted.map((g) => {
        const isHere = g === currentGym;
        return `
            <button type="button" class="srow srow--button srow--clickable" onclick="commitGymPick('${escapeJsArg(g)}')">
                <span class="srow-info"><span class="srow-name">${escapeHtml(g)}${isHere ? '<span class="gym-card__here-pill">Here</span>' : ''}</span></span>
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
 * Convert an equipment type name to a CSS class slug ("Plate-Loaded" → "plate-loaded").
 */
function slugType(type) {
    return String(type || 'Other').toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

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

// ===================================================================
// EQUIPMENT DETAIL VIEW
// ===================================================================

export async function openEquipmentDetail(equipmentId, { fromElsewhere = false, gym = null } = {}) {
    if (fromElsewhere) { _detailFromElsewhere = true; _detailGym = gym; }
    openedFrom(_detailFromElsewhere ? _detailGym : gymOnShow());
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

    const id = escapeJsArg(equipmentId);
    const named = equipment.function || equipment.name || 'Unnamed machine';
    const maker = equipment.brand && equipment.brand !== 'Unknown' ? equipment.brand : '';
    const row = (label, value, onclick) => `
        <button type="button" class="srow srow--button srow--clickable" onclick="${onclick}" aria-haspopup="dialog">
            <span class="srow-info"><span class="srow-name">${label}</span></span>
            <span class="srow-right"><span class="srow-value">${escapeHtml(value)}</span> <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i></span>
        </button>`;
    const weight = `${equipment.baseWeight || 0} ${unitLabel(equipment.baseWeightUnit || 'lbs')}`;
    const inList = listedAs(equipment);
    const video = machineVideos(equipment)[0]?.url || inList?.videos?.[0] || '';

    showMachinePage({ id: equipmentId, title: named, more: `openMachineMore('${id}', '${gearWord(equipment)}')`, html: (fold) => `
            <p class="machine-by">${makerTagHTML(maker)}${equipment.line && equipment.line !== named ? ` <span>${escapeHtml(equipment.line)}</span>` : ''}</p>
            ${lookHTML({ video, brand: maker, page: inList?.page, watch: `awShowFormVideo('${escapeJsArg(video)}', '${escapeJsArg(equipment.name || 'This machine')}')` })}
            ${machineShotHTML(equipment)}
            ${machineFindsHTML(equipment)}
            <div class="group">
                ${BASE_WEIGHT_TYPES.includes(equipment.equipmentType) ? row('Starting weight', equipment.baseWeight > 0 ? weight : 'Not set', `openEquipmentBaseWeightSheet('${id}')`) : ''}
                ${row(MACHINE_TYPES.includes(equipment.equipmentType) ? 'How it loads' : 'Type', loadLabel(equipment.equipmentType) || 'Not set', `openEquipmentIdentitySheet('${id}')`)}
                ${fold('uses', 'Used for', exercises.length > 1 ? `${exercises.length} exercises` : exercises[0]?.name || 'Nothing yet', usesHTML(equipment, exercises, listed))}
                ${machineVideosHTML(equipment, fold)}
                ${fold('notes', 'My notes', notes.split('\n')[0], `
                    <textarea class="field-input equip-notes" aria-label="My notes" placeholder="Setting 5 for chest fly, setting 8 for pushdown"
                        oninput="saveEquipmentNotes('${id}', this.value)">${escapeHtml(notes)}</textarea>`)}
            </div>
            <div class="group"><div class="srow"><span class="srow-info"><span class="srow-name">Your sets on it</span>
                <span class="srow-desc">${escapeHtml(setsLine(equipment))}</span></span></div></div>` });
    fillMachineShot(equipment);
}

/** One just added: its page, on what they tapped to add it. @param {''|'weight'|'notes'} then */
export async function openMachineAfterAdding(id, then = '') {
    await refreshEquipmentCaches();
    await openEquipmentDetail(id);
    if (then === 'weight') openEquipmentBaseWeightSheet(id);
    if (then === 'notes') {
        const notes = document.querySelector('.equipment-detail [data-part="notes"]');
        if (notes) notes.open = true;
        notes?.querySelector('textarea')?.focus();
    }
}

/**
 * A machine's page, in place of the list: its header, and Back to where they were in the list.
 * @param {{id: string, title: string, more: string, html: (fold: Function) => string}} o
 *   more: what "…" does · html: gets `fold(part, label, value, inside)`, a row that opens in place
 */
export function showMachinePage({ id, title, more, html }) {
    const container = document.getElementById('equipment-library-content');
    if (!container) return;
    const staticHeader = document.querySelector('#equipment-library-section .page-header');
    // One way out: back. Everything on this page saves by itself.
    if (staticHeader) {
        staticHeader.innerHTML = `
            <div class="page-header__left">
                <button class="page-header__back" onclick="backToEquipmentList()" aria-label="Back">
                    <i class="fas fa-chevron-left"></i>
                </button>
                <h1 class="page-header__title machine-title">${escapeHtml(title)}</h1>
            </div>
            <div class="page-header__actions">
                <button type="button" class="btn-icon" onclick="${more}" aria-haspopup="dialog" aria-label="More for this machine"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>
            </div>
        `;
        staticHeader.dataset.mutated = '1';
    }

    // Preserve scroll across in-place re-renders so a sheet save doesn't fling
    // the page back to the top — the old full-innerHTML reset's worst tic.
    // A machine opened from a list starts at its top, and Back returns to the row.
    const shown = container.querySelector('.equipment-detail');
    if (!shown) _listScrollTop = container.scrollTop;
    const same = shown?.dataset.equipmentId === id;
    const prevScroll = same ? container.scrollTop : 0;
    // Saving something draws the page again: what they had open stays open.
    const open = new Set(same ? [...shown.querySelectorAll('details[open]')].map((d) => d.dataset.part) : []);
    const fold = (part, label, value, inside) => `
        <details class="machine-fold" data-part="${part}"${open.has(part) ? ' open' : ''}>
            <summary class="srow"><span class="srow-info"><span class="srow-name">${label}</span></span>
            <span class="srow-right"><span class="srow-value">${escapeHtml(value)}</span> <i class="fas fa-chevron-down srow-chev" aria-hidden="true"></i></span></summary>
            <div class="machine-fold__in">${inside}</div>
        </details>`;
    container.innerHTML = `<div class="equipment-detail" data-equipment-id="${escapeAttr(id)}">${html(fold)}</div>`;
    container.scrollTop = prevScroll;
    hydrateGuidePics(container);
}

/** How often, the best set, and when last. */
function setsLine(equipment) {
    const { sessions, pr } = computeEquipmentDetailStats(equipment);
    if (!sessions) return 'None yet';
    const best = pr && displayWeight(pr.weight, pr.unit || 'lbs', AppState.globalUnit || 'lbs');
    return [`${sessions} workout${sessions === 1 ? '' : 's'}`, best ? `Best ${best.value} ${unitLabel(best.label)} × ${pr.reps}` : '',
        equipment.lastUsed ? `Last ${formatRelative(equipment.lastUsed)}` : ''].filter(Boolean).join(' · ');
}

/** Its exercises. A row opens the sheet about that exercise; its picture opens the how-to. */
function usesHTML(equipment, exercises, listed) {
    const id = escapeJsArg(equipment.id);
    return `<div class="group">
        ${exercises.map((ex) => `
        <div class="row-card" role="button" tabindex="0" onclick="openEquipmentExerciseSheet('${id}', '${escapeJsArg(ex.name)}')" aria-haspopup="dialog">
            <span class="equip-uf-pic" data-guide-pic="${escapeAttr(ex.name)}">${guideThumbHtml(ex.name)}</span>
            <div class="row-card__content">
                <div class="row-card__title">${escapeHtml(ex.name)}</div>
                ${ex.labels ? `<div class="row-card__subtitle">${escapeHtml(ex.labels)}</div>` : ''}
            </div>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </div>`).join('')}
        ${listed ? `
        <button type="button" class="row-card" onclick="addListedExercises('${id}')">
            <div class="row-card__content">
                <div class="row-card__title">Add ${escapeHtml(listed.exerciseTypes.join(', ').replace(/, ([^,]*)$/, ' and $1'))}</div>
                <div class="row-card__subtitle">${listed.byName ? 'Going by its name' : 'What this machine is for, from the machine list'}</div>
            </div>
            <i class="fas fa-plus row-card__action" aria-hidden="true"></i>
        </button>` : ''}
        <button type="button" class="row-card" onclick="assignExerciseToEquipment('${id}')">
            <div class="row-card__content"><div class="row-card__title">Add an exercise</div></div>
            <i class="fas fa-plus row-card__action" aria-hidden="true"></i>
        </button>
    </div>`;
}

/** Its gyms, behind the three dots on the page. */
window.openMachineGyms = (equipmentId) => {
    const equipment = allEquipment.find((e) => e.id === equipmentId);
    if (!equipment) return;
    const id = escapeJsArg(equipmentId);
    const locations = equipment.locations || [];
    mountEquipSheet('machine-gyms', {
        title: "Gyms it's at",
        subtitle: equipment.function || equipment.name,
        body: `<div class="group">
            ${locations.map((loc) => `
            <div class="row-card row-card--static">
                <div class="row-card__content"><div class="row-card__title">${escapeHtml(loc)}</div></div>
                ${getSessionLocation() === loc ? '<span class="gym-card__here-pill">Here</span>' : ''}
                <button type="button" class="btn-icon" onclick="machineGymTap('${id}', 'remove', '${escapeJsArg(loc)}')" aria-label="Remove from ${escapeAttr(loc)}"><i class="fas fa-times" aria-hidden="true"></i></button>
            </div>`).join('')}
            <button type="button" class="row-card" onclick="machineGymTap('${id}', 'add')">
                <div class="row-card__content"><div class="row-card__title">Add it to a gym</div></div>
                <i class="fas fa-plus row-card__action" aria-hidden="true"></i>
            </button>
        </div>`,
        actions: [{ label: 'Done', onClick: 'machineGymTap()', primary: true }],
    });
};
window.machineGymTap = (equipmentId, what, gym) => {
    dismissEquipSheet('machine-gyms');
    if (what === 'remove') removeEquipmentLocation(equipmentId, gym);
    if (what === 'add') addEquipmentLocation(equipmentId);
};

// ── What we found out about it (machine-finds.js) ──

/** "Not sure" keeps the question: it's what the "Which one?" mark in the list is about. */
const matchesToAsk = (equipment) => toAsk(equipment, getCatalogSync()).fits;
/** What the list says about it: picked, or its name says which one it is. */
const listedAs = (equipment) => resolveCatalogRef(listedRef(equipment, getCatalogSync()), getCatalogSync())?.machine || null;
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
        parts.push(whichOneHTML({
            fits: ask, brand: equipment.brand, more: toAsk(equipment, getCatalogSync()).more, has: new Set(allEquipment.map((e) => e.catalogRef).filter(Boolean)),
            onPick: (ref) => `pickListMachine('${id}', '${escapeJsArg(ref)}')`,
            last: ask.length > 1 ? 'None of these' : 'No, another one', onLast: `sayNoToFind('${id}', 'list')`,
        }));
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
    const lookable = Config.ADMIN_UID === AppState.currentUser?.uid && !listedRef(equipment, getCatalogSync()) && !ask.length && !equipment.lookup
        && equipment.brand && equipment.brand !== 'Unknown'
        && (!machineVideos(equipment).length || (equipment.equipmentType === 'Plate-Loaded' && !(equipment.baseWeight > 0)));
    if (weight || lookable) {
        parts.push(`<div class="group equip-finds">${weight ? `
            <div class="row-card row-card--static">
                <div class="row-card__content" role="button" tabindex="0" onclick="takeFoundWeight('${id}')">
                    <div class="row-card__title">Use starting weight ${inMyUnit(weight.lb)}</div>
                    <div class="row-card__subtitle">${weight.from === 'list' ? 'From the machine list' : `From ${escapeHtml(equipment.brand)}'s page`}${weight.perArmStated ? '' : ", which doesn't say if that's one arm or both"}</div>
                </div>
                ${no('weight', 'Leave the starting weight as it is')}
            </div>` : ''}${lookable ? `
            <button type="button" class="row-card" onclick="lookUpMachineOnline('${id}')">
                <div class="row-card__content">
                    <div class="row-card__title">Look it up online</div>
                    <div class="row-card__subtitle">It isn't in the machine list. We can search for a video, and for some brands the starting weight.</div>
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

/** The cross, or "None of these". The owner's machine then waits for an online search. */
window.sayNoToFind = (equipmentId, what) => withFinds(equipmentId, (equipment) => saveFinds(equipment, {
    findsNo: [...new Set([...(equipment.findsNo || []), what])],
    ...(what === 'list' && !equipment.lookup && Config.ADMIN_UID === AppState.currentUser?.uid ? { lookup: { state: 'waiting', on: getDateString() } } : {}),
}));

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

/** Several videos of it unfold here. The first one is at the top of the page. */
function machineVideosHTML(equipment, fold) {
    const videos = machineVideos(equipment);
    const watch = (v, label, about = '') => `
        <button type="button" class="srow srow--button srow--clickable" onclick="awShowFormVideo('${escapeJsArg(v.url)}', '${escapeJsArg(equipment.name || 'This machine')}')">
            <span class="srow-info"><span class="srow-name">${label}</span>${about ? `<span class="srow-desc">${escapeHtml(about)}</span>` : ''}</span>
            <span class="srow-right"><span class="srow-value">Watch</span> <i class="fas fa-play srow-chev" aria-hidden="true"></i></span>
        </button>`;
    const shows = (v) => (v.shows.length ? `Shows ${v.shows.join(', ')}` : '');
    if (videos.length < 2) return ''; // at the top of the page
    return fold('videos', 'How-to videos', String(videos.length), `<div class="group">${videos.map((v) => watch(v, 'This machine', shows(v))).join('')}</div>`);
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
        message: `This can't be undone.${equipment?.photoAt ? " The photo you shared stays on the gym's list. If it's a mistake or somebody is in it, remove the photo first." : ''}`,
        confirmLabel: 'Delete machine',
        cancelLabel: 'Keep it',
        destructive: true,
    });
    if (!confirmed) return;

    try {
        if (equipment) await dropPhotoOf(equipment);
        await getManager().deleteEquipment(equipmentId);
        allEquipment = allEquipment.filter(e => e.id !== equipmentId);
        AppState._cachedEquipment = allEquipment;

        showNotification('Deleted', 'success', 1500);
        backToEquipmentList();
    } catch (error) {
        console.error('Error deleting equipment:', error);
        showNotification("Couldn't delete that machine", 'error');
    }
}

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
export const BASE_WEIGHT_TYPES = ['Plate-Loaded', 'Machine', 'Barbell', 'Cable', 'Bench', 'Rack'];

/** Suggested default base weights when switching type */
// (BASE_WEIGHT_SUGGESTIONS moved to data/equipment-create.js#suggestedBaseWeight.)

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
    equipmentId: null,
    field: null,          // 'brand' | 'line' | 'function'
    searchTerm: '',
    customMode: false,
    returnToIdentity: false, // opened from the identity ("Edit equipment") sheet
};

export function openBrandPicker(equipmentId)    { openFieldPicker(equipmentId, 'brand'); }
export function openLinePicker(equipmentId)     { openFieldPicker(equipmentId, 'line'); }
export function openFunctionPicker(equipmentId) { openFieldPicker(equipmentId, 'function'); }

function openFieldPicker(equipmentId, field) {
    if (!allEquipment.find(e => e.id === equipmentId)) return;
    fieldPickerState.equipmentId = equipmentId;
    fieldPickerState.field = field;
    fieldPickerState.searchTerm = '';
    fieldPickerState.customMode = false;
    fieldPickerState.returnToIdentity = false;
    renderFieldPicker();
}

/**
 * Which identity fields an update empties that HAD a value — the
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
    const { equipmentId, field } = fieldPickerState;
    const eq = allEquipment.find(e => e.id === equipmentId) || {};

    if (field === 'brand') {
        return {
            options: getDetailBrandSuggestions(),
            currentValue: eq.brand && eq.brand !== 'Unknown' ? eq.brand : null,
            title: 'Select brand',
            scopeLabel: 'All brands and your own',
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
        scopeHint = 'Set the brand to see its machines.';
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

    // Persist to Firestore + the local cache, then re-render the
    // detail page. Cascade clears are applied in a single update object.
    const doc0 = allEquipment.find(e => e.id === equipmentId) || {};
    const update = { [field]: v };
    if (field === 'brand') { update.line = null; update.function = null; }
    if (field === 'line')  { update.function = null; }
    if (field === 'function') {
        // Catalog auto-fill — so we only fill fields the user hasn't already set.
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
        // Your copy of a photo taken there goes too: it's of the one that stood in that gym.
        const left = allLocations.find(l => l.name === locationName);
        if (eq.photoAt && eq.photoAt === left?.id) await removePhoto(eq, { listed: false });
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
        shareAdded(eq, gymName);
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

// Template Selection Module - core/template-selection.js
// Handles template browsing, selection, and immediate usage

import { AppState } from '../utils/app-state.js';
import { getCategoryIcon, debugLog } from '../utils/config.js';
import { showNotification, escapeHtml, escapeAttr, displayWeight, formatSet, unitLabel, escapeJsArg } from './ui-helpers.js';
import { guideLargeHtml, keepClips } from './exercise-guide-ui.js';
import { exercisePicHtml } from './exercise-grid.js';
import { workoutCardHTML, workoutGroupHTML } from './workout-card.js';
import { loadGuideIndex } from '../features/exercise-guides.js';
import { formatRelative, formatDuration } from '../utils/date-helpers.js';
import { confirmSheet } from './confirm-sheet.js';
import { drawWorkoutGearNote } from './gear-note.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { once } from './busy.js';
import { createPendingEdit } from './pending-edit.js';
import { setRowEquipment } from '../data/equipment-row.js';
import { normalizeExercisesToArray } from '../utils/template-helpers.js';
import { getExerciseName } from '../utils/workout-helpers.js';
import { forgetPage, setBottomNavVisible, updateBottomNavActive } from './navigation.js';
import { showFirstUseTip } from '../features/first-use-tips.js';
import { machinePrompt } from '../features/machine-display.js';
import { workoutsList, lastSessionOf } from '../features/workouts-list.js';
import { currentWeekPlan, DAY_KEYS, DAY_LABELS } from '../features/week-plan.js';
import { dayNames, daysOf } from '../features/own-week.js';
import { pickingFor, readWeek, stopPicking, toggleDayOf, weekIsTheirs, weekNow } from './own-week-ui.js';
import { isOrderPlan, planTemplateIds } from '../features/plan-days.js';
import { ROTATION_MEMORY_DAYS } from '../features/exercise-rotation.js';
import { applyChange, holdChange } from '../features/exercise-clock.js';
import { fullName, minutesOf, setsByMuscle } from '../features/ready-workouts.js';
import { findInLibrary } from '../features/exercise-taxonomy.js';
import { gymLines, withGymEntry } from '../features/machine-switch.js';

// ===================================================================
// TEMPLATE SELECTION STATE
// ===================================================================

// Track which containers already have delegation listeners
const delegatedContainers = new WeakSet();


// ===================================================================
// TEMPLATE SELECTION UI
// ===================================================================




export async function selectTemplate(templateId, isDefault = false) {
    if (!AppState.currentUser) {
        showNotification('Sign in to start workouts', 'warning');
        return;
    }

    try {
        let selectedTemplate = null;

        if (isDefault) {
            // Find in default workout plans
            selectedTemplate = AppState.workoutPlans.find(
                (plan) => plan.day === templateId || plan.name === templateId || plan.id === templateId
            );
        } else {
            // Load user's custom templates
            const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
            const workoutManager = new FirebaseWorkoutManager(AppState);
            const userTemplates = await workoutManager.getUserWorkoutTemplates();

            selectedTemplate = userTemplates.find(
                (template) => template.id === templateId || template.name === templateId
            );
        }

        if (!selectedTemplate) {
            console.error('❌ Template not found');
            return;
        }

        // Import and use startWorkout function (dynamic import to avoid circular dependency)
        const { startWorkout } = await import('../workout/workout-core.js');
        await startWorkout(selectedTemplate.day || selectedTemplate.name || templateId, { templateId: selectedTemplate.id });
    } catch (error) {
        console.error('Error selecting template:', error);
        showNotification("Couldn't start workout", 'error');
    }
}

export function showWorkoutSelector() {
    const workoutSelector = document.getElementById('workout-selector');
    const activeWorkout = document.getElementById('active-workout');
    const workoutManagement = document.getElementById('workout-management');
    const historySection = document.getElementById('workout-history-section');
    const dashboard = document.getElementById('dashboard');

    // Hide all other sections
    if (activeWorkout) activeWorkout.classList.add('hidden');
    if (workoutManagement) workoutManagement.classList.add('hidden');
    if (historySection) historySection.classList.add('hidden');
    if (dashboard) dashboard.classList.add('hidden');

    // Show workout selector
    if (workoutSelector) workoutSelector.classList.remove('hidden');

    // Show bottom nav and set workout tab active
    setBottomNavVisible(true);
    updateBottomNavActive('workout');

    stopPicking(); // what's opened from here isn't for a day in their week

    // Render the new flat template list UI
    renderWorkoutSelectorUI();

    // First-use tip for new users
    showFirstUseTip('workout-selector');
}

// ===================================================================
// WORKOUT SELECTOR — flat template list with filter pills
// ===================================================================

/** Active category filter for the workout selector (null = "All") */
let activeSelectorCategory = null;

/** What's typed in the page's search, lowercase. With this or a category the page shows matches. */
let selectorSearchTerm = '';

/**
 * Canonical Title-Case form for a category string. The details-accordion
 * chips save lowercase tokens (push/pull/legs/core/cardio/other), while
 * getWorkoutCategory returns Title-Case ("Push", "Pull", …). Without
 * normalizing, the pill list renders BOTH "push" and "Push" for the same
 * logical bucket.
 */
function normalizeCategoryLabel(raw) {
    const k = (raw || '').toLowerCase().trim();
    if (k === 'push') return 'Push';
    if (k === 'pull') return 'Pull';
    if (k === 'legs' || k === 'leg') return 'Legs';
    if (k === 'core') return 'Core';
    if (k === 'cardio') return 'Cardio';
    if (k === 'other' || k === 'mixed' || k === '') return 'Other';
    // Unknown custom value — preserve the user's casing if it looks
    // intentional, otherwise Title-Case the first letter.
    return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/**
 * Effective category for a template: the explicit `category` field wins over
 * the name-derived fallback. Without this, changing a workout's category in
 * the details accordion saves to Firestore but the pill filter keeps using
 * getWorkoutCategory(name) — so the row never moves between pills.
 */
function effectiveTemplateCategory(t) {
    if (!t) return 'Other';
    return normalizeCategoryLabel(t.category || getWorkoutCategory(t._name || t.name || t.day));
}

/** Cached recent workout history for template recency sorting */
let cachedWorkoutHistory = null;

/** The exercise whose sheet is open: { templateId, index }. */
let openExercise = null;

/** Phase 3b — which template the dedicated editor page is currently showing.
 *  The list is now read-first: tapping a row opens this editor on its own page
 *  (#workout-editor-section) instead of expanding in place. */
let activeEditorTemplateId = null;

/** The ready-made workout on the page: a workout like any other, that isn't saved anywhere yet. */
let readyMade = null;
const READY_ID = 'ready-made';

/** A workout of a plan they're still building, while it's on the page. */
let draftWorkout = null;
const DRAFT_ID = 'plan-draft';

/** Phase 7 — session-level cache for last-session lookups so re-renders of the
 *  selector don't re-hit Firestore. Key = `${exerciseName}__${equipment}`.
 *  Cleared by clearSelectorCache (every history change). */
const _lastSessionCache = new Map();

async function getLastSessionForExercise(exerciseName, equipment = null) {
    if (!exerciseName) return null;
    const key = `${exerciseName}__${equipment || ''}`;
    if (_lastSessionCache.has(key)) return _lastSessionCache.get(key);
    try {
        const { getLastSessionDefaults } = await import('../data/data-manager.js');
        const result = await getLastSessionDefaults(exerciseName, equipment || null);
        if (result && result.date) {
            const parts = result.date.split('-');
            if (parts.length === 3) {
                const d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
                result.daysAgo = Math.floor((Date.now() - d.getTime()) / (24 * 60 * 60 * 1000));
            }
        }
        _lastSessionCache.set(key, result);
        return result;
    } catch {
        _lastSessionCache.set(key, null);
        return null;
    }
}

/** All loaded templates (cached for inline editor access) */
let loadedTemplates = [];

const templateOf = (id) => (readyMade && id === READY_ID ? readyMade : draftWorkout && id === DRAFT_ID ? draftWorkout : loadedTemplates.find(t => t._id === id));

/**
 * Two things other screens count on having once the workouts list has opened:
 * the machine list (saves check a row's machine against it) and which gym you're
 * at (the machine photo check, the Equipment page and exercise history read it).
 * With no machines the gym is never looked up, so someone who only logs weights
 * isn't asked for their location here. The gym lookup isn't waited for.
 */
async function warmMachinesAndGym() {
    try {
        if (!AppState._cachedEquipment) {
            const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
            AppState._cachedEquipment = await new FirebaseWorkoutManager(AppState).getUserEquipment();
        }
        if (!AppState._cachedEquipment?.length) return;
        import('../features/gym-session-context.js').then((m) => m.resolveSessionGym()).catch(() => {});
    } catch (err) {
        console.error('Loading machines for the workouts list failed:', err);
    }
}

/**
 * Load the machine list + recent workout history, then rebuild the template working
 * set (`loadedTemplates`) from AppState.workoutPlans. Shared by the list view
 * and the Phase 3b editor page so both have their data regardless of which one
 * the user reached first (e.g. a deep-link straight into the editor).
 */
let _selectorFreshAt = 0;

async function ensureSelectorContext() {
    await warmMachinesAndGym();

    // Staleness fix (owner screenshot): coach-side renames/archives happen in
    // Firestore, but this list rendered a session-old AppState.workoutPlans —
    // showing pre-rename names and archived rows. Refetch when older than 30s
    // (coach action cards and pull-to-refresh still invalidate immediately).
    if (AppState.currentUser && (AppState._templatesStale || Date.now() - _selectorFreshAt > 30000)) {
        try {
            const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
            // TP-6 j — after a server write the device cache is the old copy:
            // only a server answer clears the stale flag.
            const mgr = new FirebaseWorkoutManager(AppState);
            AppState.workoutPlans = await mgr.getUserWorkoutTemplates({ fromServer: !!AppState._templatesStale });
            if (mgr.lastTemplatesFromServer) AppState._templatesStale = false;
            _selectorFreshAt = Date.now();
        } catch { /* offline — render what we have */ }
    }
    // Week plan is the scheduling truth for row meta (5.5.5).
    await readWeek();

    // Load workout history for recency sorting + "usually" derivation (cached).
    if (!cachedWorkoutHistory && AppState.currentUser) {
        try {
            // The app's shared history (session-cached, from the device first):
            // "last done" and the 90-day "Older" fold need more than the last
            // 50 sessions — at five a week that was only ten weeks.
            const { loadAllWorkouts } = await import('../data/data-manager.js');
            cachedWorkoutHistory = [...(await loadAllWorkouts(AppState))]
                .sort((a, b) => String(b.completedAt || b.date || '').localeCompare(String(a.completedAt || a.date || '')));
        } catch {
            cachedWorkoutHistory = [];
        }
    }

    // Use AppState.workoutPlans as the single source of truth (already deduped)
    const allTemplates = (AppState.workoutPlans || []).map(t => ({
        ...t,
        _id: t.id || t.day,
        _name: t.name || t.day,
        _isDefault: !t.isCustom,
    }));
    loadedTemplates = allTemplates;
    return allTemplates;
}

/** Load what the page needs, then draw it. */
async function renderWorkoutSelectorUI() {
    if (!document.getElementById('template-list')) return;
    await ensureSelectorContext();
    drawWorkoutSelector();
}

/** Draw the page from what's loaded. Search and the category chips come here too, so clearing them gives back the same list. */
function drawWorkoutSelector() {
    const container = document.getElementById('template-list');
    if (!container) return;
    const active = loadedTemplates.filter(t => !t.archived);
    renderCategoryPills(document.getElementById('category-pills'), [...new Set(active.map(effectiveTemplateCategory))]);

    const list = workoutsList({
        templates: loadedTemplates,
        workouts: cachedWorkoutHistory || [],
        weekPlan: currentWeekPlan({ workouts: cachedWorkoutHistory, templates: loadedTemplates }),
        today: AppState.getTodayDateString(),
    });
    // "Archived" and "Older" fold away together, and stay open while you restore one.
    const foldOpen = !!container.querySelector('.ws-older')?.open;
    container.innerHTML = selectorSearchTerm || activeSelectorCategory
        ? searchResultsHTML(list)
        : workoutsPageHTML(list, foldOpen);
    setupSelectorDelegation(container);
}

/** The whole page: today's workout, the ways to start something else, then the lists. */
function workoutsPageHTML({ today, comingUp, others, starters, older, archived }, foldOpen) {
    const hasPlan = AppState._activeProgram || comingUp.length > 0
        || planTemplateIds(AppState._weekPlan).length > 0 || loadedTemplates.some(t => t.planOwned && !t.archived);
    const othersTitle = comingUp.length ? 'Your other workouts' : 'Your workouts';
    const foldTitle = [older.length && 'Older', archived.length && (older.length ? 'archived' : 'Archived')].filter(Boolean).join(' and ');
    // A starter counts as theirs once they've done it; the ready-made page has the rest and more.
    const mine = [...variationsUnderParents(others), ...starters.filter(t => getLastWorkoutDate(t._name, t._id)).map(template => ({ template, nested: false }))];
    const nothingYet = !today && !comingUp.length && !mine.length && !foldTitle;
    return `
        ${today ? todayCardHTML(today) : ''}
        <button type="button" class="row-card workout-ready" onclick="openReadyWorkouts()">
            <span class="row-card__content">
                <span class="row-card__title">Ready-made workouts</span>
                <span class="row-card__subtitle">By body part, easy to hard</span>
            </span>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>
        <div class="ws-doors">
            <button type="button" class="btn btn-secondary" onclick="openQuickStartSheet()">Add as I go</button>
            ${weekIsTheirs() ? '<button type="button" class="btn btn-secondary" onclick="openOwnWeek()">Your week</button>'
        : hasPlan ? '<button type="button" class="btn btn-secondary" onclick="openBlockPage()">Your plan</button>' : ''}
        </div>
        ${workoutGroupHTML('Coming up', comingUp.map(x => workoutRowHTML(x.template, { when: x.label })))}
        ${workoutGroupHTML(othersTitle, mine.map(x => workoutRowHTML(x.template, { nested: x.nested })))}
        ${nothingYet ? '<p class="ws-none">Workouts you do or save show up here.</p>' : ''}
        ${foldTitle ? `
            <details class="ws-older"${foldOpen ? ' open' : ''}>
                <summary>${foldTitle} (${older.length + archived.length}) <i class="fas fa-chevron-down" aria-hidden="true"></i></summary>
                ${workoutGroupHTML('', [...older.map(t => workoutRowHTML(t)), ...archived.map(archivedRowHTML)])}
            </details>` : ''}
    `;
}

/** Matches in one list. A plan's workout still says when it's next. */
function searchResultsHTML({ comingUp }) {
    const matches = (t) => (!activeSelectorCategory || effectiveTemplateCategory(t) === activeSelectorCategory)
        && (!selectorSearchTerm || t._name.toLowerCase().includes(selectorSearchTerm)
            || normalizeExercisesToArray(t.exercises).some(ex => getExerciseName(ex).toLowerCase().includes(selectorSearchTerm)));
    const found = sortTemplatesByRecency(loadedTemplates.filter(matches));
    if (!found.length) {
        return `
            <div class="empty-state">
                <div class="empty-state-icon"><i class="fas fa-search"></i></div>
                <div class="empty-state-title">No workouts match</div>
                <div class="empty-state-description">Try another word, or one of its exercises.</div>
            </div>`;
    }
    const when = new Map(comingUp.map(x => [x.template, x.label]));
    return workoutGroupHTML('', [
        ...found.filter(t => !t.archived).map(t => workoutRowHTML(t, { when: when.get(t) })),
        ...found.filter(t => t.archived).map(archivedRowHTML),
    ]);
}

/** The header's magnifier. Closing it clears the search, so nothing stays filtered out of sight. */
export function toggleWorkoutSearch() {
    const bar = document.getElementById('workout-search-bar');
    if (!bar) return;
    const open = !bar.classList.toggle('hidden');
    document.getElementById('workout-search-toggle')?.setAttribute('aria-expanded', String(open));
    const input = document.getElementById('template-search-input');
    if (open) {
        input?.focus();
        return;
    }
    if (input) input.value = '';
    selectorSearchTerm = '';
    activeSelectorCategory = null;
    drawWorkoutSelector();
}

/**
 * Fill in "last time" on the editor's rows once it's been looked up: the
 * heaviest weight on the row, every set where the row is open.
 */
function hydrateLastSession() {
    document.querySelectorAll('.te-row__last[data-pending]').forEach(async (el) => {
        el.removeAttribute('data-pending');
        const last = await getLastSessionForExercise(el.dataset.exercise, el.dataset.equipment || null);
        const sets = last?.sets || [];
        const unit = AppState.globalUnit || 'lbs';
        if (el.dataset.detail) {
            const when = formatRelative(last?.date);
            el.textContent = sets.length ? `Last time: ${sets.map(s => formatSet(s, unit, { effort: false })).join(' · ')}${when ? `, ${when}` : ''}` : '';
            return;
        }
        const top = Math.max(0, ...sets.map(s => displayWeight(s?.weight, s?.originalUnit || 'lbs', unit).value));
        if (top > 0) el.textContent = `, last time ${top} ${unitLabel(unit)}`;
    });
}

/** The pictures may arrive after the page was drawn. */
async function hydrateRowPictures(container) {
    if (container.querySelector('.ex-row__pic img') || !(await loadGuideIndex())) return;
    container.querySelectorAll('.te-row').forEach((row) => {
        row.querySelector('.ex-row__pic').outerHTML = exercisePicHtml(row.dataset.exercise);
    });
}

function renderCategoryPills(container, categories) {
    if (!container) return;
    const pills = categories.map(cat => {
        const isActive = activeSelectorCategory === cat;
        return `
            <button class="chip category-pill cat-${escapeAttr(cat.toLowerCase())} ${isActive ? 'active' : ''}"
                    data-category="${escapeAttr(cat)}">
                <i class="${getCategoryIcon(cat.toLowerCase())}"></i> ${escapeHtml(cat)}
            </button>
        `;
    }).join('');

    container.innerHTML = `
        <button class="chip category-pill ${!activeSelectorCategory ? 'active' : ''}" data-category="all">All</button>
        ${pills}
    `;

    // Delegate pill clicks
    if (!delegatedContainers.has(container)) {
        delegatedContainers.add(container);
        container.addEventListener('click', (e) => {
            const pill = e.target.closest('.category-pill');
            if (!pill) return;
            const cat = pill.dataset.category;
            activeSelectorCategory = cat === 'all' ? null : cat;
            drawWorkoutSelector();
        });
    }
}

function sortTemplatesByRecency(templates) {
    return [...templates].sort((a, b) => {
        const aDate = getLastWorkoutDate(a._name, a._id);
        const bDate = getLastWorkoutDate(b._name, b._id);
        if (aDate && bDate) return bDate.localeCompare(aDate);
        if (aDate) return -1;
        if (bDate) return 1;
        return a._name.localeCompare(b._name);
    });
}

function getLastWorkoutForTemplate(templateName, templateId = null) {
    return lastSessionOf({ id: templateId, name: templateName }, cachedWorkoutHistory || []);
}

function getLastWorkoutDate(templateName, templateId = null) {
    const last = getLastWorkoutForTemplate(templateName, templateId);
    return last?.date || null;
}

/** 5.6.0 — a variation sits under its parent, so four push riffs read as one family. Without its parent here it's a row like any other. */
function variationsUnderParents(templates) {
    const ids = new Set(templates.map(t => t._id));
    const nested = (t) => t.kind === 'variation' && t.parentTemplateId !== t._id && ids.has(t.parentTemplateId);
    return templates.filter(t => !nested(t)).flatMap(t => [
        { template: t, nested: false },
        ...templates.filter(v => nested(v) && v.parentTemplateId === t._id).map(v => ({ template: v, nested: true })),
    ]);
}

// ===================================================================
// PHASE 7 — Quick start (freestyle: start now, add exercises as you go)
// ===================================================================

// Focus is optional — the workoutType label becomes "Freestyle — Legs" etc.
// Options are the template/workout categories (a programming focus), styled with
// the shared .chip (no new pill variant — Phase 7 consistency gate).
let _quickStartFocus = null;
// Last matching freestyle session (hydrated async per focus) — powers the
// "Start from last Legs" shortcut. Freestyle memory: the improviser's own
// history is his template, so surface it without ever calling it one.
let _qsLastSession = null;
const QUICK_START_FOCUSES = ['Push', 'Pull', 'Legs', 'Core', 'Cardio'];

export function openQuickStartSheet() {
    return once('quick-start', openQuickStartNow);
}

/** Nothing to "start from last" yet? Then the sheet is only a step in the way. */
async function hasFreestyleHistory() {
    try {
        const [{ loadAllWorkouts }, mem] = await Promise.all([
            import('../data/data-manager.js'),
            import('../features/freestyle-memory.js'),
        ]);
        return !!mem.getLastFreestyleSession(await loadAllWorkouts(AppState), null);
    } catch {
        return true; // can't tell, so show the sheet
    }
}

async function openQuickStartNow() {
    if (!(await hasFreestyleHistory()) && typeof window.startFreestyleWorkout === 'function') {
        await window.startFreestyleWorkout();
        return;
    }
    _quickStartFocus = null;
    _qsLastSession = null;
    const chips = QUICK_START_FOCUSES.map(f =>
        `<button class="chip chip--sm" data-qs-focus="${f}" onclick="qsSetFocus('${f}')">${escapeHtml(f)}</button>`
    ).join('');

    // SH-3b: chrome from the sheet primitive (re-opening replaces in place).
    openSheet({
        id: 'qs-sheet',
        title: 'Add as I go',
        subtitle: 'Pick a focus (optional), then add exercises as you go',
        bodyHTML: `
            <div class="qs-focus-chips">${chips}</div>
            <div id="qs-memory"></div>
        `,
        actions: [
            { label: 'Close', onClick: 'closeQuickStartSheet()' },
            { label: 'Start workout', onClick: 'qsStart()', primary: true },
        ],
    });
    hydrateQuickStartMemory();
}

export function qsSetFocus(focus) {
    // Toggle — tapping the active chip clears it (focus is optional).
    _quickStartFocus = (_quickStartFocus === focus) ? null : focus;
    document.querySelectorAll('#qs-sheet [data-qs-focus]').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.qsFocus === _quickStartFocus);
    });
    hydrateQuickStartMemory();
}

/**
 * Async-fill the "last time" line for the current focus: "Last Legs · 2w ago —
 * Leg press · Hack squat · Leg curl +2 more" with a one-tap "Start from last".
 * Silent when there's no matching history (first-timers see nothing extra).
 */
async function hydrateQuickStartMemory() {
    const el = document.getElementById('qs-memory');
    if (!el) return;
    const focusAtRequest = _quickStartFocus;
    try {
        const [{ loadAllWorkouts }, mem] = await Promise.all([
            import('../data/data-manager.js'),
            import('../features/freestyle-memory.js'),
        ]);
        const workouts = await loadAllWorkouts(AppState);
        // The user may have tapped another chip while we loaded — drop stale fills.
        if (_quickStartFocus !== focusAtRequest) return;
        const last = mem.getLastFreestyleSession(workouts, _quickStartFocus);
        const target = document.getElementById('qs-memory');
        if (!target) return;
        if (!last) { _qsLastSession = null; target.innerHTML = ''; return; }

        _qsLastSession = last;
        const names = last.exercises.map((e) => e.machine || e.name).filter(Boolean);
        const shown = names.slice(0, 3).join(' · ');
        const more = names.length > 3 ? ` +${names.length - 3} more` : '';
        const label = last.focus ? `Last ${last.focus}` : 'Last freestyle';
        const rel = formatRelative(last.date, { dense: true });
        target.innerHTML = `
            <div class="qs-memory">
                <div class="qs-memory__info">
                    <div class="qs-memory__meta">${escapeHtml(label)}${rel ? ` · ${escapeHtml(rel)}` : ''}</div>
                    <div class="qs-memory__list">${escapeHtml(shown + more)}</div>
                </div>
                <button class="qs-memory__go" onclick="qsStartFromLast()">
                    <i class="fas fa-rotate-right" aria-hidden="true"></i> Start from last
                </button>
            </div>
        `;
    } catch {
        // Memory is a bonus, never a blocker — leave the sheet plain.
    }
}

/** Start a freestyle session pre-loaded with the last matching session's
 *  exercises (same seeding path Repeat uses). */
export function qsStartFromLast() {
    const last = _qsLastSession;
    if (!last) return;
    const focus = _quickStartFocus || last.focus || null;
    closeQuickStartSheet();
    if (typeof window.startFreestyleWorkout === 'function') {
        window.startFreestyleWorkout(focus, last.exercises);
    }
}

export function closeQuickStartSheet() {
    closeSheet('qs-sheet');
}

export function qsStart() {
    const focus = _quickStartFocus;
    closeQuickStartSheet();
    if (typeof window.startFreestyleWorkout === 'function') {
        window.startFreestyleWorkout(focus);
    }
}

// ===================================================================
// PHASE 7 — Archive (keep the list tight as workouts accumulate)
// ===================================================================


/** Archived workouts only offer a way back. */
function archivedRowHTML(t) {
    return `
        <div class="row-card row-card--flat template-row archived-row">
            <div class="row-card__content">
                <div class="row-card__title">${escapeHtml(t._name)}</div>
                <div class="row-card__subtitle">Archived</div>
            </div>
            <button type="button" class="archived-row__restore" onclick="unarchiveTemplate('${escapeJsArg(t._id)}')" aria-label="${escapeAttr(`Restore ${t._name}`)}">Restore</button>
        </div>`;
}

async function setTemplateArchived(templateId, archived) {
    const t = templateOf(templateId);
    if (!t) return;
    t.archived = archived;
    await saveTemplateInline(t, normalizeExercisesToArray(t.exercises));
}

/** A plan that runs in order would wait for a workout that's gone. True when it was in it. */
async function takeOutOfPlan(templateId) {
    try {
        return await (await import('../features/order-actions.js')).dropFromOrder(templateId);
    } catch (e) {
        debugLog('plan: could not take out a removed workout', e);
        return false;
    }
}

export async function archiveTemplate(templateId) {
    await setTemplateArchived(templateId, true);
    const planned = await takeOutOfPlan(templateId);
    showNotification(planned ? 'Workout archived and taken out of your plan' : 'Workout archived', 'success', 1500);
    // Archived from the editor page → the workout left the main list, so return
    // to it; otherwise just re-render the list in place.
    if (activeEditorTemplateId === templateId) {
        activeEditorTemplateId = null;
        if (typeof window.navigateTo === 'function') window.navigateTo('workout-selector');
        else renderWorkoutSelectorUI();
    } else {
        renderWorkoutSelectorUI();
    }
}

export async function unarchiveTemplate(templateId) {
    await setTemplateArchived(templateId, false);
    showNotification('Workout restored', 'success', 1500);
    renderWorkoutSelectorUI();
}

/** "55 min": how long it took last time, as Home says, or a guess from its sets. '' when it's empty. */
function durationText(template) {
    const last = lastSessionOf(template, cachedWorkoutHistory || [])?.totalDuration;
    const seconds = last > 0 ? last : estimateDurationMinutes(template) * 60;
    return seconds > 0 ? formatDuration(seconds) : '';
}

function todayCardHTML({ template, next }) {
    const count = normalizeExercisesToArray(template.exercises).length;
    const length = durationText(template);
    return `
        <div class="row-card template-row ws-today" data-template-id="${escapeAttr(template._id)}" data-action="openWorkoutEditor">
            <div class="row-card__content">
                <div class="ws-today__when">${next ? 'Next up' : 'Today'}</div>
                <div class="row-card__title">${escapeHtml(template._name)}</div>
                <div class="row-card__subtitle">${count} exercise${count === 1 ? '' : 's'}${length ? `, about ${length}` : ''}</div>
            </div>
            <button type="button" class="btn btn-primary" data-action="startTemplateRow" data-workout="${escapeAttr(template._name)}" data-template-id="${escapeAttr(template._id)}" aria-label="${escapeAttr(`Start ${template._name}`)}"><i class="fas fa-play" aria-hidden="true"></i> Start</button>
        </div>`;
}

/**
 * A workout in a list. Tapping it opens it.
 * @param {{when?: string, nested?: boolean}} [opts] - when: the plan's next day for it
 */
function workoutRowHTML(template, { when = '', nested = false } = {}) {
    const last = getLastWorkoutDate(template._name, template._id);
    const history = last ? `last done ${formatRelative(last)}` : template.note || 'not done yet';
    const length = durationText(template);
    const line = [
        when,
        template.kind === 'oneOff' ? 'one-off' : '',
        !when && template.savedFromPlan ? 'saved from your plan' : '',
        (!last && template.note) || !length ? '' : `about ${length}`,
        when ? '' : history,
    ].filter(Boolean).join(', ');
    return workoutCardHTML(template._name, line.charAt(0).toUpperCase() + line.slice(1), {
        nested, data: { 'template-id': template._id, action: 'openWorkoutEditor' },
    });
}

// ===================================================================
// PHASE 3b — the workout editor on its own page (#workout-editor-section)
// The list stays read-first; tapping a row opens this. All the editor
// machinery (steppers, autosave, reorder, add/equipment sheets, day/category
// chips) is unchanged — only the container moved off the list.
// ===================================================================

/**
 * Open the editor page for a template. Sets the active editor id, then routes
 * through navigateTo so the section un-hides and back-nav is recorded.
 */
export function showWorkoutEditor(templateId) {
    if (templateId) activeEditorTemplateId = templateId;
    if (!activeEditorTemplateId) return;
    openExercise = null;
    if (typeof window.navigateTo === 'function') {
        window.navigateTo('workout-editor');
    } else {
        renderActiveWorkoutEditor();
    }
}

/**
 * Show a ready-made workout on the workout page. Everything on the page works
 * as it does for a saved one; nothing is saved until they ask.
 * @param {{id: string, name: string, level: string, gear: string, rows: Array, levels: Array, rowsAt: (level: string) => Array|null}} ready
 */
export function showReadyWorkout(ready) {
    readyMade = { _id: READY_ID, _name: ready.name, category: categoryOfRows(ready.rows), exercises: ready.rows, _ready: ready };
    showWorkoutEditor(READY_ID);
}

/**
 * A workout in a plan they're still building (hand-plan-ui.js). It isn't one of
 * their saved workouts: every change goes to `save`, and nowhere else.
 * @param {{name: string, category: string, exercises: Array, daysHTML: () => string, save: (change: object) => Promise<boolean>}} draft
 */
export function showDraftWorkout(draft) {
    draftWorkout = { _id: DRAFT_ID, _name: draft.name, name: draft.name, category: draft.category, exercises: draft.exercises, _draft: draft };
    showWorkoutEditor(DRAFT_ID);
}

/** Push, pull, legs or core: where most of the sets go. */
export function categoryOfRows(rows) {
    const group = { chest: 'push', shoulders: 'push', triceps: 'push', back: 'pull', biceps: 'pull', quads: 'legs', hamstrings: 'legs', glutes: 'legs', calves: 'legs', core: 'core' };
    const totals = {};
    for (const [m, n] of setsByMuscle(rows, AppState.exerciseDatabase || [])) totals[group[m]] = (totals[group[m]] || 0) + n;
    const all = Object.values(totals).reduce((a, b) => a + b, 0);
    const [top, most] = Object.entries(totals).sort((a, b) => b[1] - a[1])[0] || ['other', 0];
    return most > all * 0.6 ? top : 'other';
}

/** The same workout, easier or harder. Changes made by hand can be had back. */
function setReadyLevel(level) {
    const rows = readyMade?._ready.rowsAt(level);
    if (!rows || level === readyMade._ready.level) return;
    const was = readyMade;
    readyMade = { ...was, exercises: rows, _changed: false, _ready: { ...was._ready, level } };
    refreshEditorOrList();
    if (!was._changed) return;
    showNotification('Your changes were replaced', 'info', null, { label: 'Undo', onClick: () => { readyMade = was; refreshEditorOrList(); } });
}

const takenNames = () => (AppState.workoutPlans || []).map(t => t.name || t.day);

function startReadyMade() {
    if (!readyMade?.exercises.length) return;
    const name = fullName({ name: readyMade._name, level: readyMade._ready.level, rows: readyMade.exercises }, takenNames());
    window.startWorkout(name, { planWeek: false, workout: { name, category: readyMade.category, exercises: readyMade.exercises } });
}

/** A copy of its own in their workouts. */
function saveReadyMade({ thenPlan = false } = {}) {
    return once('save-ready-made', async () => {
        const { exercises, category, _name, _ready } = readyMade;
        const name = fullName({ name: _name, level: _ready.level, rows: exercises }, takenNames());
        const fresh = { _id: `workout_${Date.now()}`, _name: name, category, suggestedDays: [] };
        if (!(await saveTemplateInline(fresh, exercises))) return;
        showNotification(`Saved as "${name}"`, 'success', 2000);
        activeEditorTemplateId = fresh._id;
        if (thenPlan) window.openBlockPage();
        else renderActiveWorkoutEditor();
    });
}

/** A ready-made workout picked for a day of their week: saved, on that day, and back to the week. */
function putReadyOnDay() {
    const day = pickingFor();
    if (!day || !readyMade?.exercises.length) return null;
    return once('save-ready-made', async () => {
        const name = fullName({ name: readyMade._name, level: readyMade._ready.level, rows: readyMade.exercises }, takenNames());
        if (!(await day.put({ name, category: readyMade.category, exercises: readyMade.exercises }))) return;
        activeEditorTemplateId = null;
        forgetPage('ready-workouts');
        window.navigateTo(day.page, { replace: true });
    });
}

/** Library exercises or finished rows, as a workout keeps them. */
export const rowsFrom = (exercises) => exercises.map(e => (e.sets ? e : rowFromLibrary(e)));

/**
 * A new saved workout from library exercises or finished rows.
 * @param {Array} exercises
 * @param {(rows: Array) => string} nameIt
 * @returns {Promise<string|null>} its id, or null when it wasn't saved
 */
export async function saveNewWorkout(exercises, nameIt, category = null) {
    const rows = rowsFrom(exercises);
    const fresh = { _id: `workout_${Date.now()}`, _name: nameIt(rows), category: category || categoryOfRows(rows), suggestedDays: [] };
    return (await saveTemplateInline(fresh, rows)) ? fresh._id : null;
}

const READY_SHEET_ID = 'ready-made-sheet';

function openReadyMenu() {
    const hasPlan = planTemplateIds(AppState._weekPlan).length > 0;
    const item = (action, icon, name, desc) => `
        <button type="button" class="srow srow--button" data-action="${action}">
            <i class="fas ${icon}" aria-hidden="true"></i>
            <span class="srow-info"><span class="srow-name">${name}</span><span class="srow-desc">${desc}</span></span>
        </button>`;
    const { el } = openSheet({
        id: READY_SHEET_ID,
        title: readyMade._name,
        bodyHTML: `<div class="group">
            ${item('saveReadyMade', 'fa-bookmark', 'Save to my workouts', weekIsTheirs() ? 'Then pick its days, if you want it every week' : 'Yours to change, and there next time')}
            ${hasPlan && !weekIsTheirs() ? item('saveReadyMadeForPlan', 'fa-calendar-week', 'Save it and open my plan', 'Then pick the day it goes on') : ''}
        </div>`,
        actions: [{ label: 'Close', onClick: 'closeReadyMenu()' }],
    });
    el.addEventListener('click', (e) => {
        const button = e.target.closest('[data-action]');
        if (!button) return;
        closeSheet(READY_SHEET_ID);
        runEditorAction(button);
    });
}

/**
 * Leave the editor. Flush any pending debounced edit first so a value typed
 * then immediately backed-out of isn't lost, then return to the list (Phase 2b
 * back contract — navigateBack returns exactly where the user came from).
 */
export async function closeWorkoutEditor() {
    await flushPendingTemplateEdits();
    activeEditorTemplateId = null;
    openExercise = null;
    if (typeof window.navigateBack === 'function') {
        window.navigateBack();
    } else if (typeof window.navigateTo === 'function') {
        window.navigateTo('workout-selector');
    }
}

/**
 * Render the editor page for `activeEditorTemplateId` into
 * #workout-editor-content. Self-sufficient: loads machines + history +
 * rebuilds loadedTemplates, so it works whether reached via a list tap or a
 * deep-link (editTemplate / createNewTemplate / AI-coach).
 */
export async function renderActiveWorkoutEditor() {
    const container = document.getElementById('workout-editor-content');
    if (!container) return;

    await ensureSelectorContext();
    const template = templateOf(activeEditorTemplateId);
    if (!template) {
        // Template gone (deleted while open) — bail back to the list.
        container.innerHTML = '';
        activeEditorTemplateId = null;
        if (typeof window.navigateTo === 'function') window.navigateTo('workout-selector');
        return;
    }

    // Drawn again after every change: stay where they were.
    const scrolled = container.dataset.shown === template._id ? container.querySelector('.we-body')?.scrollTop || 0 : 0;
    container.dataset.shown = template._id;
    container.innerHTML = renderWorkoutEditorPage(template);
    if (scrolled) container.querySelector('.we-body').scrollTop = scrolled;
    setupSelectorDelegation(container);
    hydrateLastSession();
    hydrateRowPictures(container);
    drawWorkoutGearNote(document.getElementById('workout-gear-note'), activeEditorTemplateId, () => refreshEditorOrList());
}

/** Re-render whichever surface is live after an edit — editor page if it's
 *  open, otherwise the list. Edit handlers call this instead of hard-coding
 *  the list re-render. */
function refreshEditorOrList() {
    const editorSection = document.getElementById('workout-editor-section');
    const editorVisible = editorSection && !editorSection.classList.contains('hidden');
    if (activeEditorTemplateId && editorVisible) {
        renderActiveWorkoutEditor();
    } else {
        renderWorkoutSelectorUI();
    }
}

const MUSCLE_WORDS = { quads: 'front of legs' };

/** "Chest 12 sets, triceps 4 sets": what the workout is for, at a glance. */
function musclesLine(rows) {
    const line = setsByMuscle(rows, AppState.exerciseDatabase || []).slice(0, 4)
        .map(([m, n]) => `${MUSCLE_WORDS[m] || m} ${n} set${n === 1 ? '' : 's'}`).join(', ');
    return line.charAt(0).toUpperCase() + line.slice(1);
}

/** What starting this one means for the plan's workout today. '' when it is that one, or there's no plan. */
function planLine(templateId) {
    if (!planTemplateIds(AppState._weekPlan).length) return '';
    const weekPlan = currentWeekPlan({ workouts: cachedWorkoutHistory, templates: loadedTemplates });
    const { today, comingUp } = workoutsList({ templates: loadedTemplates, workouts: cachedWorkoutHistory || [], weekPlan, today: AppState.getTodayDateString() });
    if (isOrderPlan(AppState._weekPlan)) {
        const next = today?.template || comingUp[0]?.template;
        return next && next._id !== templateId ? `${next._name} is still next in your plan` : '';
    }
    const planned = today && planTemplateIds(weekPlan).includes(today.template._id) ? today.template : null;
    return planned && planned._id !== templateId ? `Your ${weekIsTheirs() ? 'week' : 'plan'} has ${planned._name} today` : '';
}

function renderWorkoutEditorPage(template) {
    const templateId = template._id;
    const templateName = template._name;
    const rows = normalizeExercisesToArray(template.exercises);
    const ready = template._ready;
    const draft = template._draft;
    const id = escapeAttr(templateId);

    // Archive suggestion (Phase 7): a workout untouched for 60+ days is clutter —
    // offer to tuck it away. Only when it has been done at least once.
    const lastW = ready || draft ? null : getLastWorkoutForTemplate(templateName, templateId);
    let archiveSuggestion = '';
    if (!template.archived && lastW?.date) {
        const days = Math.floor((Date.now() - new Date(lastW.date + 'T00:00:00').getTime()) / 86400000);
        if (days >= 60) {
            archiveSuggestion = `
                <div class="editor-archive-hint">
                    <i class="fas fa-box-archive"></i>
                    <span>Not done in ${days} days — archive it to keep your list tidy?</span>
                    <button data-action="archiveTemplate" data-template-id="${id}">Archive</button>
                </div>`;
        }
    }

    const beside = draft ? '' : planLine(templateId);
    const forDay = ready ? pickingFor() : null;
    return `
        <div class="page-header page-header--editor">
            <button class="page-header__back" onclick="closeWorkoutEditor()" aria-label="Back to workouts">
                <i class="fas fa-chevron-left"></i>
            </button>
            <div class="we-header__info">
                ${ready ? `<div class="we-title">${escapeHtml(templateName)}</div>` : `
                <input class="we-title-input" data-action="renameTemplate" data-template-id="${id}"
                       value="${escapeAttr(templateName)}" aria-label="Workout name" />`}
                <div class="we-subtitle">${escapeHtml(editorSubtitle(template))}</div>
            </div>
            ${draft ? '' : `
            <div class="page-header__actions" data-stop-propagation>
                <button type="button" class="page-header__icon-btn" data-action="${ready ? 'openReadyMenu' : 'openWorkoutSettings'}" data-template-id="${id}"
                        aria-label="${ready ? 'Save this workout' : weekIsTheirs() ? 'Type, copy or delete' : 'Day, type, copy or delete'}"><i class="fas fa-ellipsis" aria-hidden="true"></i></button>
            </div>`}
        </div>

        <div class="we-body" data-stop-propagation>
            ${draft ? draft.daysHTML() : !ready && !template.archived && weekIsTheirs() ? daysHTML(templateId) : ''}
            ${ready ? `
            <div class="segmented ready-level" role="group" aria-label="How hard">${ready.levels.map(l => `
                <button type="button" class="${l.key === ready.level ? 'active' : ''}" aria-pressed="${l.key === ready.level}" ${l.there ? '' : 'disabled'}
                        data-action="setReadyLevel" data-level="${l.key}">${l.label}</button>`).join('')}
            </div>` : ''}
            ${rows.length ? `
            <p class="we-muscles">${escapeHtml(musclesLine(rows))}</p>
            <div class="group">
                ${rows.map((ex, i) => renderTemplateExerciseRow(ex, i, templateId)).join('')}
                <button type="button" class="srow srow--button template-editor__add" data-action="addTemplateExercise" data-template-id="${id}">
                    <i class="fas fa-plus" aria-hidden="true"></i> Add exercise
                </button>
            </div>` : `
            <div class="template-editor__empty">No exercises yet</div>
            <button type="button" class="btn btn-primary btn-block" data-action="addTemplateExercise" data-template-id="${id}">
                <i class="fas fa-plus" aria-hidden="true"></i> Add exercise
            </button>`}
            <div id="workout-gear-note"></div>
            ${archiveSuggestion}
        </div>

        <div class="we-start-bar" data-stop-propagation>
            ${beside && !forDay ? `<p class="we-plan-line">${escapeHtml(beside)}</p>` : ''}
            ${forDay ? `
            <button class="btn btn-primary btn-lg btn-block" data-action="putReadyOnDay" ${rows.length ? '' : 'disabled'}>Put it on ${escapeHtml(forDay.label)}</button>` : draft ? `
            <button class="btn btn-primary btn-lg btn-block" onclick="closeWorkoutEditor()">Back to your new plan</button>` : `
            <button class="btn btn-primary btn-lg btn-block" data-action="${ready ? 'startReadyMade' : 'startTemplateRow'}" data-workout="${escapeAttr(templateName)}" data-template-id="${id}">
                <i class="fas fa-play"></i> Start workout
            </button>`}
        </div>
    `;
}

/** Which days it's on, in a week they set themselves. A tap is saved. */
function daysHTML(templateId) {
    const on = daysOf(weekNow(), templateId);
    return `
            <div class="we-days">
                <p class="we-days__line">${on.length ? `Every ${dayNames(on)}` : 'Not on a day yet'}</p>
                <div class="te-days" role="group" aria-label="Days">${DAY_KEYS.map(d => `
                    <button type="button" class="day-chip ${on.includes(d) ? 'active' : ''}" aria-pressed="${on.includes(d)}"
                            data-action="toggleOwnDay" data-template-id="${escapeAttr(templateId)}" data-day="${d}" aria-label="${DAY_LABELS[d]}">${DAY_LABELS[d].charAt(0)}</button>`).join('')}
                </div>
            </div>`;
}

// ===================================================================
// The workout's settings: its day, its type, and copy / archive / delete
// ===================================================================

const DAY_VALUES = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const DAY_SHORT_LABELS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

const TEMPLATE_CATEGORIES = [
    { value: 'push',   label: 'Push' },
    { value: 'pull',   label: 'Pull' },
    { value: 'legs',   label: 'Legs' },
    { value: 'core',   label: 'Core' },
    { value: 'cardio', label: 'Cardio' },
    { value: 'other',  label: 'Mixed' },
];

/**
 * Days the user has *actually* logged this template on, sorted by recency.
 * Returns up to 2 day-of-week labels with count >= 2 (so a one-off Tuesday
 * doesn't get promoted to "Usually Tuesday").
 */
function deriveUsuallyDays(templateName) {
    if (!templateName || !cachedWorkoutHistory) return [];
    const dayCounts = Array(7).fill(0); // index 0 = Sunday (JS getDay convention)
    for (const w of cachedWorkoutHistory) {
        if (w.workoutType !== templateName || !w.completedAt) continue;
        const parts = (w.date || '').split('-');
        if (parts.length !== 3) continue;
        const d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
        const dow = d.getDay();
        if (dow >= 0 && dow < 7) dayCounts[dow]++;
    }
    // Mon-first labels for display
    const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    return dayCounts
        .map((count, jsDow) => ({ count, label: labels[jsDow] }))
        .filter(d => d.count >= 2)
        .sort((a, b) => b.count - a.count)
        .slice(0, 2)
        .map(d => d.label);
}

function estimateDurationMinutes(template) {
    const exercises = normalizeExercisesToArray(template.exercises);
    if (exercises.length === 0) return 0;
    const totalSets = exercises.reduce((sum, ex) => sum + (parseInt(ex.sets) || 3), 0);
    return Math.round(totalSets * 2.5); // ~2.5 min/set including rest
}

/** The days the plan has this workout on: ['Tuesday'], or [] when it isn't in a weekday plan. */
function planDaysOf(templateId, weekPlan) {
    if (!weekPlan || isOrderPlan(weekPlan)) return [];
    return DAY_KEYS.filter(d => weekPlan.days?.[d] === templateId).map(d => DAY_LABELS[d]);
}

const andList = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || '');

/** "Tuesday, 6 exercises, about 38 min". The plan's day wins, then the days it's usually done, then the days picked by hand. */
function editorSubtitle(template) {
    const n = normalizeExercisesToArray(template.exercises).length;
    const count = n ? `${n} exercise${n === 1 ? '' : 's'}` : '';
    if (template._draft && !n) return '';
    if (template._ready || template._draft) return `${count}, about ${minutesOf(template.exercises)} min`;
    const weekPlan = currentWeekPlan({ workouts: cachedWorkoutHistory });
    const planned = planDaysOf(template._id, weekPlan);
    const usual = deriveUsuallyDays(template._name);
    const picked = DAY_VALUES.filter(d => (template.suggestedDays || []).includes(d));
    let day = '';
    if (weekIsTheirs()) day = ''; // its day buttons say it, right below
    else if (planned.length) day = andList(planned);
    else if (isOrderPlan(weekPlan) && planTemplateIds(weekPlan).includes(template._id)) day = 'In your plan';
    else if (usual.length) day = `Usually ${andList(usual)}`;
    else if (picked.length) day = andList(picked.map(d => DAY_LABELS[d.slice(0, 3)]));
    const length = durationText(template);
    const text = [day, count, length && `about ${length}`].filter(Boolean).join(', ');
    return text.charAt(0).toUpperCase() + text.slice(1);
}

const SETTINGS_SHEET_ID = 'workout-settings-sheet';

/**
 * Everything about the workout that isn't its exercises. A workout in the plan
 * gets its day from the plan, so the sheet names that day instead of offering
 * day buttons the plan would overrule.
 */
function openWorkoutSettings(templateId) {
    const template = templateOf(templateId);
    if (!template) return;
    const id = escapeAttr(templateId);
    const weekPlan = currentWeekPlan({ workouts: cachedWorkoutHistory });
    const inPlan = planTemplateIds(weekPlan).includes(templateId);
    const planned = planDaysOf(templateId, weekPlan);
    const cat = (template.category || 'other').toLowerCase();
    const picked = template.suggestedDays || [];

    const day = inPlan ? `
        <button type="button" class="srow srow--button" data-action="openPlanFromSettings">
            <span class="srow-info">
                <span class="srow-name">${planned.length ? `${andList(planned)}, from your plan` : 'In your plan'}</span>
                <span class="srow-desc">Change it in your plan</span>
            </span>
            <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i>
        </button>` : `
        <div class="te-days">${DAY_VALUES.map((d, i) => `
            <button type="button" class="day-chip ${picked.includes(d) ? 'active' : ''}" aria-pressed="${picked.includes(d)}"
                    data-action="toggleTemplateDay" data-template-id="${id}" data-day="${d}" aria-label="${DAY_LABELS[DAY_KEYS[i]]}">${DAY_SHORT_LABELS[i]}</button>`).join('')}
        </div>`;
    const types = TEMPLATE_CATEGORIES.map(c => `
        <button type="button" class="chip cat-${c.value} ${cat === c.value ? 'active' : ''}" aria-pressed="${cat === c.value}"
                data-action="setTemplateCategory" data-template-id="${id}" data-cat="${c.value}">${c.label}</button>`).join('');
    const action = (name, icon, label, danger = false) => `
        <button type="button" class="srow srow--button${danger ? ' template-editor__delete' : ''}" data-action="${name}" data-template-id="${id}" data-is-default="${template._isDefault}">
            <i class="fas ${icon}" aria-hidden="true"></i>
            <span class="srow-info"><span class="srow-name">${label}</span></span>
        </button>`;

    const { el } = openSheet({
        id: SETTINGS_SHEET_ID,
        title: template._name,
        bodyHTML: `
            ${weekIsTheirs() ? '' : `<div class="group-label">Day</div>
            ${inPlan ? `<div class="group">${day}</div>` : day}`}
            <div class="group-label">Type</div>
            <div class="te-types">${types}</div>
            <div class="group template-editor__more">
                ${template.planOwned ? action('savePlanSession', 'fa-bookmark', 'Save to my workouts') : ''}
                ${action('duplicateTemplate', 'fa-copy', 'Make a copy')}
                ${template.archived ? action('unarchiveTemplate', 'fa-box-archive', 'Restore') : action('archiveTemplate', 'fa-box-archive', 'Archive')}
                ${action('deleteTemplateInline', 'fa-trash', 'Delete', true)}
            </div>`,
        actions: [{ label: 'Done', onClick: 'closeWorkoutSettings()', primary: true }],
    });
    // The sheet sits outside the page, so the page's own listener can't hear it.
    el.addEventListener('click', (e) => {
        const button = e.target.closest('[data-action]');
        if (!button) return;
        const picks = ['setTemplateCategory', 'toggleTemplateDay'].includes(button.dataset.action);
        if (!picks) closeSheet(SETTINGS_SHEET_ID);
        runEditorAction(button);
        if (picks) openWorkoutSettings(templateId);
    });
}

// ===================================================================
// One exercise: a row on the page, and the sheet it opens
// ===================================================================

/** Held for time, so it has no reps to count and no weight to add. */
function isHeld(ex) {
    if (ex.progression) return ex.progression === 'hold';
    return Number(ex.reps) <= 1 && (findInLibrary(getExerciseName(ex), AppState.exerciseDatabase || [])?.tags || []).includes('isometric');
}

/**
 * What a row changed from or takes turns with. TP-6 m — "was Pec Deck · Sep 15"
 * is dated, and gone once the swap is old news (the same window the rotation
 * engine remembers it for). TP-8 — "alternates with" replaces it.
 */
function rowHistory(ex) {
    const alternates = (ex.alternates || []).filter(a => a?.name).map(a => a.name);
    if (alternates.length) return `Alternates with ${alternates.join(', ')}`;
    if (!ex.rotatedFrom) return '';
    const on = ex.rotatedAt ? new Date(`${String(ex.rotatedAt).slice(0, 10)}T12:00:00`) : null;
    if (on && (Date.now() - on.getTime()) / 86400000 > ROTATION_MEMORY_DAYS) return '';
    return `Was ${ex.rotatedFrom}${on ? ` · ${on.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''}`;
}

const lastTimeAttrs = (ex) => `data-pending data-exercise="${escapeAttr(getExerciseName(ex))}" data-equipment="${escapeAttr(ex.equipment || '')}"`;

function renderTemplateExerciseRow(ex, idx, templateId) {
    const exName = getExerciseName(ex);
    const sets = ex.sets || 3;
    const amount = isHeld(ex) ? ', hold' : ` of ${escapeHtml(String(ex.reps || 10))}`;
    const weight = ex.weight ? `, ${escapeHtml(String(ex.weight))} ${unitLabel(AppState.globalUnit || 'lbs')}` : '';
    const history = rowHistory(ex);
    return `
        <button type="button" class="ex-row te-row" data-action="openExercise" data-template-id="${escapeAttr(templateId)}" data-index="${idx}" data-exercise="${escapeAttr(exName)}">
            ${exercisePicHtml(exName)}
            <span class="te-row__info">
                <span class="te-row__name">${escapeHtml(exName)}</span>
                <span class="te-row__meta">${sets} set${Number(sets) === 1 ? '' : 's'}${amount}<span class="te-row__last" ${lastTimeAttrs(ex)}>${weight}</span></span>
                ${history ? `<span class="te-row__history">${escapeHtml(history)}</span>` : ''}
                ${gymLines(ex).map(g => `<span class="te-row__history">At ${escapeHtml(g.gym)}: ${escapeHtml(g.what)}</span>`).join('')}
            </span>
            <i class="fas fa-chevron-right te-row__chev" aria-hidden="true"></i>
        </button>`;
}

const EXERCISE_SHEET_ID = 'workout-exercise-sheet';

const exerciseAt = ({ templateId, index }) => normalizeExercisesToArray(templateOf(templateId)?.exercises)[index];

/** Sets, reps, weight, the machine, notes, something similar, its place in the workout: one exercise, in one sheet. */
function openExerciseSheet(templateId, index) {
    const ex = exerciseAt({ templateId, index });
    if (!ex) return;
    openExercise = { templateId, index };
    const { el, body } = openSheet({
        id: EXERCISE_SHEET_ID,
        title: getExerciseName(ex),
        bodyHTML: '<div data-stop-propagation></div>',
        actions: [{ label: 'Done', onClick: 'closeExerciseSheet()', primary: true }],
        onClose: async () => {
            openExercise = null;
            await flushPendingTemplateEdits();
            if (activeEditorTemplateId) refreshEditorOrList();
        },
    });
    // The sheet sits outside the page, so the page's own listeners can't hear it.
    setupSelectorDelegation(el);
    body.scrollTop = 0;
    drawExerciseSheet();
    loadGuideIndex().then((there) => { if (there && !el.querySelector('.guide-clip')) drawExerciseSheet(); });
}

function drawExerciseSheet() {
    const body = sheetById(EXERCISE_SHEET_ID)?.body.querySelector(':scope > [data-stop-propagation]');
    const ex = openExercise && exerciseAt(openExercise);
    if (!body || !ex) return;
    const key = `${openExercise.templateId}|${getExerciseName(ex)}`;
    const similar = body.dataset.key === key ? body.querySelector('.te-similar')?.innerHTML || '' : '';
    body.dataset.key = key;
    keepClips(body, () => { body.innerHTML = exerciseSheetHTML(ex, openExercise); });
    body.querySelector('.te-similar').innerHTML = similar;
    if (!similar) drawSimilar(key);
    hydrateLastSession();
    const notes = body.querySelector('textarea');
    if (notes && typeof window.awAutoGrowNotes === 'function') window.awAutoGrowNotes(notes);
}

let _similar = []; // what the sheet offers now, from standIns()

async function drawSimilar(key) {
    const { templateId, index } = openExercise;
    const template = templateOf(templateId);
    try {
        const { similarFor } = await import('./ready-workouts-ui.js');
        const found = await similarFor(normalizeExercisesToArray(template.exercises), index, template._ready);
        const body = sheetById(EXERCISE_SHEET_ID)?.body.querySelector(':scope > [data-stop-propagation]');
        if (!openExercise || body?.dataset.key !== key) return; // another exercise is open by now
        _similar = found;
        body.querySelector('.te-similar').innerHTML = found.length ? `
            <div class="group-label">Similar exercises</div>
            <div class="te-similar__list">${found.map((o, i) => `<button type="button" class="chip" data-action="useSimilar" data-pick="${i}" aria-label="${escapeAttr(`Use ${o.name} instead`)}">${escapeHtml(o.name)}</button>`).join('')}</div>` : '';
    } catch (e) {
        debugLog('similar exercises: not shown', e);
    }
}

function exerciseSheetHTML(ex, { templateId, index }) {
    const exName = getExerciseName(ex);
    const unit = AppState.globalUnit || 'lbs';
    const equipment = ex.equipment || '';
    const at = `data-template-id="${escapeAttr(templateId)}" data-index="${index}"`;
    const last = normalizeExercisesToArray(templateOf(templateId).exercises).length - 1;

    // Tap the value itself for keyboard entry; +/− for one-handed adjustment.
    const stepper = (label, field, value, inputAttrs, delta) => `
        <div class="te-stepper">
            <div class="te-stepper__label">${label}</div>
            <div class="te-stepper__controls">
                <button type="button" class="te-stepper__btn" data-action="stepExerciseField" ${at} data-field="${field}" data-delta="-${delta}" aria-label="Decrease ${field}">−</button>
                <input type="number" ${inputAttrs} value="${value}" data-action="updateExerciseField" ${at} data-field="${field}" aria-label="${label}">
                <button type="button" class="te-stepper__btn" data-action="stepExerciseField" ${at} data-field="${field}" data-delta="${delta}" aria-label="Increase ${field}">+</button>
            </div>
        </div>`;

    // Same rule as the lift screen: a row where a machine is picked (or the
    // setting is on), otherwise a quiet link. Dumbbells get neither.
    const prompt = machinePrompt(ex, AppState.exerciseDatabase);
    let machineRow = '';
    if (equipment || AppState.settings?.showMachineAlways === true) {
        machineRow = `
            <button type="button" class="te-row__equip" data-action="openEquipmentForExercise" ${at}>
                <i class="fas fa-cog" aria-hidden="true"></i>
                <span class="te-row__equip-name">${equipment ? escapeHtml(equipment) : prompt.line}</span>
                <span class="te-row__equip-action">${equipment ? 'Change' : 'Pick'}</span>
            </button>`;
    } else if (prompt.link) {
        machineRow = `<button type="button" class="btn-text-small te-row__equip-link" data-action="openEquipmentForExercise" ${at}>${prompt.link}</button>`;
    }

    const history = rowHistory(ex);
    const takesTurns = history && ex.alternates?.length;
    const held = isHeld(ex);
    return `
        <div class="te-sheet">
            ${guideLargeHtml(exName)}
            <div class="te-row__steppers">
                ${stepper('Sets', 'sets', ex.sets || 3, 'inputmode="numeric" min="1" max="20"', 1)}
                ${held ? '' : stepper('Reps', 'reps', ex.reps || 10, 'inputmode="numeric" min="1" max="100"', 1)}
                ${held ? '' : stepper('Weight', 'weight', ex.weight || 0, 'inputmode="decimal" step="0.5" min="0"', unit === 'kg' ? 2.5 : 5)}
            </div>
            <div class="te-row__last" data-detail="sets" ${lastTimeAttrs(ex)}></div>
            ${history ? `
            <div class="te-sheet__history">
                <span>${escapeHtml(history)}</span>
                ${takesTurns || !templateOf(templateId)._draft ? `<button type="button" class="btn-text-small" data-action="${takesTurns ? 'removeTemplateAlternate' : 'putBackExercise'}" ${at}>${takesTurns ? 'Stop alternating' : 'Put it back'}</button>` : ''}
            </div>` : ''}
            ${gymLines(ex).map(g => `
            <div class="te-sheet__history">
                <span>At ${escapeHtml(g.gym)}: ${escapeHtml(g.what)}</span>
                <button type="button" class="btn-text-small btn-danger" data-action="removeGymPick" ${at} data-gym="${escapeAttr(g.gym)}" aria-label="Remove ${escapeAttr(g.what)} at ${escapeAttr(g.gym)}">Remove</button>
            </div>`).join('')}
            ${machineRow}
            <div class="te-row__notes-field">
                <textarea rows="1" placeholder="Notes (optional)" aria-label="Notes" data-action="updateExerciseField" ${at} data-field="notes">${escapeHtml(ex.notes || '')}</textarea>
            </div>
            <div class="te-similar"></div>
            <div class="te-sheet__place">
                <button type="button" class="btn btn-secondary btn-sm" data-action="moveExerciseUp" ${at} ${index === 0 ? 'disabled' : ''}>Move up</button>
                <button type="button" class="btn btn-secondary btn-sm" data-action="moveExerciseDown" ${at} ${index === last ? 'disabled' : ''}>Move down</button>
                <button type="button" class="btn btn-danger btn-sm" data-action="removeTemplateExercise" ${at}>Remove</button>
            </div>
        </div>`;
}

/** Put the rows back the way they were. */
const undoTo = (templateId, rows) => ({
    label: 'Undo',
    onClick: async () => {
        const template = templateOf(templateId);
        if (!template) return;
        template.exercises = rows;
        await saveTemplateInline(template, rows);
        refreshEditorOrList();
    },
});

/**
 * Another exercise in this one's place. A workout in the plan keeps it with
 * the week's changes, as every other change to a plan is.
 */
function useSimilar(pick) {
    const to = _similar[pick];
    if (!to || !openExercise) return null;
    const { templateId, index } = openExercise;
    return once('use-similar', async () => {
        await flushPendingTemplateEdits();
        const template = templateOf(templateId);
        const rows = normalizeExercisesToArray(template?.exercises);
        const row = rows[index];
        if (!row) return;
        const from = getExerciseName(row);
        try {
            let undo = null;
            if (planTemplateIds(AppState._weekPlan).includes(templateId)) {
                const plan = await import('../features/plan-changes.js');
                const done = await plan.changeNow(templateId, from, to, { main: row.role === 'primary' });
                if (done) {
                    undo = { label: 'Undo', onClick: async () => { await plan.undoWeekChange(done.week, done.change, { hold: false }); refreshEditorOrList(); } };
                }
            }
            if (!undo) {
                const next = applyChange(row, { from, fromEquipment: row.equipment || null, why: 'you picked it', to: to.name, equipment: to.equipment, equipmentId: to.equipmentId,
                    bodyPart: to.bodyPart, equipmentType: to.equipmentType, ...holdChange(row, to, AppState.exerciseDatabase || []) }, { today: AppState.getTodayDateString() });
                // A ready-made workout isn't theirs yet, so it has no "was".
                if (template._ready || template._draft) for (const k of ['rotatedFrom', 'rotatedFromEquipment', 'rotatedAt', 'rotatedWhy']) delete next[k];
                const changed = rows.map((r, i) => (i === index ? next : r));
                if (!(await saveTemplateInline(template, changed))) return;
                template.exercises = changed;
                undo = undoTo(templateId, rows);
            }
            closeSheet(EXERCISE_SHEET_ID);
            showNotification(`${to.name} is in for ${from}`, 'success', null, undo);
        } catch (e) {
            console.error('❌ Swap failed:', e);
            showNotification("Couldn't change it — try again", 'error');
        }
    });
}

/**
 * Persist a single field change on a template exercise. `reRender` controls
 * whether we re-render the selector after save — for input-while-typing we
 * skip the re-render because it would steal focus, blow away the user's
 * cursor position, and feel awful. Blur/Enter still re-renders so any
 * derived UI (last-session hint, badges) stays in sync.
 */
async function updateExerciseField(templateId, index, field, value, reRender = true) {
    const template = templateOf(templateId);
    if (!template) return;
    const exercises = normalizeExercisesToArray(template.exercises);
    if (index < 0 || index >= exercises.length) return;
    const ex = exercises[index];

    if (field === 'sets' || field === 'reps') {
        const n = parseInt(value, 10);
        if (Number.isFinite(n) && n > 0) ex[field] = n;
    } else if (field === 'weight') {
        const n = parseFloat(value);
        ex[field] = Number.isFinite(n) ? n : 0;
    } else if (field === 'notes') {
        ex.notes = (value || '').trim();
    }

    template.exercises = exercises;
    await saveTemplateInline(template, exercises);
    if (reRender) refreshEditorOrList();
}

// Pending inline edits — used by the input-event debounce path so we keep
// autosaving while the user types (instead of relying on a blur that may
// never fire if they tap a nav button on iOS). One waiting edit PER TARGET
// (pending-edit.js): a quick change to a second field saves the first
// instead of dropping it (Dec 2026 — Reps + then Sets + lost the reps).
// Flushed on blur, on navigation, or when the debounce timer fires.
const PENDING_EDIT_DEBOUNCE_MS = 500;
const pendingTemplateEdits = createPendingEdit(runPendingTemplateEdit, PENDING_EDIT_DEBOUNCE_MS);

function schedulePendingTemplateEdit(edit) {
    pendingTemplateEdits.schedule(edit);
}

async function runPendingTemplateEdit(p) {
    if (p.kind === 'field') {
        // Don't re-render while typing — preserves focus + caret on mobile.
        await updateExerciseField(p.templateId, p.index, p.field, p.value, false);
    } else if (p.kind === 'rename') {
        const template = templateOf(p.templateId);
        if (!template) return;
        const newName = (p.value || '').trim();
        if (!newName || newName === template._name) return;
        template._name = newName;
        template.name = newName;
        await saveTemplateInline(template, normalizeExercisesToArray(template.exercises));
    }
}

/**
 * Flush any pending inline template edit immediately. Call before navigation
 * or any other context-switch so a user who typed a value then tapped away
 * doesn't lose it to the debounce.
 */
export async function flushPendingTemplateEdits() {
    await pendingTemplateEdits.flush();
}

/** A library exercise as a row in a saved workout. */
const rowFromLibrary = (exercise) => ({
    name: exercise.name || exercise.machine,
    machine: exercise.machine || exercise.name,
    bodyPart: exercise.bodyPart || '',
    category: exercise.category || '',
    equipmentType: exercise.equipmentType || '',
    equipment: exercise.equipment || '',
    sets: exercise.sets || 3,
    reps: exercise.reps || 10,
    weight: exercise.weight || 0,
});

// ── From the exercise library (add-to-workout.js) ────────────────────

/** The saved workouts to offer, in the Workouts page's order. Starters only when there's nothing else. */
export async function workoutsToAddTo() {
    await ensureSelectorContext();
    const { today, comingUp, others, older, starters } = workoutsList({
        templates: loadedTemplates,
        workouts: cachedWorkoutHistory || [],
        weekPlan: currentWeekPlan({ workouts: cachedWorkoutHistory, templates: loadedTemplates }),
        today: AppState.getTodayDateString(),
    });
    const own = [...(today ? [today.template] : []), ...comingUp.map(c => c.template), ...others, ...older];
    return (own.length ? own : starters).map(t => ({ ...t, exercises: normalizeExercisesToArray(t.exercises) }));
}

/** @returns {Promise<boolean>} false when it wasn't saved */
async function changeSavedExercises(templateId, next) {
    await ensureSelectorContext();
    const template = templateOf(templateId);
    if (!template) return false;
    // A copy: the workout keeps what it had if this can't be saved.
    return saveTemplateInline(template, next([...normalizeExercisesToArray(template.exercises)]));
}

export function addExerciseToWorkout(templateId, exercise) {
    return changeSavedExercises(templateId, rows => [...rows, rowFromLibrary(exercise)]);
}

/** Takes out the last row with this name. */
export function removeExerciseFromWorkout(templateId, name) {
    return changeSavedExercises(templateId, (rows) => {
        const i = rows.map(getExerciseName).lastIndexOf(name);
        return i < 0 ? rows : rows.filter((_, k) => k !== i);
    });
}

/** The saved workout with this name, or a new empty one. Null when it couldn't be made. */
export async function workoutNamed(name) {
    await ensureSelectorContext();
    const called = (t) => t._name?.trim().toLowerCase() === name.toLowerCase();
    let found = loadedTemplates.find(t => !t.archived && called(t));
    if (!found) {
        // An id of its own: one made from the name could be another workout's.
        const fresh = { _id: `workout_${Date.now()}`, _name: name, category: 'other', suggestedDays: [] };
        if (!(await saveTemplateInline(fresh, []))) return null;
        await ensureSelectorContext();
        found = loadedTemplates.find(t => t._id === fresh._id);
    }
    return found && { ...found, exercises: normalizeExercisesToArray(found.exercises) };
}

/**
 * Open the shared add-exercise sheet for the template editor's "+ Add"
 * flow. Inserts the picked exercise at the end of the template list and
 * saves to Firestore.
 */
async function openAddExerciseSheetForTemplate(templateId) {
    const template = templateOf(templateId);
    if (!template) return;
    const exercises = normalizeExercisesToArray(template.exercises);
    const alreadyAdded = exercises.map(e => (e.name || e.machine || '').toLowerCase()).filter(Boolean);

    const { openSharedAddExerciseSheet } = await import('../workout/active-workout-ui.js');
    openSharedAddExerciseSheet({
        targetWorkoutLabel: template._name,
        alreadyAdded,
        onSelect: async (exerciseRecord) => {
            exercises.push(rowFromLibrary(exerciseRecord));
            template.exercises = exercises;
            await saveTemplateInline(template, exercises);
            refreshEditorOrList();

            // Chain straight into the equipment picker so the user can finish
            // binding the exercise to a piece of equipment without expanding
            // the row. They can Cancel the picker if they'll set it later.
            const newIndex = exercises.length - 1;
            openEquipmentSheetForTemplate(templateId, newIndex);
        },
        onCreateRequested: (initialName) => {
            // Phase 5 will accept { initialName, onCreated } to round-trip
            // back into this sheet. For now, hand off to the existing
            // create-exercise modal.
            if (typeof window.showCreateExerciseForm === 'function') {
                window.showCreateExerciseForm({ initialName });
            }
        },
    });
}

/**
 * Open the active-workout equipment sheet pre-loaded with the template
 * exercise's current equipment, then write the selection back.
 */
async function openEquipmentSheetForTemplate(templateId, index) {
    const template = templateOf(templateId);
    if (!template) return;
    const exercises = normalizeExercisesToArray(template.exercises);
    const exercise = exercises[index];
    if (!exercise) return;

    const { openSharedEquipmentSheet } = await import('../workout/active-workout-ui.js');
    openSharedEquipmentSheet({
        exerciseName: getExerciseName(exercise),
        currentEquipment: exercise.equipment || '',
        onSelect: async (equipName, equipId) => {
            // Name and id together (PR 3) — only the name used to change, so
            // the row kept the old machine's id and its history.
            exercises[index] = setRowEquipment(exercise, { name: equipName, id: equipId }, AppState._cachedEquipment);
            template.exercises = exercises;
            await saveTemplateInline(template, exercises);
            refreshEditorOrList();
            drawExerciseSheet();
        },
    });
}

/**
 * Toggle inline template editor expansion.
 */
/**
 * Phase 9 — entry point for "open this template for editing". Used by:
 *   - createNewTemplate (after a new blank template is saved to Firestore)
 *   - editTemplate (the legacy "edit this template" entry)
 *   - saveWorkoutAsTemplate (after a workout is converted + saved)
 *   - ai-coach-ui's "open this template" deep-link
 *
 * Navigates to the workout-selector and pre-expands the template's row so
 * the user lands on the inline editor for that specific template.
 */
export function expandTemplateInSelector(templateId) {
    if (!templateId) return;
    // Phase 3b — "open this template for editing" now lands on the editor page.
    showWorkoutEditor(templateId);
}

export function toggleTemplateEdit(templateId) {
    // Kept as a compatibility alias — the list no longer expands in place, so
    // any lingering caller opens the editor page instead.
    showWorkoutEditor(templateId);
}

/**
 * Save a modified template to Firebase (handles both default and custom).
 * For default templates, saves as a custom override with `overridesDefault` set.
 */
async function saveTemplateInline(template, exercises) {
    if (template._ready) {
        // Not theirs until they save it: it only changes on the page.
        Object.assign(template, { exercises, _changed: true });
        return true;
    }
    if (template._draft) {
        Object.assign(template, { exercises });
        return template._draft.save({ name: template._name, category: template.category, exercises });
    }
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const wm = new FirebaseWorkoutManager(AppState);

        const saveData = {
            name: template._name,
            exercises,
            // Phase 6: prefer explicit template.category (set via the details
            // accordion) over the name-derived fallback. Persist suggestedDays
            // so manual schedule overrides round-trip through Firestore.
            category: template.category || getWorkoutCategory(template._name),
            suggestedDays: Array.isArray(template.suggestedDays) ? template.suggestedDays : [],
            // Phase 7 — archive flag round-trips so archived workouts stay out of
            // the main list / For Today / dashboard until restored.
            archived: !!template.archived,
        };

        // If editing a default template, mark it as an override so the
        // deduplication in getUserWorkoutTemplates replaces the default
        if (template._isDefault) {
            saveData.overridesDefault = template._id;
        }

        // Use the template's existing ID so it overwrites (not duplicates)
        saveData.id = template._id;

        await wm.saveWorkoutTemplate(saveData);

        // Optimistic in-place update of AppState.workoutPlans. A full refetch
        // here cost a Firestore round-trip per keystroke, which was the main
        // source of inline-edit delay; we already hold the authoritative data
        // locally so just patch it in.
        const plans = AppState.workoutPlans || [];
        const idx = plans.findIndex(p => (p.id || p.day) === template._id);
        const patched = {
            ...(idx >= 0 ? plans[idx] : {}),
            ...saveData,
            isCustom: true,
            isDefault: false,
            source: 'user-firebase',
            lastUpdated: new Date().toISOString(),
        };
        if (idx >= 0) plans[idx] = patched;
        else plans.push(patched);
        AppState.workoutPlans = [...plans];
        return true;
    } catch (err) {
        console.error('Error saving template:', err);
        showNotification("Couldn't save changes", 'error');
        return false;
    }
}

/**
 * Move an exercise up or down within a template's exercise list (inline editor).
 */
export async function moveTemplateExerciseInline(templateId, index, direction) {
    await flushPendingTemplateEdits(); // a waiting edit is for the place it's in now
    const template = templateOf(templateId);
    if (!template) return;

    const exercises = normalizeExercisesToArray(template.exercises);
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= exercises.length) return;

    // Swap
    [exercises[index], exercises[targetIndex]] = [exercises[targetIndex], exercises[index]];
    template.exercises = exercises;
    if (openExercise) openExercise.index = targetIndex;
    drawExerciseSheet(); // its buttons act on a place, so they move with it at once

    await saveTemplateInline(template, exercises);
    refreshEditorOrList();
}

/**
 * Remove an exercise from a template (inline editor).
 */
export async function removeTemplateExerciseInline(templateId, index) {
    const template = templateOf(templateId);
    if (!template) return;

    await flushPendingTemplateEdits();
    const before = normalizeExercisesToArray(template.exercises);
    if (!before[index]) return;
    const exercises = before.filter((_, i) => i !== index);
    if (!(await saveTemplateInline(template, exercises))) return;
    template.exercises = exercises;
    closeSheet(EXERCISE_SHEET_ID);
    showNotification(`${getExerciseName(before[index])} removed`, 'success', null, undoTo(templateId, before));
    refreshEditorOrList();
}

/** TP-8 — stop a slot alternating: the row stays, its alternates go. */
export async function removeTemplateAlternateInline(templateId, index) {
    const template = templateOf(templateId);
    if (!template) return;
    const exercises = normalizeExercisesToArray(template.exercises);
    const row = exercises[index];
    if (!row?.alternates?.length) return;
    const rest = { ...row };
    delete rest.alternates;
    exercises[index] = rest;
    template.exercises = exercises;
    await saveTemplateInline(template, exercises);
    showNotification(`${getExerciseName(row)} stays every week`, 'success', 1500);
    refreshEditorOrList();
    drawExerciseSheet();
}

/** "From now on" at one gym, taken back: that gym does what the workout says again. */
export async function removeGymPickInline(templateId, index, gym) {
    const template = templateOf(templateId);
    const exercises = normalizeExercisesToArray(template?.exercises);
    const row = exercises[index];
    if (!row?.atGyms) return;
    exercises[index] = withGymEntry(row, { gym }, null);
    template.exercises = exercises;
    await saveTemplateInline(template, exercises);
    showNotification(`${getExerciseName(row)} at ${gym} too`, 'success', 1500);
    refreshEditorOrList();
    drawExerciseSheet();
}

/** The plan changed this exercise: offer the one it replaced, with why. */
export async function putBackExerciseInline(templateId, index) {
    const template = templateOf(templateId);
    const row = normalizeExercisesToArray(template?.exercises)[index];
    if (!row?.rotatedFrom) return;
    const name = getExerciseName(row);
    const why = row.rotatedWhy ? `${name} came in because ${row.rotatedWhy}.` : `${name} came in for ${row.rotatedFrom}.`;
    const ok = await confirmSheet({
        title: `Put ${row.rotatedFrom} back?`, message: why,
        confirmLabel: 'Put it back', cancelLabel: `Keep ${name}`,
    });
    if (!ok) return;
    try {
        const { putBack } = await import('../features/plan-changes.js');
        if (!(await putBack(templateId, name))) throw new Error('exercise not found');
        const saved = (AppState.workoutPlans || []).find(p => (p.id || p.day) === templateId);
        if (saved) template.exercises = saved.exercises;
        showNotification(`${row.rotatedFrom} is back`, 'success', 2000);
        closeSheet(EXERCISE_SHEET_ID);
        refreshEditorOrList();
    } catch (e) {
        console.error('❌ Put back failed:', e);
        showNotification("Couldn't put it back — try again", 'error');
    }
}

/** Everything a button in the editor, or in its settings sheet, can do. */
function runEditorAction(actionEl) {
    const action = actionEl.dataset.action;
    const templateId = actionEl.dataset.templateId;
    const isDefault = actionEl.dataset.isDefault === 'true';
    const index = parseInt(actionEl.dataset.index, 10);

    if (action === 'openWorkoutSettings') {
        openWorkoutSettings(templateId);
    } else if (action === 'openPlanFromSettings') {
        window.openBlockPage();
    } else if (action === 'openExercise') {
        openExerciseSheet(templateId, index);
    } else if (action === 'useSimilar') {
        useSimilar(Number(actionEl.dataset.pick));
    } else if (action === 'setReadyLevel') {
        setReadyLevel(actionEl.dataset.level);
    } else if (action === 'toggleOwnDay') {
        toggleDayOf(templateId, actionEl.dataset.day);
    } else if (action === 'putReadyOnDay') {
        putReadyOnDay();
    } else if (action === 'startReadyMade') {
        startReadyMade();
    } else if (action === 'openReadyMenu') {
        openReadyMenu();
    } else if (action === 'saveReadyMade') {
        saveReadyMade();
    } else if (action === 'saveReadyMadeForPlan') {
        saveReadyMade({ thenPlan: true });
    } else if (action === 'startTemplateRow') {
        const workoutName = actionEl.dataset.workout;
        if (workoutName) window.startWorkout(workoutName, { templateId });
    } else if (action === 'moveExerciseUp') {
        moveTemplateExerciseInline(templateId, index, 'up');
    } else if (action === 'moveExerciseDown') {
        moveTemplateExerciseInline(templateId, index, 'down');
    } else if (action === 'removeTemplateExercise') {
        removeTemplateExerciseInline(templateId, index);
    } else if (action === 'putBackExercise') {
        putBackExerciseInline(templateId, index);
    } else if (action === 'removeGymPick') {
        removeGymPickInline(templateId, index, actionEl.dataset.gym);
    } else if (action === 'removeTemplateAlternate') {
        removeTemplateAlternateInline(templateId, index);
    } else if (action === 'addTemplateExercise') {
        openAddExerciseSheetForTemplate(templateId);
    } else if (action === 'savePlanSession') {
        window.saveSessionToMyWorkouts(templateId);
    } else if (action === 'duplicateTemplate') {
        window.copyTemplateToCustom(templateId);
    } else if (action === 'archiveTemplate') {
        archiveTemplate(templateId);
    } else if (action === 'unarchiveTemplate') {
        unarchiveTemplate(templateId);
    } else if (action === 'deleteTemplateInline') {
        window.deleteTemplate(templateId, isDefault);
    } else if (action === 'openEquipmentForExercise') {
        openEquipmentSheetForTemplate(templateId, index);
    } else if (action === 'setTemplateCategory') {
        const cat = actionEl.dataset.cat;
        const t = templateOf(templateId);
        if (t) {
            t.category = cat;
            saveTemplateInline(t, normalizeExercisesToArray(t.exercises))
                .then(() => refreshEditorOrList());
        }
    } else if (action === 'toggleTemplateDay') {
        const day = actionEl.dataset.day;
        const t = templateOf(templateId);
        if (t) {
            const cur = Array.isArray(t.suggestedDays) ? t.suggestedDays : [];
            t.suggestedDays = cur.includes(day) ? cur.filter(d => d !== day) : [...cur, day];
            saveTemplateInline(t, normalizeExercisesToArray(t.exercises))
                .then(() => refreshEditorOrList());
        }
    } else if (action === 'stepExerciseField') {
        const field = actionEl.dataset.field;
        const delta = parseFloat(actionEl.dataset.delta);
        const input = actionEl.parentElement?.querySelector('input');
        if (input && Number.isFinite(delta)) {
            const cur = parseFloat(input.value) || 0;
            let next = cur + delta;
            const min = parseFloat(input.min);
            const max = parseFloat(input.max);
            if (Number.isFinite(min)) next = Math.max(min, next);
            if (Number.isFinite(max)) next = Math.min(max, next);
            input.value = next;
            // Same debounced path as typing — rapid taps coalesce into
            // one save, and no mid-tap re-render steals the row.
            schedulePendingTemplateEdit({
                kind: 'field',
                templateId,
                index,
                field,
                value: next,
            });
        }
    }
}

/** Set up event delegation on the template list container */
function setupSelectorDelegation(container) {
    if (!container || delegatedContainers.has(container)) return;
    delegatedContainers.add(container);

    container.addEventListener('click', (e) => {
        // Stop propagation on editor actions so row toggle doesn't fire
        if (e.target.closest('[data-stop-propagation]')) {
            const actionEl = e.target.closest('[data-action]');
            if (actionEl) runEditorAction(actionEl);
            return;
        }

        // Start button
        const startBtn = e.target.closest('[data-action="startTemplateRow"]');
        if (startBtn) {
            e.stopPropagation();
            const workoutName = startBtn.dataset.workout;
            if (workoutName) window.startWorkout(workoutName, { templateId: startBtn.dataset.templateId });
            return;
        }

        // Row tap = open the editor page (Phase 3b — read-first list)
        const row = e.target.closest('[data-action="openWorkoutEditor"]');
        if (row) {
            const templateId = row.dataset.templateId;
            if (templateId) showWorkoutEditor(templateId);
        }
    });

    // Input listener (fires on every keystroke / stepper change) — debounces
    // a save so the user doesn't have to blur the field for changes to stick.
    // This is the safety net for mobile, where tapping a nav button doesn't
    // reliably fire `change` on the focused input.
    container.addEventListener('input', (e) => {
        const renameInput = e.target.closest('input[data-action="renameTemplate"]');
        if (renameInput) {
            schedulePendingTemplateEdit({
                kind: 'rename',
                templateId: renameInput.dataset.templateId,
                value: renameInput.value,
            });
            return;
        }
        const fieldEl = e.target.closest('[data-action="updateExerciseField"]');
        if (fieldEl) {
            // Notes textarea grows with content (same pattern as the active
            // workout's awAutoGrowNotes — reached via window to avoid a new
            // cross-module import).
            if (fieldEl.tagName === 'TEXTAREA' && typeof window.awAutoGrowNotes === 'function') {
                window.awAutoGrowNotes(fieldEl);
            }
            schedulePendingTemplateEdit({
                kind: 'field',
                templateId: fieldEl.dataset.templateId,
                index: parseInt(fieldEl.dataset.index, 10),
                field: fieldEl.dataset.field,
                value: fieldEl.value,
            });
            return;
        }
    });

    // Change listener: explicit commit on blur / Enter. Flushes the debounce
    // so we don't double-write, then re-renders to refresh any derived UI.
    container.addEventListener('change', async (e) => {
        // 1) Rename template title
        const renameInput = e.target.closest('input[data-action="renameTemplate"]');
        if (renameInput) {
            const templateId = renameInput.dataset.templateId;
            const newName = renameInput.value.trim();
            const template = templateOf(templateId);
            if (!template) return;

            // Committing now: drop the waiting rename, save any other edit first.
            await pendingTemplateEdits.supersede({ kind: 'rename', templateId });

            if (!newName) {
                renameInput.value = template._name || '';
                return;
            }
            if (newName === template._name) return;

            template._name = newName;
            template.name = newName;
            await saveTemplateInline(template, normalizeExercisesToArray(template.exercises));
            refreshEditorOrList();
            return;
        }

        // 2) Sets / reps / weight / notes on an expanded exercise row
        const fieldEl = e.target.closest('[data-action="updateExerciseField"]');
        if (fieldEl) {
            const templateId = fieldEl.dataset.templateId;
            const index = parseInt(fieldEl.dataset.index, 10);
            const field = fieldEl.dataset.field;
            // Read the value BEFORE awaiting: saving another waiting edit can
            // redraw the row and replace this input.
            const value = fieldEl.value;
            // Committing now: drop the waiting copy of this field, save any other first.
            await pendingTemplateEdits.supersede({ kind: 'field', templateId, index, field });
            await updateExerciseField(templateId, index, field, value);
            return;
        }
    });
}

/** Search templates by name or exercise name */
export function searchWorkoutTemplates(query) {
    selectorSearchTerm = String(query || '').toLowerCase().trim();
    drawWorkoutSelector();
}

/** Clear cached workout history. Runs on every history change (listener below). */
export function clearSelectorCache() {
    cachedWorkoutHistory = null;
    _lastSessionCache.clear();
}
if (typeof window !== 'undefined') window.addEventListener('bigsurf:history-stale', clearSelectorCache);

/** A coach action card just refetched AppState.workoutPlans from the server.
 *  Accept that fetch as current — otherwise ensureSelectorContext's 30s
 *  freshness guard can re-serve an older copy — and repaint whichever workout
 *  surface is live so the cards reflect the coach's change immediately. */
export function acceptCoachTemplateRefresh() {
    _selectorFreshAt = Date.now();
    refreshEditorOrList();
}

// ===================================================================
// TEMPLATE CATEGORY MANAGEMENT
// ===================================================================



// ===================================================================
// TEMPLATE ACTIONS FROM SELECTION
// ===================================================================



export async function copyTemplateToCustom(templateId) {
    if (!AppState.currentUser) {
        showNotification('Sign in to copy workouts', 'warning');
        return;
    }

    try {
        const source = AppState.workoutPlans.find(
            (plan) => plan.day === templateId || plan.name === templateId || plan.id === templateId
        );
        if (!source) {
            console.error('Template not found');
            return;
        }

        const newName = `${source.day || source.name} (Custom)`;
        const customTemplate = {
            name: newName,
            category: getWorkoutCategory(source.day || source.name),
            exercises: JSON.parse(JSON.stringify(source.exercises || [])),
            isCustom: true,
            isDefault: false,
            createdFrom: templateId,
        };

        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const workoutManager = new FirebaseWorkoutManager(AppState);
        const newId = await workoutManager.saveWorkoutTemplate(customTemplate);

        // Optimistic local add — no Firestore refetch. Keeps the click → "ready
        // to edit" latency tight; the refetch path was the main source of
        // post-duplicate delay.
        const newTemplate = {
            id: newId,
            ...customTemplate,
            lastUpdated: new Date().toISOString(),
            createdBy: AppState.currentUser.uid,
            source: 'user-firebase',
        };
        AppState.workoutPlans = [...(AppState.workoutPlans || []), newTemplate];

        // Open the editor on the new row so the user can immediately rename /
        // tweak the copy — otherwise it's invisible at the bottom of the list
        // with the same name as the source.
        expandTemplateInSelector(newId);
        showNotification(`Duplicated as "${newName}"`, 'success', 1500);
    } catch (error) {
        console.error('Error copying template:', error);
        showNotification("Couldn't copy workout", 'error');
    }
}

export async function deleteCustomTemplate(templateId) {
    if (!AppState.currentUser) {
        showNotification('Sign in to delete workouts', 'warning');
        return;
    }

    const ok = await confirmSheet({
        title: 'Delete this workout?',
        message: "This can't be undone.",
        confirmLabel: 'Delete workout',
        cancelLabel: 'Keep workout',
        destructive: true,
    });
    if (!ok) {
        return;
    }

    // Optimistic remove — pull the row out of the list immediately, then
    // hit Firestore. If the write fails, roll back so the user sees the row
    // come back instead of a phantom-deleted entry.
    const plans = AppState.workoutPlans || [];
    const idx = plans.findIndex(p => (p.id || p.day) === templateId);
    const removed = idx >= 0 ? plans[idx] : null;
    if (idx >= 0) {
        plans.splice(idx, 1);
        AppState.workoutPlans = [...plans];
        // If the editor page was open on this template, it's gone now — return
        // to the list. Otherwise just re-render the list in place.
        if (activeEditorTemplateId === templateId) {
            activeEditorTemplateId = null;
            if (typeof window.navigateTo === 'function') window.navigateTo('workout-selector');
            else renderWorkoutSelectorUI();
        } else {
            renderWorkoutSelectorUI();
        }
    }

    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const workoutManager = new FirebaseWorkoutManager(AppState);
        await workoutManager.deleteWorkoutTemplate(templateId);
        const planned = await takeOutOfPlan(templateId);
        showNotification(planned ? 'Workout deleted and taken out of your plan' : 'Workout deleted', 'success', 1500);
    } catch (error) {
        console.error('Error deleting template:', error);
        if (removed && idx >= 0) {
            AppState.workoutPlans = [...AppState.workoutPlans.slice(0, idx), removed, ...AppState.workoutPlans.slice(idx)];
            renderWorkoutSelectorUI();
        }
        showNotification("Couldn't delete workout", 'error');
    }
}

// ===================================================================
// TEMPLATE RENDERING FOR SELECTION
// ===================================================================



// ===================================================================
// TEMPLATE FILTERING AND SEARCH
// ===================================================================



// ===================================================================
// WORKOUT PREVIEW FUNCTIONALITY
// ===================================================================









// ===================================================================
// ENHANCED TEMPLATE MANAGEMENT FUNCTIONS
// ===================================================================








// ===================================================================
// TEMPLATE UTILITIES
// ===================================================================

export function getWorkoutCategory(workoutName) {
    if (!workoutName) return 'Other';
    const name = workoutName.toLowerCase();
    if (name.includes('chest') || name.includes('push')) return 'Push';
    if (name.includes('back') || name.includes('pull')) return 'Pull';
    if (name.includes('legs') || name.includes('leg')) return 'Legs';
    if (name.includes('cardio') || name.includes('core')) return 'Cardio';
    return 'Other';
}

// getExerciseName imported from workout-helpers.js

// ===================================================================
// MISSING UTILITY FUNCTIONS
// ===================================================================



// ===================================================================
// STATE GETTERS (for coordination with main.js)
// ===================================================================





// ===================================================================
// WINDOW FUNCTION ASSIGNMENTS (for HTML onclick handlers)
// ===================================================================




// These handlers render in this module's own template strings — assign window
// here rather than main.js so the handler ships in the same file as its
// template. Prod caches JS for a year, and a same-file assignment can't be
// version-skewed away from the markup that calls it.
// Phase 3b — editor page back button renders in this module's template string.
window.closeWorkoutEditor = closeWorkoutEditor;
// Deep-link entry (AI coach "open this workout", etc.) may reach us via window.
window.showWorkoutEditor = showWorkoutEditor;
// Phase 7 — Quick start (freestyle) handlers render in this module's strings.
window.openQuickStartSheet = openQuickStartSheet;
window.qsSetFocus = qsSetFocus;
window.closeQuickStartSheet = closeQuickStartSheet;
window.qsStart = qsStart;
window.qsStartFromLast = qsStartFromLast;
// Phase 7 — archive: group toggle + restore render in this module's strings.
window.toggleWorkoutSearch = toggleWorkoutSearch;
window.closeWorkoutSettings = () => closeSheet(SETTINGS_SHEET_ID);
window.closeExerciseSheet = () => closeSheet(EXERCISE_SHEET_ID);
window.closeReadyMenu = () => closeSheet(READY_SHEET_ID);
// The ready-made page loads when it's first opened, so Home can link to it too.
window.openReadyWorkouts = () => { stopPicking(); window.navigateTo('ready-workouts'); };
window.openReadyWorkout = async (...pick) => (await import('./ready-workouts-ui.js')).openReady(...pick);
window.unarchiveTemplate = unarchiveTemplate;
window.archiveTemplate = archiveTemplate;

// Same-file wiring (see CLAUDE.md): openQuickStartSheet is referenced by this
// module's own template strings AND the dashboard hero — a same-file window
// assignment can't be version-skewed away from its markup by prod caching.
window.openQuickStartSheet = openQuickStartSheet;

// Pull-to-refresh (owner's gym bug log): the workout list is where coach-made
// changes land — a pull re-fetches templates instead of needing a hard refresh.
import('../utils/pull-to-refresh.js').then(({ registerPullToRefresh }) => {
    registerPullToRefresh(
        () => {
            const section = document.getElementById('workout-selector');
            return !!section && !section.classList.contains('hidden');
        },
        async () => {
            clearSelectorCache();
            const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
            AppState.workoutPlans = await new FirebaseWorkoutManager(AppState).getUserWorkoutTemplates();
            await renderWorkoutSelectorUI();
        }
    );
}).catch(() => { /* non-critical enhancement */ });

// Template Selection Module - core/template-selection.js
// Handles template browsing, selection, and immediate usage

import { AppState } from '../utils/app-state.js';
import { getCategoryIcon, debugLog } from '../utils/config.js';
import { showNotification, escapeHtml, escapeAttr, displayWeight, formatSet, unitLabel, escapeJsArg } from './ui-helpers.js';
import { clipIsLarge, guideHeroHtml, guideSmallHtml, guideThumbHtml, keepClips, setClipLarge } from './exercise-guide-ui.js';
import { loadGuideIndex } from '../features/exercise-guides.js';
import { formatRelative, formatDuration } from '../utils/date-helpers.js';
import { confirmSheet } from './confirm-sheet.js';
import { drawWorkoutGearNote } from './gear-note.js';
import { openSheet, closeSheet } from './sheet.js';
import { once } from './busy.js';
import { createPendingEdit } from './pending-edit.js';
import { setRowEquipment } from '../data/equipment-row.js';
import { normalizeExercisesToArray } from '../utils/template-helpers.js';
import { getExerciseName } from '../utils/workout-helpers.js';
import { setBottomNavVisible, updateBottomNavActive } from './navigation.js';
import { showFirstUseTip } from '../features/first-use-tips.js';
import { machinePrompt } from '../features/machine-display.js';
import { workoutsList, lastSessionOf } from '../features/workouts-list.js';
import { currentWeekPlan, DAY_KEYS, DAY_LABELS } from '../features/week-plan.js';
import { isOrderPlan, planTemplateIds } from '../features/plan-days.js';
import { ROTATION_MEMORY_DAYS } from '../features/exercise-rotation.js';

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

/** Currently expanded exercise within a template (key = `${templateId}_${idx}`).
 *  Phase 3 — only one exercise expanded at a time across the whole list. */
let expandedExerciseInTemplate = null;

/** Phase 3b — which template the dedicated editor page is currently showing.
 *  The list is now read-first: tapping a row opens this editor on its own page
 *  (#workout-editor-section) instead of expanding in place. */
let activeEditorTemplateId = null;

/** The editor's "Reorder or remove" mode: arrows and × on every row. Off each time the page opens. */
let editorReordering = false;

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
    if (AppState._weekPlan === undefined) {
        try {
            const { loadWeekPlan } = await import('../features/week-plan.js');
            await loadWeekPlan();
        } catch { /* meta falls back to chips */ }
    }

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

/** The whole page: today's workout, the two ways to start something else, then the lists. */
function workoutsPageHTML({ today, comingUp, others, starters, older, archived }, foldOpen) {
    if (!loadedTemplates.length) return noWorkoutsHTML();
    const hasPlan = AppState._activeProgram || comingUp.length > 0
        || planTemplateIds(AppState._weekPlan).length > 0 || loadedTemplates.some(t => t.planOwned && !t.archived);
    const othersTitle = comingUp.length ? 'Your other workouts' : 'Your workouts';
    const foldTitle = [older.length && 'Older', archived.length && (older.length ? 'archived' : 'Archived')].filter(Boolean).join(' and ');
    return `
        ${today ? todayCardHTML(today) : ''}
        <div class="ws-doors">
            <button type="button" class="btn btn-secondary" onclick="openQuickStartSheet()"><i class="fas fa-bolt" aria-hidden="true"></i> Quick start</button>
            ${hasPlan ? '<button type="button" class="btn btn-secondary" onclick="openBlockPage()"><i class="fas fa-calendar-week" aria-hidden="true"></i> Your plan</button>' : ''}
        </div>
        ${groupHTML('Coming up', comingUp.map(x => workoutRowHTML(x.template, { when: x.label })))}
        ${groupHTML(othersTitle, variationsUnderParents(others).map(x => workoutRowHTML(x.template, { nested: x.nested })))}
        ${groupHTML('Starter workouts', starters.map(t => workoutRowHTML(t)))}
        ${foldTitle ? `
            <details class="ws-older"${foldOpen ? ' open' : ''}>
                <summary>${foldTitle} (${older.length + archived.length}) <i class="fas fa-chevron-down" aria-hidden="true"></i></summary>
                ${groupHTML('', [...older.map(t => workoutRowHTML(t)), ...archived.map(archivedRowHTML)])}
            </details>` : ''}
    `;
}

function groupHTML(title, rows) {
    if (!rows.length) return '';
    return `${title ? `<div class="sec-head"><h3>${title}</h3></div>` : ''}<div class="group">${rows.join('')}</div>`;
}

/** Matches in one list. A plan's workout still says when it's next. */
function searchResultsHTML({ comingUp }) {
    const matches = (t) => (!activeSelectorCategory || effectiveTemplateCategory(t) === activeSelectorCategory)
        && (!selectorSearchTerm || t._name.toLowerCase().includes(selectorSearchTerm)
            || normalizeExercisesToArray(t.exercises).some(ex => getExerciseName(ex).toLowerCase().includes(selectorSearchTerm)));
    const found = sortTemplatesByRecency(loadedTemplates.filter(matches));
    if (!found.length) {
        return `
            <div class="template-empty-state">
                <div class="template-empty-state__icon"><i class="fas fa-search"></i></div>
                <div class="template-empty-state__text">No workouts match</div>
            </div>`;
    }
    const when = new Map(comingUp.map(x => [x.template, x.label]));
    return groupHTML('', [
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

/** The muscle pictures may arrive after the page was drawn. */
async function hydrateRowPictures(container) {
    if (!container.querySelector('.te-row__pic:empty') || !(await loadGuideIndex())) return;
    container.querySelectorAll('.te-row__pic:empty').forEach((el) => {
        el.innerHTML = rowPictureHtml(el.dataset.exercise, !!el.closest('.te-row--expanded'));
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

/** Nothing at all, not even an archived one: two ways to begin. */
function noWorkoutsHTML() {
    return `
        <div class="template-empty-state">
            <div class="template-empty-state__icon"><i class="fas fa-dumbbell"></i></div>
            <div class="template-empty-state__text">No workouts yet</div>
            <div class="template-empty-state__sub">Jump in now, or plan a reusable workout you can start with one tap.</div>
            <div class="template-empty-state__doors">
                <button class="btn btn-primary" onclick="openQuickStartSheet()">
                    <i class="fas fa-bolt"></i> Quick start
                </button>
                <button class="btn btn-secondary" onclick="createNewTemplate()">
                    <i class="fas fa-plus"></i> Plan a workout
                </button>
            </div>
        </div>
    `;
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
        title: 'Quick start',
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
    const t = loadedTemplates.find(x => x._id === templateId);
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
 * A workout in a list: its name and one line. Tapping the row opens it, the
 * play button starts it.
 * @param {{when?: string, nested?: boolean}} [opts] - when: the plan's next day for it
 */
function workoutRowHTML(template, { when = '', nested = false } = {}) {
    const last = getLastWorkoutDate(template._name, template._id);
    const history = last ? `last done ${formatRelative(last)}` : template.note || 'not done yet';
    const line = [
        when,
        template.kind === 'oneOff' ? 'one-off' : '',
        !when && template.savedFromPlan ? 'saved from your plan' : '',
        !last && template.note ? '' : durationText(template),
        when ? '' : history,
    ].filter(Boolean).join(', ');
    return `
        <div class="row-card row-card--flat template-row${nested ? ' template-row--variation' : ''}" data-template-id="${escapeAttr(template._id)}" data-action="openWorkoutEditor">
            <div class="row-card__content">
                <div class="row-card__title">${escapeHtml(template._name)}</div>
                <div class="row-card__subtitle">${escapeHtml(line.charAt(0).toUpperCase() + line.slice(1))}</div>
            </div>
            <button type="button" class="tpl-start" data-action="startTemplateRow" data-workout="${escapeAttr(template._name)}" data-template-id="${escapeAttr(template._id)}" aria-label="${escapeAttr(`Start ${template._name}`)}"><i class="fas fa-play" aria-hidden="true"></i></button>
        </div>`;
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
    expandedExerciseInTemplate = null;
    editorReordering = false;
    if (typeof window.navigateTo === 'function') {
        window.navigateTo('workout-editor');
    } else {
        renderActiveWorkoutEditor();
    }
}

/**
 * Leave the editor. Flush any pending debounced edit first so a value typed
 * then immediately backed-out of isn't lost, then return to the list (Phase 2b
 * back contract — navigateBack returns exactly where the user came from).
 */
export async function closeWorkoutEditor() {
    await flushPendingTemplateEdits();
    activeEditorTemplateId = null;
    expandedExerciseInTemplate = null;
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

    const allTemplates = await ensureSelectorContext();
    const template = allTemplates.find(t => t._id === activeEditorTemplateId);
    if (!template) {
        // Template gone (deleted while open) — bail back to the list.
        container.innerHTML = '';
        activeEditorTemplateId = null;
        if (typeof window.navigateTo === 'function') window.navigateTo('workout-selector');
        return;
    }

    keepClips(container, () => { container.innerHTML = renderWorkoutEditorPage(template); });
    setupSelectorDelegation(container);
    hydrateLastSession();
    hydrateRowPictures(container);
    drawWorkoutGearNote(document.getElementById('workout-gear-note'), activeEditorTemplateId, () => refreshEditorOrList());
    if (typeof window.awAutoGrowNotes === 'function') {
        container.querySelectorAll('.te-row__notes-field textarea')
            .forEach((t) => window.awAutoGrowNotes(t));
    }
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

function renderWorkoutEditorPage(template) {
    const templateId = template._id;
    const templateName = template._name;
    const exercisesArray = normalizeExercisesToArray(template.exercises);

    const exerciseListHtml = exercisesArray.map((ex, i) =>
        renderTemplateExerciseRow(ex, i, exercisesArray.length, templateId,
            expandedExerciseInTemplate === `${templateId}_${i}`)
    ).join('');

    // Archive suggestion (Phase 7): a workout untouched for 60+ days is clutter —
    // offer to tuck it away. Only when it has been done at least once.
    const lastW = getLastWorkoutForTemplate(templateName, templateId);
    let archiveSuggestion = '';
    if (!template.archived && lastW?.date) {
        const days = Math.floor((Date.now() - new Date(lastW.date + 'T00:00:00').getTime()) / 86400000);
        if (days >= 60) {
            archiveSuggestion = `
                <div class="editor-archive-hint">
                    <i class="fas fa-box-archive"></i>
                    <span>Not done in ${days} days — archive it to keep your list tidy?</span>
                    <button data-action="archiveTemplate" data-template-id="${escapeAttr(templateId)}">Archive</button>
                </div>`;
        }
    }

    const count = exercisesArray.length;
    return `
        <div class="page-header page-header--editor">
            <button class="page-header__back" onclick="closeWorkoutEditor()" aria-label="Back to workouts">
                <i class="fas fa-chevron-left"></i>
            </button>
            <div class="we-header__info">
                <input class="we-title-input" data-action="renameTemplate"
                       data-template-id="${escapeAttr(templateId)}"
                       value="${escapeAttr(templateName)}" aria-label="Workout name" />
                <div class="we-subtitle">${escapeHtml(editorSubtitle(template))}</div>
            </div>
        </div>

        <div class="we-body" data-stop-propagation>
            ${count ? `
            <div class="sec-head sec-head--tight">
                <h3>${count} exercise${count === 1 ? '' : 's'}</h3>
                <button type="button" class="btn-text-small te-reorder" data-action="toggleReorder" aria-pressed="${editorReordering}">${editorReordering ? 'Done' : 'Reorder or remove'}</button>
            </div>
            <div class="group">
                ${exerciseListHtml}
                ${editorReordering ? '' : `<button type="button" class="srow srow--button template-editor__add" data-action="addTemplateExercise" data-template-id="${escapeAttr(templateId)}">
                    <i class="fas fa-plus" aria-hidden="true"></i> Add exercise
                </button>`}
            </div>` : `
            <div class="template-editor__empty">No exercises yet</div>
            <button type="button" class="btn btn-primary btn-block" data-action="addTemplateExercise" data-template-id="${escapeAttr(templateId)}">
                <i class="fas fa-plus" aria-hidden="true"></i> Add exercise
            </button>`}
            <div id="workout-gear-note"></div>
            ${archiveSuggestion}
            <div class="group template-editor__more">
                <button type="button" class="srow srow--button" data-action="openWorkoutSettings" data-template-id="${escapeAttr(templateId)}">
                    <span class="srow-info"><span class="srow-name">Day, type, copy or delete</span></span>
                    <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i>
                </button>
            </div>
        </div>

        <div class="we-start-bar" data-stop-propagation>
            <button class="we-start-btn" data-action="startTemplateRow" data-workout="${escapeAttr(templateName)}" data-template-id="${escapeAttr(templateId)}">
                <i class="fas fa-play"></i> Start workout
            </button>
        </div>
    `;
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

/** "Tuesday, about 38 min". The plan's day wins, then the days it's usually done, then the days picked by hand. */
function editorSubtitle(template) {
    const weekPlan = currentWeekPlan({ workouts: cachedWorkoutHistory });
    const planned = planDaysOf(template._id, weekPlan);
    const usual = deriveUsuallyDays(template._name);
    const picked = DAY_VALUES.filter(d => (template.suggestedDays || []).includes(d));
    let day = '';
    if (planned.length) day = andList(planned);
    else if (isOrderPlan(weekPlan) && planTemplateIds(weekPlan).includes(template._id)) day = 'In your plan';
    else if (usual.length) day = `Usually ${andList(usual)}`;
    else if (picked.length) day = andList(picked.map(d => DAY_LABELS[d.slice(0, 3)]));
    const length = durationText(template);
    const text = [day, length && `about ${length}`].filter(Boolean).join(', ');
    return text.charAt(0).toUpperCase() + text.slice(1);
}

const SETTINGS_SHEET_ID = 'workout-settings-sheet';

/**
 * Everything about the workout that isn't its exercises. A workout in the plan
 * gets its day from the plan, so the sheet names that day instead of offering
 * day buttons the plan would overrule.
 */
function openWorkoutSettings(templateId) {
    const template = loadedTemplates.find(t => t._id === templateId);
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
            <div class="group-label">Day</div>
            ${inPlan ? `<div class="group">${day}</div>` : day}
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

const ROW_CLIP_JS = 'event.stopPropagation(); toggleRowClip(this)';

/** A row's picture. A tap opens the exercise with the clip large; in an open one it changes the size. */
function rowPictureHtml(exName, isExpanded) {
    // The mark says "this grows", so it's there only when the clip isn't already large below.
    return guideSmallHtml(exName, { onclick: ROW_CLIP_JS, mark: isExpanded && !clipIsLarge(exName) }) || guideThumbHtml(exName);
}

function toggleRowClip(el) {
    const row = el.closest('.te-row');
    const exName = row?.querySelector('.te-row__pic')?.dataset.exercise;
    if (!exName) return;
    const isOpen = expandedExerciseInTemplate === row.dataset.rowKey;
    setClipLarge(exName, !(isOpen && clipIsLarge(exName)));
    expandedExerciseInTemplate = row.dataset.rowKey;
    refreshEditorOrList();
}
window.toggleRowClip = toggleRowClip;

function renderTemplateExerciseRow(ex, idx, total, templateId, isExpanded) {
    const exName = getExerciseName(ex);
    const sets = ex.sets || 3;
    const reps = ex.reps || 10;
    const weight = ex.weight || 0;
    const unit = AppState.globalUnit || 'lbs';
    const equipment = ex.equipment || '';
    const notes = ex.notes || '';
    const rowKey = `${templateId}_${idx}`;

    // CP-4 — a rotated accessory says what it replaced (informational; the
    // equipment picker and remove button stay the edit affordances).
    // TP-6 m — "was Pec Deck · Sep 15": dated, and gone once the swap is old
    // news (the same window the rotation engine remembers it for).
    const rotatedOn = ex.rotatedAt ? String(ex.rotatedAt).slice(0, 10) : null;
    const rotatedFresh = !rotatedOn || (Date.now() - new Date(`${rotatedOn}T12:00:00`).getTime()) / 86400000 <= ROTATION_MEMORY_DAYS;
    const rotatedChip = ex.rotatedFrom && rotatedFresh
        ? ` <span data-stop-propagation><button type="button" class="chip chip--sm te-row__rotated" data-action="putBackExercise" data-template-id="${escapeAttr(templateId)}" data-index="${idx}" aria-label="${escapeAttr(`Was ${ex.rotatedFrom}. Put it back`)}"><i class="fas fa-rotate" aria-hidden="true"></i> was ${escapeHtml(ex.rotatedFrom)}${rotatedOn ? ` · ${escapeHtml(new Date(`${rotatedOn}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }))}` : ''}</button></span>`
        : '';
    // TP-8 — a slot with an alternate says so ("alternates with Rope Face
    // Pulls"); × removes it. It replaces the "was X" chip on that row.
    const alternates = (ex.alternates || []).filter(a => a?.name);
    const altChip = alternates.length
        ? ` <span class="chip chip--sm te-row__rotated"><i class="fas fa-rotate" aria-hidden="true"></i> alternates with ${escapeHtml(alternates.map(a => a.name).join(', '))}<button type="button" class="te-row__alt-remove" data-action="removeTemplateAlternate" data-template-id="${escapeAttr(templateId)}" data-index="${idx}" aria-label="${escapeAttr(`Stop alternating ${exName}`)}"><i class="fas fa-times" aria-hidden="true"></i></button></span>`
        : '';
    const lastAttrs = `data-pending data-exercise="${escapeAttr(exName)}" data-equipment="${escapeAttr(equipment)}"`;

    // Real tap targets around each value (mockup: workout-editor-ergonomics).
    // Tap the value itself for keyboard entry; +/− for one-handed adjustment.
    const weightStep = unit === 'kg' ? 2.5 : 5;
    const stepper = (label, field, value, inputAttrs, delta) => `
        <div class="te-stepper">
            <div class="te-stepper__label">${label}</div>
            <div class="te-stepper__controls">
                <button type="button" class="te-stepper__btn"
                        data-action="stepExerciseField"
                        data-template-id="${escapeAttr(templateId)}"
                        data-index="${idx}" data-field="${field}" data-delta="-${delta}"
                        aria-label="Decrease ${field}">−</button>
                <input type="number" ${inputAttrs}
                       value="${value}"
                       data-action="updateExerciseField"
                       data-template-id="${escapeAttr(templateId)}"
                       data-index="${idx}" data-field="${field}">
                <button type="button" class="te-stepper__btn"
                        data-action="stepExerciseField"
                        data-template-id="${escapeAttr(templateId)}"
                        data-index="${idx}" data-field="${field}" data-delta="${delta}"
                        aria-label="Increase ${field}">+</button>
            </div>
        </div>
    `;

    // Same rule as the lift screen: a row where a machine is picked (or the
    // setting is on), otherwise a quiet link. Dumbbells get neither.
    const prompt = machinePrompt(ex, AppState.exerciseDatabase);
    const equipAttrs = `data-action="openEquipmentForExercise" data-template-id="${escapeAttr(templateId)}" data-index="${idx}"`;
    let machineRow = '';
    if (equipment || AppState.settings?.showMachineAlways === true) {
        machineRow = `<div class="te-row__equip" ${equipAttrs}>
                <i class="fas fa-cog"></i>
                <span class="te-row__equip-name">${equipment ? escapeHtml(equipment) : prompt.line}</span>
                <span class="te-row__equip-action">${equipment ? 'Change' : 'Pick'}</span>
            </div>`;
    } else if (prompt.link) {
        machineRow = `<button type="button" class="btn-text-small te-row__equip-link" ${equipAttrs}>${prompt.link}</button>`;
    }

    const expandedBody = isExpanded ? `
        <div class="te-row__edit" data-stop-propagation>
            ${clipIsLarge(exName) ? guideHeroHtml(exName, { onclick: ROW_CLIP_JS }) : ''}
            <div class="te-row__steppers">
                ${stepper('Sets', 'sets', sets, 'inputmode="numeric" min="1" max="20"', 1)}
                ${stepper('Reps', 'reps', reps, 'inputmode="numeric" min="1" max="100"', 1)}
                ${stepper('Weight', 'weight', weight, 'inputmode="decimal" step="0.5" min="0"', weightStep)}
            </div>
            ${machineRow}
            <div class="te-row__notes-field">
                <textarea rows="1" placeholder="Notes (optional)"
                          data-action="updateExerciseField"
                          data-template-id="${escapeAttr(templateId)}"
                          data-index="${idx}" data-field="notes">${escapeHtml(notes)}</textarea>
            </div>
            <div class="te-row__last" data-detail="sets" ${lastAttrs}></div>
        </div>
    ` : '';

    const info = `
                <div class="te-row__info">
                    <div class="te-row__name">${escapeHtml(exName)}</div>
                    <div class="te-row__meta">${sets} set${Number(sets) === 1 ? '' : 's'} of ${escapeHtml(String(reps))}<span class="te-row__last" ${lastAttrs}>${weight ? `, ${escapeHtml(String(weight))} ${unitLabel(unit)}` : ''}</span></div>
                    ${altChip || rotatedChip ? `<div>${altChip || rotatedChip}</div>` : ''}
                </div>`;

    if (editorReordering) {
        const attrs = `data-template-id="${escapeAttr(templateId)}" data-index="${idx}"`;
        return `
        <div class="te-row">
            <div class="te-row__head te-row__head--static">
                <button type="button" class="btn-icon" ${idx === 0 ? 'disabled' : ''} data-action="moveExerciseUp" ${attrs} aria-label="${escapeAttr(`Move ${exName} up`)}">
                    <i class="fas fa-chevron-up" aria-hidden="true"></i>
                </button>
                <button type="button" class="btn-icon" ${idx === total - 1 ? 'disabled' : ''} data-action="moveExerciseDown" ${attrs} aria-label="${escapeAttr(`Move ${exName} down`)}">
                    <i class="fas fa-chevron-down" aria-hidden="true"></i>
                </button>
                ${info}
                <button type="button" class="btn-icon" data-action="removeTemplateExercise" ${attrs} aria-label="${escapeAttr(`Remove ${exName}`)}">
                    <i class="fas fa-times" aria-hidden="true"></i>
                </button>
            </div>
        </div>
    `;
    }

    return `
        <div class="te-row ${isExpanded ? 'te-row--expanded' : ''}"
             data-action="toggleExerciseExpand"
             data-template-id="${escapeAttr(templateId)}"
             data-index="${idx}"
             data-row-key="${rowKey}">
            <div class="te-row__head">
                <span class="te-row__pic" data-exercise="${escapeAttr(exName)}">${rowPictureHtml(exName, isExpanded)}</span>
                ${info}
                <i class="fas fa-chevron-down te-row__chev" aria-hidden="true"></i>
            </div>
            ${expandedBody}
        </div>
    `;
}

/**
 * Persist a single field change on a template exercise. `reRender` controls
 * whether we re-render the selector after save — for input-while-typing we
 * skip the re-render because it would steal focus, blow away the user's
 * cursor position, and feel awful. Blur/Enter still re-renders so any
 * derived UI (last-session hint, badges) stays in sync.
 */
async function updateExerciseField(templateId, index, field, value, reRender = true) {
    const template = loadedTemplates.find(t => t._id === templateId);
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
        const template = loadedTemplates.find(t => t._id === p.templateId);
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
    const template = loadedTemplates.find(t => t._id === templateId);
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
    const template = loadedTemplates.find(t => t._id === templateId);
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
    const template = loadedTemplates.find(t => t._id === templateId);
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
    const template = loadedTemplates.find(t => t._id === templateId);
    if (!template) return;

    const exercises = normalizeExercisesToArray(template.exercises);
    const targetIndex = direction === 'up' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= exercises.length) return;

    // Swap
    [exercises[index], exercises[targetIndex]] = [exercises[targetIndex], exercises[index]];
    template.exercises = exercises;

    await saveTemplateInline(template, exercises);
    refreshEditorOrList();
}

/**
 * Remove an exercise from a template (inline editor).
 */
export async function removeTemplateExerciseInline(templateId, index) {
    const template = loadedTemplates.find(t => t._id === templateId);
    if (!template) return;

    const exercises = normalizeExercisesToArray(template.exercises);
    const name = getExerciseName(exercises[index]);
    const ok = await confirmSheet({
        title: `Remove "${name}" from this workout?`,
        confirmLabel: 'Remove exercise',
        cancelLabel: 'Keep exercise',
        destructive: true,
    });
    if (!ok) return;

    exercises.splice(index, 1);
    template.exercises = exercises;

    await saveTemplateInline(template, exercises);
    refreshEditorOrList();
}

/** TP-8 — stop a slot alternating: the row stays, its alternates go. */
export async function removeTemplateAlternateInline(templateId, index) {
    const template = loadedTemplates.find(t => t._id === templateId);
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
}

/** The plan changed this exercise: offer the one it replaced, with why. */
export async function putBackExerciseInline(templateId, index) {
    const template = loadedTemplates.find(t => t._id === templateId);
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
        refreshEditorOrList();
    } catch (e) {
        console.error('❌ Put back failed:', e);
        showNotification("Couldn't put it back — try again", 'error');
    }
}

/** Swap the rows between editing and "Reorder or remove". Anything just typed is saved first: the redraw replaces its field. */
async function toggleReorder() {
    await flushPendingTemplateEdits();
    editorReordering = !editorReordering;
    expandedExerciseInTemplate = null;
    refreshEditorOrList();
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
    } else if (action === 'toggleReorder') {
        toggleReorder();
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
        const t = loadedTemplates.find(x => x._id === templateId);
        if (t) {
            t.category = cat;
            saveTemplateInline(t, normalizeExercisesToArray(t.exercises))
                .then(() => refreshEditorOrList());
        }
    } else if (action === 'toggleTemplateDay') {
        const day = actionEl.dataset.day;
        const t = loadedTemplates.find(x => x._id === templateId);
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
    } else if (action === 'toggleExerciseExpand') {
        // .te-row sits inside .template-editor's data-stop-propagation
        // zone, so this action lands here (not the unreachable check
        // below the if-block).
        const rowKey = actionEl.dataset.rowKey;
        expandedExerciseInTemplate = (expandedExerciseInTemplate === rowKey) ? null : rowKey;
        refreshEditorOrList();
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
            const template = loadedTemplates.find(t => t._id === templateId);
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

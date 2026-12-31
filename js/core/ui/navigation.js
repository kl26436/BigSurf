// Navigation Module - core/navigation.js
// Handles bottom nav navigation and view switching

import { resetPageLock } from './page-lock.js';
import { closeAllSheets, closeTopSheet, sheetDepth } from './sheet.js';
import { createBackGuard } from './back-guard.js';
import { toggleMoreMenu, closeMoreMenu } from './more-menu.js';
import { coachIsForMe } from '../data/agreements.js';
import { coachIsOpen, foldCoach, toggleCoach } from './coach-panel.js';

// UD-1 — the More menu is an openSheet (more-menu.js); re-exported here so
// main.js's window wiring and older imports keep working.
export { toggleMoreMenu, closeMoreMenu };

// ===================================================================
// NAVIGATION ROUTING
// ===================================================================

const SECTION_IDS = [
    'workout-selector',
    'workout-editor-section',
    'ready-workouts-section',
    'own-week-section',
    'hand-plan-section',
    'active-workout',
    'workout-history-section',
    'history-search-section',
    'workout-detail-section',
    'dashboard',
    'metric-detail-section',
    'muscle-group-detail-section',
    'exercise-detail-section',
    'progress-section',
    'block-section',
    'goals-section',               // TP-1
    'reportcard-section',          // TP-2
    'composition-detail-section',
    'exercise-manager-section',
    'edit-exercise-section',       // SH-6 — the exercise library's edit page
    'equipment-editor-section',    // SH-6 — its legacy equipment editor
    'location-management-section',
    'equipment-library-section',
    'gyms-section',
    'find-machine-section',
    'plate-calculator-section',
    'settings-section',
    'profile-section',
    'body-measurements-entry-section',
    'manual-workout-section',
    'dexa-upload-section',         // B19 — DEXA pages are pages: back stack + system back
    'dexa-history-section',
    'dexa-detail-section',
];

const FADE_DURATION = 150; // ms, matches CSS transition
let fadeTimeout = null;

// ===================================================================
// NAVIGATION BACK STACK
// ===================================================================

const navStack = [];
// SH-6 — 10 deep (dashboard → progress → muscle → exercise → equipment →
// … must survive), with top-dedupe in navigateTo.
const MAX_STACK_SIZE = 10;

/** The section a view name lands on — so 'history' and 'workout-history-section' compare equal. */
const VIEW_ALIASES = {
    history: 'workout-history-section', 'workout-history': 'workout-history-section',
    workout: 'workout-selector', 'start-workout': 'workout-selector', templates: 'workout-selector', 'workout-management': 'workout-selector',
    'workout-editor': 'workout-editor-section',
    equipment: 'equipment-library-section', location: 'gyms-section', 'gym-details': 'location-management-section',
    exercises: 'exercise-manager-section',
    plan: 'block-section', // TP-3 — the Plan page lives in the old Block section
};
function sectionOf(view) {
    if (!view) return null;
    if (VIEW_ALIASES[view]) return VIEW_ALIASES[view];
    if (SECTION_IDS.includes(view)) return view;
    return SECTION_IDS.includes(`${view}-section`) ? `${view}-section` : view;
}
let skipStackPush = false;
let goingBack = false;

// ===================================================================
// SCREEN STACK FEEL (Pocket Inventory Landing v2 §5)
// ===================================================================
// Pages are sections that stay in the DOM, so "the previous screen stays
// mounted" is mostly true already; what Back lost was WHERE you were. Each
// page's scroll is remembered when you leave it and put back when Back
// returns to it. Going forward into a page (not a tab root) slides it in.

const TAB_ROOTS = new Set(['dashboard', 'workout-history-section', 'workout-selector', 'active-workout']);
const scrollMemory = new Map(); // section id → scrollTop

const motionOK = () => typeof window !== 'undefined'
    && !!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches;

/** The element that scrolls a page: its body, the page itself, or the window. */
function scrollerOf(sectionId) {
    const section = sectionId && document.getElementById(sectionId);
    if (!section) return null;
    const candidates = [section.querySelector(':scope > .content-section-body, :scope > .full-page-body'), section];
    for (const el of candidates) {
        if (!el) continue;
        const oy = getComputedStyle(el).overflowY;
        if (oy === 'auto' || oy === 'scroll') return el;
    }
    return document.scrollingElement || document.documentElement;
}

function rememberScroll(sectionId) {
    const el = scrollerOf(sectionId);
    if (el) scrollMemory.set(sectionId, el.scrollTop);
}

/**
 * Put a page back where it was. Pages re-render on the way back (often
 * after a cached read), so keep re-applying for up to a second until the
 * content is tall enough — and stop the moment the user scrolls themselves.
 */
function restoreScroll(sectionId) {
    const target = scrollMemory.get(sectionId);
    scrollMemory.delete(sectionId);
    if (!target) return;
    let stopped = false;
    const stop = () => { stopped = true; };
    const opts = { passive: true, once: true };
    window.addEventListener('touchstart', stop, opts);
    window.addEventListener('wheel', stop, opts);
    const until = performance.now() + 1000;
    const step = () => {
        if (stopped) return;
        const el = scrollerOf(sectionId);
        if (el) {
            el.scrollTop = target;
            if (Math.abs(el.scrollTop - target) < 2) return;
        }
        if (performance.now() < until) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
}

/** Forward into a page: 280 ms slide + fade (Web Animations — no transform left behind). */
function playPush(sectionId) {
    const el = sectionId && document.getElementById(sectionId);
    if (!el || !motionOK() || typeof el.animate !== 'function') return;
    el.animate(
        [{ opacity: 0, transform: 'translateX(28px)' }, { opacity: 1, transform: 'none' }],
        { duration: 280, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
}

/** Push the page we're leaving (or pop, when `view` is the one below it). */
function recordNavigation(view, { replace = false, forward = false } = {}) {
    const current = getCurrentView();
    const top = navStack[navStack.length - 1];
    if (!current || sectionOf(current) === sectionOf(view)) return;
    if (!forward && top && sectionOf(top) === sectionOf(view)) {
        navStack.pop();
    } else if (!replace && (!top || sectionOf(top) !== sectionOf(current))) {
        navStack.push(current);
        if (navStack.length > MAX_STACK_SIZE) navStack.shift();
    }
}

/**
 * Which views the logo bar (#main-header) belongs to. Every other view
 * renders its own .page-header, which carries the status-bar inset — if the
 * logo bar stayed up too, the inset was paid twice (10/26 bug-log: ~60px of
 * dead space above the Plan page and every drill-down). One rule, applied on
 * every route change; nothing else decides header visibility.
 */
const LOGO_VIEWS = new Set(['dashboard', 'history', 'workout-history']);

function applyHeaderMode(view) {
    const normalized = String(view).replace(/-section$/, '');
    if (window.setHeaderMode) window.setHeaderMode(LOGO_VIEWS.has(normalized));
    // HOME.md — on Home the logo bar is the page's header: logo left, the
    // settings avatar right, pinned, with a hairline once the page scrolls.
    document.getElementById('main-header')?.classList.toggle('header--home', normalized === 'dashboard');
}

/**
 * SH-6 — for flows that paint a page themselves (workout start, the exercise
 * library's edit page and equipment hand-offs): record it in the back stack
 * and the back guard exactly as navigateTo would, without re-running the
 * route, fading, or closing sheets the flow may still have open.
 * `replace: true` swaps the current page instead of stacking on it (the
 * live workout's "edit exercise" passes through the library without
 * leaving it in the back path).
 */
export function enterSection(view, { replace = false } = {}) {
    const target = sectionOf(view);
    foldCoach();
    recordNavigation(view, { replace });
    applyHeaderMode(view);
    SECTION_IDS.forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('hidden', id !== target);
    });
    backGuard.sync();
}

/** Take a page off the top of the back stack: what it showed is gone. */
export function forgetPage(view) {
    const top = navStack[navStack.length - 1];
    if (top && sectionOf(top) === sectionOf(view)) navStack.pop();
}

/** The back stack, oldest first (tests / ?debug). */
export function navStackSnapshot() {
    return [...navStack];
}

export function navigateBack() {
    if (exerciseTrail.length && onExercisePage() && window.AppState) {
        [window.AppState.activeExercise, window.AppState.activeExerciseTab] = exerciseTrail.pop();
        window.scrollTo(0, 0);
        navigateTo('exercise-detail');
        return;
    }
    const previous = navStack.pop();
    if (previous) {
        skipStackPush = true;
        navigateTo(previous);
        skipStackPush = false;
    } else {
        skipStackPush = true;
        navigateTo('dashboard');
        skipStackPush = false;
    }
}

/** True while a Back is opening its page: the page keeps the search and filters it had. */
export const isGoingBack = () => goingBack;

function getCurrentView() {
    return SECTION_IDS
        .map(id => {
            const el = document.getElementById(id);
            return el && !el.classList.contains('hidden') ? id : null;
        })
        .find(Boolean) || null;
}

/**
 * @param {string} view
 * @param {{replace?: boolean}} [opts] - replace: swap the current page instead
 *   of stacking on it (the library switcher: Equipment ⇄ Exercises is one
 *   place, so Back from either leaves both).
 * @param {boolean} [opts.forward] - it opens something else on the page they came
 *   from (a machine, from a gym's details), so Back still goes to this one.
 */
export function navigateTo(view, { replace = false, forward = false } = {}) {
    // The coach isn't a page: it opens over the one they're on.
    if (view === 'ai-coach') { toggleCoach(); return; }
    foldCoach();

    // The old Gyms page: the Gyms tab is the one list now.
    if (view === 'location' || view === 'location-management') view = 'gyms';

    // Flush any pending inline template edit BEFORE we tear down or hide the
    // current view. Without this, a user who typed a new sets/reps/weight on
    // the workout-selector and tapped a nav button without blurring first
    // would lose the change — the debounce timer wouldn't get a chance to
    // fire. Fire-and-forget; the save is local-first via AppState.
    import('./template-selection.js')
        .then(m => m.flushPendingTemplateEdits?.())
        .catch(() => { /* template-selection not loaded yet — no edits to flush */ });

    // The form-video overlay is appended to <body> and, being position:fixed,
    // would linger on top of the next screen until dismissed by its own close.
    document.getElementById('aw-form-video-overlay')?.remove();
    // SH-2b sheets close with the page they belong to. SH-2a — the lock is
    // derived from what's open, so removing the sheets above releases it;
    // this also drops any explicit lockPage() hold.
    closeAllSheets();
    window.closeLibrarySwitcher?.();
    resetPageLock();

    // Push current view onto stack for back navigation. SH-6 — going
    // "forward" to the view that's on top of the stack IS going back (a
    // fixed "back to dashboard" link must not leave a dashboard ↔ detail
    // loop behind it), and the same view is never pushed twice in a row.
    if (!skipStackPush) recordNavigation(view, { replace, forward });
    // Find the currently visible section
    const visibleSection = SECTION_IDS
        .map((id) => document.getElementById(id))
        .find((el) => el && !el.classList.contains('hidden'));
    const isBack = skipStackPush;
    if (visibleSection && sectionOf(visibleSection.id) !== sectionOf(view)) rememberScroll(visibleSection.id);

    function showTarget() {
        // Hide all sections immediately
        SECTION_IDS.forEach((sectionId) => {
            const section = document.getElementById(sectionId);
            if (section) {
                section.classList.add('hidden');
                section.classList.remove('section-fade-out');
            }
        });

        // Route to appropriate view
        goingBack = isBack;
        routeToView(view);
        goingBack = false;
        backGuard.sync();

        const shown = getCurrentView() || sectionOf(view);
        if (isBack) restoreScroll(shown);
        else if (!TAB_ROOTS.has(shown)) playPush(shown);
    }

    // Cancel any in-progress fade from a previous navigateTo call
    if (fadeTimeout) {
        clearTimeout(fadeTimeout);
        fadeTimeout = null;
    }

    if (visibleSection) {
        // Fade out the visible section, then switch
        visibleSection.classList.add('section-fade-out');
        fadeTimeout = setTimeout(showTarget, FADE_DURATION);
    } else {
        // Nothing visible — just show immediately
        showTarget();
    }
}

function routeToView(view) {
    // Normalize: getCurrentView() returns section IDs like 'muscle-group-detail-section'
    // but callers may pass view names like 'muscle-group-detail'. Handle both.
    const normalized = view.replace(/-section$/, '');
    applyHeaderMode(normalized);

    switch (normalized) {
        case 'dashboard':
            showDashboard();
            break;

        case 'active-workout':
            showActiveWorkout();
            break;

        case 'workout':
        case 'start-workout':
        case 'workout-selector':
            showWorkoutSelector();
            break;

        case 'workout-editor':
            showWorkoutEditorView();
            break;

        case 'ready-workouts':
            showReadyWorkoutsView();
            break;

        case 'own-week':
            showOwnWeekView();
            break;

        case 'hand-plan':
            showHandPlanView();
            break;

        case 'metric-detail':
            showMetricDetail();
            break;

        case 'muscle-group-detail':
            showMuscleGroupDetailView();
            break;

        case 'exercise-detail':
            showExerciseDetailView();
            break;

        case 'progress':
            showProgressView();
            break;

        case 'plan':   // TP-3 — the Plan page ('block' stays an alias for old links)
        case 'block':
            showBlockView();
            break;

        case 'goals':
            showGoalsView();
            break;

        case 'reportcard':
            showReportCardView();
            break;

        case 'composition-detail':
            showCompositionDetailView();
            break;

        case 'history':
        case 'workout-history':
            showHistory();
            break;

        // Coming back to it keeps the search; opening it (openHistorySearch) starts over.
        case 'history-search':
            document.getElementById('history-search-section')?.classList.remove('hidden');
            setBottomNavVisible(true);
            updateBottomNavActive('history');
            break;

        // B19 — the DEXA pages are painted by dexa-scan-ui.js (enterSection);
        // a back onto one re-shows what's painted, else Body & scans.
        case 'dexa-upload':
        case 'dexa-history':
        case 'dexa-detail': {
            const section = document.getElementById(`${normalized}-section`);
            if (section && document.getElementById(`${normalized}-content`)?.children.length) {
                section.classList.remove('hidden');
                setBottomNavVisible(true);
            } else {
                showCompositionDetail();
            }
            break;
        }

        // UD-4 — a past workout's page. It's painted by
        // workout-history.js#showFixedWorkoutModal (enterSection); coming
        // back to it (navigateBack from a lift opened from it) re-shows what's
        // painted, and a cold route with nothing painted goes to History.
        case 'workout-detail': {
            const section = document.getElementById('workout-detail-section');
            if (section && document.getElementById('workout-detail-content')?.children.length) {
                section.classList.remove('hidden');
                setBottomNavVisible(true);
                updateBottomNavActive('history');
            } else {
                showHistory();
            }
            break;
        }

        case 'gym-details':
        case 'location-management': // by its section's id: Back to it
            window.showGymDetails?.();
            break;

        case 'exercises':
        case 'exercise-manager':
            openExerciseManager();
            break;

        // SH-6 — reached only by going BACK to them (forward entry is
        // enterSection from exercise-manager-ui); their state is still in place.
        case 'edit-exercise':
            document.getElementById('edit-exercise-section')?.classList.remove('hidden');
            import('./exercise-manager-ui.js')
                .then(m => m.resumeEditExerciseSection?.())
                .catch(() => {});
            break;

        case 'equipment-editor':
            document.getElementById('equipment-editor-section')?.classList.remove('hidden');
            break;

        case 'templates':
        case 'workout-management':
            // Legacy route names — the workout-management section was removed
            // in Phase 9; both route to the unified workout-selector.
            showWorkoutSelector();
            break;

        case 'equipment':
        case 'equipment-library':
            showEquipmentLibrary();
            break;

        case 'gyms':
            document.getElementById('gyms-section')?.classList.remove('hidden');
            setBottomNavVisible(true);
            updateBottomNavActive('more');
            import('./gyms-page-ui.js').then((m) => m.showGymsPage());
            break;

        case 'find-machine':
            setBottomNavVisible(true);
            updateBottomNavActive('more');
            window.showFindMachine?.({ back: goingBack });
            break;

        case 'plate-calculator':
            showPlateCalculator();
            break;

        case 'settings':
            showSettings();
            break;

        case 'profile': {
            // navigateTo() hides all sections — we need to un-hide the target.
            // openProfile() handles rendering the content before navigateTo runs.
            const profileSection = document.getElementById('profile-section');
            if (profileSection) profileSection.classList.remove('hidden');
            setBottomNavVisible(true);
            break;
        }

        case 'body-measurements-entry': {
            const bmSection = document.getElementById('body-measurements-entry-section');
            if (bmSection) bmSection.classList.remove('hidden');
            setBottomNavVisible(true);
            break;
        }

        case 'manual-workout': {
            // showAddManualWorkoutModal renders content before calling navigateTo.
            const mwSection = document.getElementById('manual-workout-section');
            if (mwSection) mwSection.classList.remove('hidden');
            setBottomNavVisible(true);
            break;
        }

        default:
            console.warn(`Unknown view: ${view}`);
            showDashboard();
    }
}

// ===================================================================
// VIEW FUNCTIONS
// ===================================================================

async function showDashboard() {
    const { showDashboard: showDash } = await import('./dashboard-ui.js');
    if (showDash) {
        showDash();
    }
}

function showMetricDetail() {
    const section = document.getElementById('metric-detail-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('dashboard');
}

function showActiveWorkout() {
    const activeWorkout = document.getElementById('active-workout');
    if (activeWorkout) {
        activeWorkout.classList.remove('hidden');
    }
    // Re-entry can happen without a re-render — this route only un-hides the
    // section — so the resume hook inside renderActiveWorkout is not
    // guaranteed to run. Ask for it directly: it no-ops when the interval is
    // already ticking, and revives a countdown whose interval was cleared
    // while the user was off on another tab (7/22 "froze at 1:28").
    import('../workout/active-workout-ui.js')
        .then(m => {
            m.resumeRestTimerIfActive?.();
            // Same story for the elapsed clock: cleanup() on the way out
            // clears its interval and only a full re-render restarted it
            // (9/29 "timer stopped when I left the active workout").
            m.startDurationTimer?.();
        })
        .catch(() => {});
    // Hide BOTH the main header (no logo during workouts) AND the bottom nav.
    // The active workout has its own footer (All / Next exercise / Finish)
    // so a second bar underneath is redundant. The 7/8 "nav bar came back
    // after leaving off exercise and reopening" report — workout start
    // hides the nav, but any route round-trip flipped it back on because
    // this function called setBottomNavVisible(true).
    setBottomNavVisible(false);

    // Re-render the wizard so any mutations made elsewhere (equipment library
    // edits, exercise renames, body-weight toggle on a machine, etc.) are
    // reflected. Without this, isBodyweightExercise() and friends still see
    // the cached pre-edit equipment state.
    if (typeof window.renderAll === 'function' && window.AppState?.currentWorkout) {
        window.renderAll();
    }
}

function showWorkoutSelector() {
    const { showWorkoutSelector: showSelector } = window;
    if (showSelector) {
        showSelector();
    } else {
        const section = document.getElementById('workout-selector');
        if (section) section.classList.remove('hidden');
    }
}

// Phase 3b — the workout editor lives on its own page. The target template is
// held in template-selection's module state (set by showWorkoutEditor before
// navigating), so this just un-hides the section and re-renders it.
async function showWorkoutEditorView() {
    const section = document.getElementById('workout-editor-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('workout');
    try {
        const { renderActiveWorkoutEditor } = await import('./template-selection.js');
        renderActiveWorkoutEditor();
    } catch (err) {
        console.error('Error rendering workout editor:', err);
    }
}

async function showReadyWorkoutsView() {
    document.getElementById('ready-workouts-section')?.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('workout');
    // Read now: by the time the module has loaded, "going back" is over.
    const back = goingBack;
    const { renderReadyWorkouts } = await import('./ready-workouts-ui.js');
    await renderReadyWorkouts({ keep: back });
}

async function showOwnWeekView() {
    document.getElementById('own-week-section')?.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('dashboard');
    await (await import('./own-week-ui.js')).renderOwnWeek();
}

async function showHandPlanView() {
    document.getElementById('hand-plan-section')?.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('dashboard');
    await (await import('./hand-plan-ui.js')).renderHandPlan();
}

async function showMuscleGroupDetailView() {
    const section = document.getElementById('muscle-group-detail-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('more');
    const { renderMusclePage } = await import('./progress-ui.js');
    const { AppState } = await import('../utils/app-state.js');
    await renderMusclePage(AppState.activeMuscleGroup);
}

async function showProgressView() {
    const section = document.getElementById('progress-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive(coachIsForMe() ? 'more' : 'progress');
    const { renderProgressPage } = await import('./progress-ui.js');
    await renderProgressPage();
}

// AP-24 — the program by week and day.
async function showBlockView() {
    const section = document.getElementById('block-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('dashboard');
    const { renderBlockPage, backToThisWeek } = await import('./block-ui.js');
    backToThisWeek();
    await renderBlockPage();
}

// TP-1 — goals, their status, the dates the plan aims at.
async function showGoalsView() {
    const section = document.getElementById('goals-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('dashboard');
    const { renderGoalsPage } = await import('./goals-ui.js');
    await renderGoalsPage();
}

// TP-2 — the Sunday report card.
async function showReportCardView() {
    const section = document.getElementById('reportcard-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('dashboard');
    const { renderReportCardPage } = await import('./report-card-ui.js');
    await renderReportCardPage();
}

// Entry point for onclick handlers (window-bound in main.js).
export function showProgressPage() {
    navigateTo('progress');
}

async function showExerciseDetailView() {
    const section = document.getElementById('exercise-detail-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('dashboard');
    const { renderExerciseDetail } = await import('./exercise-detail-ui.js');
    const { AppState } = await import('../utils/app-state.js');
    renderExerciseDetail(AppState.activeExercise);
}

async function showCompositionDetailView() {
    const section = document.getElementById('composition-detail-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('dashboard');
    const { renderCompositionDetail } = await import('./composition-detail-ui.js');
    renderCompositionDetail();
}

function showHistory() {
    const { showWorkoutHistory } = window;
    if (showWorkoutHistory) {
        showWorkoutHistory();
    }
}

async function showEquipmentLibrary() {
    const section = document.getElementById('equipment-library-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('more');
    const { openEquipmentLibrary } = await import('./equipment-library-ui.js');
    openEquipmentLibrary();
}

async function showPlateCalculator() {
    const section = document.getElementById('plate-calculator-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('more');
    const { initPlateCalculatorPage } = await import('../features/plate-calculator.js');
    initPlateCalculatorPage();
}

async function showSettings() {
    const section = document.getElementById('settings-section');
    if (section) section.classList.remove('hidden');
    setBottomNavVisible(true);
    updateBottomNavActive('more');
    const { renderSettings } = await import('./settings-ui.js');
    renderSettings();
}

function openExerciseManager() {
    const { openExerciseManager: openManager } = window;
    if (openManager) {
        openManager();
    }
}

// ===================================================================
// BOTTOM NAVIGATION
// ===================================================================

// Navigate via bottom nav with tab state management
export function bottomNavTo(tab) {
    // Another tab while More is up: navigateTo closes it (it's a sheet).
    if (tab !== 'more') closeMoreMenu();
    if (tab === 'ai-coach') { toggleCoach(); return; }
    foldCoach();

    // Update active tab
    updateBottomNavActive(tab);

    // Navigate to appropriate view
    switch (tab) {
        case 'dashboard':
            navigateTo('dashboard');
            break;
        case 'history':
            navigateTo('history');
            break;
        case 'progress':
            navigateTo('progress');
            break;
        case 'workout': {
            // Check if there's an active workout (live session or detected on load)
            const { AppState } = window;
            if (AppState && AppState.currentWorkout) {
                navigateTo('active-workout');
            } else if (window.inProgressWorkout) {
                // Resume in-progress workout detected on app load
                if (window.continueInProgressWorkout) {
                    window.continueInProgressWorkout();
                } else {
                    navigateTo('start-workout');
                }
            } else {
                navigateTo('start-workout');
            }
            break;
        }
        case 'more':
            toggleMoreMenu();
            break;
    }
}

/** Under 18 there's no coach: Progress has its place in the bar. */
export function drawCoachTab() {
    const mine = coachIsForMe();
    const button = document.querySelector(`.bottom-nav__btn[data-tab="${mine ? 'progress' : 'ai-coach'}"]`);
    if (!button) return;
    const tab = mine ? 'ai-coach' : 'progress';
    button.dataset.tab = tab;
    button.setAttribute('onclick', `bottomNavTo('${tab}')`);
    button.innerHTML = mine ? '<i class="fas fa-comment-dots" aria-hidden="true"></i><span>Coach</span>'
        : '<i class="fas fa-chart-line" aria-hidden="true"></i><span>Progress</span>';
    if (mine) { button.setAttribute('aria-expanded', 'false'); button.setAttribute('aria-controls', 'coach-panel'); }
    else { button.removeAttribute('aria-expanded'); button.removeAttribute('aria-controls'); }
}
if (typeof document !== 'undefined') document.addEventListener('bigsurf:coach-answer', drawCoachTab);

// Update bottom nav active state with ARIA
export function updateBottomNavActive(tab) {
    const bottomNav = document.getElementById('bottom-nav');
    if (!bottomNav) return;
    drawCoachTab();

    bottomNav.querySelectorAll('.bottom-nav__btn, .bottom-nav__fab').forEach((item) => {
        if (item.dataset.tab === tab) {
            item.classList.add('active');
            item.setAttribute('aria-current', 'page');
        } else {
            item.classList.remove('active');
            item.removeAttribute('aria-current');
        }
    });
}

/**
 * Show/hide the bottom navigation bar.
 * Used when entering/leaving full-screen views (active workout, exercise library, etc.)
 */
export function setBottomNavVisible(visible) {
    const nav = document.getElementById('bottom-nav');
    if (!nav) return;
    nav.classList.toggle('hidden', !visible);
}

/**
 * Toggle the body.workout-active class so the dumbbell FAB animates
 * (and any other "workout in progress" affordances activate).
 */
export function setWorkoutActiveState(active) {
    document.body.classList.toggle('workout-active', !!active);
}

// ===================================================================
// DASHBOARD DRILL-DOWN NAVIGATION
// ===================================================================

/** @param {string} muscle - a key from muscle-map.js, e.g. 'lats' */
export function showMuscleGroupDetail(muscle) {
    const { AppState } = window;
    if (AppState) AppState.activeMuscleGroup = muscle;
    navigateTo('muscle-group-detail');
}

export function showCompositionDetail() {
    navigateTo('composition-detail');
}

// One exercise opened from another's page: Back returns to that one first.
let exerciseTrail = [];
const onExercisePage = () => getCurrentView() === 'exercise-detail-section';

/**
 * An exercise's own page.
 * @param {'how'|'progress'|'gear'} [tab] - numbers link here from everywhere, so Progress unless told otherwise
 */
export function showExerciseDetail(exerciseName, tab = 'progress') {
    const { AppState } = window;
    if (AppState) {
        if (!onExercisePage()) exerciseTrail = [];
        else if (AppState.activeExercise !== exerciseName) exerciseTrail.push([AppState.activeExercise, AppState.activeExerciseTab]);
        AppState.activeExercise = exerciseName;
        AppState.activeExerciseTab = tab;
        if (onExercisePage()) window.scrollTo(0, 0);
    }
    navigateTo('exercise-detail');
}

// ===================================================================
// BACK GESTURE (SH-6) — system back (Android, iOS edge swipe) does an
// in-app back instead of leaving the app. See back-guard.js.
// ===================================================================

function topDialog() {
    const open = [...document.querySelectorAll('dialog[open]')];
    return open[open.length - 1] || null;
}

function canGoBackInApp() {
    if (typeof document === 'undefined') return false;
    if (topDialog() || sheetDepth() > 0 || coachIsOpen()) return true;
    const current = getCurrentView();
    return navStack.length > 0 || (!!current && current !== 'dashboard');
}

/** One back step, innermost layer first. */
function goBackInApp() {
    const dlg = topDialog();
    if (dlg) {
        // confirmSheet/promptSheet resolve on 'cancel'; openModal dialogs close.
        const ev = new Event('cancel', { cancelable: true });
        dlg.dispatchEvent(ev);
        if (!ev.defaultPrevented && dlg.open) {
            if (typeof window.closeModal === 'function') window.closeModal(dlg);
            else dlg.close();
        }
        return;
    }
    // A non-dismissible sheet (BW prompt, a save in flight) only closes from its own buttons.
    if (sheetDepth() > 0) { closeTopSheet({ dismissOnly: true }); return; }
    if (coachIsOpen()) { foldCoach(); return; }
    // Leaving the live workout goes through its own confirm, like its ← button.
    if (getCurrentView() === 'active-workout' && typeof window.awConfirmExit === 'function') {
        window.awConfirmExit();
        return;
    }
    navigateBack();
}

const backGuard = createBackGuard({
    history: typeof window !== 'undefined' ? window.history : { pushState() {}, back() {} },
    canGoBack: canGoBackInApp,
    goBack: goBackInApp,
});

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('popstate', () => backGuard.onPopState());
    // Sheets and dialogs announce open/close so the guard follows them.
    document.addEventListener('bigsurf:layer', () => backGuard.sync());
}

/** The page on screen, by section id (a problem report says where it was sent from). */
export { getCurrentView };

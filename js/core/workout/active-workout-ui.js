// Active Workout V2 — Wizard-style one-exercise-at-a-time UI
// Main controller: header, pills, hero, equipment, last session, set rows, footer

import { coachIsForMe } from '../data/agreements.js';
import { phoneApp } from '../utils/phone-app.js';
import { AppState } from '../utils/app-state.js';
import { escapeHtml, escapeAttr, showNotification, convertWeight, unitLabel, formatSet, escapeJsArg } from '../ui/ui-helpers.js';
import { formatRelative } from '../utils/date-helpers.js';
import { getExerciseName, exerciseNameMatches } from '../utils/workout-helpers.js';
import { BODY_PARTS, canonicalBodyPart, findInLibrary, isLessCommon, nameMatches, namesDone, usualExercises } from '../features/exercise-taxonomy.js';
import { isAppleMobile, isInstalled, offerHomeScreen } from '../ui/home-screen.js';
import { isPlainAnswer, sameName } from '../features/short-names.js';
import { planDone, findExtras, extrasKey, extraDose, extraRow } from './something-extra.js';
import { Config, debugLog } from '../utils/config.js';
import { debouncedSaveWorkoutData, saveWaitingWorkout, saveWorkoutData, getLastSessionDefaults, loadAllWorkouts } from '../data/data-manager.js';
import { buildExerciseSessions, computeOverloadNudge, progressionTarget, sameMachine, weightIncrement, deloadNudgeText } from '../features/progression.js';
import { intentFor } from '../features/session-intent.js';
import { selectRotation } from '../features/exercise-rotation.js';
import { getNextInGroup, isLastInGroupRound, groupExercises, ungroupExercise } from '../features/superset-manager.js';
import { haptic } from '../utils/haptics.js';
import { navigateTo } from '../ui/navigation.js';
import { heartHtml } from './health-link.js';
import { ensureFreshBodyWeight } from '../features/bodyweight-prompt.js';
import { scheduleRestNotification, cancelRestNotification, isFCMAvailable } from '../utils/push-notification-manager.js';
import { videoPlayerHtml } from './form-video.js';
import { confirmSheet } from '../ui/confirm-sheet.js';
import { clipIsLarge, guideHeroHtml, guideSmallHtml, guideThumbHtml, keepClips, muscleLabel, resumeClips, setClipLarge, showExerciseGuide } from '../ui/exercise-guide-ui.js';
import { suggestNext } from '../features/next-exercise.js';
import { drawMuscleStrip, pickMuscle, pickPart } from '../ui/muscle-pictures.js';
import { workoutTypePicHtml } from '../ui/workout-type-picture.js';
import { muscleKey, muscleNameMatches } from '../features/muscle-map.js';
import { exerciseGridHtml, exerciseLine, exercisePicHtml, exerciseTileHtml, holdHintHtml } from '../ui/exercise-grid.js';
import { loggedExercises } from '../features/used-exercises.js';
import { guideFor, guideNameMatches, loadGuideIndex, prepareGuides } from '../features/exercise-guides.js';
import { openSheet as openSheetPrimitive, closeSheet } from '../ui/sheet.js';
import { once } from '../ui/busy.js';
import { EQUIPMENT_CATALOG } from '../data/equipment-catalog.js';
import { augmentStaticCatalog } from '../data/equipment-catalog-helpers.js';
import { ownedEquipmentKeys, searchCatalogMachines, matchesAllTokens, matchesWithTypos } from '../data/catalog-search.js';
import {
    fillDownFrom, loggedTotal, mergeSeededSets, reindexAfterInsert, isBlankSet, isTouchedSet, historyFromSameMachine, seedSetsFromLastSession, seedSetsFromTemplate,
    plateRelativeDisplay, reindexAfterDelete, rpePromptSetIndex, plateRelativeNudge, weekDeltaAfterSetTap, setCountLabel,
} from './set-seeding.js';
import { isBuiltInWeight } from '../data/builtin-weights.js';
import { planInlineEquipment, suggestedBaseWeight } from '../data/equipment-create.js';
import { shareAdded } from '../data/shared-gyms-data.js';
import { hasQuestion } from '../features/find-machine.js';
import { listMatches } from '../features/machine-finds.js';
import { openAddMachine } from '../ui/add-machine-ui.js';
import { loggedMachine, machineOf, setRowEquipment, surfacedMachineProblem } from '../data/equipment-row.js';
import { isBarbell, setsForBar, withBar } from '../features/barbell.js';
import { setWithBase } from '../data/starting-weight.js';
import { barText, currentBar, openBarSheet } from './bar-sheet.js';
import { composeEquipmentName } from '../utils/equipment-name.js';
import { suggestMachinesForExercise } from '../features/exercise-machine-matcher.js';
import { getEquipmentAtLocation, getExercisesAtLocation } from '../features/equipment-planner.js';
import { programHeartbeat } from '../features/program-session.js';
import { deriveProgramWeek } from '../features/week-targets.js';
import { weekKindLabel } from '../features/plain-language.js';
import { footerMode, matchesFocus, isFocus } from '../features/add-as-you-go.js';
import { loadPainNotes, painNotesNow, toAskAbout } from '../features/pain-notes.js';
import { nameInPlan } from '../features/session-swap.js';
import { machineLineState, machinePrompt, freeWeightOf, machineTypeLabel, needsNoMachine } from '../features/machine-display.js';
import { freestyleFocusOf } from '../features/freestyle-memory.js';
import { setProblem } from '../features/equipment-fit.js';
import { askSameExercise } from '../ui/same-exercise-ui.js';
import { exerciseFor, exercisesOn, isSimilar } from '../features/machine-switch.js';
import { switchNoteHTML } from './switch-note.js';
import { sessionsOn } from '../features/log-check.js';
import { settingsIn, stackIn, startAt, startWeightIn, withSettings } from '../features/note-hints.js';
import { PINNED, fullStackLine, fullStackTarget, pinPlate, stackOf, stepOnStack, withPinned } from '../features/stack-max.js';
import { askRightMachine, isMachine, machineQuestion, weightAskHTML } from './right-machine-ui.js';

// ===================================================================
// STATE
// ===================================================================

let currentExerciseIdx = 0;
let exerciseMenuOpen = false;
let workoutMenuOpen = false;
let durationInterval = null;

// Rest timer state. restTimerEndsAt is the authoritative target timestamp —
// display is always recomputed from it, so a stale setInterval after iOS
// backgrounding can't drift. restTimerRemaining mirrors the computed value
// for the view helpers that still read it.
let restTimerInterval = null;
let restTimerRemaining = 0;
let restTimerDuration = 0;
let restTimerEndsAt = 0;
let restTimerActive = false;
// After the countdown hits zero the banner stays in a "Ready" state instead of
// vanishing — from across the rack the old 600ms flash-then-hide was easy to
// miss. It clears when the next set is logged (startRestTimer) or dismissed.
let restTimerDone = false;
// Auto-start off: a ticked set offers the rest with a Start button instead.
let restTimerOffered = false;
let restOfferSeconds = 0;

// When the app comes back from the lock screen / another app, setInterval
// will resume but the next tick may not fire for up to a second. Force an
// immediate recompute of both timers so the display snaps to real elapsed
// time instead of waiting.
if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
            // Locked with a number still in the box: it counts as entered.
            const box = document.activeElement;
            if (box?.matches?.('#active-workout input, #active-workout textarea')) box.dispatchEvent(new Event('change', { bubbles: true }));
            // Numbers changed during the rest: the lock screen shows the new ones.
            if (restTimerActive && restTimerEndsAt > Date.now()) showRestCard();
            return;
        }

        // Workout duration (aw-title)
        if (durationInterval && AppState.workoutStartTime) {
            const elapsed = Math.floor((Date.now() - AppState.workoutStartTime.getTime()) / 1000);
            const elapsedEl = document.querySelector('.aw-title__elapsed');
            if (elapsedEl) elapsedEl.textContent = formatElapsed(elapsed);
        }

        // Rest timer. +30s or Skip on the lock screen first, or a moved rest would end here.
        takeRestChange().then(() => {
            if (!restTimerActive || restTimerEndsAt <= 0) return;
            restTimerRemaining = Math.max(0, Math.ceil((restTimerEndsAt - Date.now()) / 1000));
            updateRestTimerDisplay();
            if (restTimerRemaining <= 0) onRestTimerComplete();
        });
    });

    // Outside-click closes the workout / exercise overflow menus. The menus
    // are rendered inline in the active-workout DOM and have no inherent
    // dismiss behavior — without this listener, only tapping the toggle
    // button or a menu item closes them, which doesn't match the user's
    // expectation that tapping "off" the menu should dismiss it.
    //
    // Capture phase, so the tap is caught before it reaches what's under the
    // menu: tapping over "Next exercise" to close ⋮ used to close it AND move
    // on (Dec 2026). A tap on the lift screen outside the menu only closes it.
    // Not a full-screen layer: the shell audit's overlay-root budget is full.
    // A tap anywhere else (a sheet opened from the menu) still goes through.
    const menuTapAway = (e) => {
        if (!exerciseMenuOpen && !workoutMenuOpen) return 'none';
        const t = e.target;
        // Click came from inside the menu OR the toggle button — let the
        // existing click handlers do their thing.
        if (t.closest?.('.aw-ex-menu, .aw-workout-menu, .aw-menu, .aw-exercise-menu-toggle, [onclick*="awToggleExerciseMenu"], [onclick*="awToggleWorkoutMenu"]')) {
            return 'none';
        }
        return t.closest?.('#active-workout') ? 'swallow' : 'close';
    };
    // Stops a tap on a weight box from focusing it (and opening the keyboard).
    document.addEventListener('pointerdown', (e) => {
        if (menuTapAway(e) === 'swallow') e.preventDefault();
    }, true);
    document.addEventListener('click', (e) => {
        const what = menuTapAway(e);
        if (what === 'none') return;
        if (what === 'swallow') { e.preventDefault(); e.stopPropagation(); }
        exerciseMenuOpen = false;
        workoutMenuOpen = false;
        // Re-render so the menu DOM disappears.
        if (typeof renderAll === 'function') renderAll();
    }, true);
}

// ===================================================================
// PUBLIC API — called from window
// ===================================================================

/**
 * Initialize and render the v2 active workout UI.
 * Called from startWorkout() after AppState is set up.
 */
export function renderActiveWorkout() {
    const container = document.getElementById('active-workout');
    if (!container || !AppState.currentWorkout) return;

    // Open where the user was, not on exercise 1 — this runs on every return
    // from Home / the Workouts tab, after a coach change or a machine edit,
    // and on resume after a reload (11/08 report). Editing a past workout
    // starts at the top.
    setExerciseIdx(window.editingHistoricalWorkout ? 0
        : resumeExerciseIdx(AppState.savedData, AppState.currentWorkout.exercises));
    exerciseMenuOpen = false;
    workoutMenuOpen = false;

    // Start duration timer
    startDurationTimer();

    // 7/10 fix: if the user briefly went back to dashboard mid-rest, cleanup()
    // cleared the setInterval but left the timer STATE (restTimerActive +
    // restTimerEndsAt) intact — so on re-entry the banner rendered a stuck
    // stale value with nothing to tick it. restTimerEndsAt is the authoritative
    // timestamp; resume by recomputing from it, or trip the "done" state if
    // it already elapsed while we were away.
    resumeRestTimerIfActive();

    // Render full UI
    renderAll();
}

/**
 * Re-render the full wizard UI (called after state changes).
 */
export function renderAll() {
    const container = document.getElementById('active-workout');
    if (!container || !AppState.currentWorkout) return;

    const exercises = AppState.currentWorkout.exercises || [];
    const exerciseCount = exercises.length;
    // Freestyle / just-emptied workout: show a first-exercise prompt instead of
    // a blank screen. The add-exercise sheet is usually already open on top.
    if (exerciseCount === 0) {
        container.innerHTML = `
            ${renderWorkoutHeader()}
            ${renderGymAskBar()}
            <div class="aw-empty">
                <div class="aw-empty__icon"><i class="fas fa-dumbbell"></i></div>
                <div class="aw-empty__title">${pickTitle()}</div>
                <div class="aw-empty__sub">Pick one, do your sets, then pick the next when you get to it.</div>
                <button class="aw-empty__add" onclick="awAddExercise()"><i class="fas fa-plus"></i> Pick an exercise</button>
            </div>
        `;
        return;
    }

    // Clamp index
    if (currentExerciseIdx >= exerciseCount) currentExerciseIdx = exerciseCount - 1;
    if (currentExerciseIdx < 0) currentExerciseIdx = 0;

    const exercise = exercises[currentExerciseIdx];
    const savedEx = AppState.savedData?.exercises?.[`exercise_${currentExerciseIdx}`] || {};
    const groupId = savedEx.group || exercise.group || null;

    // Check if in superset mode
    const inSuperset = !!groupId;
    const pairedExercises = [];
    if (inSuperset) {
        exercises.forEach((ex, i) => {
            const sEx = AppState.savedData?.exercises?.[`exercise_${i}`] || {};
            if ((sEx.group || ex.group) === groupId) {
                pairedExercises.push({ ex, idx: i, saved: sEx });
            }
        });
    }

    // If current exercise is bodyweight and we haven't resolved BW yet, trigger prompt
    if (isBodyweightExercise(exercise) && AppState.currentSessionBodyWeightLbs == null) {
        // Fire the prompt (async) — it will call renderAll() when resolved
        ensureFreshBodyWeight().then((result) => {
            if (result != null) renderAll();
        });
    }

    let bodyContent;
    if (inSuperset && pairedExercises.length > 1) {
        bodyContent = renderSupersetMode(pairedExercises, groupId);
    } else {
        bodyContent = renderExerciseView(exercise, currentExerciseIdx, savedEx);
    }

    prepareTodaysGuides(exercises);
    // One question at a time. The first rest is the only good moment for its own, the gym can wait.
    const restAsk = renderRestAlertAsk();
    keepClips(container, () => { container.innerHTML = `
        ${renderWorkoutHeader()}
        ${renderProgressPills()}
        ${restAsk ? '' : renderGymAskBar()}
        ${renderRestTimerBanner()}
        ${restAsk}
        <div class="aw-body">
            ${bodyContent}
            ${renderSomethingExtra()}
        </div>
        ${renderFooter()}
    `; });
    bindSetSwipe(container);

    // Scroll current pill into view + auto-size any notes textareas to their content
    requestAnimationFrame(() => {
        const pill = container.querySelector('.aw-pill.current');
        pill?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
        container.querySelectorAll('.aw-notes__textarea').forEach(awAutoGrowNotes);
        if (!AppState.settings?.seenTips?.includes('exercise-sets') && container.querySelector('.aw-set-row')) {
            import('../features/first-use-tips.js').then((m) => m.showFirstUseTip('exercise-sets')).catch(() => {});
        }
    });
}

// ===================================================================
// HEADER
// ===================================================================

/**
 * "Which gym is this?" under the pills. Asked at the start, never in the way of
 * a set; stays until it's answered or closed (savedData.gymAsk).
 */
function renderGymAskBar() {
    const ask = AppState.savedData?.gymAsk;
    if (!ask) return '';
    const gym = AppState.savedData.location;
    const confirm = ask.kind === 'confirm' && gym;
    const buttons = confirm
        ? `<button type="button" class="btn btn-primary btn-small" onclick="awCloseGymAsk()">Yes</button>
           <button type="button" class="btn btn-secondary btn-small" onclick="changeWorkoutLocation()">Change</button>`
        : ask.listed ? `<button type="button" class="btn btn-primary btn-small" onclick="awAtListedGym()">Yes</button>
           <button type="button" class="btn btn-secondary btn-small" onclick="awNotAtListedGym()">No</button>`
        : `<button type="button" class="btn btn-primary btn-small" onclick="${ask.latitude != null ? 'awFindGym()">Find it' : 'changeWorkoutLocation()">Choose'}</button>
           <button type="button" class="aw-gym-ask__close" onclick="awCloseGymAsk()" aria-label="Don't ask here"><i class="fas fa-times" aria-hidden="true"></i></button>`;
    return `
        <div class="aw-gym-ask" id="aw-gym-ask" role="group" aria-label="Gym">
            <i class="fas fa-map-marker-alt" aria-hidden="true"></i>
            <span class="aw-gym-ask__text">${confirm || ask.listed ? `Are you at ${escapeHtml(confirm ? gym : ask.listed.name)}?` : `${ask.notFound ? "Couldn't find you. " : ''}Which gym is this?`}</span>
            ${buttons}
        </div>`;
}

/** The question changed. Only the bar is drawn again, or a number being typed would go. */
export function refreshGymAskBar() {
    const bar = document.getElementById('aw-gym-ask');
    if (bar) bar.outerHTML = renderGymAskBar();
}

/** First rest of a new user: a buzz when it's over, asked where it makes sense. Once. */
function renderRestAlertAsk() {
    if (!restTimerActive || AppState.settings?.restAlertAsked) return '';
    // An iPhone in a browser tab can't be asked: the app has to be on its Home Screen first.
    const steps = offerHomeScreen();
    if (phoneApp()) {
        if (phoneApp().alerts() !== 'prompt') return '';
    } else if (!steps && (isAppleMobile() && !isInstalled() || !('PushManager' in window) || !('Notification' in window) || Notification.permission !== 'default')) return '';
    return `
        <div class="aw-gym-ask" id="aw-rest-ask" role="group" aria-label="Rest alert">
            <i class="fas fa-bell" aria-hidden="true"></i>
            <span class="aw-gym-ask__text">Buzz me when rest is over?</span>
            <button type="button" class="btn btn-primary btn-small" onclick="${steps ? 'openHomeScreenSteps()' : 'awAnswerRestAlert(true)'}">${steps ? 'Show me how' : 'Turn on'}</button>
            <button type="button" class="aw-gym-ask__close" onclick="${steps ? 'dismissHomeScreen()' : 'awAnswerRestAlert(false)'}" aria-label="No thanks"><i class="fas fa-times" aria-hidden="true"></i></button>
        </div>`;
}

export async function awAnswerRestAlert(yes) {
    document.getElementById('aw-rest-ask')?.remove();
    // The browser's own question must open from this tap (iPhone), so ask before anything else.
    const allowed = yes ? await (phoneApp() ? phoneApp().askForAlerts() : Notification.requestPermission()) : null;
    const { updateSetting } = await import('../ui/settings-ui.js');
    updateSetting('restAlertAsked', true);
    if (allowed !== 'granted') return;
    const { initializeFCM } = await import('../utils/push-notification-manager.js');
    if (!(await initializeFCM({ ask: false })) || !restTimerActive) return;
    // This rest counts too.
    const left = Math.max(1, Math.ceil((restTimerEndsAt - Date.now()) / 1000));
    scheduleRestNotification(left, restAlertName(), wayOverAlert()).catch(() => {});
}
window.awAnswerRestAlert = awAnswerRestAlert;

function renderWorkoutHeader() {
    const workoutName = AppState.savedData?.workoutType || AppState.currentWorkout?.name || 'Workout';
    const exerciseCount = AppState.currentWorkout.exercises.length;
    const elapsedSeconds = AppState.workoutStartTime
        ? Math.floor((Date.now() - AppState.workoutStartTime.getTime()) / 1000)
        : 0;
    const elapsed = formatElapsed(elapsedSeconds);
    const location = AppState.savedData?.location;
    const locName = typeof location === 'object' ? location?.name : location;

    // Program presence (5.7.2), folded into the existing meta line: the
    // week's kind ("Build week", "Lighter week"), never "week N of M" (TP-6 c).
    // Renders nothing without an active program, or in a workout that isn't saved
    // (a ready-made one), which the plan's week doesn't touch.
    let programMeta = '';
    try {
        const program = AppState._activeProgram;
        if (AppState.savedData?.templateId && programHeartbeat(program, AppState.getTodayDateString())) {
            programMeta = ` · ${weekKindLabel(deriveProgramWeek(program, AppState.getTodayDateString()).target).toLowerCase()}`;
        }
    } catch { /* no program, no line */ }
    // AP-6: say what kind of session this is, so the line never sits above a
    // card that disagrees with it.
    const intentMeta = AppState.savedData?.sessionIntent?.mode === 'deload' && !/lighter/.test(programMeta) ? ' · lighter week' : '';

    return `
        <div class="page-header page-header--workout">
            <button class="aw-back" onclick="awConfirmExit()" aria-label="Back to dashboard" title="Back to dashboard">
                <i class="fas fa-chevron-left"></i>
            </button>
            <div class="aw-title">
                <div class="aw-title__name">${escapeHtml(workoutName)}</div>
                <div class="aw-title__line">
                    <span class="aw-title__elapsed">${elapsed}</span>
                    ${heartHtml()}
                    ${locName ? `<button type="button" class="aw-title__loc" onclick="changeWorkoutLocation()" aria-label="Change gym, now ${escapeAttr(locName)}"><i class="fas fa-map-marker-alt" aria-hidden="true"></i><span>${escapeHtml(locName)}</span></button>` : ''}
                </div>
                ${exerciseCount > 0 ? `<div class="aw-title__meta">Exercise ${currentExerciseIdx + 1}/${exerciseCount}${programMeta}${intentMeta}</div>` : ''}
            </div>
            ${Config.LIVE_COACH_ENABLED && coachIsForMe() ? `
            <button class="aw-coach" onclick="toggleCoach()" aria-label="Coach" title="Coach">
                <i class="fas fa-comment-dots"></i>
            </button>` : ''}
            ${Config.PROBLEM_REPORTS_ENABLED ? `
            <button class="aw-report" onclick="openProblemReport()" aria-label="Report a problem or idea" title="Report a problem or idea">
                <i class="fas fa-bullhorn" aria-hidden="true"></i>
            </button>` : ''}
            <button class="aw-menu" onclick="awToggleWorkoutMenu()" aria-label="Workout options">
                <i class="fas fa-ellipsis-v"></i>
            </button>
        </div>
        ${workoutMenuOpen ? renderWorkoutMenu() : ''}
    `;
}

function renderWorkoutMenu() {
    const isDeload = AppState.savedData?.sessionIntent?.mode === 'deload';
    return `
        <div class="aw-workout-menu">
            <button class="aw-ex-menu__item" onclick="awAddExercise()">
                <i class="fas fa-plus"></i> Add exercise
            </button>
            ${AppState.savedData?.isFreestyle ? `<button class="aw-ex-menu__item" onclick="awCloseMenus(); awOpenJumpSheet();">
                <i class="fas fa-list"></i> All exercises
            </button>` : ''}
            <button class="aw-ex-menu__item" onclick="awCloseMenus(); awToggleSessionDeload();">
                <i class="fas fa-feather"></i> ${isDeload ? 'Back to a normal session' : 'Make this a lighter session'}
            </button>
            <button class="aw-ex-menu__item" onclick="saveActiveWorkoutAsTemplate(); awCloseMenus();">
                <i class="fas fa-bookmark"></i> Save as workout
            </button>
            <button class="aw-ex-menu__item" onclick="changeWorkoutLocation(); awCloseMenus();">
                <i class="fas fa-map-marker-alt"></i> Change gym
            </button>
            <div class="aw-ex-menu__divider"></div>
            <button class="aw-ex-menu__item" onclick="showMidWorkoutSummary(); awCloseMenus();">
                <i class="fas fa-chart-bar"></i> Session summary
            </button>
            <button class="aw-ex-menu__item" onclick="exportSessionAsCSV(); awCloseMenus();">
                <i class="fas fa-file-export"></i> Export session
            </button>
            <div class="aw-ex-menu__divider"></div>
            <button class="aw-ex-menu__item" onclick="awCloseMenus(); awFinishWorkout();">
                <i class="fas fa-flag-checkered"></i> Finish workout
            </button>
            <button class="aw-ex-menu__item danger" onclick="awCancelWorkout()">
                <i class="fas fa-times"></i> Cancel workout
            </button>
        </div>
    `;
}

// ===================================================================
// PROGRESS PILLS
// ===================================================================

function renderProgressPills() {
    const exercises = AppState.currentWorkout.exercises;
    const pills = exercises.map((ex, i) => {
        const saved = AppState.savedData?.exercises?.[`exercise_${i}`] || {};
        const isComplete = saved.completed === true;
        const isCurrent = i === currentExerciseIdx;
        const group = saved.group || ex.group || null;

        const classes = ['aw-pill'];
        if (isComplete) classes.push('done');
        if (isCurrent) classes.push('current');
        if (group) classes.push('superset');

        const label = group ? `${group}.` : `${i + 1}.`;
        const name = shortName(getExerciseName(ex));
        const check = isComplete ? ' ✓' : '';

        return `<button class="${classes.join(' ')}" onclick="awJumpTo(${i})">${label} ${escapeHtml(name)}${check}</button>`;
    }).join('');

    // UD-2 — one door per action: add-exercise lives in the ⋮ menu (and the
    // empty state); the dashed "+" pill was a third door.
    return `<div class="aw-pills">${pills}</div>`;
}

function shortName(name) {
    if (!name) return '?';
    // The pill row scrolls horizontally, so we can afford readable labels.
    // A hard 12-char cut turned "Hammer Strength Flat" into "Hammer Str…",
    // which tells you nothing. Prefer cutting on a word boundary so the label
    // stays legible at a glance between sets.
    const MAX = 18;
    if (name.length <= MAX) return name;
    const clipped = name.slice(0, MAX);
    const lastSpace = clipped.lastIndexOf(' ');
    if (lastSpace >= 10) return clipped.slice(0, lastSpace) + '…';
    return clipped.trimEnd() + '…';
}

// ===================================================================
// REST TIMER BANNER
// ===================================================================

function renderRestTimerBanner() {
    if (restTimerOffered) {
        return `
        <div class="aw-rest-timer aw-rest-timer--offer" id="aw-rest-banner">
            <div class="aw-rest-timer__icon"><i class="fas fa-clock"></i></div>
            <div class="aw-rest-timer__info">
                <span class="aw-rest-timer__label">Rest</span>
                <span class="aw-rest-timer__time">${formatTimer(restOfferSeconds)}</span>
            </div>
            <div class="aw-rest-timer__controls">
                <button class="aw-rest-timer__btn" onclick="event.stopPropagation(); awRestStart()">Start rest</button>
                <button class="aw-rest-timer__btn" onclick="event.stopPropagation(); awRestSkip()" aria-label="Skip rest">Skip</button>
            </div>
        </div>`;
    }
    if (restTimerDone) {
        return `<div class="aw-rest-timer aw-rest-timer--done" id="aw-rest-banner">${restBannerDoneInner()}</div>`;
    }
    const pct = restTimerDuration > 0 ? ((restTimerDuration - restTimerRemaining) / restTimerDuration * 100) : 0;
    return `
        <div class="aw-rest-timer ${restTimerActive ? '' : 'hidden'}" id="aw-rest-banner">
            <div class="aw-rest-timer__icon"><i class="fas fa-clock"></i></div>
            <div class="aw-rest-timer__info">
                <span class="aw-rest-timer__time" id="aw-rest-time">${formatTimer(restTimerRemaining)}</span>
                <span class="aw-rest-timer__label">Rest, then ${afterRest()}</span>
            </div>
            <div class="aw-rest-timer__controls">
                <button class="aw-rest-timer__btn" onclick="event.stopPropagation(); awRestAdd30()" aria-label="Add 30 seconds" title="Add 30 seconds">+30s</button>
                <button class="aw-rest-timer__btn" onclick="event.stopPropagation(); awRestSkip()" aria-label="Skip rest" title="Skip rest">Skip</button>
            </div>
            <div class="aw-rest-timer__bar">
                <div class="aw-rest-timer__bar-fill" id="aw-rest-fill" style="--rest-pct: ${pct}%"></div>
            </div>
        </div>
    `;
}

const afterRest = () => whereInWorkout(AppState.currentWorkout?.exercises || [], AppState.savedData?.exercises || {}).next || 'your next set';
const capitalizeFirst = (t) => t.charAt(0).toUpperCase() + t.slice(1);

// While they rest, the border around the exercise's picture runs down; full and
// green when it's time to go.
const restLeft = () => (restTimerDone ? 100 : restTimerDuration > 0 ? (restTimerRemaining / restTimerDuration) * 100 : 0);
const ringAttrs = (cls) => `class="${cls}${restTimerActive || restTimerDone ? ' rest-ring' : ''}${restTimerDone ? ' is-go' : ''}" style="--rest-left: ${restLeft()}"`;

function drawRestRing() {
    document.querySelectorAll('.aw-hero__pic, .aw-hero__clip').forEach(el => {
        el.classList.toggle('rest-ring', restTimerActive || restTimerDone);
        el.classList.toggle('is-go', restTimerDone);
        el.style.setProperty('--rest-left', String(restLeft()));
    });
}

// The "Ready" banner shown once the countdown ends. Stays put (no auto-hide) so
// a lifter who looks up from the rack still sees it; tapping anywhere dismisses.
function restBannerDoneInner() {
    return `
            <div class="aw-rest-timer__icon"><i class="fas fa-check"></i></div>
            <div class="aw-rest-timer__info">
                <span class="aw-rest-timer__time">Go</span>
                <span class="aw-rest-timer__label">${capitalizeFirst(afterRest())}</span>
            </div>
            <div class="aw-rest-timer__controls">
                <button class="aw-rest-timer__btn" onclick="awRestDismiss()" aria-label="Dismiss" title="Dismiss">Dismiss</button>
            </div>`;
}

// The three rest switches in Settings. They were never read: the timer always
// started and always buzzed, and never chimed (Dec 2026).
const REST_DEFAULTS = { restTimerAutoStart: true, restTimerSound: true, restTimerVibration: true };
function restPref(key) {
    const v = AppState.settings?.[key];
    return typeof v === 'boolean' ? v : REST_DEFAULTS[key];
}

/** After a set: start the rest, or with auto-start off, offer it. */
function beginRest(duration) {
    if (restPref('restTimerAutoStart')) { startRestTimer(duration); return; }
    clearRestTimer();
    restTimerActive = false;
    restTimerDone = false;
    restTimerOffered = true;
    restOfferSeconds = AppState._nextRestOverride || duration || Config.DEFAULT_REST_TIMER_SECONDS;
}

/** The offered rest's Start button. */
export function awRestStart() {
    if (!restTimerOffered) return;
    restTimerOffered = false;
    startRestTimer(restOfferSeconds);
    const banner = document.getElementById('aw-rest-banner');
    if (banner) banner.outerHTML = renderRestTimerBanner();
    updateRestTimerDisplay();
}

// A short two-note chime, made in the browser: no sound file to load. The
// audio is set up when the rest starts, from the tap, because phones only
// allow sound that a tap started.
let _chimeCtx = null;
export function chimeContext() {
    try {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) return null;
        if (!_chimeCtx) _chimeCtx = new Ctx();
        // 'interrupted' is an iPhone's own word: a call, Siri, or the phone was locked.
        if (_chimeCtx.state !== 'running') _chimeCtx.resume?.().catch(() => {});
        return _chimeCtx;
    } catch { return null; }
}
// In the iPhone app the phone plays it: also in silent mode, over music. In a browser
// it mixes with music and follows the silent switch: the way around that stops the music.
async function playRestChime() {
    if (phoneApp()) { phoneApp().chime().catch(() => {}); return; }
    const ctx = chimeContext();
    if (!ctx) return;
    try {
        if (ctx.state !== 'running') await ctx.resume(); // else the notes are timed for a clock that stands still
        for (const [at, freq] of [[0, 880], [0.25, 1175]]) {
            const tone = ctx.createOscillator();
            const gain = ctx.createGain();
            tone.frequency.value = freq;
            gain.gain.setValueAtTime(0.6, ctx.currentTime + at);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + at + 0.6);
            tone.connect(gain);
            gain.connect(ctx.destination);
            tone.start(ctx.currentTime + at);
            tone.stop(ctx.currentTime + at + 0.6);
        }
    } catch { /* sound is a bonus */ }
}

let _restSet = null; // the set this rest comes after: it keeps how long the rest was meant to be
const keepRestLength = () => { if (_restSet?.completed && !window.editingHistoricalWorkout) _restSet.restSec = restTimerDuration; };

function startRestTimer(duration) {
    clearRestTimer();
    restTimerOffered = false;
    if (restPref('restTimerSound') && !phoneApp()) chimeContext();
    // One-shot override from an applied live-coach rest proposal (Phase 6).
    if (AppState._nextRestOverride) {
        duration = AppState._nextRestOverride;
        AppState._nextRestOverride = null;
    }
    restTimerDuration = duration || Config.DEFAULT_REST_TIMER_SECONDS;
    restTimerEndsAt = Date.now() + restTimerDuration * 1000;
    restTimerRemaining = restTimerDuration;
    restTimerActive = true;
    restTimerDone = false;
    keepRestLength();

    // Schedule server-side push so the user gets a lock-screen notification
    // when rest ends. The local JS timer only runs while the app is open;
    // push is what wakes them if the phone is locked.
    if (isFCMAvailable()) {
        scheduleRestNotification(restTimerDuration, restAlertName(), wayOverAlert()).catch(() => {});
    }
    showRestCard();

    // Show banner
    const banner = document.getElementById('aw-rest-banner');
    if (banner) banner.classList.remove('hidden', 'aw-rest-timer--done');
    updateRestTimerDisplay();

    // Each tick recomputes from restTimerEndsAt so a paused setInterval
    // (iOS backgrounding) catches up as soon as it resumes.
    restTimerInterval = setInterval(() => {
        restTimerRemaining = Math.max(0, Math.ceil((restTimerEndsAt - Date.now()) / 1000));
        updateRestTimerDisplay();

        if (restTimerRemaining <= 0) {
            onRestTimerComplete();
        }
    }, 1000);
}

function updateRestTimerDisplay() {
    const timeEl = document.getElementById('aw-rest-time');
    const fillEl = document.getElementById('aw-rest-fill');
    if (timeEl) timeEl.textContent = formatTimer(restTimerRemaining);
    if (fillEl) {
        const pct = restTimerDuration > 0 ? ((restTimerDuration - restTimerRemaining) / restTimerDuration * 100) : 0;
        fillEl.style.setProperty('--rest-pct', `${pct}%`);
    }
    drawRestRing();
}

function onRestTimerComplete() {
    clearRestTimer();
    restTimerActive = false;
    restTimerDone = true;
    drawRestRing();
    if (restPref('restTimerVibration')) haptic('complete');
    // Not for a rest that ran out while the phone was locked: the alert said so then.
    const late = Date.now() - restTimerEndsAt > 5000;
    if (restPref('restTimerSound') && !late) playRestChime();
    phoneApp()?.restOver?.().catch(() => {});

    // Swap the banner into its persistent "Ready" state in place. This fires
    // from a timer tick (no renderAll around it), so we update the DOM directly;
    // the state flag keeps any later re-render consistent.
    const banner = document.getElementById('aw-rest-banner');
    if (banner) {
        banner.classList.remove('hidden');
        banner.classList.add('aw-rest-timer--done', 'flash');
        banner.innerHTML = restBannerDoneInner();
    }
}

function clearRestTimer() {
    if (restTimerInterval) {
        clearInterval(restTimerInterval);
        restTimerInterval = null;
    }
}

// Restart the tick interval from the persisted endsAt when we re-enter the
// page after a dashboard side-trip. Elapsed-during-away → immediately shows
// the "Ready" state. No-op unless a rest is actually still armed.
export function resumeRestTimerIfActive() {
    if (!restTimerActive || restTimerEndsAt <= 0) return;
    if (restTimerInterval) return; // already ticking (defensive)

    restTimerRemaining = Math.max(0, Math.ceil((restTimerEndsAt - Date.now()) / 1000));
    if (restTimerRemaining <= 0) {
        // Rest ended while we were away — swap into the persistent "Ready"
        // state instead of stranding the countdown at 0.
        onRestTimerComplete();
        return;
    }
    restTimerInterval = setInterval(() => {
        restTimerRemaining = Math.max(0, Math.ceil((restTimerEndsAt - Date.now()) / 1000));
        updateRestTimerDisplay();
        if (restTimerRemaining <= 0) onRestTimerComplete();
    }, 1000);
}

export function awRestAdd30() {
    if (!restTimerActive) return;
    restTimerEndsAt += 30 * 1000;
    restTimerDuration += 30;
    keepRestLength();
    restTimerRemaining = Math.max(0, Math.ceil((restTimerEndsAt - Date.now()) / 1000));
    updateRestTimerDisplay();

    // Reschedule the push so it fires at the new end time. scheduleRestNotification
    // cancels any existing notification for this user before creating the new one.
    if (isFCMAvailable()) {
        const remaining = Math.max(1, Math.ceil((restTimerEndsAt - Date.now()) / 1000));
        scheduleRestNotification(remaining, restAlertName(), wayOverAlert()).catch(() => {});
    }
    showRestCard();
}

// The same rest on the iPhone app's lock screen (phone/ios/App/RestTimer). The
// phone counts down by itself, so it's only told when something changes.
let _followsRestCard = false;
function showRestCard() {
    const phone = phoneApp();
    if (!phone?.showRest) return;
    if (!_followsRestCard) {
        _followsRestCard = true;
        phone.onRestChange(takeRestChange);
    }
    const { exercise, detail } = restNext();
    phone.showRest({
        exercise: exercise || 'Last set done', detail,
        startsAt: restTimerEndsAt - restTimerDuration * 1000,
        endsAt: restTimerEndsAt,
        alertBody: `Time for ${restAlertName()}`,
        alertSound: restPref('restTimerSound'),
        lateBody: wayOverAlert(),
    }).catch((error) => console.error('❌ Showing the rest on the lock screen failed:', error));
}

/** The alert and the lock screen name the same exercise: the one that's next, not the one just finished. */
const restAlertName = () => restNext().exercise || 'your next set';

/**
 * The second alert, two minutes after the rest is over (WAY_OVER_SEC in phone.js). By then a set that
 * started on time is done and ticked. '' when the next set is somewhere else: they may be walking there.
 */
function wayOverAlert() {
    const exercises = AppState.currentWorkout?.exercises || [];
    const { next } = whereInWorkout(exercises, AppState.savedData?.exercises || {});
    if (next === 'the next exercise' || next === 'you’re finished' || (AppState.savedData?.exercises?.[`exercise_${currentExerciseIdx}`]?.group || exercises[currentExerciseIdx]?.group)) return '';
    const { exercise, detail } = restNext();
    return exercise ? `You’re 2 minutes past your rest. Next: ${[exercise, detail].filter(Boolean).join(', ')}` : '';
}

/** The next open set, with the numbers its row shows. No exercise: that was the last one. */
function restNext() {
    const exercises = AppState.currentWorkout?.exercises || [];
    const saved = AppState.savedData?.exercises || {};
    const { next } = whereInWorkout(exercises, saved);
    const idx = next === 'the next exercise' ? currentExerciseIdx + 1 : currentExerciseIdx;
    const exercise = exercises[idx];
    if (!exercise || next === 'you’re finished') return { exercise: '', detail: '' };
    const sets = saved[`exercise_${idx}`]?.sets || [];
    const done = sets.filter(s => s?.completed).length;
    const set = sets.find(s => s && !s.completed);
    const unit = AppState.exerciseUnits?.[idx] || AppState.globalUnit || 'lbs';
    const equipDoc = isBodyweightExercise(exercise) ? null : gearFor(idx);
    const base = equipDoc?.baseWeight > 0 ? equipBaseIn(equipDoc, set?.originalUnit || unit) : 0;
    const numbers = Number(set?.reps) > 0 ? formatSet({ ...set, weight: plateRelativeDisplay(set, base) }, unit, { effort: false }) : '';
    return {
        exercise: getExerciseName(exercise) || '',
        detail: [`Set ${done + 1} of ${Math.max(sets.length, Number(exercise.sets) || 3)}`, numbers].filter(Boolean).join(' · '),
    };
}

/** +30s or Skip, tapped on the lock screen. The phone has moved or dropped its alert already. */
async function takeRestChange() {
    const change = await phoneApp()?.takeRestChange?.().catch(() => null);
    if (!change || !(restTimerActive || restTimerDone)) return;
    if (change.skipped) return awRestSkip();
    if (!(change.endsAt > Date.now())) return;
    clearRestTimer();
    restTimerEndsAt = change.endsAt;
    restTimerDuration = Math.round((change.endsAt - change.startsAt) / 1000);
    keepRestLength();
    restTimerActive = true;
    restTimerDone = false;
    resumeRestTimerIfActive();
    const banner = document.getElementById('aw-rest-banner');
    if (banner) banner.outerHTML = renderRestTimerBanner();
    updateRestTimerDisplay();
}

export function awRestSkip() {
    clearRestTimer();
    restTimerOffered = false;
    restTimerActive = false;
    restTimerDone = false;
    restTimerRemaining = 0;
    restTimerEndsAt = 0;
    const banner = document.getElementById('aw-rest-banner');
    if (banner) banner.classList.add('hidden');
    drawRestRing();
    // Cancel the server-side push so it doesn't fire after the user has
    // already moved on.
    cancelRestNotification().catch(() => {});
    phoneApp()?.endRest?.().catch(() => {});
}

/**
 * The workout is over, or another one starts: no countdown, border, buzz,
 * chime or phone alert may run on into the next. AppState.reset() calls this,
 * so every way a workout ends does.
 */
export function stopRest() {
    AppState._nextRestOverride = null;
    restTimerDuration = 0;
    awRestSkip();
}
AppState.stopRest = stopRest;

// Dismiss the "Ready" banner once the user has seen it (or is moving on without
// logging another set). Replaces the old awEditRestDuration no-op.
export function awRestDismiss() {
    restTimerOffered = false;
    restTimerDone = false;
    restTimerActive = false;
    const banner = document.getElementById('aw-rest-banner');
    if (banner) {
        banner.classList.remove('aw-rest-timer--done', 'flash');
        banner.classList.add('hidden');
    }
    cancelRestNotification().catch(() => {}); // the one for a rest that runs long
}

// ===================================================================
// EXERCISE VIEW (single exercise)
// ===================================================================

/**
 * ?debug only (AP-2): untouched rows should be exactly what the seeder makes
 * of the card's history. When they aren't, log autofill_mismatch (persisted
 * warning, deduped per session) with both arrays so the report carries data.
 * Skipped for sessions whose rows are deliberately reshaped after autofill
 * (a program heavy week / coach-applied adjustment).
 */
const _mismatchLogged = new Set();
function checkAutofillMismatch(exercise, idx, savedEx) {
    try {
        const dbg = exercise._autofillDebug;
        if (!dbg || dbg.source !== 'history' || !Array.isArray(exercise._lastSessionSets)) return;
        const intent = intentFor(exercise, AppState.savedData?.sessionIntent || null);
        if (AppState.savedData?.sessionLabel && intent?.mode !== 'deload') return;
        const expected = seedSetsFromLastSession(
            exercise._lastSessionSets, exercise._progression, intent, dbg.seedUnit,
            exercise._progressionInc || (dbg.seedUnit === 'kg' ? 2.5 : 5),
            { alreadyLight: dbg.recovery, fallbackUnit: AppState.globalUnit || 'lbs', fromTarget: seedFromTarget(exercise, { date: exercise._lastSessionDate }), targetSets: plannedSetCount(exercise) });
        const diffs = [];
        (savedEx.sets || []).forEach((row, i) => {
            const want = expected[i];
            if (!want || isTouchedSet(row)) return;
            if ((row.weight ?? null) !== (want.weight ?? null) || (row.reps ?? null) !== (want.reps ?? null)) {
                diffs.push({ i, row: { weight: row.weight ?? null, reps: row.reps ?? null }, expected: { weight: want.weight ?? null, reps: want.reps ?? null } });
            }
        });
        if (diffs.length === 0) return;
        const exName = getExerciseName(exercise);
        const sig = `${idx}|${exName}|${JSON.stringify(diffs)}`;
        if (_mismatchLogged.has(sig)) return;
        _mismatchLogged.add(sig);
        import('../utils/error-handler.js').then(({ captureWarning }) => captureWarning(
            `autofill_mismatch: ${exName}`, 'renderExerciseView', {
                exerciseIdx: idx, exerciseName: exName, diffs,
                card: exercise._lastSessionSets.map(s => ({ weight: s.weight ?? null, reps: s.reps ?? null, originalUnit: s.originalUnit || null })),
                autofill: dbg,
            })).catch(() => { /* diagnostic only */ });
    } catch {
        // diagnostic must never break render
    }
}

/**
 * How this lift is done: the clip, large, or its small picture beside the name.
 * `clip` goes under the name and `pic` beside it.
 */
function heroGuide(exName, idx) {
    const onclick = `awToggleClip(${idx})`;
    const onsteps = `awShowGuide(${idx})`;
    const clip = clipIsLarge(exName, { started: liftStarted(idx) }) ? guideHeroHtml(exName, { onclick, onsteps }) : '';
    return {
        clip,
        pic: clip ? '' : guideSmallHtml(exName, { onclick }) || (guideFor(exName) ? guideThumbHtml(exName, { onclick: onsteps }) : ''),
    };
}

const liftStarted = (idx) => (AppState.savedData?.exercises?.[`exercise_${idx}`]?.sets || []).some(s => s?.completed);

/** Tap on the clip or its picture: the other size, kept for this exercise. */
export function awToggleClip(idx) {
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    if (!exercise) return;
    const name = getExerciseName(exercise);
    setClipLarge(name, !clipIsLarge(name, { started: liftStarted(idx) }));
    renderAll();
}
window.awToggleClip = awToggleClip;

/** The guide for the lift on screen, with a tab for the machine picked for it. */
export function awShowGuide(idx) {
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    if (!exercise) return;
    const savedEx = AppState.savedData?.exercises?.[`exercise_${idx}`] || {};
    const equipmentName = savedEx.equipment || exercise.equipment || null;
    const equipmentId = savedEx.equipmentId || exercise.equipmentId || null;
    const eq = getEquipmentDoc(equipmentName, equipmentId);
    const name = getExerciseName(exercise);
    showExerciseGuide(name, { equipmentName, equipmentId, settings: eq?.exerciseSettings?.[name] || [] });
}
window.awShowGuide = awShowGuide;
window.awSetUnit = awSetUnit;
window.awRestStart = awRestStart;

/** First lift of a session: the pictures may land after the screen was drawn. */
async function hydrateHeroPic(exName, idx) {
    if (guideFor(exName) || !(await loadGuideIndex())) return;
    const el = [...document.querySelectorAll('[data-guide-hero]')].find(e => e.dataset.guideHero === exName);
    const { clip, pic } = heroGuide(exName, idx);
    if (!el || !(clip || pic)) return;
    el.querySelector('.aw-hero__pic').innerHTML = pic;
    el.querySelector('.aw-hero__clip').innerHTML = clip;
    resumeClips(el);
}

let preparedFor = '';
/** The steps of every lift in this workout, before anyone asks: the gym's signal may be slow by then. */
function prepareTodaysGuides(exercises) {
    const names = exercises.map(getExerciseName);
    const key = names.join('|');
    if (key === preparedFor) return;
    preparedFor = key;
    prepareGuides(names).then((all) => { if (!all && preparedFor === key) preparedFor = ''; });
}

function renderExerciseView(exercise, idx, savedEx) {
    hydrateHeroPic(getExerciseName(exercise), idx);
    const category = getCategory(exercise);
    const muscle = muscleLabel(getExerciseName(exercise), exercise.bodyPart);
    const exName = getExerciseName(exercise);
    const targetSets = exercise.sets || 3;
    const targetReps = exercise.defaultReps || exercise.reps || '?';
    const completedSets = (savedEx.sets || []).filter(s => s.completed).length;
    const remaining = Math.max(0, targetSets - completedSets);

    // Never `exercise.machine`: that's the exercise's own (legacy) name, so an
    // exercise with no machine read "Bench Press" as if it were one (Dec 2026).
    const equipmentName = savedEx.equipment || exercise.equipment || null;
    const equipmentId = savedEx.equipmentId || exercise.equipmentId || null;
    const isBW = isBodyweightExercise(exercise);
    const equipDoc = gearFor(idx);
    const hasBaseWeight = !isBW && equipDoc && equipDoc.baseWeight > 0;

    // Equipment unit memory: a machine the user has flipped to kg opens in kg
    // (preferredUnit persisted on the equipment doc by awToggleUnit). Only
    // fills the gap — an explicit toggle this session always wins.
    if (equipDoc?.preferredUnit && AppState.exerciseUnits?.[idx] === undefined) {
        if (!AppState.exerciseUnits) AppState.exerciseUnits = {};
        AppState.exerciseUnits[idx] = equipDoc.preferredUnit;
    }
    const unit = AppState.exerciseUnits?.[idx] || AppState.globalUnit || 'lbs';
    const lastSessionHtml = renderLastSessionCard(exName, idx);
    const notes = savedEx.notes || '';

    // Context banner: BW banner first for bodyweight exercises, then the
    // equipment line if a piece of equipment is actually being used (e.g.,
    // Pull-up at a Power Tower, Dip at a Dip Station). Showing both keeps
    // the bodyweight tracking signal AND lets the user see / change what
    // gym equipment they're on without overcrowding — equipment line is
    // already compact and the BW banner stays the visual lead.
    let contextBanner;
    if (isBW) {
        contextBanner = renderBWBanner() + renderEquipLine(equipmentName, idx, equipmentId);
    } else {
        contextBanner = renderEquipLine(equipmentName, idx, equipmentId);
    }

    // Same set table for ALL exercise types — always Reps | Weight | ✓
    const sets = buildSetRows(exercise, idx, savedEx, unit, hasBaseWeight ? equipDoc : null);
    if (Config.DEBUG_MODE) checkAutofillMismatch(exercise, idx, savedEx);

    // Autofill hint: shown once per USER (persisted in settings), not once per
    // exercise name — after you've learned what the dashed numbers mean, the
    // styling alone is enough on every future lift.
    // Only when there IS a last session: a first-timer's numbers are defaults.
    const showAutofillHint = sets.hasAutofill && exercise._lastSessionSets?.length > 0
        && !AppState.settings?.autofillHintSeen;
    if (showAutofillHint) {
        if (!AppState.settings) AppState.settings = {};
        AppState.settings.autofillHintSeen = true; // sync, so re-renders don't re-show
        import('../ui/settings-ui.js')
            .then((m) => m.updateSetting('autofillHintSeen', true))
            .catch(() => { /* hint persistence is a bonus, never a blocker */ });
    }

    // Weight column label
    // The unit is the segmented control beside it; the label names the column.
    let weightLabel = 'Weight';
    if (ownWeight(exercise, equipDoc)) weightLabel = 'Added';
    else if (hasBaseWeight) weightLabel = 'Plates';
    const unitShort = unit === 'kg' ? 'kg' : 'lb';

    // Form video lives in the exercise cog menu (renderExerciseMenu) — an
    // occasional-use action doesn't earn a standing hero icon.

    // Plate calculator — one tap from the lift for barbell / plate-loaded gear.
    // Show it when the equipment takes plates: either a recorded bar/base weight
    // OR a plate-loaded / barbell equipment type (many plate-loaded machines,
    // e.g. an Arsenal vertical chest press, have no base weight recorded but
    // still load plates). Hidden for bodyweight and selectorized/machine gear.
    // Opens the existing popover; openPlateCalcPopover is wired in main.js.
    const equipType = (equipDoc?.equipmentType || equipDoc?.type || '').toLowerCase();
    const isPlateLoadable = equipType.includes('plate') || equipType.includes('barbell');
    const showPlates = !isBW && !!equipDoc && (equipDoc.baseWeight > 0 || isPlateLoadable);
    const platesBtn = showPlates
        ? `<button class="aw-hero__plates" onclick="openPlateCalcPopover(${idx})" aria-label="Plate calculator" title="Plate calculator"><i class="fas fa-calculator"></i></button>`
        : '';

    const guide = heroGuide(exName, idx);
    return `
        <div class="aw-hero" data-guide-hero="${escapeAttr(exName)}">
            <div class="aw-hero__top">
                <div ${ringAttrs('aw-hero__pic')}>${guide.clip ? '' : guide.pic || `<div class="aw-hero__icon tint-${category}"><i class="fas fa-dumbbell"></i></div>`}</div>
                <div class="aw-hero__name">
                    <div class="aw-hero__title">${escapeHtml(exName)}</div>
                    <div class="aw-hero__sub">${muscle ? `<span class="aw-hero__muscle">${escapeHtml(muscle)}</span> · ` : ''}${completedSets > 0 ? `Set ${completedSets} done · ${remaining} left` : `${setCountLabel(targetSets, exercise._weekSetDelta)} · ${targetReps} reps target`}</div>
                </div>
                ${platesBtn}
                <button class="aw-hero__more" onclick="awToggleExerciseMenu(${idx})" aria-label="Edit exercise" title="Edit exercise"><i class="fas fa-cog"></i></button>
            </div>
            <div ${ringAttrs('aw-hero__clip')}>${guide.clip}</div>
            ${switchNoteHTML(exercise, completedSets > 0)}
            ${contextBanner}
            ${renderHurtQuestion(exercise, idx)}
            ${lastSessionHtml}
        </div>
        ${exerciseMenuOpen ? renderExerciseMenu(idx) : ''}
        <div class="aw-sets-header">
            <span class="aw-sets-header__label"></span>
            <span class="aw-sets-header__label">Reps</span>
            <span class="aw-sets-header__label">${weightLabel}</span>
            <div class="aw-unit-seg" role="group" aria-label="Weight unit">
                <span class="aw-unit-seg__track">${['lbs', 'kg'].map(u => {
                    const on = (u === 'kg') === (unitShort === 'kg');
                    return `<button class="${on ? 'on' : ''}" data-unit="${u}" aria-pressed="${on}" aria-label="Weight in ${unitLabel(u)}" onclick="awSetUnit(${idx}, '${u}')">${unitLabel(u)}</button>`;
                }).join('')}</span>
            </div>
        </div>
        ${showAutofillHint ? '<div class="aw-autofill-hint"><i class="fas fa-magic"></i> Pre-filled from last session · tap ✓ to confirm or edit values</div>' : ''}
        <div class="aw-sets">
            ${sets.html}
            <button class="aw-add-set" onclick="awAddSet(${idx})"><i class="fas fa-plus"></i> Add set</button>
        </div>
        <div class="aw-notes">
            <textarea class="aw-notes__textarea" placeholder="Exercise notes…" rows="1"
                oninput="awAutoGrowNotes(this)"
                onchange="awSaveNotes(${idx}, this.value)">${escapeHtml(notes)}</textarea>
        </div>
    `;
}

function renderEquipLine(equipmentName, idx, equipmentId = null) {
    const eq = withBar(getEquipmentDoc(equipmentName, equipmentId), AppState.savedData?.exercises?.[`exercise_${idx}`]?.bar);
    const sessionLoc = AppState.savedData?.location;
    const state = machineLineState({
        equipmentName,
        equipDoc: eq,
        gym: typeof sessionLoc === 'object' ? sessionLoc?.name : sessionLoc,
        showAlways: AppState.settings?.showMachineAlways === true,
    });
    if (state.kind === 'hidden') return '';
    if (state.kind === 'choose' && needsNoMachine(AppState.currentWorkout?.exercises?.[idx], AppState.exerciseDatabase)) return '';
    let baseWeightStr = '';
    if (isBarbell(eq)) {
        const bar = currentBar(eq, AppState.savedData?.exercises?.[`exercise_${idx}`]?.bar);
        baseWeightStr = bar ? ` · ${barText(bar)}` : eq.baseWeight ? ` · ${eq.baseWeight} ${unitLabel(eq.baseWeightUnit)} bar` : '';
    } else if (eq?.baseWeight) {
        const bwUnit = eq.baseWeightUnit || 'lb';
        baseWeightStr = ` · ${eq.baseWeight} ${unitLabel(bwUnit)} base`;
    }
    // Machine settings ("Seat 4 · Pin 13") fold into the same line — one row,
    // one tap target (opens the equipment picker). Editing settings and
    // equipment details lives in the exercise cog menu.
    let settingsStr = '';
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    if (eq && exercise) {
        const pairs = eq.exerciseSettings?.[getExerciseName(exercise)] || [];
        if (pairs.length) settingsStr = ' · ' + pairs.map(p => `${p.label} ${p.value}`.trim()).join(' · ');
    }
    const stackUnit = AppState.exerciseUnits?.[idx] || AppState.globalUnit || 'lbs';
    // Only one they told us: a looked-up stack is a guess.
    if (eq?.stackMax?.from === 'you' && stackOf(eq, stackUnit)) settingsStr += ` · ${stackOf(eq, stackUnit)} ${unitLabel(stackUnit)} stack`;
    const prompt = machinePrompt(exercise, AppState.exerciseDatabase).line;
    // Picked at another gym: say so, and ask. Never blocks a set.
    const label = state.kind === 'elsewhere' ? `${equipmentName} at ${state.usualGym}.`
        : equipmentName ? equipmentName + baseWeightStr + settingsStr
            : prompt;
    return `
        <button type="button" class="aw-equip-line" onclick="awOpenEquipmentSheet(${idx})"
                aria-label="${escapeAttr(state.kind === 'elsewhere' ? `${label} Which one here?` : equipmentName ? `Change ${equipmentName}` : prompt)}">
            <i class="fas fa-cog" aria-hidden="true"></i>
            <span class="aw-equip-line__name">${escapeHtml(label)}</span>
            ${state.kind === 'elsewhere' ? '<span class="aw-equip-line__ask">Which one here?</span>' : ''}
            <i class="fas fa-chevron-right aw-equip-line__chev" aria-hidden="true"></i>
        </button>
    `;
}

/**
 * Open the equipment quick-edit sheet (Tier 3 Phase 7 / F5) with the current
 * exercise offered as a suggested link. Dynamic import — the module is new,
 * so it can never be version-skewed against a stale cached copy.
 */
export async function awQuickEditEquipment(exerciseIdx, equipName) {
    const exercise = AppState.currentWorkout?.exercises?.[exerciseIdx];
    const exName = exercise ? getExerciseName(exercise) : null;
    try {
        const { openEquipmentQuickEdit } = await import('../ui/equipment-quick-edit.js');
        openEquipmentQuickEdit(equipName, { contextExercise: exName });
    } catch (e) {
        console.error('Quick edit failed to open:', e);
    }
}

// Machine settings render inline on the equipment line (renderEquipLine);
// editing them lives in the exercise cog menu → awOpenSettingsSheet.

// ── Machine settings edit sheet (Tier 3 3.2) ──
let _settingsSheetState = null; // { idx, exName, equipmentId, equipmentName, pairs }

export function awOpenSettingsSheet(idx) {
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    if (!exercise) return;
    const exName = getExerciseName(exercise);
    const savedExForSheet = AppState.savedData?.exercises?.[`exercise_${idx}`];
    const equipName = savedExForSheet?.equipment || exercise.equipment;
    const equipId = savedExForSheet?.equipmentId || exercise.equipmentId || null;
    const eq = getEquipmentDoc(equipName, equipId);
    if (!eq?.id) return;
    _settingsSheetState = {
        idx,
        exName,
        equipmentId: eq.id,
        equipmentName: eq.name,
        pairs: (eq.exerciseSettings?.[exName] || []).map(p => ({ ...p })),
    };
    renderSettingsSheet();
}

function renderSettingsSheet() {
    const st = _settingsSheetState;
    if (!st) return;

    const rows = st.pairs.map((p, i) => `
        <div class="settings-edit-row">
            <input class="settings-edit-row__label" value="${escapeAttr(p.label)}" placeholder="Label"
                   oninput="awSettingsField(${i}, 'label', this.value)">
            <input class="settings-edit-row__value" value="${escapeAttr(p.value)}" placeholder="Value"
                   oninput="awSettingsField(${i}, 'value', this.value)">
            <button type="button" class="settings-edit-row__remove" onclick="awSettingsRemove(${i})" aria-label="Remove">
                <i class="fas fa-times"></i>
            </button>
        </div>
    `).join('');

    const suggested = ['Seat', 'Pad', 'Pin', 'Grip', 'Handles'];
    const body = `
        <div id="settings-sheet-rows">
            ${rows || '<div class="field-helper">How do you set this machine up? Tap one to write it down.</div>'}
        </div>
        <div class="chips chips--wrap">
            ${suggested.filter(s => !st.pairs.some(p => p.label === s)).map(s => `<button type="button" class="chip" onclick="awSettingsAdd('${s}')">${s}</button>`).join('')}
            <button type="button" class="chip" onclick="awSettingsAdd('')">Something else</button>
        </div>
    `;

    openSheet({
        title: 'Machine settings',
        subtitle: `${st.equipmentName} · ${st.exName}`,
        body,
        actions: [
            { label: 'Close', onClick: 'awCloseSheet()' },
            { label: 'Save settings', onClick: 'awSaveSettingsSheet()', primary: true },
        ],
    });
}

export function awSettingsField(i, key, value) {
    const p = _settingsSheetState?.pairs?.[i];
    if (p) p[key] = value;
}

export function awSettingsAdd(label) {
    const st = _settingsSheetState;
    if (!st) return;
    st.pairs.push({ label: label || '', value: '' });
    renderSettingsSheet();
    // Focus the fresh row's first empty field.
    setTimeout(() => {
        const rows = document.querySelectorAll('#settings-sheet-rows .settings-edit-row');
        const last = rows[rows.length - 1];
        (label ? last?.querySelector('.settings-edit-row__value')
               : last?.querySelector('.settings-edit-row__label'))?.focus();
    }, 100);
}

export function awSettingsRemove(i) {
    const st = _settingsSheetState;
    if (!st) return;
    st.pairs.splice(i, 1);
    renderSettingsSheet();
}

export async function awSaveSettingsSheet() {
    const st = _settingsSheetState;
    if (!st) { awCloseSheet(); return; }
    _settingsSheetState = null;
    awCloseSheet();
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const mgr = new FirebaseWorkoutManager(AppState);
        const ok = await mgr.saveEquipmentExerciseSettings(st.equipmentId, st.exName, st.pairs);
        if (ok) {
            AppState._cachedEquipment = await mgr.getUserEquipment();
            renderAll();
            showNotification('Settings saved', 'success');
        } else {
            showNotification("Couldn't save — try again", 'error');
        }
    } catch (e) {
        console.error('Settings save failed:', e);
        showNotification("Couldn't save — try again", 'error');
    }
}

function renderBWBanner() {
    const bw = AppState.currentSessionBodyWeightLbs;
    const unit = AppState.globalUnit || 'lbs';

    if (!bw) {
        // No BW set — show prominent prompt to tap
        return `
            <div class="bw-banner bw-banner--prompt" onclick="ensureFreshBodyWeight().then(function(r) { if(r) renderAll(); })">
                <i class="fas fa-weight"></i>
                <div class="bw-banner__info">
                    <div class="bw-banner__weight">Body weight not set</div>
                    <div class="bw-banner__hint">Tap to enter your weight for accurate volume tracking</div>
                </div>
                <i class="fas fa-chevron-right bw-banner__chev"></i>
            </div>
        `;
    }

    const display = Math.round(convertWeight(bw, 'lbs', unit) * 10) / 10;
    return `
        <div class="bw-banner">
            <i class="fas fa-weight"></i>
            <div class="bw-banner__info">
                <div class="bw-banner__weight">Body weight: ${display} ${unitLabel(unit)}</div>
                <div class="bw-banner__hint">Counted for you. Only type weight you add</div>
            </div>
            <button class="bw-banner__edit" onclick="editBodyWeight().then(function() { renderAll(); })">Edit</button>
        </div>
    `;
}

// Resolve an equipment doc id-first (survives equipment renames), then fall back
// to name match. equipmentId comes from the backfilled `equipmentId` field on the
// exercise/savedEx; when absent or unmatched we resolve by name exactly as before.
function getEquipmentDoc(equipmentName, equipmentId = null) {
    return machineOf(equipmentName, equipmentId, AppState._cachedEquipment);
}

/** The gear one exercise is on right now, with its bar when it's a barbell. For anything that reads baseWeight. */
function gearFor(idx) {
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    const savedEx = AppState.savedData?.exercises?.[`exercise_${idx}`];
    const doc = getEquipmentDoc(
        savedEx?.equipment || exercise?.equipment || null,
        savedEx?.equipmentId || exercise?.equipmentId || null);
    return withBar(doc, savedEx?.bar);
}

/**
 * Progressive-overload nudge for the last-session card: takes last session's
 * heaviest working set and suggests the next step up (smallest standard plate
 * jump for the display unit). Returns a short label or null (no usable weight).
 * Grounded only in last session — not the multi-session plateau engine — so it
 * stays synchronous and self-contained. Pure; mirrored in
 * tests/unit/beat-last-session.test.js.
 */
/** Deload line off last session's top working set (fallback when the multi-session nudge is missing). */
function deloadLineFor(lastSets, displayUnit, exercise, intent) {
    let top = null, topLbs = 0;
    for (const s of lastSets || []) {
        if (!s || !s.weight || (s.type || 'working') === 'warmup') continue;
        const lbs = convertWeight(s.weight, s.originalUnit || 'lbs', 'lbs');
        if (lbs > topLbs) { topLbs = lbs; top = s; }
    }
    if (!top) return null;
    const W = Math.round(convertWeight(top.weight, top.originalUnit || 'lbs', displayUnit) * 10) / 10;
    const inc = exercise._progressionInc || weightIncrement(displayUnit,
        displayUnit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs);
    const rt = exercise.defaultReps || exercise.reps || null;
    return deloadNudgeText(W, top.reps || 0, rt, intent, displayUnit, inc);
}

/**
 * Build this exercise's per-session progression history from the full workout
 * log — one entry per completed session, most-recent-first, each with the
 * heaviest working set's weight (in display unit) and the max reps achieved at
 * that weight. Grouped by exercise NAME (matching the training-insights
 * plateau engine), so it reads the same progression the dashboard insights do.
 */
// buildExerciseSessions + computeOverloadNudge moved to the pure, tested
// js/core/features/progression.js (Phase 5.7.3). Imported at the top of this
// file; call sites unchanged.

/**
 * AU-10(a) / AU-11 — seed rows from the target instead of copying the last
 * session when that session was skipped as light, or the target came from an
 * earlier session. Keeps rows, card and coach on one number.
 */
/**
 * How many working rows the plan asks for, or null when nothing planned this
 * slot — a freestyle session, or an exercise added / swapped in mid-workout
 * (its `sets` is the library default, not a target). Read after a week's
 * set delta has moved `exercise.sets`, so a reseed keeps the delta.
 */
function plannedSetCount(exercise) {
    if (AppState.savedData?.isFreestyle || exercise?._addedLive) return null;
    const n = Number(exercise?.sets);
    return n > 0 ? n : null;
}

function seedFromTarget(exercise, lastSession) {
    const p = exercise?._progression;
    if (!p) return false;
    if (p.warning === 'light-session' && p.fromSession) return true;
    const skipped = exercise._progressionSessions?.lightSkipped || [];
    return !!lastSession?.date && skipped.some(x => x.date === lastSession.date);
}

/** Is this a lift that's meaningless without a weight? Not bodyweight, holds or cardio. */
function needsWeight(exercise) {
    if (isBodyweightExercise(exercise)) return false;
    const name = getExerciseName(exercise);
    const lib = (AppState.exerciseDatabase || []).find(e => (e.name || e.machine) === name);
    const type = String(exercise.equipmentType || lib?.equipmentType || '').toLowerCase();
    return ['machine', 'cable', 'dumbbell', 'barbell', 'kettlebell'].includes(type);
}

/**
 * The plan changed this exercise and it has never been done: say how to start.
 * Only once the look-up has come back empty, and gone after the first set.
 */
function newExerciseNote(exercise, idx) {
    if (exercise?._noHistory !== true) return '';
    const rows = AppState.savedData?.exercises?.[`exercise_${idx}`]?.sets || [];
    if (rows.some(s => s?.completed)) return '';
    if (!exercise.rotatedAt && exercise._inPlanAs === undefined) {
        // First time ever, and nothing to suggest: say how to choose, once per lift.
        if (!needsWeight(exercise) || rows.some(s => s?.weight)) return '';
        return `
        <div class="aw-last aw-last--new">
            <i class="fas fa-seedling" aria-hidden="true"></i>
            <div class="aw-last__info">First time here. Pick a weight you could lift 2 or 3 more times.</div>
        </div>`;
    }
    const lib = findInLibrary(getExerciseName(exercise), AppState.exerciseDatabase || []);
    const like = lib?.extra ? lib.like : '';
    return `
        <div class="aw-last aw-last--new">
            <i class="fas fa-seedling" aria-hidden="true"></i>
            <div class="aw-last__info">New for you${like ? `, like ${escapeHtml(like)}` : ''}. Start light and stop with two or three left in the tank.</div>
        </div>`;
}

/** It hurt last time: ask once how the next morning was. */
function renderHurtQuestion(exercise, idx) {
    const h = toAskAbout(painNotesNow(), getExerciseName(exercise), AppState.getTodayDateString());
    if (!h) return '';
    return `
        <div class="aw-last aw-last--new aw-hurt">
            <div class="aw-last__info">This hurt last time, ${h.score} out of 10. Was it worse the next morning?</div>
            <button class="btn btn-secondary btn-sm" onclick="awNextMorning(${idx}, false)">No</button>
            <button class="btn btn-secondary btn-sm" onclick="awNextMorning(${idx}, true)">Yes</button>
        </div>`;
}

function renderLastSessionCard(exerciseName, idx) {
    // Check if we have cached last session data on the exercise
    const exercise = AppState.currentWorkout.exercises[idx];
    const lastDefaults = exercise._lastSessionSets;
    if (!lastDefaults || lastDefaults.length === 0) return newExerciseNote(exercise, idx);

    const daysLabel = formatRelative(exercise._lastSessionDate, { dense: true });

    // Convert each set's weight to the user's display unit so a kg-logged
    // session shows correctly when the user is now in lb mode (and vice versa).
    const displayUnit = AppState.exerciseUnits?.[idx] || AppState.globalUnit || 'lbs';

    // Plate-relative on base-weight gear: history stores totals, but the
    // number the user needs at the rack is what to load (8/12 report). The
    // nudge uses the same plate-relative sets so "+10" lands on 280, not 390.
    const cardEquip = gearFor(idx);
    // `base` stays in the doc's own unit (the nudge below takes base + baseUnit);
    // a legacy total loses the base in the SET's unit.
    const base = (!isBodyweightExercise(exercise) && cardEquip?.baseWeight > 0) ? cardEquip.baseWeight : 0;
    const plateSets = base > 0
        ? lastDefaults.map(s => {
            // getLastSessionDefaults already returns the typed plate load for
            // sets that recorded one; only legacy totals need the base removed.
            const alreadyPlates = typeof s._plateWeight === 'number' && s._equipBaseWeight > 0;
            const setBase = equipBaseIn(cardEquip, s.originalUnit || 'lbs');
            return alreadyPlates ? s : { ...s, weight: Math.max(0, (s.weight || 0) - setBase) };
        })
        : lastDefaults;

    const own = ownWeight(exercise, cardEquip);
    const added = plateSets.some(s => s.weight > 0);
    const summary = plateSets.map(s => {
        const w = s.weight || 0;
        const r = s.reps || 0;
        const from = s.originalUnit || 'lbs';
        const dw = w > 0 ? convertWeight(w, from, displayUnit) : 0;
        return own && !dw ? `${r}` : `${r}×${withPinned(dw, cardEquip, displayUnit)}`;
    }).join(' · ');
    const unitTag = base > 0 ? `${unitLabel(displayUnit)} plates`
        : own ? (added ? `${unitLabel(displayUnit)} added` : 'reps, body weight') : unitLabel(displayUnit);

    // Overload nudge — only for weighted lifts (a bodyweight "try +5" is noise),
    // and never off a different machine's numbers.
    //   · Deload session (AP-7): the deload line, from every entry path — the
    //     smart nudge carries it; the fallback is computed here, never "Beat it".
    //   · Other adjusted session (heavy week): no generic bump advice — the
    //     adjustment set today's targets and the two would conflict.
    //   · Base-weight gear: the multi-session nudge is plate-relative when the
    //     last session recorded its plate load; with legacy totals the same
    //     stall ladder runs on plate-relative weights (AU-3 — the single-
    //     session "Beat it — try N" fallback is gone).
    //   · No nudge yet (autofill hasn't landed, or history couldn't load):
    //     show nothing rather than a guess outside the ladder.
    const intent = intentFor(exercise, AppState.savedData?.sessionIntent || null);
    const lastPlatesKnown = plateSets.length > 0
        && plateSets.every(s => typeof s._plateWeight === 'number' && s._equipBaseWeight > 0);
    let nudge;
    if (isBodyweightExercise(exercise) || exercise._lastSessionOtherMachine) {
        nudge = null;
    } else if (intent?.mode === 'deload') {
        nudge = (base > 0 && !lastPlatesKnown ? null : exercise._overloadNudge)
            || deloadLineFor(plateSets, displayUnit, exercise, intent);
    } else if (AppState.savedData?.sessionLabel) {
        nudge = null;
    } else if (base > 0) {
        nudge = (lastPlatesKnown && exercise._overloadNudge) || plateRelativeNudge(exercise._progressionSessions, {
            base, baseUnit: cardEquip?.baseWeightUnit || 'lbs', unit: displayUnit,
            repTarget: exercise.defaultReps || exercise.reps || null,
            inc: exercise._progressionInc || weightIncrement(displayUnit, displayUnit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs),
            intent,
        });
    } else {
        nudge = exercise._overloadNudge || null;
    }
    // They said what to do themselves: that's the line, not ours.
    const note = exercise._lastSessionOtherMachine ? '' : (exercise._lastNote || '').trim();
    if (exercise._noteStart) nudge = null;
    if (nudge) nudge = nudge.replace(/\blbs\b/g, 'lb');
    const noteHtml = note ? `<div class="aw-last__note"><i class="fas fa-pen" aria-hidden="true"></i> You wrote: “${escapeHtml(note)}”</div>` : '';
    const nudgeHtml = nudge
        ? `<div class="aw-last__nudge"><i class="fas fa-bolt" aria-hidden="true"></i> ${nudge}</div>`
        : '';

    // History that came from a DIFFERENT machine (the strict match fell back
    // to name-only) says so. Unlabeled, a freshly created machine showed its
    // predecessor's numbers as its own — "it loaded my old equipment with it"
    // (9/29).
    // Same-machine is the matcher's call (id first, then name) — a machine
    // renamed in quick-edit matches by id and must not read "from Old Name"
    // (AP-3).
    const fromEquip = exercise._lastSessionEquipment || '';
    const fromTag = fromEquip && exercise._lastSessionOtherMachine
        ? ` · from ${escapeHtml(fromEquip)}`
        : '';

    // One read-only fact, one tap target: the whole row opens the exercise's
    // progress detail. The unit pill (duplicate of the sets-header toggle) and
    // the cross-equipment info glyph earned their keep less than the calm.
    // ?debug overlay (AP-2): screenshot this line when card and rows disagree.
    const dbg = Config.DEBUG_MODE ? exercise._autofillDebug : null;
    const debugHtml = dbg
        ? `<div class="aw-last__debug">${escapeHtml([
            dbg.tier || 'no history',
            dbg.sameMachine ? 'same machine' : 'other machine',
            `query=${dbg.query || '—'}`,
            `from=${dbg.from || '—'}`,
            `seeded=${dbg.seeded}/${dbg.total} (${dbg.source})`,
            `intent=${dbg.intent}${dbg.recovery ? ' · src deload' : ''}`,
            `gen=${dbg.gen}`,
            dbg.trigger,
        ].join(' · '))}</div>`
        : '';

    return `
        <button type="button" class="aw-last" onclick="showExerciseDetail('${escapeJsArg(exerciseName)}')"
                aria-label="View ${escapeAttr(exerciseName)} progress">
            <i class="fas fa-history" aria-hidden="true"></i>
            <div class="aw-last__info">
                <div class="aw-last__val">Last: ${summary} ${unitTag}${daysLabel ? ` · ${daysLabel}` : ''}${fromTag}</div>
                ${noteHtml}
                ${nudgeHtml}
                ${debugHtml}
            </div>
            <i class="fas fa-chevron-right aw-last__chev" aria-hidden="true"></i>
        </button>
        ${nudge ? pinnedPlatesHTML(exercise, idx, displayUnit) : ''}
    `;
}

/** At the top of the stack: a plate to pin on, in one tap. */
function pinnedPlatesHTML(exercise, idx, unit) {
    const sets = AppState.savedData?.exercises?.[`exercise_${idx}`]?.sets || [];
    if (!exercise._progression?.fullStack || !sets.some(s => s && !s.completed && !s._userEdited)) return '';
    const on = sets.find(s => s?._pinned && !s.completed)?._pinned || 0;
    return `<div class="chips aw-pins" role="group" aria-label="Pin a plate on">${PINNED[unit === 'kg' ? 'kg' : 'lbs'].map(p =>
        `<button type="button" class="chip chip--sm${on === p ? ' active' : ''}" aria-pressed="${on === p}" onclick="awPinPlate(${idx}, ${on === p ? 0 : p})">+${p} ${unitLabel(unit)}</button>`).join('')}</div>`;
}

export function awPinPlate(idx, plate) {
    const saved = AppState.savedData?.exercises?.[`exercise_${idx}`];
    const unit = AppState.exerciseUnits?.[idx] || AppState.globalUnit || 'lbs';
    const eq = gearFor(idx);
    const max = stackOf(eq, unit);
    if (!saved?.sets || !max) return;
    saved.sets = pinPlate(saved.sets, max, plate, unit);
    // Pinning a plate on says the stack really ends there.
    if (plate && eq.stackMax.from !== 'you') keepStack(eq, { weight: max, unit });
    haptic('tap');
    debouncedSaveWorkoutData(AppState);
    renderAll();
}

/** Remember how much this machine holds: at once on this screen, then in their machines. */
function keepStack(eq, { weight, unit }) {
    const doc = (AppState._cachedEquipment || []).find(e => e.id === eq?.id);
    if (!doc || doc.baseWeight > 0) return;
    const stackMax = { weight, unit: unit === 'kg' ? 'kg' : 'lbs', from: 'you' };
    if (doc.stackMax?.from === 'you' && doc.stackMax.weight === weight && doc.stackMax.unit === stackMax.unit) return;
    doc.stackMax = stackMax;
    saveOnMachine(mgr => mgr.updateEquipment(doc.id, { stackMax }));
}

/** Save something about a machine mid-workout. The list this screen reads from stays: saving drops it. */
async function saveOnMachine(save) {
    const list = AppState._cachedEquipment;
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        await save(new FirebaseWorkoutManager(AppState));
    } catch (e) {
        console.error('❌ Saving it on the machine failed:', e);
    } finally {
        AppState._cachedEquipment ||= list;
    }
}

/**
 * Form video viewer: a fullscreen overlay around videoPlayerHtml(), which
 * decides how each link plays. Closes on backdrop tap, ESC, or the close button.
 */
export function awShowFormVideo(url, exerciseName) {
    if (!url) return;
    // Strip any existing video overlay first so rapid taps don't stack.
    document.getElementById('aw-form-video-overlay')?.remove();

    const player = videoPlayerHtml(url, exerciseName);
    if (!player) {
        showNotification('No form video available', 'info', 1500);
        return;
    }

    const overlay = document.createElement('div');
    overlay.id = 'aw-form-video-overlay';
    overlay.className = 'aw-form-video-overlay';
    overlay.innerHTML = `
        <div class="aw-form-video">
            <div class="aw-form-video__header">
                <div class="aw-form-video__title">${escapeHtml(exerciseName || 'Form video')}</div>
                <button class="aw-form-video__close" onclick="awCloseFormVideo()" aria-label="Close">
                    <i class="fas fa-times"></i>
                </button>
            </div>
            ${player}
        </div>
    `;
    // Backdrop click (outside the .aw-form-video card) closes the viewer.
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) awCloseFormVideo();
    });
    // ESC closes too — common iOS gesture for "back out of this".
    const onKey = (e) => {
        if (e.key === 'Escape') awCloseFormVideo();
    };
    document.addEventListener('keydown', onKey);
    overlay.dataset.keyHandler = '1';
    overlay._onKey = onKey;

    document.body.appendChild(overlay);
    requestAnimationFrame(() => overlay.classList.add('aw-form-video-overlay--show'));
}

export function awCloseFormVideo() {
    const overlay = document.getElementById('aw-form-video-overlay');
    if (!overlay) return;
    if (overlay._onKey) document.removeEventListener('keydown', overlay._onKey);
    overlay.classList.remove('aw-form-video-overlay--show');
    setTimeout(() => overlay.remove(), 200);
}

// ===================================================================
// SET ROWS
// ===================================================================

function ensurePersistentSets(idx, targetSets) {
    const key = `exercise_${idx}`;
    if (!AppState.savedData.exercises[key]) {
        AppState.savedData.exercises[key] = { sets: [] };
    }
    const persistent = AppState.savedData.exercises[key];
    if (!persistent.sets) persistent.sets = [];
    while (persistent.sets.length < targetSets) {
        persistent.sets.push({ reps: null, weight: null, completed: false });
    }
    return persistent;
}

/**
 * "Beat last time" badge for a completed set vs the same-index set from last
 * session. Weights are normalized to lbs before comparing so a kg-logged
 * session still compares correctly against a lb one. Returns { label } when
 * the set beat last time (heavier, or same weight for more reps), else null —
 * matched and below sets get no badge (celebrate the win, don't nag the rest).
 * Pure + self-contained (kept in this file, not a cross-module export — prod
 * pins JS for a year); logic mirrored in tests/unit/beat-last-session.test.js.
 */
function beatBadgeFor(set, lastSet, displayUnit) {
    if (!set || !lastSet) return null;
    const curW = set.weight, curR = set.reps;
    const lastW = loggedTotal(lastSet), lastR = lastSet.reps;
    if (!curW || !curR || !lastW || !lastR) return null;
    const cw = convertWeight(curW, set.originalUnit || 'lbs', 'lbs');
    const lw = convertWeight(lastW, lastSet.originalUnit || 'lbs', 'lbs');
    const EPS = 0.6; // ~½ kg rounding tolerance
    if (cw > lw + EPS) {
        const now = convertWeight(curW, set.originalUnit || 'lbs', displayUnit);
        const then = convertWeight(lastW, lastSet.originalUnit || 'lbs', displayUnit);
        const dw = Math.round((now - then) * 10) / 10;
        return { label: `▲ +${dw}` };
    }
    if (Math.abs(cw - lw) <= EPS && curR > lastR) {
        const dr = curR - lastR;
        return { label: `▲ +${dr} rep${dr > 1 ? 's' : ''}` };
    }
    return null;
}

/**
 * A machine's bar/base weight in `unit`. The equipment doc stores it in its
 * own baseWeightUnit (absent on older docs = lb), and a set's total is in the
 * SET's unit — adding the raw number made a 20 kg bar add 20 to a pound
 * total, not 44.1 (Dec 2026). Every place that adds or removes the base goes
 * through here so the screen and the saved total agree. Exported for tests.
 */
export function equipBaseIn(equipDoc, unit) {
    const b = Number(equipDoc?.baseWeight) || 0;
    if (!(b > 0)) return 0;
    const norm = (u) => (u === 'kg' ? 'kg' : 'lbs');
    const from = norm(equipDoc.baseWeightUnit);
    const to = norm(unit);
    return from === to ? b : convertWeight(b, from, to);
}

// `baseWeight` (> 0 only for plate-loaded gear with a recorded bar/base) makes
// the weight column show what's ON the machine, not the stored total. Storage
// stays total (PRs/volume/history compare like-for-like); only display and the
// entered→stored conversion in awToggleSet are plate-relative. 8/12 report:
// "machine base is 90, I did 270 — show me 270 next week, not 380".
function buildSetRows(exercise, idx, savedEx, unit, baseEquipDoc = null) {
    const targetSets = exercise.sets || 3;
    const persistent = ensurePersistentSets(idx, targetSets);
    const sets = persistent.sets;

    let hasAutofill = false;
    let currentSetIdx = sets.findIndex(s => !s.completed);
    if (currentSetIdx < 0) currentSetIdx = sets.length;

    const unitLabel = unit || 'lbs';
    const own = ownWeight(exercise, gearFor(idx));
    const rpeSetIdx = AppState.settings?.trackRpe ? rpePromptSetIndex(sets) : -1;

    const rows = sets.map((set, si) => {
        const isCurrent = si === currentSetIdx;
        const isAutofill = !set.completed && !set._userEdited && (set.weight != null || set.reps != null);
        if (isAutofill) hasAutofill = true;

        const classes = ['aw-set-row'];
        if (set.completed) classes.push('done');
        if (isCurrent) classes.push('current');

        // "Beat last time" — for a completed set, compare to the same-index set
        // from last session and flag a green ▲ badge when the user out-lifted
        // it. Nothing for matched/below sets: surface the win, don't nag.
        const lastSet = set.completed ? exercise._lastSessionSets?.[si] : null;
        const beat = beatBadgeFor(set, lastSet, unitLabel);
        if (beat) classes.push('aw-set-row--beat');
        const beatBadge = beat
            ? `<span class="aw-set-row__beat" aria-label="Beat last session">${beat.label}</span>`
            : '';

        // RPE row (opt-in via settings.trackRpe) — effort chips under the
        // heaviest completed working set only (AP-22: the fatigue rule reads
        // the top set; one tap per exercise), plus any set already rated.
        // Rendered as a sibling of the set row so the set grid and
        // awToggleSet's row indexing are untouched.
        const showRpe = !!AppState.settings?.trackRpe && set.completed && (si === rpeSetIdx || set.rpe != null);
        const rpeRow = showRpe
            ? `<div class="aw-rpe-row">
                <span class="aw-rpe-row__label">Effort${exercise._rpeTarget ? ` · aim ${exercise._rpeTarget}` : ''}</span>
                ${[6, 7, 8, 9, 10].map(v => `<button class="aw-rpe-chip${set.rpe === v ? ' active' : ''}" onclick="awSetRpe(${idx}, ${si}, ${v})" aria-label="Effort ${v} of 10">${v}</button>`).join('')}
            </div>`
            : '';

        // Placeholder shows the autofill / last-session weight for an un-edited
        // set, but it must be converted to the current display unit — otherwise
        // a 154 lbs autofill looks like "154" in a kg-mode field, which (a)
        // misleads the user and (b) gets captured as 154 kg if they hit check
        // without typing.
        const displayWeight = (raw) => {
            if (raw == null) return raw;
            const from = set.originalUnit || unitLabel;
            if (from === unitLabel) return Math.round(raw * 10) / 10;
            return convertWeight(raw, from, unitLabel);
        };
        // Plate-relative view (AP-4 / D6): see set-seeding#plateRelativeDisplay.
        // The base in THIS set's unit — the total it comes off is stored in it.
        const baseWeight = baseEquipDoc ? equipBaseIn(baseEquipDoc, set.originalUnit || unitLabel) : 0;
        const weightShown = displayWeight(plateRelativeDisplay(set, baseWeight));
        const weightVal = set._userEdited || set.completed ? (weightShown ?? '') : '';
        const repsVal = set._userEdited || set.completed ? (set.reps ?? '') : '';
        const onlyBody = own && !(weightShown > 0);
        const weightPlaceholder = onlyBody ? ONLY_BODY : !set._userEdited && !set.completed && weightShown != null ? weightShown : unitLabel;
        const repsPlaceholder = !set._userEdited && !set.completed && set.reps != null ? set.reps : 'reps';

        // 5.7.3 — ↑ marker on an earned-bump suggestion (until the user edits it).
        const suggestBump = set._suggested && !set._userEdited && !set.completed;
        const lighter = !!set._adjusted && !set._userEdited && !set.completed;
        const suggestMarker = suggestBump
            ? '<span class="aw-set-row__suggest" aria-label="Suggested progression — heavier than last time" title="Suggested — you hit your reps last time">↑</span>'
            : lighter
                ? `<span class="aw-set-row__suggest aw-set-row__suggest--lighter" aria-label="${set._adjusted === 'deload' ? 'Lighter week — lighter than last time' : 'Back-off — lighter than last time'}" title="${set._adjusted === 'deload' ? 'Lighter week — lighter than last time' : 'Back-off — drop and rebuild'}">↓</span>`
                : '';

        return `
            <div class="${classes.join(' ')}" data-ex-idx="${idx}" data-set-idx="${si}">
                <div class="aw-set-row__num">${si + 1}</div>
                <input class="aw-set-row__input ${isAutofill ? 'autofill' : ''} ${set.completed ? 'done-val' : ''}"
                       type="number" inputmode="numeric"
                       data-field="reps"
                       value="${repsVal}"
                       placeholder="${repsPlaceholder}"
                       ${set.completed ? 'readonly' : ''}
                       onfocus="this.select()"
                       onchange="awUpdateSet(${idx}, ${si}, 'reps', this.value)">
                <input class="aw-set-row__input ${isAutofill ? 'autofill' : ''} ${set.completed ? 'done-val' : ''}"
                       type="number" inputmode="decimal" step="0.5"
                       data-field="weight" ${own ? 'data-own' : ''}
                       value="${onlyBody ? '' : weightVal}"
                       placeholder="${weightPlaceholder}"
                       ${set.completed ? 'readonly' : ''}
                       onfocus="this.select()"
                       onchange="awUpdateSet(${idx}, ${si}, 'weight', this.value)">
                <button class="aw-set-row__check ${set.completed ? 'done' : ''}"
                        onclick="awToggleSet(${idx}, ${si})"
                        aria-label="${set.completed ? 'Unmark set' : 'Mark set complete'}">
                    <i class="${set.completed ? 'fas fa-check' : 'far fa-circle'}" aria-hidden="true"></i>
                </button>
                ${beatBadge}${suggestMarker}
            </div>
            ${rpeRow}
            ${weightAskFor(idx, si, set)}
        `;
    }).join('');

    return { html: rows, hasAutofill };
}

/**
 * Bodyweight exercise set rows: only Reps input + computed Total/rep (read-only)
 */
// ===================================================================
// EXERCISE MENU
// ===================================================================

/** The person's own saved workout behind this session, or null (freestyle, built-in). */
export function savedWorkoutNow() {
    const id = AppState.savedData?.templateId;
    if (!id || AppState.savedData?.templateIsDefault || AppState.savedData?.isFreestyle) return null;
    const t = (AppState.workoutPlans || []).find(x => x.id === id);
    return t && !t.isDefault && !t._isDefault && Array.isArray(t.exercises) ? t : null;
}

/** This exercise's row in that workout, found by name. */
export function savedRowOf(exercise) {
    if (!exercise || exercise._inPlanAs === false) return null;
    const name = nameInPlan(exercise).toLowerCase();
    return savedWorkoutNow()?.exercises.find(r => getExerciseName(r).toLowerCase() === name) || null;
}

function renderExerciseMenu(idx) {
    const exercise = AppState.currentWorkout.exercises[idx];
    const savedEx = AppState.savedData?.exercises?.[`exercise_${idx}`] || {};
    const group = savedEx.group || exercise.group;

    // Occasional-use actions demoted here from standing buttons: form video
    // (was a hero icon), machine settings + equipment quick-edit (were extra
    // tap targets on the equipment line).
    const exName = getExerciseName(exercise);
    const equipName = savedEx.equipment || exercise.equipment || null;
    const equipId = savedEx.equipmentId || exercise.equipmentId || null;
    const eq = getEquipmentDoc(equipName, equipId);
    // The guide's animation replaces the library's default video. A machine's own
    // video stays.
    const replaced = exercise._formVideoIsDefault && guideFor(exName)?.clip;
    const videoUrl = replaced ? null : exercise._formVideoUrl || null;
    // With no machine line on the screen, this is the way in.
    const trackLink = equipName ? null : machinePrompt(exercise, AppState.exerciseDatabase).link;
    // The library's default can show a different machine, so it's never named as this one's.
    const videoTitle = exercise._formVideoIsDefault ? `${exName} — general example` : equipName || exName;
    const planRow = exercise._inPlanAs === undefined ? savedRowOf(exercise) : null;

    return `
        <div class="aw-ex-menu">
            ${guideFor(exName) ? `
            <button class="aw-ex-menu__item" onclick="awCloseMenus(); awShowGuide(${idx});">
                <i class="fas fa-list-ol"></i> How to do it
            </button>` : ''}
            ${videoUrl ? `
            <button class="aw-ex-menu__item" onclick="awShowFormVideo('${escapeJsArg(videoUrl)}', '${escapeJsArg(videoTitle)}'); awCloseMenus();">
                <i class="fas fa-play-circle"></i> ${exercise._formVideoIsDefault ? 'General example video' : 'This machine\'s video'}
            </button>` : ''}
            ${eq?.id ? `
            <button class="aw-ex-menu__item" onclick="awCloseMenus(); awOpenSettingsSheet(${idx});">
                <i class="fas fa-sliders-h"></i> Machine settings
            </button>` : ''}
            ${equipName ? `
            <button class="aw-ex-menu__item" onclick="awCloseMenus(); awQuickEditEquipment(${idx}, '${escapeJsArg(equipName)}');">
                <i class="fas fa-ellipsis-h"></i> Edit machine
            </button>` : ''}
            ${guideFor(exName) || videoUrl || equipName || eq?.id ? '<div class="aw-ex-menu__divider"></div>' : ''}
            <button class="aw-ex-menu__item" onclick="awSomethingElse(${idx})">
                <i class="fas fa-exchange-alt"></i> Swap exercise
            </button>
            ${planRow ? `
            <button class="aw-ex-menu__item" onclick="awKeepInPlan(${idx})" aria-pressed="${planRow.keep === true}">
                <i class="fas fa-thumbtack"></i> ${planRow.keep ? 'Stop keeping it in my plan' : 'Keep this in my plan'}
            </button>` : ''}
            ${trackLink ? `
            <button class="aw-ex-menu__item" onclick="awCloseMenus(); awOpenEquipmentSheet(${idx});">
                <i class="fas fa-cog"></i> ${trackLink}
            </button>` : ''}
            ${(savedEx.sets?.length || 0) > 1 ? `
            <button class="aw-ex-menu__item danger" onclick="awCloseMenus(); awRemoveSet(${idx});">
                <i class="fas fa-minus"></i> Remove last set
            </button>` : ''}
            <div class="aw-ex-menu__divider"></div>
            ${group
                ? `<button class="aw-ex-menu__item" onclick="awUnlinkSuperset(${idx})"><i class="fas fa-unlink"></i> Unlink from superset</button>`
                : ''
            }
            <button class="aw-ex-menu__item danger" onclick="awDeleteExercise(${idx})">
                <i class="fas fa-trash"></i> Remove exercise
            </button>
        </div>
    `;
}

// ===================================================================
// SUPERSET MODE
// ===================================================================

function renderSupersetMode(pairedExercises, groupId) {
    const stacked = pairedExercises.map(({ ex, idx, saved }, pi) => {
        const isActive = idx === currentExerciseIdx;
        const exName = getExerciseName(ex);
        const completedSets = (saved.sets || []).filter(s => s.completed).length;
        const totalSets = ex.sets || 3;
        const nextSetLabel = completedSets >= totalSets ? 'Done' : `Set ${completedSets + 1} of ${totalSets}`;

        if (isActive) {
            return `
                <div class="aw-ss-ex active">
                    <div class="aw-ss-ex__head">
                        <div class="aw-ss-ex__num">${groupId}${pi + 1}</div>
                        <div class="aw-ss-ex__name">${escapeHtml(exName)}</div>
                        <span class="aw-ss-ex__meta">${nextSetLabel}</span>
                    </div>
                    ${renderExerciseView(ex, idx, saved)}
                </div>
            `;
        } else {
            return `
                <div class="aw-ss-ex" onclick="awJumpTo(${idx})">
                    <div class="aw-ss-ex__head">
                        <div class="aw-ss-ex__num">${groupId}${pi + 1}</div>
                        <div class="aw-ss-ex__name">${escapeHtml(exName)}</div>
                        <span class="aw-ss-ex__meta">${nextSetLabel}</span>
                    </div>
                    <div class="aw-ss-pending">${completedSets}/${totalSets} sets done · tap to switch</div>
                </div>
            `;
        }
    }).join('');

    return `
        <div class="aw-superset-banner">
            <i class="fas fa-link"></i>
            Superset ${groupId} · alternate between these
            <button class="aw-superset-banner__unlink" onclick="awUnlinkSupersetGroup('${escapeJsArg(groupId)}')">Unlink</button>
        </div>
        ${stacked}
    `;
}

// ===================================================================
// FOOTER
// ===================================================================

function renderFooter() {
    const exercises = AppState.currentWorkout.exercises;

    const setsDone = exercises.map((_, i) => {
        const sets = AppState.savedData?.exercises?.[`exercise_${i}`]?.sets;
        return !!sets && sets.length > 0 && sets.every(s => s.completed);
    });
    const mode = footerMode({
        isFreestyle: AppState.savedData?.isFreestyle === true,
        setsDone,
        started: exercises.map((_, i) =>
            !!AppState.savedData?.exercises?.[`exercise_${i}`]?.sets?.some(s => s.completed)),
        currentIdx: currentExerciseIdx,
    });
    const next = `<button class="aw-footer__next" onclick="awNextExercise()">
                Next exercise <i class="fas fa-arrow-right"></i>
            </button>`;

    // Adding as you go: there's no list to run out of, so the big button offers
    // the next exercise and Finish stays beside it. "All" is in the ⋮ menu.
    if (mode === 'next-or-finish' || mode === 'add-or-finish') {
        return `
        <div class="aw-footer">
            <button class="aw-footer__list-btn" onclick="awFinishWorkout()">
                <i class="fas fa-flag-checkered"></i> Finish
            </button>
            ${mode === 'next-or-finish' ? next : `<button class="aw-footer__next" onclick="awAddExercise()">
                <i class="fas fa-plus"></i> Add next exercise
            </button>`}
        </div>
    `;
    }

    // Saved workouts: "Finish" shows the moment EVERY exercise has all its sets
    // completed, not just on the last exercise. Finishing earlier lives in the
    // ⋮ menu and the "All" sheet.
    return `
        <div class="aw-footer">
            <button class="aw-footer__list-btn" onclick="awOpenJumpSheet()">
                <i class="fas fa-list"></i> All
            </button>
            ${mode === 'finish' ? `<button class="aw-footer__next finish" onclick="awFinishWorkout()">
                <i class="fas fa-flag-checkered"></i> Finish workout
            </button>` : next}
        </div>
    `;
}

// ===================================================================
// ACTIONS — Set completion, navigation, menus
// ===================================================================

export function awJumpTo(idx) {
    exerciseMenuOpen = false;
    workoutMenuOpen = false;
    setExerciseIdx(idx);
    // Saved so a reload comes back here too, not just a trip to Home.
    debouncedSaveWorkoutData(AppState);
    renderAll();
}

export function awNextExercise() {
    const exercises = AppState.currentWorkout.exercises;
    const isComplete = (i) => {
        const ex = AppState.savedData?.exercises?.[`exercise_${i}`];
        const sets = ex?.sets;
        return sets && sets.length > 0 && sets.every(s => s.completed);
    };

    // Prefer the next sequential incomplete exercise. Falls through to wrap
    // around when the user did the last exercise first — without this, they'd
    // be stuck on the last index forever because idx+1 is out of bounds.
    for (let i = currentExerciseIdx + 1; i < exercises.length; i++) {
        if (!isComplete(i)) { awJumpTo(i); return; }
    }
    for (let i = 0; i < currentExerciseIdx; i++) {
        if (!isComplete(i)) { awJumpTo(i); return; }
    }

    // Everything's complete — the footer should have flipped to "Finish
    // workout" but defend against stale state by jumping forward if we can.
    if (currentExerciseIdx < exercises.length - 1) {
        awJumpTo(currentExerciseIdx + 1);
    }
}

// Sets already celebrated this session, keyed by exercise+equipment+weight+reps
// so two sets at the same new top weight in one workout don't double-fire (PRs
// are only persisted at workout completion, so prData can't self-suppress
// mid-session).
const _prCelebrated = new Set();

/**
 * B3 — live PR moment. On a completed working set, check it against the user's
 * stored PRs (recorded pre-workout) and fire an immediate haptic + toast when
 * it's a new max-weight or max-reps PR. Detection only — the set is still
 * recorded normally at workout completion. Fire-and-forget (async PR load) so
 * it never blocks the log-a-set path. Skips 'first' (first-ever attempt isn't
 * beating anything) and 'maxVolume' (fires too often to feel earned).
 */
async function maybeCelebratePR(exercise, set, equipName, equipId = null) {
    try {
        if (!set || !set.reps || !set.weight) return;
        if ((set.type || 'working') === 'warmup') return;
        const exName = getExerciseName(exercise) || exercise?.name || exercise?.machine || null;
        if (!exName) return;
        const total = set.weight; // already includes base/BW weight at this point
        const key = `${exName}__${equipName || ''}__${Math.round(total * 10) / 10}__${set.reps}`;
        if (_prCelebrated.has(key)) return;

        const { PRTracker } = await import('../features/pr-tracker.js');
        await PRTracker.loadPRData?.();
        // Pass the stable id — the PR store is id-keyed, so a name-only lookup
        // reads null for id-keyed machines and the celebration silently dies.
        const unit = set.originalUnit || AppState.globalUnit || 'lbs';
        const pr = PRTracker.checkForNewPR(exName, set.reps, total, equipName, equipId, unit);
        if (pr?.isNewPR && (pr.prType === 'maxWeight' || pr.prType === 'maxReps')) {
            _prCelebrated.add(key);
            haptic('pr');
            const what = pr.prType === 'maxWeight' ? 'Weight PR' : 'Rep PR';
            showNotification(`${what}! ${formatSet({ reps: set.reps, weight: total, originalUnit: unit }, unit, { effort: false })}`, 'success', 3500);
        }
    } catch (e) {
        debugLog('live PR check failed', e);
    }
}

// The one question about a set on screen, on its weight or reps: { row, set, problem }. The set itself is
// kept, so a moved or replaced row can't show another set's question.
let _weightAsk = null;

function weightAskFor(idx, setIdx, set) {
    if (!_weightAsk || _weightAsk.set !== set || !set.completed) return '';
    const saved = AppState.savedData?.exercises?.[`exercise_${idx}`];
    const ex = AppState.currentWorkout?.exercises?.[idx];
    const doc = getEquipmentDoc(saved?.equipment || ex?.equipment || null, saved?.equipmentId || ex?.equipmentId || null);
    return weightAskHTML(idx, setIdx, _weightAsk.problem, { onMachine: isMachine(doc), inTotal: set._equipBaseWeight > 0 });
}

/** After a set is ticked and saved: do its weight and reps look like a slip? Never blocks logging.
 *  Resolves true when it asked. */
async function maybeAskWeight(exerciseIdx, exName, machine, set) {
    try {
        if (!exName || set.weightOk) return;
        const { weight, reps } = set;
        const workouts = await loadAllWorkouts(AppState);
        if (!set.completed || set.weight !== weight || set.reps !== reps) return; // changed while we looked
        const sets = AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`]?.sets || [];
        const setIdx = sets.indexOf(set);
        if (setIdx < 0) return;
        const problem = setProblem({
            set,
            sessions: sessionsOn(workouts, exName, machine),
            today: sets.filter(s => s !== set && s.completed),
        });
        if (!problem) return;
        _weightAsk = { set, problem };
        // Added in place: a redraw would lose a number being typed in the next set.
        document.querySelector(`.aw-set-row[data-ex-idx="${exerciseIdx}"][data-set-idx="${setIdx}"]`)
            ?.insertAdjacentHTML('afterend', weightAskFor(exerciseIdx, setIdx, set));
        return true;
    } catch (e) {
        debugLog('Weight check failed', e);
    }
}

/** "Fix the weight" or "Fix the reps": open the set again with the cursor there. */
export function awFixWeight(exerciseIdx, setIdx, field = 'weight') {
    const set = AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`]?.sets?.[setIdx];
    if (set?.completed) awToggleSet(exerciseIdx, setIdx);
    document.querySelector(`.aw-set-row[data-ex-idx="${exerciseIdx}"][data-set-idx="${setIdx}"] [data-field="${field}"]`)?.focus();
}

/** "Use 115": the same set, ticked, with the number they meant. */
export function awUseWeight(exerciseIdx, setIdx, weight) {
    const set = AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`]?.sets?.[setIdx];
    if (!set?.completed) return;
    const unit = set.originalUnit || AppState.globalUnit || 'lbs';
    const typed = (s) => s._plateWeight ?? (s.isBodyweight && s.completed ? s.addedWeight : s.weight);
    const had = typed(set);
    if (set._plateWeight != null) {
        set._plateWeight = weight;
        set.weight = weight + (set._equipBaseWeight || 0);
    } else if (set.isBodyweight) {
        set.addedWeight = weight;
        set.weight = Math.round(((set.bodyWeight || 0) + weight) * 10) / 10;
    } else set.weight = weight;
    set.originalUnit = unit;
    // Rows below that copied the slip follow the fix.
    AppState.savedData.exercises[`exercise_${exerciseIdx}`].sets.slice(setIdx + 1).forEach(s => {
        if (!s || s.completed || s._userEdited || typed(s) !== had) return;
        s.weight = weight;
        if (s._plateWeight != null) s._plateWeight = weight;
    });
    _weightAsk = null;
    haptic('tap');
    debouncedSaveWorkoutData(AppState);
    renderAll();
    celebrateSet(exerciseIdx, set);
}

/** The PR that waited for the answer. */
function celebrateSet(exerciseIdx, set) {
    const exercise = AppState.currentWorkout?.exercises?.[exerciseIdx];
    const { name, id } = loggedMachine(AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`], exercise);
    maybeCelebratePR(exercise, set, name, id);
}

export function awWeightIsRight(exerciseIdx, setIdx) {
    const set = AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`]?.sets?.[setIdx];
    if (set) set.weightOk = true;
    _weightAsk = null;
    debouncedSaveWorkoutData(AppState);
    renderAll();
    if (set) celebrateSet(exerciseIdx, set);
}

export function awToggleSet(exerciseIdx, setIdx) {
    const key = `exercise_${exerciseIdx}`;
    if (!AppState.savedData.exercises[key]) {
        AppState.savedData.exercises[key] = { sets: [] };
    }
    const savedEx = AppState.savedData.exercises[key];
    if (!savedEx.sets) savedEx.sets = [];

    // Ensure set exists
    while (savedEx.sets.length <= setIdx) {
        savedEx.sets.push({ reps: null, weight: null, completed: false });
    }

    const set = savedEx.sets[setIdx];

    if (set.completed) {
        // UN-COMPLETE: allow user to fix mistakes
        set.completed = false;
        if (!window.editingHistoricalWorkout) { delete set.doneAt; delete set.restSec; }
        delete set.weightOk;
        if (_weightAsk?.set === set) _weightAsk = null;
        set._userEdited = true; // keep values visible after unchecking

        // Restore the user-entered weight (undo the total calculation)
        if (set.isBodyweight && set.addedWeight != null) {
            set.weight = set.addedWeight; // show just the added weight for editing
        } else if (set._plateWeight != null) {
            set.weight = set._plateWeight; // show just the plate weight for editing
        }

        // Also un-complete the exercise if it was marked complete
        savedEx.completed = false;

        haptic('tap');
    } else {
        // COMPLETE the set
        const exercise = AppState.currentWorkout.exercises[exerciseIdx];
        const isBW = isBodyweightExercise(exercise);
        const equipName = savedEx.equipment || exercise.equipment || null; // not exercise.machine — see renderExerciseView
        const equipDoc = gearFor(exerciseIdx);

        // No weight anywhere on a lift that needs one: ask once instead of
        // logging 0. A second tap means it.
        const boxes = document.querySelectorAll('.aw-sets .aw-set-row')[setIdx]?.querySelectorAll('input');
        if (boxes?.[1] && !set.weight && !(parseFloat(boxes[1].value) > 0) && exercise._weightAsked !== setIdx && needsWeight(exercise)) {
            exercise._weightAsked = setIdx;
            boxes[1].focus();
            showNotification('Add the weight you used', 'info');
            return;
        }

        // Read current input values from DOM — always Reps (0), Weight (1)
        const allRows = document.querySelectorAll('.aw-sets .aw-set-row');
        const row = allRows[setIdx];
        const currentUnit = AppState.exerciseUnits?.[exerciseIdx] || AppState.globalUnit || 'lbs';
        let userTypedWeight = false;
        if (row) {
            const inputs = row.querySelectorAll('input');
            if (inputs[0]) set.reps = parseInt(inputs[0].value, 10) || set.reps || 0;
            if (inputs[1]) {
                const typed = parseFloat(inputs[1].value);
                if (!isNaN(typed) && typed > 0) {
                    // User typed a fresh weight in the current display unit
                    set.weight = typed;
                    userTypedWeight = true;
                } else {
                    // Empty input → keep whatever set.weight already held (autofill)
                    set.weight = set.weight || 0;
                }
            }
        }
        set.completed = true;
        // When it was done: heart rate belongs to a set by its time. Not for a day put in order afterwards.
        if (!window.editingHistoricalWorkout) set.doneAt = new Date().toISOString();
        set._userEdited = true;
        _restSet = set;
        // Only stamp originalUnit = currentUnit when the user actually typed a
        // value in the current display unit. When falling back to an autofilled
        // value, preserve the autofill's own originalUnit so history conversion
        // stays correct — otherwise a 154 lbs autofill gets re-tagged as 154 kg.
        if (userTypedWeight) {
            set.originalUnit = currentUnit;
        } else if (!set.originalUnit) {
            set.originalUnit = currentUnit;
        }

        // Store the user-entered value before computing total
        const enteredWeight = set.weight || 0;

        // Bodyweight: total = BW + entered (added) weight
        if (isBW) {
            set.isBodyweight = true;
            // In the set's unit: 80 kg + 10 kg was saved as 186 kg (Dec 2026).
            set.bodyWeight = convertWeight(AppState.currentSessionBodyWeightLbs || 0, 'lbs', set.originalUnit);
            set.bodyWeightUnit = set.originalUnit;
            set.addedWeight = enteredWeight;
            set.weight = Math.round((set.bodyWeight + enteredWeight) * 10) / 10; // store the TOTAL
        }

        // Equipment with base weight: total = base + entered (plate) weight.
        // `enteredWeight` is plate weight when the user typed it (or when the
        // row was un-completed, which restores _plateWeight). An untouched
        // autofill value is a stored TOTAL from history — subtract the base
        // first, or confirming "380" re-adds 90 and logs 470 (the 8/12 confusion).
        if (!isBW && equipDoc?.baseWeight > 0) {
            // In the set's unit (stamped just above): a 20 kg bar on a lb set is 44.1.
            const baseWeight = equipBaseIn(equipDoc, set.originalUnit || currentUnit);
            const plateWeight = (userTypedWeight || set._plateWeight != null)
                ? enteredWeight
                : Math.max(0, enteredWeight - baseWeight);
            set._plateWeight = plateWeight; // remember what user typed
            set._equipBaseWeight = baseWeight;
            set.weight = plateWeight + baseWeight; // store the TOTAL
        }

        haptic('tap');

        // No last session to copy: the rows below follow this one.
        // With one, only rows it left without a weight (a machine new to you).
        const hasLast = exercise._lastSessionSets?.length > 0;
        if (!hasLast || !isBW) fillDownFrom(savedEx.sets, setIdx, { onlyBlank: hasLast });

        // B3 — live PR moment (fire-and-forget; never blocks logging), once
        // the numbers don't look like a slip: 850 for 85 is no PR.
        _weightAsk = null;
        const equipId = savedEx.equipmentId || exercise.equipmentId || null;
        maybeAskWeight(exerciseIdx, getExerciseName(exercise), { name: equipName, id: equipId }, set)
            .then(asked => { if (!asked && set.completed) maybeCelebratePR(exercise, set, equipName, equipId || equipDoc?.id || null); });

        // Check if exercise is complete (all target sets done)
        const targetSets = exercise.sets || 3;
        const completedCount = savedEx.sets.filter(s => s.completed).length;
        if (completedCount >= targetSets) {
            savedEx.completed = true;
        }

        // Superset: auto-jump to next in group
        const group = savedEx.group || exercise.group;
        if (group) {
            const nextIdx = getNextInGroup(exerciseIdx, AppState.savedData.exercises);
            const isLastInRound = isLastInGroupRound(exerciseIdx, setIdx, AppState.currentWorkout.exercises, AppState.savedData);

            // Advance currentExerciseIdx BEFORE starting rest timer so the push
            // notification names the next exercise the user will do — not the
            // one they just finished.
            if (nextIdx !== null && nextIdx !== exerciseIdx) {
                setExerciseIdx(nextIdx);
            }

            if (isLastInRound) beginRest(Config.DEFAULT_REST_TIMER_SECONDS);
            else if (restTimerDone) awRestDismiss();
        } else {
            beginRest(Config.DEFAULT_REST_TIMER_SECONDS);
        }
    }

    // Save and re-render. A ticked set never waits for the next change.
    debouncedSaveWorkoutData(AppState);
    saveWaitingWorkout();
    window.inProgressWorkout = { ...AppState.savedData, originalWorkout: AppState.currentWorkout };
    renderAll();
}

export function awUpdateSet(exerciseIdx, setIdx, field, value) {
    const key = `exercise_${exerciseIdx}`;
    if (!AppState.savedData.exercises[key]) {
        AppState.savedData.exercises[key] = { sets: [] };
    }
    const savedEx = AppState.savedData.exercises[key];
    if (!savedEx.sets) savedEx.sets = [];

    while (savedEx.sets.length <= setIdx) {
        savedEx.sets.push({ reps: null, weight: null, completed: false });
    }

    const set = savedEx.sets[setIdx];
    if (field === 'weight') {
        set.weight = parseFloat(value) || null;
    } else if (field === 'reps') {
        set.reps = parseInt(value, 10) || null;
    }
    set._userEdited = true;
    set.originalUnit = AppState.exerciseUnits?.[exerciseIdx] || AppState.globalUnit || 'lbs';

    debouncedSaveWorkoutData(AppState);
}

/**
 * Set (or clear) a completed set's RPE. Tapping the already-active value
 * clears it. Only meaningful when settings.trackRpe is on.
 */
export function awSetRpe(exerciseIdx, setIdx, value) {
    const savedEx = AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`];
    const set = savedEx?.sets?.[setIdx];
    if (!set) return;
    set.rpe = set.rpe === value ? null : value;
    debouncedSaveWorkoutData(AppState);
    renderAll();
}

export function awAddSet(exerciseIdx) {
    const key = `exercise_${exerciseIdx}`;
    if (!AppState.savedData.exercises[key]) {
        AppState.savedData.exercises[key] = { sets: [] };
    }
    const savedEx = AppState.savedData.exercises[key];
    if (!savedEx.sets) savedEx.sets = [];
    savedEx.sets.push({ reps: null, weight: null, completed: false });

    // Also update the template exercise target
    const exercise = AppState.currentWorkout.exercises[exerciseIdx];
    if (exercise) {
        exercise.sets = (exercise.sets || 3) + 1;
        // Adding back a lighter week's missing set isn't a change to the plan.
        if (exercise._weekSetDelta) exercise._weekSetDelta = weekDeltaAfterSetTap(exercise._weekSetDelta, 1);
    }

    debouncedSaveWorkoutData(AppState);
    renderAll();
}


/**
 * Remove one set (default: the last). UD-2 — reached by swiping a set row
 * left, so it removes THAT row, and the toast carries Undo instead of a
 * confirm. An exercise always keeps one set.
 */
export function awRemoveSet(exerciseIdx, setIdx = null) {
    const key = `exercise_${exerciseIdx}`;
    const savedEx = AppState.savedData.exercises?.[key];
    if (!savedEx?.sets?.length) return;
    if (savedEx.sets.length <= 1) {
        showNotification('An exercise keeps at least one set', 'info');
        return;
    }

    const at = setIdx == null || setIdx >= savedEx.sets.length ? savedEx.sets.length - 1 : setIdx;
    const [removed] = savedEx.sets.splice(at, 1);

    // Update template exercise target
    const exercise = AppState.currentWorkout.exercises[exerciseIdx];
    const targetDropped = !!(exercise && exercise.sets > 1);
    // Swiping away a build week's extra set turns the week down, not the plan
    // (11/16: every "+1" row removed, so "Update workout" would have saved 3 as 2).
    const weekDeltaBefore = exercise?._weekSetDelta;
    if (targetDropped) {
        exercise.sets--;
        if (weekDeltaBefore) exercise._weekSetDelta = weekDeltaAfterSetTap(weekDeltaBefore, -1);
    }

    debouncedSaveWorkoutData(AppState);
    renderAll();
    showNotification(`Set ${at + 1} removed`, 'info', null, {
        label: 'Undo',
        onClick: () => {
            const ex = AppState.savedData?.exercises?.[key];
            if (!ex?.sets) return;
            ex.sets.splice(Math.min(at, ex.sets.length), 0, removed);
            if (targetDropped && exercise) {
                exercise.sets++;
                if (weekDeltaBefore) exercise._weekSetDelta = weekDeltaBefore;
            }
            debouncedSaveWorkoutData(AppState);
            renderAll();
        },
    });
}

// UD-2 — swipe a set row left to remove it (the standing "Remove" button is
// gone). Bound once on the persistent #active-workout container; rows are
// re-rendered freely. touch-action: pan-y on the row keeps vertical scroll
// native, so nothing here calls preventDefault.
const SWIPE_REMOVE_PX = 72;
// A slide that starts on the reps / weight field or the ✓ has to travel
// further — still easy on purpose, never from a sideways nudge while tapping.
const SWIPE_REMOVE_FROM_CONTROL_PX = 110;

/**
 * Where a set-row swipe may start, and how far it must travel to remove.
 * Pure. The 10/27 guard refused every swipe that STARTED on an input or the ✓
 * — on a phone that's almost the whole row, leaving only the narrow set-number
 * column ("can't delete / remove a set from active workout", reported the
 * same evening). A tap never travels 72 px, so starting on a control is safe;
 * the only refusal kept is a row whose field is being typed in.
 * @returns {number|null} px to remove, or null when no swipe may start
 */
export function setSwipeThreshold({ onControl = false, typingInRow = false } = {}) {
    if (typingInRow) return null;
    return onControl ? SWIPE_REMOVE_FROM_CONTROL_PX : SWIPE_REMOVE_PX;
}

let swipeBoundTo = null;
function bindSetSwipe(container) {
    if (!container || swipeBoundTo === container) return;
    swipeBoundTo = container;
    let drag = null;
    const reset = (row) => {
        row?.classList.remove('aw-set-row--swiping');
        row?.style.removeProperty('--swipe-x');
    };
    container.addEventListener('touchstart', (e) => {
        const row = e.target.closest('.aw-set-row');
        if (!row || e.touches.length !== 1) { drag = null; return; }
        // A swipe may start anywhere on the row (see setSwipeThreshold). A
        // one-set exercise still follows the finger; awRemoveSet then says it
        // keeps one set, instead of the row silently ignoring the swipe.
        const threshold = setSwipeThreshold({
            onControl: !!e.target.closest('input, button'),
            typingInRow: document.activeElement?.closest?.('.aw-set-row') === row,
        });
        if (threshold == null) { drag = null; return; }
        drag = { row, x: e.touches[0].clientX, y: e.touches[0].clientY, dx: 0, horizontal: null, threshold };
    }, { passive: true });
    container.addEventListener('touchmove', (e) => {
        if (!drag) return;
        const dx = e.touches[0].clientX - drag.x;
        const dy = e.touches[0].clientY - drag.y;
        if (drag.horizontal == null && (Math.abs(dx) > 8 || Math.abs(dy) > 8)) drag.horizontal = Math.abs(dx) > Math.abs(dy);
        if (!drag.horizontal) return;
        drag.dx = Math.min(0, dx);
        drag.row.classList.add('aw-set-row--swiping');
        drag.row.style.setProperty('--swipe-x', `${drag.dx}px`);
        drag.row.classList.toggle('aw-set-row--armed', drag.dx <= -drag.threshold);
    }, { passive: true });
    const end = () => {
        if (!drag) return;
        const { row, dx, threshold } = drag;
        drag = null;
        row.classList.remove('aw-set-row--armed');
        reset(row);
        if (dx <= -threshold) {
            awRemoveSet(Number(row.dataset.exIdx), Number(row.dataset.setIdx));
        }
    };
    container.addEventListener('touchend', end, { passive: true });
    container.addEventListener('touchcancel', () => { if (drag) reset(drag.row); drag = null; }, { passive: true });
}

export function awSaveNotes(exerciseIdx, value) {
    const key = `exercise_${exerciseIdx}`;
    if (!AppState.savedData.exercises[key]) {
        AppState.savedData.exercises[key] = { sets: [] };
    }
    AppState.savedData.exercises[key].notes = value;
    debouncedSaveWorkoutData(AppState);
    if (!window.editingHistoricalWorkout) keepFromNote(exerciseIdx, value);
}

/** "Seat 3" and "210 is max for the machine" belong to the machine, not to today. */
function keepFromNote(idx, note) {
    const eq = gearFor(idx);
    const doc = (AppState._cachedEquipment || []).find(e => e.id === eq?.id);
    if (!doc) return;
    const exName = getExerciseName(AppState.currentWorkout.exercises[idx]);
    const pairs = withSettings(doc.exerciseSettings?.[exName], settingsIn(note));
    if (pairs) {
        doc.exerciseSettings = { ...doc.exerciseSettings, [exName]: pairs };
        saveOnMachine(mgr => mgr.saveEquipmentExerciseSettings(doc.id, exName, pairs));
    }
    const stack = stackIn(note);
    if (stack) keepStack(doc, { weight: stack.weight, unit: stack.unit || AppState.exerciseUnits?.[idx] || AppState.globalUnit || 'lbs' });
}

export function awAutoGrowNotes(el) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
}

// ===================================================================
// MENU ACTIONS
// ===================================================================

export function awToggleExerciseMenu(_idx) {
    exerciseMenuOpen = !exerciseMenuOpen;
    workoutMenuOpen = false;
    renderAll();
}

export function awToggleWorkoutMenu() {
    workoutMenuOpen = !workoutMenuOpen;
    exerciseMenuOpen = false;
    renderAll();
}

export function awCloseMenus() {
    exerciseMenuOpen = false;
    workoutMenuOpen = false;
    renderAll();
}

export async function awDeleteExercise(idx) {
    const exercises = AppState.currentWorkout.exercises;
    const name = getExerciseName(exercises[idx]);
    const ok = await confirmSheet({
        title: `Remove ${name} from workout?`,
        confirmLabel: 'Remove exercise',
        cancelLabel: 'Keep exercise',
        destructive: true,
    });
    if (!ok) return;
    removeExerciseAt(idx);
    renderAll();
}

/**
 * Drop one exercise from the live session — no confirm (callers that need
 * one ask first; the live coach's skip card IS the confirmation). Every
 * index-keyed map shifts with the exercises (D10: exerciseUnits didn't, so
 * the deleted slot's kg flag landed on whatever slid in).
 */
export function removeExerciseAt(idx) {
    const exercises = AppState.currentWorkout?.exercises;
    if (!exercises || idx < 0 || idx >= exercises.length) return false;
    exercises.splice(idx, 1);
    AppState.savedData.exercises = reindexAfterDelete(AppState.savedData.exercises, idx);
    if (AppState.exerciseUnits) AppState.exerciseUnits = reindexAfterDelete(AppState.exerciseUnits, idx);
    // An autofill still in flight for a shifted slot must not land on the
    // exercise that slid into it.
    for (let i = idx; i <= exercises.length; i++) _autofillGen.set(i, (_autofillGen.get(i) || 0) + 1);

    // Stay on the same exercise when one before it goes.
    if (idx < currentExerciseIdx) setExerciseIdx(currentExerciseIdx - 1);
    else if (currentExerciseIdx >= exercises.length) setExerciseIdx(Math.max(0, exercises.length - 1));
    exerciseMenuOpen = false;
    debouncedSaveWorkoutData(AppState);
    return true;
}

/**
 * Replace an exercise mid-workout (Tier 3 Phase 3 / F3). Gym-aware: when a
 * session gym is set, the shared add-exercise sheet leads with a "Done at
 * [gym]" section (same body part first) fed by the planner's mapped-exercise
 * data — the most useful moment for that data. D8: same sheet, one extra
 * section, not a new picker. Falls back to the plain sheet with no gym.
 * (The legacy exercise-ui replaceExercise flow is untouched.)
 */
export async function awReplaceExercise(idx, { onPick = null, subtitle = '' } = {}) {
    exerciseMenuOpen = false;
    awCloseMenus();

    const current = AppState.currentWorkout?.exercises?.[idx];
    if (!current) return;
    const currentName = getExerciseName(current);
    const currentCategory = (current.category || '').toLowerCase();

    let gymSection = null;
    try {
        const sessionLoc = AppState.savedData?.location;
        const locName = typeof sessionLoc === 'object' ? sessionLoc?.name : sessionLoc;
        if (locName) {
            if (!AppState._cachedEquipment) {
                const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
                AppState._cachedEquipment = await new FirebaseWorkoutManager(AppState).getUserEquipment();
            }
            const atGym = getEquipmentAtLocation(AppState._cachedEquipment || [], locName);
            const available = getExercisesAtLocation(atGym);
            available.delete(currentName);
            if (available.size > 0) {
                const library = AppState.exerciseDatabase || [];
                const entries = [...available].map(n =>
                    library.find(ex => (ex.name || ex.machine) === n) || { name: n }
                );
                entries.sort((a, b) => {
                    const aCat = (a.category || '').toLowerCase() === currentCategory ? 0 : 1;
                    const bCat = (b.category || '').toLowerCase() === currentCategory ? 0 : 1;
                    return aCat - bCat
                        || (a.name || a.machine || '').localeCompare(b.name || b.machine || '');
                });
                gymSection = { gym: locName, exercises: entries.slice(0, 8) };
            }
        }
    } catch (e) {
        debugLog('Gym-aware replace section failed:', e);
    }

    openSharedAddExerciseSheet({
        title: 'Replace exercise',
        targetWorkoutLabel: subtitle || `Replacing ${currentName}`,
        alreadyAdded: (AppState.currentWorkout.exercises || []).map(getExerciseName),
        gymSection,
        onSelect: (exerciseRecord) => (onPick || ((r) => commitReplaceExercise(idx, r)))(exerciseRecord),
        onCreateRequested: (query) => awCreateAndReplaceExercise(idx, query, onPick),
    });
}

/**
 * Create a brand-new library exercise from the Replace sheet and swap it
 * straight into the slot. The Add sheet has had this since Phase 4; Replace
 * did not, so a machine the user had never logged before dead-ended the swap
 * ("need to add new exercises easily from swap / active exercise menu",
 * 8/20). Mirrors awCreateAndInsertExercise, then reuses commitReplaceExercise
 * so the swap semantics stay in exactly one place.
 */
export function awCreateAndReplaceExercise(idx, rawName, onPick = null, { sure = false } = {}) {
    const name = (rawName || '').trim();
    if (!name) return;
    if (!sure && askSameExercise(name, {
        onUse: (record) => (onPick || ((r) => commitReplaceExercise(idx, r)))(record),
        onAdd: () => awCreateAndReplaceExercise(idx, name, onPick, { sure: true }),
        onBack: () => awReplaceExercise(idx, { onPick }),
    })) return;
    if (!AppState.currentUser) {
        showNotification('Sign in to add custom exercises', 'warning');
        return;
    }

    // Inherit the body part of the exercise being replaced — a swap is
    // almost always like-for-like, so this lands the new entry in the right
    // bucket without asking.
    const current = AppState.currentWorkout?.exercises?.[idx];
    const bodyPart = current?.bodyPart || current?.category || 'Chest';

    const record = createExerciseLocalFirst({
        name, bodyPart,
        sets: current?.sets || 3,
        reps: current?.defaultReps || current?.reps || 10,
    });
    if (onPick) onPick(record);
    else commitReplaceExercise(idx, record);
}

// The swap sheet lives in its own file and loads with the first tap that needs it.
const swapSheet = () => import('./something-else-ui.js');
const switchUi = () => import('./machine-switch-ui.js');
export const awSwitchKeep = () => switchUi().then(m => m.keepExercise());
export const awSwitchUndo = () => switchUi().then(m => m.undoSwitch());
export const awSwitchOk = () => switchUi().then(m => m.acceptSwitch());
export const awSwitchMoveSets = () => switchUi().then(m => m.moveSets());
/** Exercise menu → Swap exercise. */
export function awSomethingElse(idx) {
    awCloseMenus();
    return swapSheet().then(m => m.openSomethingElse(idx));
}
/** Exercise menu → Keep this in my plan. */
export function awKeepInPlan(idx) {
    awCloseMenus();
    return swapSheet().then(m => m.awKeepInPlan(idx));
}
/** The question under an exercise that hurt last time. */
export function awNextMorning(idx, worse) {
    return swapSheet().then(m => m.awNextMorning(idx, worse));
}

/** Swap the exercise at `idx` — same semantics as the legacy confirmExerciseReplace. */
function commitReplaceExercise(idx, exercise) {
    const exerciseName = getExerciseName(exercise);
    AppState.currentWorkout.exercises[idx] = {
        machine: exerciseName,
        sets: exercise.sets || 3,
        reps: exercise.reps || 10,
        weight: exercise.weight || 0,
        video: exercise.video || '',
        equipment: exercise.equipment || null,
        equipmentLocation: exercise.equipmentLocation || null,
        category: exercise.category || null,
        // `sets` came from the library, not the plan — last session's count seeds.
        _addedLive: true,
    };

    // New exercise = fresh start for logged data at this slot
    const exerciseKey = `exercise_${idx}`;
    if (AppState.savedData.exercises?.[exerciseKey]) {
        delete AppState.savedData.exercises[exerciseKey];
    }

    saveWorkoutData(AppState);
    renderAll();
    loadAutofillForExercise(idx, { reseed: true, trigger: 'replace' });
    showNotification(`Replaced with ${exerciseName}`, 'success');
}

/**
 * Put a ready-made row in a slot of the live session. Sets already done on what
 * was there are never thrown away: that exercise closes with those sets, and the
 * new one goes in right after it.
 * @param {number} idx
 * @param {object} row
 * @param {object} [closed] - fields for the exercise that stays, when it does
 * @returns {{at: number, kept: number, undo: () => boolean}} undo: false when the new one has sets done by then
 */
export function swapInSession(idx, row, closed = {}) {
    const exercises = AppState.currentWorkout.exercises;
    const was = exercises[idx];
    const saved = AppState.savedData.exercises?.[`exercise_${idx}`];
    const unit = AppState.exerciseUnits?.[idx];
    const done = (saved?.sets || []).filter(s => s?.completed);
    const at = done.length ? idx + 1 : idx;
    const all = AppState.savedData.exercises || (AppState.savedData.exercises = {});
    if (done.length) {
        exercises[idx] = { ...was, sets: done.length, ...closed };
        all[`exercise_${idx}`] = { ...saved, sets: done };
        exercises.splice(at, 0, row);
        AppState.savedData.exercises = reindexAfterInsert(all, at);
        if (AppState.exerciseUnits) AppState.exerciseUnits = reindexAfterInsert(AppState.exerciseUnits, at);
    } else {
        exercises[idx] = row;
        delete all[`exercise_${idx}`];
        if (AppState.exerciseUnits) delete AppState.exerciseUnits[idx];
    }
    if (saved?.group) AppState.savedData.exercises[`exercise_${at}`] = { sets: [], group: saved.group };
    // A look-up still on its way for a slot that moved must not land on what's there now.
    for (let i = idx; i <= exercises.length; i++) _autofillGen.set(i, (_autofillGen.get(i) || 0) + 1);
    setExerciseIdx(at);
    exerciseMenuOpen = false;
    saveWorkoutData(AppState);
    renderAll();
    loadAutofillForExercise(at, { reseed: true, trigger: 'replace' });

    const undo = () => {
        const list = AppState.currentWorkout?.exercises;
        const i = list ? list.indexOf(row) : -1;
        if (i < 0 || (AppState.savedData.exercises?.[`exercise_${i}`]?.sets || []).some(s => s?.completed)) return false;
        let back = i;
        if (done.length) {
            removeExerciseAt(i);
            back = Math.max(0, i - 1);
        } else _autofillGen.set(i, (_autofillGen.get(i) || 0) + 1);
        list[back] = was;
        if (saved) AppState.savedData.exercises[`exercise_${back}`] = saved;
        else delete AppState.savedData.exercises[`exercise_${back}`];
        if (unit && AppState.exerciseUnits) AppState.exerciseUnits[back] = unit;
        setExerciseIdx(back);
        saveWorkoutData(AppState);
        renderAll();
        if (!saved) loadAutofillForExercise(back, { reseed: true, trigger: 'replace' });
        return true;
    };
    return { at, kept: done.length, undo };
}

export async function awConfirmExit() {
    // No confirm — the back-arrow reads as "leave to dashboard", not "end
    // workout". Nothing is discarded: currentWorkout + savedData stay in
    // AppState, the dumbbell FAB / duration pill on the dashboard signal
    // that the workout is still running, and Resume from either surface
    // brings the user right back. Killing the workout entirely lives on
    // "Cancel workout" in the kebab menu, which keeps its own confirm.
    // Prior modal-confirm was 7/8 friction — user leaves on purpose,
    // shouldn't have to answer "Are you sure?" every time.
    cleanup();
    navigateTo('dashboard');
}

export async function awCancelWorkout() {
    // The canonical cancelWorkout() owns the confirm and the copy (UD-2), and
    // runs AppState.reset() so the dashboard doesn't think a workout is active.
    workoutMenuOpen = false;
    const cancelled = await window.cancelWorkout?.();
    if (cancelled) cleanup();
    else renderAll();
}

export function awFinishWorkout() {
    // B1 — one finish per tap: the incomplete-sets confirm and the save are
    // both awaits a second tap could land in.
    return once('aw-finish', finishWorkoutNow);
}

async function finishWorkoutNow() {
    // Check for incomplete sets
    const exercises = AppState.currentWorkout.exercises;
    let incompleteSets = 0;
    let doneSets = 0;
    exercises.forEach((ex, i) => {
        const saved = AppState.savedData?.exercises?.[`exercise_${i}`] || {};
        const targetSets = ex.sets || 3;
        const completedSets = (saved.sets || []).filter(s => s.completed).length;
        incompleteSets += Math.max(0, targetSets - completedSets);
        doneSets += completedSets;
    });

    if (incompleteSets > 0) {
        const ok = await confirmSheet({
            title: `Finish workout with ${incompleteSets} incomplete set${incompleteSets > 1 ? 's' : ''}?`,
            message: doneSets ? `${doneSets === 1 ? 'The set you ticked is' : `The ${doneSets} sets you ticked are`} saved.` : '',
            confirmLabel: 'Finish workout',
            cancelLabel: 'Keep lifting',
        });
        if (!ok) return;
    }

    cleanup();

    // Delegate to existing completeWorkout which handles PRs, saving, summary
    await window.completeWorkout?.();
}

// ===================================================================
// SUPERSET ACTIONS
// ===================================================================

export function awUnlinkSuperset(idx) {
    exerciseMenuOpen = false;
    ungroupExercise(idx, AppState.savedData.exercises);
    debouncedSaveWorkoutData(AppState);
    renderAll();
}

export function awUnlinkSupersetGroup(groupId) {
    const exercises = AppState.savedData.exercises;
    for (const key of Object.keys(exercises)) {
        if (exercises[key].group === groupId) {
            exercises[key].group = null;
        }
    }
    debouncedSaveWorkoutData(AppState);
    renderAll();
}

// ===================================================================
// JUMP SHEET (All exercises drawer)
// ===================================================================

export function awOpenJumpSheet() {
    awCloseMenus();
    reorderMode = false;
    renderJumpSheetContent();
}

// ===================================================================
// SUPERSET LINK SHEET
// ===================================================================

const selectedForSuperset = new Set();

export function awOpenSupersetSheet() {
    selectedForSuperset.clear();
    renderSupersetSheet();
}

function renderSupersetSheet() {
    const exercises = AppState.currentWorkout.exercises;
    const count = selectedForSuperset.size;

    const body = exercises.map((ex, i) => {
        const saved = AppState.savedData?.exercises?.[`exercise_${i}`] || {};
        const isComplete = saved.completed === true;
        const exName = getExerciseName(ex);

        if (isComplete) {
            // Completed exercises can't be added to a new superset. Show a muted
            // strike-through row + "Done" pill so it doesn't read as "selected"
            // (which a green check mark would imply).
            return `<div class="js-row disabled js-row--done">
                <div class="js-row__info">
                    <div class="js-row__name">${i + 1}. ${escapeHtml(exName)}</div>
                    <div class="js-row__meta">Already done</div>
                </div>
                <span class="js-row__done-pill">Done</span>
            </div>`;
        }

        const selected = selectedForSuperset.has(i);
        const cb = selected
            ? '<div class="js-row__checkbox checked"><i class="fas fa-check"></i></div>'
            : '<div class="js-row__checkbox"></div>';

        return `<div class="js-row ${selected ? 'selected' : ''}" onclick="awToggleSupersetSelect(${i})">
            ${cb}
            <div class="js-row__info">
                <div class="js-row__name">${i + 1}. ${escapeHtml(exName)}</div>
                <div class="js-row__meta">${ex.sets || 3} sets${ex.defaultReps || ex.reps ? ` of ${ex.defaultReps || ex.reps}` : ''}</div>
            </div>
        </div>`;
    }).join('');

    openSheet({
        title: 'Make a superset',
        subtitle: 'Pick the ones you do back to back, then rest.',
        body,
        actions: [
            { label: 'Close', onClick: 'awCloseSheet()' },
            {
                label: count >= 2 ? `Link ${count} exercises` : 'Pick two or more',
                onClick: 'awConfirmSupersetLink()',
                warm: true,
                disabled: count < 2,
            },
        ],
    });
}

export function awToggleSupersetSelect(idx) {
    if (selectedForSuperset.has(idx)) selectedForSuperset.delete(idx);
    else selectedForSuperset.add(idx);
    renderSupersetSheet();
}

export function awConfirmSupersetLink() {
    const indices = Array.from(selectedForSuperset);
    const groupId = groupExercises(indices, AppState.savedData.exercises);

    // Also set group on template exercises
    indices.forEach(idx => {
        if (AppState.currentWorkout.exercises[idx]) {
            AppState.currentWorkout.exercises[idx].group = groupId;
        }
    });

    selectedForSuperset.clear();
    saveWorkoutData(AppState);
    awCloseSheet();
    renderAll();
}

// ===================================================================
// EQUIPMENT CHANGE SHEET
// ===================================================================

let equipSearchQuery = '';

// Toggle for the active-workout picker: when at a gym, the "Other equipment"
// section is hidden by default so the user only sees what's actually at this
// location. They can tap "Show all" to expand it (e.g. to find a machine that
// hasn't been gym-tagged yet). State lives per-sheet open, reset on close.
let equipSheetShowAll = false;

// ── F2 fast paths + reverse-matcher suggestions (Tier 3 Phase 2) ──
// "Three levels of caring": skip / generic bucket / exact machine. The
// lowest-friction options get the best real estate (traveler-flow D0).
let awMachineSuggestions = [];      // last-rendered reverse-matcher results
let awCatalogSearchResults = [];    // last-rendered inline catalog search results

/**
 * Find-or-create a generic (brand-less, catalog-less) equipment doc of a
 * type — the "Barbell" / "Dumbbells" rows. Reuses an existing
 * generic doc at the session gym (or by exact name anywhere) so repeated
 * fast-path taps never spawn duplicates.
 */
async function resolveGenericEquipment(type, name) {
    const sessionLoc = AppState.savedData?.location;
    const locName = typeof sessionLoc === 'object' ? sessionLoc?.name : sessionLoc;
    const all = AppState._cachedEquipment || [];
    const isGeneric = (eq) => eq.equipmentType === type
        && (!eq.brand || eq.brand === 'Unknown') && !eq.catalogRef;

    let doc = null;
    if (locName) {
        doc = all.find(eq => isGeneric(eq)
            && (eq.locations || []).some(l => (l || '').toLowerCase() === locName.toLowerCase()));
    }
    if (!doc) doc = all.find(eq => (eq.name || '').toLowerCase() === name.toLowerCase());
    if (!doc) {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const mgr = new FirebaseWorkoutManager(AppState);
        // The one writer (AP-13) — it puts the new doc into the cache itself.
        doc = await mgr.getOrCreateEquipment(name, {
            equipmentType: type,
            baseWeight: suggestedBaseWeight(type, AppState.globalUnit || 'lbs'),
            baseWeightUnit: AppState.globalUnit === 'kg' ? 'kg' : 'lbs',
            ...(locName ? { locations: [locName] } : {}),
            createdVia: 'fast-path',
            knownEquipment: all,
        });
    }
    return doc;
}

// Single-flight: a double tap on Barbell made three identical Barbell docs
// within 7 ms (Dec 2026) — each tap found none and created one.
export function awEquipFastPath(exerciseIdx, type, name) {
    return once('equip-fast-path', () => awEquipFastPathNow(exerciseIdx, type, name));
}

async function awEquipFastPathNow(exerciseIdx, type, name) {
    try {
        const doc = await resolveGenericEquipment(type, name);
        if (!doc) { showNotification("Couldn't save — try again", 'error'); return; }
        // awSelectEquipment gym-tags + exercise-links (auto-associate) + selects.
        await awSelectEquipment(exerciseIdx, doc.name, doc.id || null);
    } catch (e) {
        console.error('Fast-path equipment failed:', e);
        showNotification("Couldn't save — try again", 'error');
    }
}

export function awSharedEquipFastPath(type, name) {
    return once('equip-fast-path', () => awSharedEquipFastPathNow(type, name));
}

async function awSharedEquipFastPathNow(type, name) {
    if (!_sharedEquipmentContext) return;
    try {
        const doc = await resolveGenericEquipment(type, name);
        if (!doc) return;
        await awSharedSelectEquipment(doc.name, doc.id || null);
    } catch (e) {
        console.error('Fast-path equipment failed:', e);
    }
}

/**
 * "Don't track a machine": clears it here and, when the saved workout has the
 * same one, there too, so it isn't back next week. A machine you only switched
 * to for today leaves the saved workout's own alone. Name and id always move
 * together. Undo puts all of it back.
 */
export async function awSkipEquipment(exerciseIdx) {
    const exercise = AppState.currentWorkout.exercises[exerciseIdx];
    if (!exercise) return;
    const saved = AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`] || null;
    const had = saved?.equipment || exercise.equipment || null;
    // Nothing picked: remember "none" so autofill doesn't bring one back.
    if (!had) { await awSelectEquipment(exerciseIdx, ''); return; }

    const keep = (row) => ({
        equipment: row?.equipment || null,
        equipmentId: row?.equipmentId || null,
        equipmentExplicitNone: row?.equipmentExplicitNone,
        equipmentPicked: row?.equipmentPicked,
    });
    const before = { exercise: keep(exercise), saved: keep(saved) };
    const exName = getExerciseName(exercise);

    await awSelectEquipment(exerciseIdx, '');
    const savedBefore = setSavedWorkoutMachine(exName, null, before.saved.equipment ? before.saved : before.exercise);

    showNotification(`Machine off for ${exName}`, 'info', 0, {
        label: 'Undo',
        onClick: () => {
            const idx = AppState.currentWorkout?.exercises?.indexOf(exercise) ?? -1;
            const row = AppState.savedData?.exercises?.[`exercise_${idx}`];
            if (idx >= 0 && row) {
                exercise.equipment = before.exercise.equipment;
                exercise.equipmentId = before.exercise.equipmentId;
                Object.assign(row, before.saved);
                if (!before.saved.equipmentExplicitNone) delete row.equipmentExplicitNone;
                if (!before.saved.equipmentPicked) delete row.equipmentPicked;
                debouncedSaveWorkoutData(AppState);
                renderAll();
                loadAutofillForExercise(idx, { reseed: true, trigger: 'equipment' });
            }
            if (savedBefore) setSavedWorkoutMachine(exName, savedBefore);
        },
    });
}

/**
 * Set or clear one exercise's machine in the saved workout this session came
 * from. Returns what was there, or null when there was nothing to change (then
 * nothing is written). With `only`, that machine is the only one it replaces.
 * The save runs in the background.
 */
function setSavedWorkoutMachine(exName, machine, only = null) {
    const { templateId, workoutType } = AppState.savedData || {};
    const plans = AppState.workoutPlans || [];
    const tpl = (templateId && plans.find(p => p.id === templateId))
        || (AppState.savedData?.isFreestyle ? null : plans.find(p => (p.name || p.day) === workoutType));
    if (!tpl) return null;
    const exercises = Array.isArray(tpl.exercises) ? tpl.exercises : Object.values(tpl.exercises || {});
    const i = exercises.findIndex(e => (e.name || e.machine) === exName);
    if (i < 0) return null;
    const prev = exercises[i].equipment
        ? { name: exercises[i].equipment, id: exercises[i].equipmentId || null } : null;
    if (!prev && !machine) return null;
    if (only && (prev.id && only.equipmentId ? prev.id !== only.equipmentId : prev.name !== only.equipment)) return null;

    tpl.exercises = exercises.map((e, n) => (n === i ? setRowEquipment(e, machine || {}, AppState._cachedEquipment || []) : e));
    saveSavedWorkout(tpl);
    return prev;
}

async function saveSavedWorkout(tpl) {
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const payload = {
            id: tpl.id || tpl.day,
            name: tpl.name || tpl.day,
            exercises: tpl.exercises,
            suggestedDays: Array.isArray(tpl.suggestedDays) ? tpl.suggestedDays : [],
        };
        if (tpl.category) payload.category = tpl.category;
        if (!tpl.isCustom) payload.overridesDefault = payload.id;
        await new FirebaseWorkoutManager(AppState).saveWorkoutTemplate(payload);
    } catch (e) {
        console.error('Saving the workout without its machine failed:', e);
    }
}

/**
 * One-tap add for a reverse-matcher suggestion: find-or-create the catalog
 * machine as an equipment doc, then select it — awSelectEquipment auto-
 * associates it with the session gym on the equipment doc (the single source
 * of truth; the old location.equipment[] mirror is gone). Created, gym-tagged,
 * exercise-linked, selected.
 */
export function awPickSuggestedMachine(exerciseIdx, suggestionIdx) {
    return addCatalogAndPick(awMachineSuggestions[suggestionIdx], (eq, isNew) => awSelectEquipment(exerciseIdx, eq.name, eq.id || null, { isNew }));
}

export function awSharedPickSuggestedMachine(suggestionIdx) {
    if (!_sharedEquipmentContext) return undefined;
    return addCatalogAndPick(awMachineSuggestions[suggestionIdx], (eq) => awSharedSelectEquipment(eq.name, eq.id || null));
}

/** Add a catalog machine, then hand it to `select`. One at a time. */
async function addCatalogAndPick(machine, select) {
    if (!machine || _equipAddBusy) return;
    _equipAddBusy = true;
    try {
        haptic('tap');
        const owned = new Set((AppState._cachedEquipment || []).map(e => e.id));
        const eq = await addCatalogMachineDoc(machine);
        if (!eq) { showNotification("Couldn't save — try again", 'error'); return; }
        const { locName } = equipAddContext();
        if (!owned.has(eq.id) && locName) shareAdded(eq, locName);
        await select(eq, !owned.has(eq.id));
    } catch (e) {
        console.error('Catalog machine add failed:', e);
        showNotification("Couldn't save — try again", 'error');
    } finally {
        _equipAddBusy = false;
    }
}

/**
 * Location line for a picker row. Off-gym equipment gets an explicit
 * "At <gym>" prefix so picking a machine that lives at another gym is a
 * visible choice, not a surprise when it later "moves" (selection
 * auto-associates it with the session gym).
 */
function equipLocationCue(eq, locName) {
    const locs = eq.locations || [];
    if (locs.length === 0) return '';
    const offGym = locName && !locs.some(l => (l || '').toLowerCase() === locName.toLowerCase());
    return `${offGym ? 'At ' : ''}${locs.join(', ')}`;
}

/** The machine line: a barbell asks which bar, anything else which machine. */
export function awOpenEquipmentSheet(exerciseIdx) {
    const gear = gearFor(exerciseIdx);
    if (!isBarbell(gear)) return openMachinePicker(exerciseIdx);
    exerciseMenuOpen = false;
    awCloseMenus();
    const exercise = AppState.currentWorkout.exercises[exerciseIdx];
    const savedEx = AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`];
    // The list's own entry, not gearFor's copy: a new bar is added to it.
    const doc = getEquipmentDoc(savedEx?.equipment || exercise.equipment || null, savedEx?.equipmentId || exercise.equipmentId || null);
    return openBarSheet({
        doc,
        bar: savedEx?.bar || null,
        onPick: (bar) => awPickBar(AppState.currentWorkout.exercises.indexOf(exercise), bar),
        onOther: () => openMachinePicker(AppState.currentWorkout.exercises.indexOf(exercise)),
    });
}

/** Another bar: the plates stay, the totals follow. Ticked sets that don't say their plates stay as logged. */
export function awPickBar(exerciseIdx, bar) {
    if (!AppState.currentWorkout?.exercises?.[exerciseIdx]) return;
    const key = `exercise_${exerciseIdx}`;
    const savedEx = AppState.savedData.exercises[key] || (AppState.savedData.exercises[key] = { sets: [] });
    savedEx.bar = { name: bar.name, weight: bar.weight, unit: bar.unit };
    savedEx.sets = (savedEx.sets || []).map(s => (s?.completed ? setWithBase(s, bar, { bar: true, hadBase: true }) || s : s));
    debouncedSaveWorkoutData(AppState);
    renderAll();
    loadAutofillForExercise(exerciseIdx, { reseed: true, trigger: 'equipment' });
}

async function openMachinePicker(exerciseIdx) {
    exerciseMenuOpen = false;
    equipSearchQuery = '';
    equipSheetShowAll = false;

    // Open instantly — from the cache, or empty — never on a network read
    // (AP-11). Then refresh (the user may have added a machine via the
    // library mid-workout) and redraw the list when it lands, as long as
    // this exercise's picker is still the one open.
    if (!Array.isArray(AppState._cachedEquipment)) AppState._cachedEquipment = [];
    renderEquipmentSheet(exerciseIdx);
    // Nothing to tap yet → the next move is typing. Focus in the tap's own call
    // stack so iOS actually raises the keyboard. With machines to tap, the
    // keyboard would only hide them.
    const canTap = document.querySelector('#aw-equip-list [data-pick]');
    if (!canTap) document.getElementById('aw-equip-search')?.focus({ preventScroll: true });
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const mgr = new FirebaseWorkoutManager(AppState);
        AppState._cachedEquipment = await mgr.getUserEquipment();
    } catch (e) {
        debugLog('Failed to load equipment:', e);
    }
    const listEl = document.getElementById('aw-equip-list');
    if (listEl && listEl.dataset.exerciseIdx === String(exerciseIdx)) {
        listEl.innerHTML = buildEquipListHTML(exerciseIdx);
        refreshEquipAddSlot();
    }
}

// ── Inline catalog search (the mid-workout "add the machine I'm standing at") ──
// The picker used to search only equipment you already own, so searching for a
// machine you hadn't added yet dead-ended on "No matches" — and the add path
// was a SEPARATE sheet behind a footer button, with its own search box you had
// to retype the query into, a checkbox, and a commit button. These helpers put
// the catalog in the SAME search box: one query finds owned + addable, and one
// tap creates, gym-tags, exercise-links and selects the machine. The search
// itself lives in data/catalog-search.js (pure, unit-tested).

/**
 * Catalog in the AUGMENTED shape — stable machine ids and a brand `name`,
 * matching what the library's getCatalogSync serves. The raw EQUIPMENT_CATALOG
 * export uses `brand:` and gives machines no id, so reading it directly here
 * silently produced undefined catalogRefs and brand names on every suggestion
 * row. Memoized: augmenting ~1.4k machines on each keystroke isn't free.
 */
let _augmentedCatalog = null;
function awCatalog() {
    if (AppState.equipmentCatalog) return AppState.equipmentCatalog;
    if (!_augmentedCatalog) _augmentedCatalog = augmentStaticCatalog(EQUIPMENT_CATALOG);
    return _augmentedCatalog;
}

/** One-tap "add this and use it" rows: "Gymleco Seated Chest Press", how it loads underneath. */
function catalogAddRowsHTML(machines, onclickFor) {
    const label = (m) => {
        const brand = m.brandName && m.brandName !== 'Unknown' ? m.brandName : '';
        return brand && !m.name.toLowerCase().startsWith(brand.toLowerCase()) ? `${brand} ${m.name}` : m.name;
    };
    const key = (m) => `${label(m)}|${m.type}`;
    const count = {};
    machines.forEach(m => { count[key(m)] = (count[key(m)] || 0) + 1; });
    return machines.map((m, i) => `
        <div class="js-row" data-pick onclick="${onclickFor(i)}">
            <div class="js-row__icon js-row__icon--add"><i class="fas fa-plus"></i></div>
            <div class="js-row__info">
                <div class="js-row__name">${escapeHtml(label(m))}</div>
                <div class="js-row__meta">${escapeHtml([
                    // Two that read the same: the product line tells them apart.
                    count[key(m)] > 1 ? m.lineName : null,
                    machineTypeLabel(m.type),
                ].filter(Boolean).join(' · '))}</div>
            </div>
        </div>
    `).join('');
}

// ── Inline add: one door (AP-11) + in-place details (AP-14) ──────────
// Type the machine you're standing at; the row pinned under the search
// field either offers the one you probably already own ("Use …") or adds
// what you typed in one tap — gym-tagged, linked to this exercise, in its
// unit, selected, sheet closed. The chevron opens the add form every page
// shares (ui/add-machine-ui.js), and so does a name that could be several
// machines in the list: that's when "Is it one of these?" is asked.

let _equipSheetScope = null;   // { kind:'aw', idx } | { kind:'shared' }
let _equipAddBusy = false;     // one write at a time from add / catalog rows

/** Who the add row is creating for: gym, exercise and unit of the open sheet. */
function equipAddContext() {
    const scope = _equipSheetScope;
    const sessionLoc = AppState.savedData?.location;
    const locName = (typeof sessionLoc === 'object' ? sessionLoc?.name : sessionLoc) || null;
    if (scope?.kind === 'aw') {
        const ex = AppState.currentWorkout?.exercises?.[scope.idx];
        return {
            scope, locName,
            exerciseName: ex ? getExerciseName(ex) : null,
            unit: AppState.exerciseUnits?.[scope.idx] || AppState.globalUnit || 'lbs',
        };
    }
    return { scope, locName, exerciseName: _sharedEquipmentContext?.exerciseName || null, unit: AppState.globalUnit || 'lbs' };
}

function planFromSearch({ force = false } = {}) {
    const c = equipAddContext();
    return planInlineEquipment({
        query: equipSearchQuery, exerciseName: c.exerciseName, gymName: c.locName, unit: c.unit,
        owned: AppState._cachedEquipment || [], catalog: awCatalog(), force,
    });
}

/** Search field + the add slot, pinned together at the top of the sheet. */
function equipSearchHeadHTML(oninput) {
    return `
        <div class="aw-equip-head" id="aw-equip-head">
            <div class="field-search">
                <i class="fas fa-search" aria-hidden="true"></i>
                <input id="aw-equip-search" type="text" placeholder="Search or type a name…" autocomplete="off"
                       aria-label="Search or type a name" value="${escapeAttr(equipSearchQuery)}" oninput="${oninput}">
            </div>
            <div id="aw-equip-add-slot">${equipAddSlotHTML()}</div>
        </div>
    `;
}

function refreshEquipAddSlot() {
    const slot = document.getElementById('aw-equip-add-slot');
    if (slot) slot.innerHTML = equipAddSlotHTML();
}

function equipAddSlotHTML() {
    const query = (equipSearchQuery || '').trim();
    if (query.length < 2) {
        // Always-visible door (10/25: the AP-11 rewrite only showed the add
        // row after typing, so mid-workout there was no visible way to add a
        // machine). One tap opens the in-place form with the keyboard up.
        const { locName } = equipAddContext();
        return `
            <div class="aw-equip-add">
                <div class="js-row aw-equip-add__row" id="aw-equip-add-new" role="button" tabindex="0" onclick="awEquipAddExpand()">
                    <div class="js-row__icon js-row__icon--add"><i class="fas fa-plus" aria-hidden="true"></i></div>
                    <div class="js-row__info">
                        <div class="js-row__name">Add a new machine${locName ? ` at ${escapeHtml(locName)}` : ''}</div>
                        <div class="js-row__meta">Or type its name above</div>
                    </div>
                </div>
            </div>
        `;
    }
    const plan = planFromSearch();
    if (plan.action === 'invalid') return '';
    if (plan.action === 'use-existing') {
        // An exact name is already the first owned row below — nothing to add.
        if (plan.how === 'exact') return '';
        return `
            <div class="aw-equip-add">
                <div class="js-row" role="button" tabindex="0" onclick="awEquipAddUseExisting()">
                    <div class="js-row__icon js-row__icon--equip"><i class="fas fa-check" aria-hidden="true"></i></div>
                    <div class="js-row__info">
                        <div class="js-row__name">Use “${escapeHtml(plan.existing.name)}”</div>
                        <div class="js-row__meta">Looks like one you already have</div>
                    </div>
                </div>
                <button type="button" class="btn-text aw-equip-add__anyway" onclick="awEquipAddCreate(true)">Add “${escapeHtml(query)}” as a new machine</button>
            </div>
        `;
    }
    const d = plan.doc;
    const c = equipAddContext();
    const meta = [machineTypeLabel(d.equipmentType), d.preferredUnit, d.baseWeight ? `base ${d.baseWeight}` : null].filter(Boolean).join(' · ');
    return `
        <div class="aw-equip-add">
            <div class="js-row aw-equip-add__row" id="aw-equip-add-row" role="button" tabindex="0" onclick="awEquipAddCreate(false)">
                <div class="js-row__icon js-row__icon--add"><i class="fas fa-plus" aria-hidden="true"></i></div>
                <div class="js-row__info">
                    <div class="js-row__name">Add “${escapeHtml(d.name)}”${c.locName ? ` at ${escapeHtml(c.locName)}` : ''}</div>
                    <div class="js-row__meta">${escapeHtml(meta)}</div>
                </div>
                <button type="button" class="js-row__more" onclick="event.stopPropagation(); awEquipAddExpand()" aria-label="Add with details">
                    <i class="fas fa-chevron-down" aria-hidden="true"></i>
                </button>
            </div>
        </div>
    `;
}

/** "Browse by body part" — the catalog quick-add, carrying the query over. */
function browseCatalogRowHTML(onclick, locName) {
    const q = (equipSearchQuery || '').trim();
    return `
        <div class="aw-equip-section">
            <div class="js-row" role="button" tabindex="0" onclick="${onclick}">
                <div class="js-row__icon js-row__icon--add"><i class="fas fa-list" aria-hidden="true"></i></div>
                <div class="js-row__info">
                    <div class="js-row__name">Browse by body part</div>
                    <div class="js-row__meta">${q ? `Every machine matching “${escapeHtml(q)}”` : 'Every machine we know'} · adds to ${escapeHtml(locName)}</div>
                </div>
            </div>
        </div>
    `;
}

function selectEquipFromScope(scope, eq, isNew = false) {
    if (scope?.kind === 'aw') return awSelectEquipment(scope.idx, eq.name, eq.id || null, { isNew });
    return awSharedSelectEquipment(eq.name, eq.id || null);
}

/**
 * The one create path from the picker: plan (dedupe, brand, type, unit,
 * gym, exercise) → the one writer → select → close → say what happened.
 */
async function equipAddCreate({ force = false } = {}) {
    if (_equipAddBusy) return;
    const c = equipAddContext();
    if (!c.scope) return;
    const owned = AppState._cachedEquipment || [];
    const plan = planFromSearch({ force });
    if (plan.action === 'invalid') { showNotification(plan.error, 'warning'); return; }
    if (plan.action === 'use-existing') { await selectEquipFromScope(c.scope, plan.existing); return; }

    const { brand, equipmentType: type, name } = plan.doc;
    const like = { brand, function: plan.doc.function || name, name, equipmentType: type };
    if (brand && !plan.doc.catalogRef && !listMatches(like, awCatalog()).sure && hasQuestion(like, awCatalog())) { awEquipAddExpand(); return; }

    _equipAddBusy = true;
    const row = document.getElementById('aw-equip-add-row');
    row?.setAttribute('aria-busy', 'true');
    row?.classList.add('disabled');
    try {
        haptic('tap');
        const known = new Set(owned.map(e => e.id)); // before the new one joins the list
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const mgr = new FirebaseWorkoutManager(AppState);
        const eq = await mgr.getOrCreateEquipment(plan.doc.name, { ...plan.doc, ...(c.scope.kind === 'aw' ? { exerciseTypes: [] } : {}), knownEquipment: owned });
        if (!eq) { showNotification("Couldn't save — try again", 'error'); return; }
        const created = !known.has(eq.id);
        equipSearchQuery = '';
        if (created && c.locName) shareAdded(eq, c.locName);
        await selectEquipFromScope(c.scope, eq, created);
        if (!created) {
            showNotification(`Using ${eq.name}`, 'success', 2500);
        } else if (c.locName) {
            showNotification(`${eq.name} added to ${c.locName}`, 'success', 2500);
        } else if (c.scope.kind === 'aw' && typeof window.changeWorkoutLocation === 'function') {
            // No gym yet: create anyway, offer to set one — never leave the workout.
            showNotification(`${eq.name} added — no gym set`, 'info', 6000, {
                label: 'Set gym',
                onClick: () => window.changeWorkoutLocation(),
            });
        } else {
            showNotification(`${eq.name} added`, 'success', 2500);
        }
    } catch (e) {
        console.error('❌ Add equipment failed:', e);
        showNotification("Couldn't save — try again", 'error');
    } finally {
        _equipAddBusy = false;
        if (row?.isConnected) { row.removeAttribute('aria-busy'); row.classList.remove('disabled'); }
    }
}

export function awEquipAddCreate(force = false) {
    return equipAddCreate({ force: !!force });
}

export function awEquipAddUseExisting() {
    const plan = planFromSearch();
    if (plan.action === 'use-existing') return selectEquipFromScope(_equipSheetScope, plan.existing);
    return null;
}

/** The add form, with what was typed. Closing it comes back to the picker. */
export function awEquipAddExpand() {
    const c = equipAddContext();
    const { scope } = c;
    if (!scope) return;
    const ctx = _sharedEquipmentContext;
    const typed = equipSearchQuery;
    awCloseSheet();
    openAddMachine({
        typed, gym: c.locName, unit: c.unit === 'kg' ? 'kg' : 'lbs', confirm: 'Use',
        // In a workout, what it's for is settled when it's picked (awSelectEquipment).
        exerciseTypes: scope.kind !== 'aw' && c.exerciseName ? [c.exerciseName] : [],
        onAdded: ({ equipment, isNew }) => {
            equipSearchQuery = '';
            _sharedEquipmentContext = ctx;
            return selectEquipFromScope(scope, equipment, isNew);
        },
        onClose: () => {
            equipSearchQuery = typed;
            _sharedEquipmentContext = ctx;
            if (scope.kind === 'aw') renderEquipmentSheet(scope.idx);
            else renderSharedEquipmentSheet();
        },
    });
}

/**
 * The scrollable list of both machine pickers: in a workout (buildEquipListHTML)
 * and everywhere else (buildSharedEquipListHTML). Opening and searching render
 * the same markup, so a search never loses a row it needs.
 *
 * Order: what you've used for this exercise (or common ones when there's
 * nothing yet), what else is at this gym, your other machines, catalog matches
 * for a search, browse, and "Don't track a machine" last. Empty sections are
 * left out.
 *
 * @param {object} o
 * @param {string} o.exName
 * @param {object} o.exercise - decides machine, bar or dumbbells
 * @param {string|null} o.currentEquip
 * @param {string|null} [o.currentId] - tells two machines with one name apart
 * @param {boolean} o.showOther - list machines that aren't at this gym
 * @param {object} o.on - onclick strings: pick(eq), free(type, name), suggested(i), catalog(i), none, browse, showAll
 */
function equipPickerListHTML({ exName, exercise, currentEquip, currentId = null, showOther, on }) {
    const sessionLoc = AppState.savedData?.location;
    const locName = typeof sessionLoc === 'object' ? sessionLoc?.name : sessionLoc;
    const allEquipment = AppState._cachedEquipment || [];
    const query = (equipSearchQuery || '').trim();
    const free = freeWeightOf(exercise, AppState.exerciseDatabase);
    const has = (list, value) => (list || []).some(v => (v || '').toLowerCase() === value.toLowerCase());

    const used = [];
    const here = [];
    const others = [];
    allEquipment.forEach(eq => {
        if (has(eq.exerciseTypes, exName)) used.push(eq);
        else if (locName && has(eq.locations, locName)) here.push(eq);
        else others.push(eq);
    });

    // Before they've said which gym this is, any of theirs could be here.
    const similar = (locName ? here : others).filter(eq => isSimilar(exName, eq, AppState.exerciseDatabase || []));
    if (!locName) similar.forEach(eq => others.splice(others.indexOf(eq), 1));

    const textOf = (eq) => `${eq.name || ''} ${eq.brand || ''} ${eq.equipmentType || ''} ${machineTypeLabel(eq.equipmentType) || ''}`;
    const asTyped = (eq) => textOf(eq).toLowerCase().includes(query.toLowerCase()) || matchesAllTokens(textOf(eq), query);
    const ownFound = !!query && allEquipment.some(asTyped);
    // Typos count only when nothing, yours or the catalog's, matches as typed.
    const withTypos = !!query && !ownFound && !searchCatalogMachines(query, awCatalog(), { max: 1, typos: false }).length;
    const matches = (eq) => !query || asTyped(eq) || (withTypos && matchesWithTypos(textOf(eq), query));

    // What it's for, when that isn't this exercise: picking it changes the exercise.
    const library = AppState.exerciseDatabase || [];
    const forWhat = (eq) => {
        if (used.includes(eq)) return '';
        const does = exercisesOn(eq, library);
        if (!does.length) return '';
        return `<div class="js-row__meta js-row__meta--for">${escapeHtml(does.length === 1 ? does[0] : `${does.length} exercises`)}</div>`;
    };

    const row = (eq) => {
        const isCurrent = currentId && eq.id ? eq.id === currentId : !!currentEquip && eq.name === currentEquip;
        const baseWeight = eq.baseWeight ? ` · ${eq.baseWeight} ${unitLabel(eq.baseWeightUnit)}` : '';
        const locStr = equipLocationCue(eq, locName);
        // Saved machine settings for THIS exercise ("Seat 4 · Pin 13") —
        // cheap reminder of which machine you dialed in (Tier 3 3.2).
        const settingsStr = (eq.exerciseSettings?.[exName] || [])
            .map(p => `${p.label} ${p.value}`).join(' · ');
        return `
            <div class="js-row ${isCurrent ? 'current' : ''}" data-pick onclick="${on.pick(eq)}">
                <div class="js-row__icon js-row__icon--equip"><i class="fas fa-cog"></i></div>
                <div class="js-row__info">
                    <div class="js-row__name">${escapeHtml(eq.name)}${isCurrent ? ' ✓' : ''}</div>
                    ${forWhat(eq)}
                    <div class="js-row__meta">${escapeHtml(machineTypeLabel(eq.equipmentType) || 'Machine')}${escapeHtml(baseWeight)}${locStr ? ` · <i class="fas fa-map-marker-alt js-row__loc-icon"></i> ${escapeHtml(locStr)}` : ''}</div>
                    ${settingsStr ? `<div class="js-row__meta js-row__meta--settings">${escapeHtml(settingsStr)}</div>` : ''}
                </div>
            </div>
        `;
    };
    const section = (title, rowsHTML) => (rowsHTML ? `
        <div class="aw-equip-section">
            <div class="aw-equip-section__title">${escapeHtml(title)}</div>
            ${rowsHTML}
        </div>` : '');
    const owned = (title, list) => section(title, list.filter(matches).map(row).join(''));

    // Bench Press, dumbbell curls: one plain row, until free weights get their
    // own handling. Not when it's already in the first list.
    const freeName = free === 'barbell' ? 'Barbell' : free === 'dumbbell' ? 'Dumbbells' : null;
    const freeRow = freeName && !query && !used.some(eq => eq.name?.toLowerCase() === freeName.toLowerCase()) ? `
        <div class="js-row" data-pick onclick="${on.free(free === 'barbell' ? 'Barbell' : 'Dumbbell', freeName)}">
            <div class="js-row__icon js-row__icon--equip"><i class="fas fa-dumbbell"></i></div>
            <div class="js-row__info"><div class="js-row__name">${freeName}</div></div>
        </div>` : '';

    // Nothing used yet: likely machines as one-tap adds.
    awMachineSuggestions = [];
    if (!query && !free && used.length === 0) {
        const have = new Set(allEquipment.map(eq => eq.catalogRef).filter(Boolean));
        awMachineSuggestions = suggestMachinesForExercise(exName, awCatalog()).filter(m => !have.has(m.catalogRef));
    }
    // The query that filters your machines also searches the catalog; a tap
    // adds the machine, tags the gym, links the exercise and selects it.
    awCatalogSearchResults = query
        ? searchCatalogMachines(query, awCatalog(), { owned: ownedEquipmentKeys(allEquipment), typos: withTypos }) : [];

    const othersHTML = showOther || query
        ? owned('Your other machines', others)
        : others.length > 0
            ? `<div class="aw-equip-section">
                    <button class="aw-equip-show-all" onclick="${on.showAll}">
                        Show your other machines (${others.length})
                    </button>
                </div>`
            : '';

    const noneRow = `
        <div class="js-row js-row--none ${!currentEquip ? 'current' : ''}" onclick="${on.none}">
            <div class="js-row__icon js-row__icon--equip"><i class="fas fa-times"></i></div>
            <div class="js-row__info">
                <div class="js-row__name">${free === 'barbell' ? "Don't track a bar" : free ? "Don't track dumbbells" : "Don't track a machine"}</div>
                <div class="js-row__meta">Just log weight and reps</div>
            </div>
        </div>
    `;

    return `
        ${freeRow}
        ${owned(`Does ${exName}`, used)}
        ${section('Common ones', catalogAddRowsHTML(awMachineSuggestions, on.suggested))}
        ${owned('Similar, but a different exercise', similar)}
        ${locName ? owned(`Also at ${locName}`, here.filter(eq => !similar.includes(eq))) : ''}
        ${othersHTML}
        ${section('More machines', catalogAddRowsHTML(awCatalogSearchResults, on.catalog))}
        ${locName ? browseCatalogRowHTML(on.browse, locName) : ''}
        ${query ? '' : noneRow}
    `;
}

/** "Which machine?", "Which bar?" or "Which dumbbells?" */
const equipPickerTitle = (exercise) => machinePrompt(exercise, AppState.exerciseDatabase).line;

function buildEquipListHTML(exerciseIdx) {
    const exercise = AppState.currentWorkout.exercises[exerciseIdx];
    const saved = AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`];
    const sessionLoc = AppState.savedData?.location;
    return equipPickerListHTML({
        exName: getExerciseName(exercise),
        exercise,
        currentEquip: saved?.equipment || exercise.equipment || null,
        currentId: saved?.equipmentId || exercise.equipmentId || null,
        // At a known gym the rest stays behind a button (6/2: "shows all
        // equipment not just what's loaded for this location").
        showOther: !sessionLoc || equipSheetShowAll,
        on: {
            pick: (eq) => `awSelectEquipment(${exerciseIdx}, '${escapeJsArg(eq.name)}', '${escapeJsArg(eq.id || '')}' || null)`,
            free: (type, name) => `awEquipFastPath(${exerciseIdx}, '${type}', '${name}')`,
            suggested: (i) => `awPickSuggestedMachine(${exerciseIdx}, ${i})`,
            catalog: (i) => `awAddCatalogMachine(${exerciseIdx}, ${i})`,
            none: `awSkipEquipment(${exerciseIdx})`,
            browse: `awOpenCatalogQuickAdd(${exerciseIdx})`,
            showAll: `awEquipShowAll(${exerciseIdx})`,
        },
    });
}

function renderEquipmentSheet(exerciseIdx) {
    const exercise = AppState.currentWorkout.exercises[exerciseIdx];
    const exName = getExerciseName(exercise);
    _equipSheetScope = { kind: 'aw', idx: exerciseIdx };

    const body = `
        ${equipSearchHeadHTML(`awEquipSearch(${exerciseIdx}, this.value)`)}
        <div id="aw-equip-list" data-exercise-idx="${exerciseIdx}">
            ${buildEquipListHTML(exerciseIdx)}
        </div>
    `;

    // One door (AP-11): type the machine, tap the row under the field. The
    // footer's old "New machine" form is the slot's expand chevron now.
    openSheet({
        title: equipPickerTitle(exercise).replace('Which machine?', 'Which machine are you on?'),
        subtitle: exName,
        body,
        actions: [
            { label: 'Done', onClick: 'awCloseSheet()', primary: true },
        ],
    });
}

/**
 * Find-or-create the equipment doc for a catalog machine and refresh the
 * picker's cache. Shared by the reverse-matcher suggestions and the inline
 * catalog search results. getOrCreateEquipment does the dedup, so a machine
 * that already exists under a slightly different spelling is reused.
 */
async function addCatalogMachineDoc(machine) {
    const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
    const mgr = new FirebaseWorkoutManager(AppState);
    const c = equipAddContext();
    // composeEquipmentName is THE composer (AP-13) — this used to build the
    // name inline, a third spelling of the same rule.
    const name = composeEquipmentName({ brand: machine.brandName, line: machine.lineName, function: machine.name });
    return mgr.getOrCreateEquipment(name, {
        brand: machine.brandName,
        line: machine.lineName,
        function: machine.name,
        equipmentType: machine.type,
        catalogRef: machine.catalogRef,
        baseWeight: suggestedBaseWeight(machine.type, c.unit),
        baseWeightUnit: c.unit,
        preferredUnit: c.unit,
        ...(c.locName ? { locations: [c.locName] } : {}),
        // In a workout, what it's for is settled when it's picked (awSelectEquipment).
        ...(c.exerciseName && c.scope?.kind !== 'aw' ? { exerciseTypes: [c.exerciseName] } : {}),
        createdVia: 'catalog',
        sameCatalogMachineAt: c.locName || null,
        knownEquipment: AppState._cachedEquipment || [],
    });
}

/**
 * One-tap add for an inline catalog search result: create the doc, then
 * select it — awSelectEquipment gym-tags it and links it to this exercise,
 * so "type three letters, tap, lift" is the whole flow.
 */
export function awAddCatalogMachine(exerciseIdx, resultIdx) {
    return addCatalogAndPick(awCatalogSearchResults[resultIdx], (eq, isNew) => awSelectEquipment(exerciseIdx, eq.name, eq.id || null, { isNew }));
}

/**
 * "Browse by body part" mid-workout: the equipment library's quick-add sheet
 * in place, scoped to the session gym. One tap there picks the machine for this
 * exercise; closing it without a pick comes back here. It needs a gym to tag, so
 * without one the row isn't shown.
 */
export function awOpenCatalogQuickAdd(exerciseIdx) {
    const sessionLoc = AppState.savedData?.location;
    const locName = typeof sessionLoc === 'object' ? sessionLoc?.name : sessionLoc;
    // window.* rather than an import: openQuickAddSheet has been window-wired
    // since the quick-add shipped. No gym (or no quick-add): stay in the
    // workout and type it — never navigate away (AP-11).
    if (!locName || typeof window.openQuickAddSheet !== 'function') {
        document.getElementById('aw-equip-search')?.focus({ preventScroll: true });
        return;
    }
    const initialSearch = (equipSearchQuery || '').trim();
    awCloseSheet();
    window.openQuickAddSheet(locName, {
        initialSearch,
        onDone: (added) => {
            if (added.length === 1) {
                awSelectEquipment(exerciseIdx, added[0].name, added[0].id || null, { isNew: true });
            } else {
                // Closed without a pick: back to the picker.
                awOpenEquipmentSheet(exerciseIdx);
            }
        },
    });
}

// ===================================================================
// SHARED EQUIPMENT SHEET (Phase 3.4)
// Same UI as awOpenEquipmentSheet, but driven by a caller-supplied
// callback instead of writing to AppState. The active-workout flow
// (awOpenEquipmentSheet / awSelectEquipment / awEquipSearch) is left
// completely untouched — this is a parallel path so template-editor
// and other surfaces can reuse the picker without risk to live workouts.
// ===================================================================

let _sharedEquipmentContext = null;
// Shape: { exerciseName, currentEquipment, onSelect, onCancel? }

export async function openSharedEquipmentSheet({ exerciseName, currentEquipment, onSelect, onCancel }) {
    if (typeof onSelect !== 'function') {
        console.error('openSharedEquipmentSheet: onSelect is required');
        return;
    }
    awCloseMenus();
    equipSearchQuery = '';

    // Lazy-load equipment cache (same pattern as awOpenEquipmentSheet)
    if (!AppState._cachedEquipment || AppState._cachedEquipment.length === 0) {
        try {
            const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
            const mgr = new FirebaseWorkoutManager(AppState);
            AppState._cachedEquipment = await mgr.getUserEquipment();
        } catch (e) {
            debugLog('Failed to load equipment for shared sheet:', e);
            AppState._cachedEquipment = [];
        }
    }

    _sharedEquipmentContext = {
        exerciseName,
        currentEquipment: currentEquipment || null,
        onSelect,
        onCancel: typeof onCancel === 'function' ? onCancel : null,
    };
    renderSharedEquipmentSheet();
}

function buildSharedEquipListHTML() {
    const ctx = _sharedEquipmentContext;
    if (!ctx) return '';
    return equipPickerListHTML({
        exName: ctx.exerciseName,
        exercise: { name: ctx.exerciseName },
        currentEquip: ctx.currentEquipment,
        showOther: true,
        on: {
            pick: (eq) => `awSharedSelectEquipment('${escapeJsArg(eq.name)}', '${escapeJsArg(eq.id || '')}')`,
            free: (type, name) => `awSharedEquipFastPath('${type}', '${name}')`,
            suggested: (i) => `awSharedPickSuggestedMachine(${i})`,
            catalog: (i) => `awSharedAddCatalogMachine(${i})`,
            none: `awSharedSelectEquipment('')`,
            browse: 'awSharedOpenCatalogQuickAdd()',
        },
    });
}

function renderSharedEquipmentSheet() {
    const ctx = _sharedEquipmentContext;
    if (!ctx) return;
    _equipSheetScope = { kind: 'shared' };

    const exName = ctx.exerciseName;

    const body = `
        ${equipSearchHeadHTML('awSharedEquipSearch(this.value)')}
        <div id="aw-equip-list">
            ${buildSharedEquipListHTML()}
        </div>
    `;

    openSheet({
        title: equipPickerTitle({ name: exName }),
        subtitle: exName,
        body,
        actions: [
            { label: 'Keep current', onClick: 'awSharedCancelEquipment()' },
            { label: 'Done', onClick: 'awCloseSheet()', primary: true },
        ],
    });
}

export function awSharedEquipSearch(query) {
    equipSearchQuery = query;
    // Re-render through the SAME builder the sheet uses — the search input
    // lives outside #aw-equip-list, so focus and caret survive.
    const listEl = document.getElementById('aw-equip-list');
    if (!listEl || !_sharedEquipmentContext) return;
    listEl.innerHTML = buildSharedEquipListHTML();
    refreshEquipAddSlot();
}

/**
 * One-tap add for an inline catalog search result in the shared picker:
 * create the equipment doc, then hand its name back through onSelect exactly
 * as if the row had already been in the list.
 */
export function awSharedAddCatalogMachine(resultIdx) {
    if (!_sharedEquipmentContext) return undefined;
    return addCatalogAndPick(awCatalogSearchResults[resultIdx], (eq) => awSharedSelectEquipment(eq.name, eq.id || null));
}

/**
 * The shared picker's answer: `onSelect(name, id)`. Every row hands back its
 * machine's id too (PR 3) — with only the name, a changed row kept the old
 * machine's id, and two machines sharing a name couldn't be told apart.
 */
export async function awSharedSelectEquipment(equipName, equipId = null) {
    const ctx = _sharedEquipmentContext;
    if (!ctx) { awCloseSheet(); return; }
    const cb = ctx.onSelect;
    _sharedEquipmentContext = null;
    awCloseSheet();
    try { await cb(equipName, equipName ? (equipId || null) : null); } catch (e) { console.error('Shared equipment onSelect threw:', e); }
    const doc = equipName && ctx.exerciseName ? getEquipmentDoc(equipName, equipId) : null;
    if (doc) {
        askRightMachine({
            exercise: ctx.exerciseName,
            doc,
            onMachine: () => openSharedEquipmentSheet({ ...ctx, currentEquipment: equipName }),
        });
    }
}

export function awSharedCancelEquipment() {
    const ctx = _sharedEquipmentContext;
    _sharedEquipmentContext = null;
    awCloseSheet();
    if (ctx?.onCancel) {
        try { ctx.onCancel(); } catch (e) { console.error('Shared equipment onCancel threw:', e); }
    }
}

/**
 * Shared-sheet variant of awOpenCatalogQuickAdd: quick-add a catalog machine
 * at the session gym, then deliver it through the caller's onSelect just as
 * if it had been tapped in the list. Closing it without a pick comes back here.
 */
export function awSharedOpenCatalogQuickAdd() {
    const ctx = _sharedEquipmentContext;
    if (!ctx) return;
    const sessionLoc = AppState.savedData?.location;
    const locName = typeof sessionLoc === 'object' ? sessionLoc?.name : sessionLoc;
    if (!locName || typeof window.openQuickAddSheet !== 'function') return;
    const initialSearch = (equipSearchQuery || '').trim();
    awCloseSheet();
    window.openQuickAddSheet(locName, {
        initialSearch,
        onDone: async (added) => {
            if (added.length === 1) {
                const cb = ctx.onSelect;
                _sharedEquipmentContext = null;
                try { await cb(added[0].name, added[0].id || null); } catch (e) { console.error('Shared equipment onSelect threw:', e); }
            } else {
                _sharedEquipmentContext = ctx;
                renderSharedEquipmentSheet();
            }
        },
    });
}

/**
 * Expand the "Other equipment" section of the active-workout equipment
 * picker. Used by the "Show all equipment" button in the gym-filtered view.
 */
export function awEquipShowAll(exerciseIdx) {
    equipSheetShowAll = true;
    renderEquipmentSheet(exerciseIdx);
}

export function awEquipSearch(exerciseIdx, query) {
    equipSearchQuery = query;
    // Re-render through the SAME builder the sheet uses — the search input
    // lives outside #aw-equip-list, so focus and caret survive.
    const listEl = document.getElementById('aw-equip-list');
    if (!listEl) return;
    listEl.innerHTML = buildEquipListHTML(exerciseIdx);
    refreshEquipAddSlot();
}

/** Save the gym + exercise that picking a machine just added to it. */
async function saveEquipmentLink(eq, equipName, locName) {
    try {
        const { doc, db, updateDoc } = await import('../data/firebase-config.js');
        const eqRef = doc(db, 'users', AppState.currentUser.uid, 'equipment', eq.id);
        const payload = { locations: eq.locations || [], exerciseTypes: eq.exerciseTypes || [] };
        // Dual-write locationIds[] (Phase 8b step 4). Session gyms are
        // resolved/created at workout start, so _cachedLocations is warm;
        // only override when we resolved ids so a cold cache can't clobber.
        const { resolveLocationId } = await import('../data/location-id-resolver.js');
        const locDocs = AppState._cachedLocations || [];
        const ids = [...new Set((eq.locations || [])
            .map(n => resolveLocationId(n, locDocs).id).filter(Boolean))];
        if (ids.length) { payload.locationIds = ids; eq.locationIds = ids; }
        await updateDoc(eqRef, payload);
        // Phase C: one-time toast so auto-associate isn't a silent write
        if (locName) {
            showNotification(`Added ${equipName} to ${locName}`, 'silent', 2500);
        }
    } catch (e) {
        // Non-critical — equipment association will work next time
        debugLog('Equipment auto-associate failed:', e);
    }
}

/**
 * They're on this machine now. The exercise follows it when it's for another
 * one, and sets already done stay on the machine they were done on
 * (machine-switch-ui.js). Otherwise only the machine changes.
 * @param {{isNew?: boolean}} [opts] - isNew: added to the app a moment ago
 */
export async function awSelectEquipment(exerciseIdx, equipName, equipId = null, { isNew = false } = {}) {
    const exercise = AppState.currentWorkout?.exercises?.[exerciseIdx];
    const doc = equipName ? getEquipmentDoc(equipName, equipId) : null;
    if (exercise && doc) {
        const saved = AppState.savedData.exercises?.[`exercise_${exerciseIdx}`];
        const had = loggedMachine(saved, exercise);
        const changed = !had.name || !sameMachine(doc.name, doc.id || null, { equipment: had.name, equipmentId: had.id });
        const next = changed ? exerciseFor({ exercise: getExerciseName(exercise), doc, library: AppState.exerciseDatabase || [], isNew }) : { do: 'stay' };
        const split = changed && !!had.name && (saved?.sets || []).some(s => s?.completed);
        if (next.do !== 'stay' || split) return (await switchUi()).onMachine(exerciseIdx, doc, next);
    }
    return putMachine(exerciseIdx, equipName, equipId);
}

/** This gym on the machine, and the exercise when it's right for it. Saves in the background. */
export function tagMachine(eq, exName, equipName = eq.name) {
    const sessionLoc = AppState.savedData?.location;
    const locName = typeof sessionLoc === 'object' ? sessionLoc?.name : sessionLoc;
    let needsUpdate = false;
    const looksWrong = exName && machineQuestion({ exercise: exName, doc: eq, library: AppState.exerciseDatabase || [] });
    if (locName && !(eq.locations || []).some(l => l.toLowerCase() === locName.toLowerCase())) {
        eq.locations = [...(eq.locations || []), locName];
        needsUpdate = true;
    }
    // A pair that looks wrong is linked only once it's confirmed.
    if (exName && !looksWrong && !(eq.exerciseTypes || []).some(n => n.toLowerCase() === exName.toLowerCase())) {
        eq.exerciseTypes = [...(eq.exerciseTypes || []), exName];
        needsUpdate = true;
    }
    // Not awaited: on gym signal this write can take 5 s, and the sheet
    // sat open with nothing happening until it finished.
    if (needsUpdate && eq.id) saveEquipmentLink(eq, equipName, locName);
}

/** The machine on this exercise as it stands, with every set on it. */
export async function putMachine(exerciseIdx, equipName, equipId = null) {
    const key = `exercise_${exerciseIdx}`;
    if (!AppState.savedData.exercises[key]) {
        AppState.savedData.exercises[key] = { sets: [] };
    }
    // Resolve the id when the caller didn't pass one (name-unique case only —
    // getEquipmentDoc falls back to name match).
    const resolvedId = equipId || (equipName ? (getEquipmentDoc(equipName)?.id || null) : null);

    AppState.savedData.exercises[key].equipment = equipName || null;
    AppState.savedData.exercises[key].equipmentPicked = !!equipName; // chosen here, not filled in from the plan
    // D5 — "None" is a choice: autofill must not re-adopt last session's
    // machine onto an exercise the user deliberately cleared.
    if (equipName) delete AppState.savedData.exercises[key].equipmentExplicitNone;
    else AppState.savedData.exercises[key].equipmentExplicitNone = true;
    // CRITICAL: keep the stable id in lockstep with the name. Leaving the OLD
    // machine's id here made every id-first resolver (base weight, plate calc,
    // settings sheet, PR keying) read the wrong equipment doc after a swap —
    // e.g. a plate-loaded machine's 45 lb base silently added to cable sets.
    if (AppState.savedData.exercises[key].equipmentId !== resolvedId) delete AppState.savedData.exercises[key].bar;
    AppState.savedData.exercises[key].equipmentId = resolvedId;

    // Also update template exercise
    if (AppState.currentWorkout.exercises[exerciseIdx]) {
        AppState.currentWorkout.exercises[exerciseIdx].equipment = equipName || null;
        AppState.currentWorkout.exercises[exerciseIdx].equipmentId = resolvedId;
    }

    if (equipName) {
        const eq = getEquipmentDoc(equipName, resolvedId);
        if (eq) tagMachine(eq, getExerciseName(AppState.currentWorkout.exercises[exerciseIdx]), equipName);
    }

    // AP-12 — the machine's own unit (kg plates at an lbs gym) wins: switch
    // the exercise and convert what's already on the rows.
    const picked = equipName ? getEquipmentDoc(equipName, resolvedId) : null;
    const curUnit = AppState.exerciseUnits?.[exerciseIdx] || AppState.globalUnit || 'lbs';
    if (picked?.preferredUnit && picked.preferredUnit !== curUnit) {
        if (!AppState.exerciseUnits) AppState.exerciseUnits = {};
        AppState.exerciseUnits[exerciseIdx] = picked.preferredUnit;
        convertSetsUnit(AppState.savedData.exercises[key].sets, curUnit, picked.preferredUnit);
    }

    debouncedSaveWorkoutData(AppState);
    awCloseSheet();
    renderAll();

    // Refetch autofill so the last-session card + placeholders update to
    // the new equipment's history (the cache key is equipment-specific, so
    // this triggers a fresh fetch). renderAll inside loadAutofillForExercise
    // handles the second redraw once data lands.
    loadAutofillForExercise(exerciseIdx, { reseed: true, trigger: 'equipment' });
    if (picked) askAboutMachine(exerciseIdx, picked);
}

/** The machine is on the exercise already; this only asks. */
function askAboutMachine(exerciseIdx, doc) {
    const exercise = AppState.currentWorkout?.exercises?.[exerciseIdx];
    if (!exercise) return;
    // The row may have moved by the time a button is tapped.
    const at = () => AppState.currentWorkout?.exercises?.indexOf(exercise) ?? -1;
    askRightMachine({
        exercise: getExerciseName(exercise),
        doc,
        onMachine: () => { if (at() >= 0) openMachinePicker(at()); },
        onExercise: () => {
            if (at() < 0) return;
            awReplaceExercise(at(), {
                onPick: (record) => {
                    if (at() < 0) return;
                    swapInSession(at(), {
                        machine: getExerciseName(record),
                        sets: exercise.sets || 3,
                        reps: exercise.reps || 10,
                        weight: 0,
                        video: record.video || '',
                        equipment: doc.name,
                        equipmentId: doc.id || null,
                        category: record.category || null,
                        _addedLive: true,
                    });
                },
            });
        },
    });
}

// ===================================================================
// ADD EXERCISE SHEET
// ===================================================================

const NO_PICK = { part: '', muscle: '' };
let addExercisePick = NO_PICK;
let addExerciseSearch = '';
// Which workout session the filter belongs to (savedData.startedAt). The filter
// PERSISTS across sheet opens within one workout — a leg-day freestyler adding
// 6-8 exercises shouldn't re-tap "Legs" on every single open — and resets when
// a different workout starts.
let addExerciseFilterSession = null;

/** What filterAddExerciseList calls a pick: the muscle, the body part, or 'All'. */
const filterOf = ({ part, muscle }) => muscle || part || 'All';

/**
 * The exercise library's muscle pictures, for both add sheets. Push or Pull
 * spans several body parts, so in a workout started with one it has a picture
 * of its own in front.
 */
function drawAddMuscles(pick, { onPart, onMuscle, focus = null }) {
    const strip = document.querySelector('#aw-sheet .aw-add-muscles');
    if (!strip) return;
    const done = namesDone(AppState.workouts);
    const muscles = new Set((AppState.exerciseDatabase || [])
        .filter(ex => _showLessCommon || !isLessCommon(ex, done)).map(muscleOf));
    drawMuscleStrip(strip, { pick, parts: BODY_PARTS, has: m => muscles.has(m), onPart, onMuscle });
    if (!focus || strip.dataset.opened) return;
    const on = pick.part === focus;
    strip.insertAdjacentHTML('afterbegin', `
        <button type="button" class="muscle-pick${on ? ' active' : ''}" aria-pressed="${on}" onclick="${onPart}('${focus}')"><span class="muscle-pic">${workoutTypePicHtml(focus.toLowerCase())}</span>${focus}</button>`);
}

/**
 * Library plus every exercise name that only lives in the user's templates or
 * logged history. Coach-built templates name exercises freely, so a lift the
 * user does every week can be absent from exerciseDatabase — and then the
 * swap/add sheets couldn't find it ("I've used that exercise every week, now
 * I can't find it", 9/29). Extras bucket as Other and search like any row.
 */
function withWorkoutOnlyExercises(library) {
    const have = new Set(library.map((ex) => (ex.name || ex.machine || '').toLowerCase()));
    const extras = new Map();
    const consider = (name, category) => {
        const n = (name || '').trim();
        const k = n.toLowerCase();
        if (!n || have.has(k) || extras.has(k)) return;
        extras.set(k, { name: n, machine: n, bodyPart: category || '', _workoutOnly: true });
    };
    for (const t of AppState.workoutPlans || []) {
        for (const ex of t.exercises || []) consider(ex.machine || ex.name, ex.category || t.category);
    }
    for (const w of AppState.workouts || []) {
        for (const n of Object.values(w.exerciseNames || {})) consider(n, null);
    }
    return extras.size ? [...library, ...extras.values()] : library;
}

/** Is this exactly the exercise's name, or one of its other names? */
const isCalled = sameName;

/**
 * The add-exercise list for a picked muscle + search text (Dec 2026, taps
 * review 2.2). With no search, the pick filters. With search text, EVERY body
 * part is searched — the pick stays parked for the whole workout, so "chest
 * press" with Legs still selected found only "Create", and Create filed a
 * duplicate under Legs. Order: an exact name first, then the chosen body
 * part, then the rest (stable). Exported for tests.
 */
export function filterAddExerciseList(library, filter = 'All', search = '') {
    const q = String(search || '').trim().toLowerCase();
    const done = namesDone(AppState.workouts);
    if (!q) {
        const usual = usualExercises(library, { done });
        return filter === 'All' ? usual : usual.filter(ex => inAddFilter(ex, filter));
    }
    const rank = (ex) => {
        if (isCalled(ex, q)) return 0;
        if (isPlainAnswer(ex, q)) return 0.5;
        return (filter !== 'All' && inAddFilter(ex, filter) ? 1 : 2) + (isLessCommon(ex, done) ? 2 : 0);
    };
    return library
        .filter(ex => exerciseNameMatches(ex, q) || nameMatches(ex, q) || guideNameMatches(ex, q) || muscleNameMatches(ex, q))
        .map((ex, i) => ({ ex, i, r: rank(ex) }))
        .sort((a, b) => a.r - b.r || a.i - b.i)
        .map(x => x.ex);
}

/** Search results as picture tiles, for a sheet with its own search. `pick` is the handler's name: it gets the exercise's name. */
export function exerciseResultsHTML(query, pick) {
    const log = loggedExercises(AppState.exerciseDatabase, AppState.workouts);
    const found = yoursFirst(filterAddExerciseList(withWorkoutOnlyExercises(AppState.exerciseDatabase || []), 'All', query), log, query);
    const here = new Set((AppState.currentWorkout?.exercises || []).map(e => getExerciseName(e).toLowerCase()));
    return exerciseGridHtml(found.slice(0, 50).map((ex) => {
        const name = ex.name || ex.machine;
        return addTileHtml(ex, log, { onclick: `${pick}('${escapeJsArg(name)}')`, added: here.has(name.toLowerCase()) });
    }));
}

let _showLessCommon = false; // "Show more exercises" was tapped since this sheet opened

/** The less common ones, after everything else: a button with how many, then the rows. */
function lessCommonHTML(library, filter, search, rowOf) {
    if (String(search || '').trim()) return '';
    const done = namesDone(AppState.workouts);
    const rest = library.filter(ex => isLessCommon(ex, done) && (filter === 'All' || inAddFilter(ex, filter)));
    if (!rest.length) return '';
    return _showLessCommon
        ? `<div class="aw-add-ex-group">Less common</div>${exerciseGridHtml(rest.map(rowOf))}`
        : `<button type="button" class="btn btn-secondary btn-full aw-add-ex-more" onclick="awShowLessCommon()">Show more exercises (${rest.length})</button>`;
}

export function awShowLessCommon() {
    _showLessCommon = true;
    if (document.getElementById('aw-shared-add-list')) drawSharedMuscles();
    else drawMyMuscles();
    updateAddExerciseList();
    updateSharedAddListInPlace();
}
window.awShowLessCommon = awShowLessCommon;

/** Browsing starts with the ones they do, most often first. A search keeps its own order. */
function yoursFirst(list, log, search) {
    if (String(search || '').trim()) return list;
    const times = (ex) => log.get((ex.name || ex.machine || '').trim().toLowerCase())?.times || 0;
    return list.map((ex, i) => ({ ex, i, n: times(ex) })).sort((a, b) => b.n - a.n || a.i - b.i).map(x => x.ex);
}

/** One exercise in an add list: the whole tile picks it. */
function addTileHtml(ex, log, { onclick, line = '', added = false }) {
    const name = ex.name || ex.machine || 'Unknown';
    return exerciseTileHtml(name, {
        line: added ? 'In this workout' : line || exerciseLine(ex, log),
        attrs: added ? 'aria-disabled="true"' : `onclick="${onclick}"`,
        className: added ? 'ex-tile--in' : '',
    });
}

// ── Something extra (something-extra.js) ─────────────────────────────

let _extras = { key: null, picks: null }; // picks: null while looking

/** Look once per set of exercises; the screen draws again when there's an answer. */
function extrasNow() {
    if (!planDone()) return null;
    const key = extrasKey();
    if (_extras.key !== key) {
        _extras = { key, picks: null };
        findExtras().catch((e) => { console.error('❌ Something extra failed:', e); return []; }).then((picks) => {
            if (_extras.key !== key) return;
            _extras.picks = picks;
            if (picks.length && document.getElementById('aw-something-extra')) renderSomethingExtraInPlace();
            updateAddExerciseList();
        });
    }
    return _extras.picks;
}

const somethingExtraHTML = (picks) => (picks?.length ? `
        <button type="button" class="aw-swap-pick" onclick="awAddExercise()">
            <span class="js-row__info">
                <span class="js-row__name">Got a few minutes?</span>
                <span class="js-row__meta">${escapeHtml(`${picks[0].name}, ${extraDose(picks[0])}. ${picks[0].why || ''}`.trim())}</span>
            </span>
            <i class="fas fa-chevron-right" aria-hidden="true"></i>
        </button>` : '');

/** Under the last exercise, once every planned one is done. */
function renderSomethingExtra() {
    const picks = extrasNow();
    return planDone() ? `<div id="aw-something-extra" class="aw-something-extra">${somethingExtraHTML(picks)}</div>` : '';
}

function renderSomethingExtraInPlace() {
    const el = document.getElementById('aw-something-extra');
    if (el) el.innerHTML = somethingExtraHTML(_extras.picks);
}

/** The first rows of Add exercise, once every planned one is done. */
function extraRowsHTML() {
    const picks = extrasNow();
    if (!picks?.length) return '';
    const tiles = picks.map((p, i) => addTileHtml(p, null, { onclick: `awAddExtra(${i})`, line: [extraDose(p), p.equipment, p.why].filter(Boolean).join(' · ') }));
    return `<div class="aw-add-ex-group">Something extra</div>${exerciseGridHtml(tiles)}<div class="aw-add-ex-group">All exercises</div>`;
}

/** Add one for today. The saved workout stays as it is. */
export function awAddExtra(i) {
    const pick = _extras.picks?.[i];
    if (!pick) return;
    awCloseSheet();
    addExtraToday(pick);
    showNotification(`${pick.name} added for today. Your saved workout stays the same`, 'success');
}
window.awAddExtra = awAddExtra;

/** @param {object} pick - { name, sets, reps, equipment?, equipmentId? } */
export function addExtraToday(pick) {
    AppState.currentWorkout.exercises.push(extraRow(pick));
    const idx = AppState.currentWorkout.exercises.length - 1;
    AppState.savedData.exercises[`exercise_${idx}`] = { sets: [], ...(pick.equipment ? { equipment: pick.equipment, equipmentId: pick.equipmentId || null } : {}) };
    loadAutofillForExercise(idx, { reseed: true, trigger: 'insert' });
    debouncedSaveWorkoutData(AppState);
    awJumpTo(idx);
    return idx;
}

const muscleOf = (ex) => muscleKey(ex.name || ex.machine || '', canonicalBodyPart(ex) || '');

/** A body part or one of its muscles, as the exercise library files them, or the Push/Pull this workout was started with. */
function inAddFilter(ex, filter) {
    if (isFocus(filter)) return matchesFocus(ex, filter);
    return BODY_PARTS.includes(filter) ? canonicalBodyPart(ex) === filter : muscleOf(ex) === filter;
}

/** Push or Pull, in a workout started with it. */
function pushOrPull() {
    const focus = AppState.savedData?.isFreestyle ? freestyleFocusOf(AppState.savedData) : null;
    return isFocus(focus) ? focus : null;
}

function awExerciseBucket(ex) {
    const bp = (ex.bodyPart || ex.category || '').toLowerCase();
    if (bp.includes('chest') || bp.includes('pec')) return 'Chest';
    if (bp.includes('back') || bp.includes('lat') || bp.includes('trap')) return 'Back';
    if (bp.includes('leg') || bp.includes('glute') || bp.includes('quad') ||
        bp.includes('hamstring') || bp.includes('calf') || bp.includes('calve')) return 'Legs';
    if (bp.includes('shoulder') || bp.includes('delt')) return 'Shoulders';
    if (bp.includes('arm') || bp.includes('bicep') || bp.includes('tricep') ||
        bp.includes('forearm')) return 'Arms';
    if (bp.includes('core') || bp.startsWith('ab') || bp.includes('oblique')) return 'Core';
    if (bp.includes('cardio')) return 'Cardio';
    return 'Other';
}

/**
 * Open the add-exercise sheet. `seedFilter` (optional) pre-parks the body-part
 * filter — the freestyle quick-start passes its focus so "Legs" chosen at start
 * is already selected on the first open. Push and Pull span several body parts,
 * so they get a picture of their own (drawAddMuscles). Within one workout the
 * filter then sticks across opens; search always starts blank.
 */
export function awAddExercise(seedFilter = null) {
    awCloseMenus();
    const session = AppState.savedData?.startedAt || null;
    const validSeed = BODY_PARTS.includes(seedFilter) || (seedFilter && seedFilter === pushOrPull())
        ? { part: seedFilter, muscle: '' } : null;
    if (session !== addExerciseFilterSession) {
        addExerciseFilterSession = session;
        addExercisePick = validSeed || NO_PICK;
    } else if (validSeed) {
        addExercisePick = validSeed;
    }
    addExerciseSearch = '';
    _showLessCommon = false;
    _showAllExercises = false;

    // Freestyle memory (lazy) — a RESUMED freestyle session reaches this sheet
    // without startFreestyleWorkout's precompute. Hydrate once in the
    // background, then refresh the list in place. `null` = in-flight guard
    // (the list builder only renders the section for a real array).
    if (AppState.savedData?.isFreestyle && AppState._freestyleRecent === undefined) {
        AppState._freestyleRecent = null;
        (async () => {
            try {
                const [{ loadAllWorkouts }, mem] = await Promise.all([
                    import('../data/data-manager.js'),
                    import('../features/freestyle-memory.js'),
                ]);
                AppState._freestyleRecent = mem.getRecentFreestyleExercises(await loadAllWorkouts(AppState));
                updateAddExerciseList();
            } catch {
                AppState._freestyleRecent = [];
            }
        })();
    }

    renderAddExerciseSheet();
    refreshWhenGuidesLoad(updateAddExerciseList);
}

/** Draw the list again once the pictures and other names are in, if they weren't yet. */
async function refreshWhenGuidesLoad(redraw) {
    if (_guidesLoaded) return;
    _guidesLoaded = await loadGuideIndex();
    if (_guidesLoaded) redraw();
}
let _guidesLoaded = false;

/**
 * Going exercise by exercise, the sheet opens on a few to pick from. A body
 * part, a search or "Show all" brings the whole library.
 */
const suggesting = () => Boolean(AppState.savedData?.isFreestyle) && !_showAllExercises
    && !addExercisePick.part && !addExerciseSearch.trim();
let _showAllExercises = false;

const suggestionsNow = (log) => suggestNext({
    library: AppState.exerciseDatabase || [], log, partOf: awExerciseBucket,
    inWorkout: (AppState.currentWorkout?.exercises || []).map(getExerciseName),
});

const suggestionsHTML = (picks, log) => picks.map(ex => {
    const name = getExerciseName(ex);
    return `
        <button type="button" class="ex-row" onclick="awInsertExercise('${escapeJsArg(name)}')">
            ${exercisePicHtml(name)}
            <span class="ex-row__text"><span class="ex-row__name">${escapeHtml(name)}</span><span class="ex-row__line">${escapeHtml(exerciseLine(ex, log))}</span></span>
        </button>`;
}).join('') + '<button type="button" class="btn btn-secondary btn-block" onclick="awShowAllExercises()">Show all exercises</button>';

export function awShowAllExercises() {
    _showAllExercises = true;
    updateAddExerciseList();
}
window.awShowAllExercises = awShowAllExercises;

/** What the sheet and the empty screen ask. */
const pickTitle = () => (!AppState.savedData?.isFreestyle ? 'Add exercise' : AppState.currentWorkout?.exercises?.length ? 'What’s next?' : 'What are you doing first?');

/**
 * The add-exercise list inner HTML — ONE builder shared by the initial sheet
 * render and the in-place filter/search updates (they used to duplicate this
 * markup and drift).
 *
 * Sections, in order:
 *   1. Freestyle memory — "Recent" (exercises this user actually freestyled
 *      recently, deduped, matching the active body-part filter, minus ones
 *      already in this workout). Only for freestyle sessions, only when not
 *      searching. This is what makes leg-day #10 open onto HIS list instead
 *      of the full library.
 *   2. The filtered library (capped at 50).
 *   3. "+ Create <typed>" row when the search has no exact match.
 */
function buildAddExerciseListHTML() {
    const library = withWorkoutOnlyExercises(AppState.exerciseDatabase || []);
    const log = loggedExercises(AppState.exerciseDatabase, AppState.workouts);
    const filter = filterOf(addExercisePick);
    if (suggesting()) {
        const picks = suggestionsNow(log);
        if (picks.length) return suggestionsHTML(picks, log);
    }
    const filtered = yoursFirst(filterAddExerciseList(library, filter, addExerciseSearch), log, addExerciseSearch);
    const tileOf = (ex) => addTileHtml(ex, log, { onclick: `awInsertExercise('${escapeJsArg(ex.name || ex.machine || 'Unknown')}')` });

    // Show an inline "+ Create" row when the search yields no exact match —
    // create + insert in one tap instead of a detour through the library.
    // `filtered` spans every body part while searching, so this checks the
    // whole library.
    const trimmed = (addExerciseSearch || '').trim();
    const exactMatch = trimmed && filtered.some(ex => isCalled(ex, trimmed)
        // "DB chest fly" IS Dumbbell Fly: don't offer to make a second one.
        || guideFor(ex.name || ex.machine)?.names?.some(n => n.toLowerCase() === trimmed.toLowerCase())
    );
    const createRowHTML = trimmed && !exactMatch
        ? `<div class="aw-add-ex-row aw-add-ex-row--create" onclick="awCreateAndInsertExercise('${escapeJsArg(trimmed)}')">
                <i class="fas fa-plus-circle"></i>
                <span class="aw-add-ex-row__name">Create "${escapeHtml(trimmed)}"</span>
                <span class="aw-add-ex-row__cat">New</span>
            </div>`
        : '';

    let recentHTML = '';
    if (!trimmed && AppState.savedData?.isFreestyle && Array.isArray(AppState._freestyleRecent)) {
        const inWorkout = new Set((AppState.currentWorkout?.exercises || [])
            .map(e => (e.machine || e.name || '').toLowerCase()));
        const recent = AppState._freestyleRecent
            .filter(r => r.name && !inWorkout.has(r.name.toLowerCase()))
            // A leg day's own list keeps its glute exercises, which the library files apart.
            .filter(r => filter === 'All' || inAddFilter(r, filter) || awExerciseBucket(r) === filter)
            .slice(0, 5);
        if (recent.length) {
            recentHTML = `<div class="aw-add-ex-group">Recent</div>`
                + exerciseGridHtml(recent.map(tileOf))
                + `<div class="aw-add-ex-group">All exercises</div>`;
        }
    }

    return (trimmed ? '' : extraRowsHTML()) + holdHintHtml(filtered.map(ex => ex.name || ex.machine)) + recentHTML
        + exerciseGridHtml(filtered.slice(0, 50).map(tileOf))
        + (filtered.length > 50 ? `<div class="aw-add-ex-truncated">Showing 50 of ${filtered.length} — refine your search</div>` : '')
        + lessCommonHTML(library, filter, addExerciseSearch, tileOf)
        // Under the matches: on top, a half-typed "Ex" was the first thing to tap.
        + createRowHTML
        + (filtered.length === 0 && !createRowHTML && !recentHTML ? '<div class="empty-state-compact"><p>No exercises match</p></div>' : '');
}

function renderAddExerciseSheet() {
    const exerciseCount = AppState.currentWorkout.exercises.length;

    const body = `
        <div class="field-search field-search--sticky">
            <i class="fas fa-search"></i>
            <input type="text" placeholder="Search exercises…" value="${escapeAttr(addExerciseSearch)}"
                   oninput="awSetAddSearch(this.value)">
        </div>
        <div class="muscle-row aw-add-muscles" role="group" aria-label="Muscle"></div>
        <div id="aw-add-exercise-list">${buildAddExerciseListHTML()}</div>
    `;

    openSheet({
        title: pickTitle(),
        subtitle: exerciseCount ? `${exerciseCount} exercise${exerciseCount === 1 ? '' : 's'} so far` : '',
        body,
        actions: [
            { label: 'Close', onClick: 'awCloseSheet()' },
        ],
    });
    drawMyMuscles();
}

const drawMyMuscles = () => drawAddMuscles(addExercisePick, { onPart: 'awSetAddFilter', onMuscle: 'awSetAddMuscle', focus: pushOrPull() });

/** A body part, Push or Pull; '' = all of them. */
export function awSetAddFilter(part) {
    addExercisePick = pickPart(addExercisePick, part);
    _showAllExercises = !addExercisePick.part;
    drawMyMuscles();
    updateAddExerciseList();
}

export function awSetAddMuscle(muscle) {
    addExercisePick = pickMuscle(addExercisePick, muscle);
    drawMyMuscles();
    updateAddExerciseList();
}
window.awSetAddMuscle = awSetAddMuscle;

function updateAddExerciseList() {
    const listEl = document.getElementById('aw-add-exercise-list');
    if (!listEl) return;
    listEl.innerHTML = buildAddExerciseListHTML();
}

export function awSetAddSearch(query) {
    addExerciseSearch = query;
    updateAddExerciseList();
}

/** Put one at the end of the workout; it opens with last time's sets. Returns its place. */
function appendExercise(exerciseName) {
    const library = AppState.exerciseDatabase || [];
    const template = library.find(ex => (ex.name || ex.machine) === exerciseName);

    const newExercise = template
        ? JSON.parse(JSON.stringify(template))
        : { name: exerciseName, sets: 3, defaultReps: 10, category: 'Push' };
    // Its `sets` is the library default, not a plan — last session's count seeds.
    newExercise._addedLive = true;

    // Add to workout
    AppState.currentWorkout.exercises.push(newExercise);

    // Initialize saved data for new exercise
    const idx = AppState.currentWorkout.exercises.length - 1;
    AppState.savedData.exercises[`exercise_${idx}`] = { sets: [] };

    // Load autofill for the new exercise
    loadAutofillForExercise(idx, { reseed: true, trigger: 'insert' });

    debouncedSaveWorkoutData(AppState);
    return idx;
}

/** From the exercise library, while a workout is going on: it waits at the end. */
export function addToLiveWorkout(exerciseName) {
    appendExercise(exerciseName);
    renderAll();
}

/** Take back the last one with this name. False once a set of it is done. */
export function takeOutOfLiveWorkout(exerciseName) {
    const idx = (AppState.currentWorkout?.exercises || []).map(getExerciseName).lastIndexOf(exerciseName);
    if (idx < 0 || liftStarted(idx)) return false;
    removeExerciseAt(idx);
    renderAll();
    return true;
}

export function awInsertExercise(exerciseName) {
    const idx = appendExercise(exerciseName);
    awCloseSheet();

    // Jump to new exercise
    awJumpTo(idx);
    showNotification(`${exerciseName} added`, 'success');
}

/**
 * Persist a brand-new exercise to the user's library AND drop it straight
 * into the active workout. Wires the "Create [search]" row in the
 * Add-exercise sheet — previously the user had to bail out of the workout,
 * navigate to the exercise library to create it, then come back. Defaults
 * use the active category filter when one is selected so the new exercise
 * lands in a sensible bucket.
 */
export function awCreateAndInsertExercise(rawName, { sure = false } = {}) {
    const name = (rawName || '').trim();
    if (!name) return;
    if (!sure && askSameExercise(name, {
        onUse: (record) => awInsertExercise(getExerciseName(record)),
        onAdd: () => awCreateAndInsertExercise(name, { sure: true }),
    })) return;
    if (!AppState.currentUser) {
        showNotification('Sign in to add custom exercises', 'warning');
        return;
    }

    // Default the new exercise's body part to the active filter — falls back to
    // 'Chest' ("Back" on a Pull day) so it lands in a real bucket.
    const { part } = addExercisePick;
    const bodyPart = BODY_PARTS.includes(part) ? part : part === 'Pull' ? 'Back' : 'Chest';
    const record = createExerciseLocalFirst({ name, bodyPart });
    awInsertExercise(getExerciseName(record));
}

/**
 * Put a typed-in exercise in the in-memory library NOW and save it in the
 * background. Creating used to wait for three rounds of server reads and
 * writes with the sheet still open and nothing on screen, so on gym signal
 * every extra tap added the exercise again (Dec 2026).
 * Returns the library's own record when the name is already there.
 */
function createExerciseLocalFirst({ name, bodyPart, sets = 3, reps = 10 }) {
    const lower = name.toLowerCase();
    const existing = (AppState.exerciseDatabase || [])
        .find(ex => (ex.name || ex.machine || '').toLowerCase() === lower);
    if (existing) return existing;

    const record = {
        name, machine: name, bodyPart, equipmentType: 'Machine',
        sets, reps, weight: 0, video: '', isCustom: true, isDefault: false,
    };
    AppState.exerciseDatabase = [...(AppState.exerciseDatabase || []), record];
    saveCreatedExercise(record);
    return record;
}

async function saveCreatedExercise(record) {
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        record.id = await new FirebaseWorkoutManager(AppState).saveCustomExercise({ ...record });
    } catch (err) {
        // The workout keeps the exercise either way; only the library misses it.
        console.error('Saving the new exercise to the library failed:', err);
        AppState.exerciseDatabase = (AppState.exerciseDatabase || []).filter(ex => ex !== record);
        showNotification(`"${record.name}" is in this workout but didn't save to your exercises`, 'warning');
    }
}

// ===================================================================
// SHARED ADD-EXERCISE SHEET (Phase 4)
// Parallel path that mirrors awAddExercise's UI but is driven by a
// caller-supplied callback. Active-workout flow (awAddExercise +
// awInsertExercise) is untouched — code duplication is a deliberate
// safety tradeoff so live sessions can't regress.
// ===================================================================

let _sharedAddExerciseContext = null;
// Shape: { targetWorkoutLabel: string, alreadyAdded: Set<string>, onSelect: (exerciseRecord) => void|Promise, onCreateRequested?: (query: string) => void }
let _sharedAddSearch = '';
let _sharedAddPick = NO_PICK;

/** `onSelectMany` instead of `onSelect`: taps pick and unpick, and the button at the bottom hands them all over. */
export function openSharedAddExerciseSheet({ targetWorkoutLabel, alreadyAdded, onSelect, onSelectMany = null, onCreateRequested, title, gymSection }) {
    if (typeof (onSelectMany || onSelect) !== 'function') {
        console.error('openSharedAddExerciseSheet: onSelect is required');
        return;
    }
    awCloseMenus();
    _sharedAddSearch = '';
    _sharedAddPick = NO_PICK;
    _showLessCommon = false;
    const addedSet = new Set((alreadyAdded || []).map(n => (n || '').toLowerCase()).filter(Boolean));
    _sharedAddExerciseContext = {
        title: title || 'Add exercise',
        targetWorkoutLabel: targetWorkoutLabel || '',
        alreadyAdded: addedSet,
        onSelect,
        onSelectMany,
        picked: [],
        onCreateRequested: typeof onCreateRequested === 'function' ? onCreateRequested : null,
        // F3: optional leading "Done at [gym]" group — {gym, exercises[]}
        gymSection: gymSection || null,
    };
    renderSharedAddExerciseSheet();
    refreshWhenGuidesLoad(updateSharedAddListInPlace);
}

function renderSharedAddExerciseSheet() {
    const ctx = _sharedAddExerciseContext;
    if (!ctx) return;

    const body = `
        <div class="field-search field-search--sticky">
            <i class="fas fa-search"></i>
            <input type="text" placeholder="Search exercises…" value="${escapeAttr(_sharedAddSearch)}" oninput="awSharedAddSetSearch(this.value)">
        </div>
        <div class="muscle-row aw-add-muscles" role="group" aria-label="Muscle"></div>
        <div id="aw-shared-add-list">
            ${renderSharedAddListBody()}
        </div>
    `;

    openSheet({
        title: ctx.title || 'Add exercise',
        subtitle: ctx.targetWorkoutLabel,
        body,
        actions: [
            { label: 'Close', onClick: 'awSharedAddCancel()' },
            ...(ctx.onSelectMany ? [{ label: 'Tap the ones you want', onClick: 'awSharedAddMany()', primary: true }] : []),
        ],
    });
    drawSharedMuscles();
    if (ctx.onSelectMany) drawPickedCount();
}

/** The button of a sheet that picks several says how many. */
function drawPickedCount() {
    const button = document.querySelector('#aw-sheet .sheet__footer button:last-child');
    const n = _sharedAddExerciseContext?.picked.length || 0;
    if (!button) return;
    button.disabled = !n;
    button.textContent = n ? `Add ${n} exercise${n === 1 ? '' : 's'}` : 'Tap the ones you want';
}

export async function awSharedAddMany() {
    const ctx = _sharedAddExerciseContext;
    if (!ctx?.picked.length) return;
    _sharedAddExerciseContext = null;
    awCloseSheet();
    try { await ctx.onSelectMany(ctx.picked); } catch (e) { console.error('Shared add-exercise onSelectMany threw:', e); }
}

function getFilteredSharedAddExercises() {
    const library = withWorkoutOnlyExercises(AppState.exerciseDatabase || []);
    return filterAddExerciseList(library, filterOf(_sharedAddPick), _sharedAddSearch);
}

function renderSharedAddListBody() {
    const ctx = _sharedAddExerciseContext;
    if (!ctx) return '';

    const log = loggedExercises(AppState.exerciseDatabase, AppState.workouts);
    const filtered = yoursFirst(getFilteredSharedAddExercises(), log, _sharedAddSearch);
    const slice = filtered.slice(0, 50);

    const renderRow = (ex) => {
        const name = ex.name || ex.machine || 'Unknown';
        if (ctx.onSelectMany) {
            const on = ctx.picked.some(p => (p.name || p.machine) === name);
            return exerciseTileHtml(name, {
                line: on ? 'Added' : exerciseLine(ex, log),
                attrs: `onclick="awSharedAddInsert('${escapeJsArg(name)}')" aria-pressed="${on}"`,
                className: on ? 'ex-tile--picked' : '',
            });
        }
        return addTileHtml(ex, log, { onclick: `awSharedAddInsert('${escapeJsArg(name)}')`, added: ctx.alreadyAdded.has(name.toLowerCase()) });
    };

    // F3: leading "Done at [gym]" group (same rows, one extra section —
    // D8). Hidden while searching/filtering so results stay tight.
    let gymHtml = '';
    if (ctx.gymSection && !_sharedAddSearch && !_sharedAddPick.part
        && ctx.gymSection.exercises?.length > 0) {
        gymHtml = `
            <div class="aw-add-ex-group">Done at ${escapeHtml(ctx.gymSection.gym)}</div>
            ${exerciseGridHtml(ctx.gymSection.exercises.map(renderRow))}
            <div class="aw-add-ex-group">All exercises</div>
        `;
    }

    const rowsHtml = holdHintHtml(slice.map(ex => ex.name || ex.machine)) + gymHtml + exerciseGridHtml(slice.map(renderRow));
    const truncated = filtered.length > 50
        ? `<div class="aw-add-ex-truncated">Showing 50 of ${filtered.length} — refine your search</div>`
        : '';
    const more = lessCommonHTML(withWorkoutOnlyExercises(AppState.exerciseDatabase || []), filterOf(_sharedAddPick), _sharedAddSearch, renderRow);

    // "Create [query]" row whenever a query is typed and the caller supports
    // creation — not only on zero results. Gating it on an empty result set
    // meant any partial match ("Cable row" while typing "Cable row wide")
    // hid the row, which read as "no way to save the exercise I created"
    // (8/20 swap-menu reports).
    let createRow = '';
    if (_sharedAddSearch && ctx.onCreateRequested) {
        createRow = `<div class="aw-add-ex-row aw-add-ex-row--create" onclick="awSharedAddCreate('${escapeJsArg(_sharedAddSearch)}')">
            <span class="aw-add-ex-row__name"><i class="fas fa-plus"></i> Create &quot;${escapeHtml(_sharedAddSearch)}&quot;</span>
        </div>`;
    }

    const empty = (filtered.length === 0 && !createRow)
        ? '<div class="empty-state-compact"><p>No exercises match</p></div>'
        : '';

    return rowsHtml + truncated + empty + createRow + more;
}

function updateSharedAddListInPlace() {
    const listEl = document.getElementById('aw-shared-add-list');
    if (!listEl) return;
    listEl.innerHTML = renderSharedAddListBody();
}

const drawSharedMuscles = () => drawAddMuscles(_sharedAddPick, { onPart: 'awSharedAddSetFilter', onMuscle: 'awSharedAddSetMuscle' });

export function awSharedAddSetFilter(part) {
    _sharedAddPick = pickPart(_sharedAddPick, part);
    drawSharedMuscles();
    updateSharedAddListInPlace();
}

export function awSharedAddSetMuscle(muscle) {
    _sharedAddPick = pickMuscle(_sharedAddPick, muscle);
    drawSharedMuscles();
    updateSharedAddListInPlace();
}
window.awSharedAddSetMuscle = awSharedAddSetMuscle;

export function awSharedAddSetSearch(query) {
    _sharedAddSearch = query;
    updateSharedAddListInPlace();
}

export async function awSharedAddInsert(exerciseName) {
    const ctx = _sharedAddExerciseContext;
    if (!ctx) { awCloseSheet(); return; }
    const library = AppState.exerciseDatabase || [];
    const exerciseRecord = library.find(ex => (ex.name || ex.machine) === exerciseName)
        || { name: exerciseName, machine: exerciseName };
    if (ctx.onSelectMany) {
        const others = ctx.picked.filter(p => (p.name || p.machine) !== exerciseName);
        ctx.picked = others.length < ctx.picked.length ? others : [...ctx.picked, exerciseRecord];
        updateSharedAddListInPlace();
        drawPickedCount();
        return;
    }
    const cb = ctx.onSelect;
    _sharedAddExerciseContext = null;
    awCloseSheet();
    try { await cb(exerciseRecord); } catch (e) { console.error('Shared add-exercise onSelect threw:', e); }
}

export function awSharedAddCreate(query) {
    const ctx = _sharedAddExerciseContext;
    if (!ctx || !ctx.onCreateRequested) { awCloseSheet(); return; }
    const cb = ctx.onCreateRequested;
    _sharedAddExerciseContext = null;
    awCloseSheet();
    try { cb(query); } catch (e) { console.error('Shared add-exercise onCreateRequested threw:', e); }
}

export function awSharedAddCancel() {
    _sharedAddExerciseContext = null;
    awCloseSheet();
}

// ===================================================================
// UNIT TOGGLE
// ===================================================================

/**
 * Convert a set list to `toUnit` in place, each set from its OWN
 * originalUnit (an autofilled set can be in a different unit than the
 * exercise). The typed plate number travels with the total (D7) — left in
 * the old unit, completion would read 120 kg as 120 lbs of plates.
 * Switching back gives the numbers there were: rounding twice made 365 lb 365.1.
 */
const NUMBERS = ['weight', '_plateWeight', '_equipBaseWeight', 'addedWeight', 'bodyWeight', 'bodyWeightUnit'];
const numbersOf = (set) => Object.fromEntries(NUMBERS.filter((k) => k in set).map((k) => [k, set[k]]));
const beforeSwitch = new WeakMap(); // set -> { unit, was, now }

function convertSetsUnit(sets, fallbackFrom, toUnit) {
    for (const set of sets || []) {
        if (!set) continue;
        const from = set.originalUnit || fallbackFrom;
        if (from === toUnit) { set.originalUnit = toUnit; continue; }
        const was = numbersOf(set);
        const last = beforeSwitch.get(set);
        if (last?.unit === toUnit && JSON.stringify(last.now) === JSON.stringify(was)) {
            Object.assign(set, last.was, { originalUnit: toUnit });
            beforeSwitch.set(set, { unit: from, was, now: last.was });
            continue;
        }
        if (set.weight != null && set.weight > 0) set.weight = convertWeight(set.weight, from, toUnit);
        if (typeof set._plateWeight === 'number' && set._plateWeight > 0) {
            set._plateWeight = convertWeight(set._plateWeight, from, toUnit);
        }
        if (set._equipBaseWeight > 0) set._equipBaseWeight = convertWeight(set._equipBaseWeight, from, toUnit);
        if (set.isBodyweight) {
            set.addedWeight = convertWeight(set.addedWeight || 0, from, toUnit);
            set.bodyWeight = convertWeight(set.bodyWeight || 0, set.bodyWeightUnit || 'lbs', toUnit);
            set.bodyWeightUnit = toUnit;
        }
        set.originalUnit = toUnit;
        beforeSwitch.set(set, { unit: from, was, now: numbersOf(set) });
    }
}

/**
 * The lb | kg switch: two buttons, so tapping the side that's already lit does
 * nothing. It was one button that flipped whichever side you tapped (Dec 2026).
 */
export function awSetUnit(exerciseIdx, unit) {
    const current = AppState.exerciseUnits?.[exerciseIdx] || AppState.globalUnit || 'lbs';
    if ((unit === 'kg') === (current === 'kg')) return;
    awToggleUnit(exerciseIdx);
}

export function awToggleUnit(exerciseIdx) {
    const current = AppState.exerciseUnits?.[exerciseIdx] || AppState.globalUnit || 'lbs';
    const newUnit = current === 'lbs' ? 'kg' : 'lbs';
    if (!AppState.exerciseUnits) AppState.exerciseUnits = {};
    AppState.exerciseUnits[exerciseIdx] = newUnit;

    // Equipment unit memory — remember the flip on the equipment doc so this
    // machine opens in the right unit next session (renderExerciseView reads
    // preferredUnit back). Keyed on the doc, so two same-named machines at
    // different gyms each keep their own. Fire-and-forget: memory is a bonus.
    {
        const memKey = `exercise_${exerciseIdx}`;
        const memSaved = AppState.savedData?.exercises?.[memKey];
        const memEx = AppState.currentWorkout?.exercises?.[exerciseIdx];
        const memDoc = getEquipmentDoc(
            memSaved?.equipment || memEx?.equipment || null,
            memSaved?.equipmentId || memEx?.equipmentId || null);
        if (memDoc?.id && memDoc.preferredUnit !== newUnit) {
            memDoc.preferredUnit = newUnit; // keep the cache in sync immediately
            import('../data/firebase-workout-manager.js')
                .then(({ FirebaseWorkoutManager }) =>
                    new FirebaseWorkoutManager(AppState).updateEquipment(memDoc.id, { preferredUnit: newUnit }))
                .catch(() => { /* offline / race — cache already updated */ });
        }
    }

    // Convert existing set values. Use each set's OWN originalUnit as the
    // source — an autofilled set may be in a different unit than the current
    // exerciseUnits value. Using `current` blindly caused 70 lbs autofill to
    // be mis-converted as if it were 70 kg when the user toggled.
    const key = `exercise_${exerciseIdx}`;
    const savedEx = AppState.savedData.exercises[key];
    convertSetsUnit(savedEx?.sets, current, newUnit);

    // Surgical DOM update — preserve input focus (Phase C polish: don't call renderAll).
    // If the current exercise in view matches, update the unit toggle label + weight
    // column label + every weight input in place. Any other exercise stays stale
    // until its view is opened (same as today).
    if (exerciseIdx === currentExerciseIdx) {
        // The segmented lb | kg control; the column label ("Weight" / "Added" /
        // "Plates") doesn't carry the unit, so it stays as it is.
        document.querySelectorAll('.aw-unit-seg button[data-unit]').forEach((b) => {
            const on = (b.dataset.unit === 'kg') === (newUnit === 'kg');
            b.classList.toggle('on', on);
            b.setAttribute('aria-pressed', String(on));
        });

        const exercise = AppState.currentWorkout.exercises[exerciseIdx];
        const isBW = isBodyweightExercise(exercise);
        const equipDoc = gearFor(exerciseIdx);
        const hasBaseWeight = !isBW && equipDoc && equipDoc.baseWeight > 0;
        const own = ownWeight(exercise, equipDoc);

        // Update weight inputs to the new unit. Only a typed or logged row
        // has a VALUE; an autofilled row keeps its number in the placeholder
        // (D7: writing it as a value made the next check-off read it as typed
        // and log plates + base).
        (savedEx?.sets || []).forEach((set, setIdx) => {
            const input = document.querySelector(`.aw-set-row[data-set-idx="${setIdx}"] input[data-field="weight"]`);
            if (!input || document.activeElement === input) return;
            // The base in this set's unit (its total is stored in it).
            const base = hasBaseWeight ? equipBaseIn(equipDoc, set.originalUnit || newUnit) : 0;
            const raw = plateRelativeDisplay(set, base);
            const shown = raw != null ? Math.round(raw * 10) / 10 : null;
            if (set._userEdited || set.completed) {
                input.value = shown != null && !(own && !shown) ? shown : '';
            } else {
                input.value = '';
                input.placeholder = own && !shown ? ONLY_BODY : shown != null ? shown : newUnit;
            }
        });

        // Re-render the last-session row in place so its summary numbers and
        // unit label reflect the new unit.
        const lastCard = document.querySelector('.aw-last');
        if (lastCard) {
            const cardHtml = renderLastSessionCard(getExerciseName(exercise), exerciseIdx);
            if (cardHtml) lastCard.outerHTML = cardHtml;
        }
    }

    debouncedSaveWorkoutData(AppState);
}

// ===================================================================
// REORDER EXERCISES
// ===================================================================

let reorderMode = false;

export function awToggleReorder() {
    reorderMode = !reorderMode;
    renderJumpSheetContent();
}

export function awMoveExercise(fromIdx, direction) {
    const toIdx = fromIdx + direction;
    const exercises = AppState.currentWorkout.exercises;
    if (toIdx < 0 || toIdx >= exercises.length) return;

    // Swap in template
    [exercises[fromIdx], exercises[toIdx]] = [exercises[toIdx], exercises[fromIdx]];

    // Swap in savedData
    const savedExercises = AppState.savedData.exercises;
    const fromKey = `exercise_${fromIdx}`;
    const toKey = `exercise_${toIdx}`;
    const fromData = savedExercises[fromKey] || { sets: [] };
    const toData = savedExercises[toKey] || { sets: [] };
    savedExercises[fromKey] = toData;
    savedExercises[toKey] = fromData;

    // Swap exerciseUnits too — keyed by index, so without this the unit
    // assignment desyncs after a reorder. Same root cause as the
    // savedData swap above: index-keyed per-exercise state must move
    // with its exercise.
    if (AppState.exerciseUnits) {
        const fromUnit = AppState.exerciseUnits[fromIdx];
        const toUnit = AppState.exerciseUnits[toIdx];
        if (toUnit !== undefined) AppState.exerciseUnits[fromIdx] = toUnit;
        else delete AppState.exerciseUnits[fromIdx];
        if (fromUnit !== undefined) AppState.exerciseUnits[toIdx] = fromUnit;
        else delete AppState.exerciseUnits[toIdx];
    }

    // Update current index if needed
    if (currentExerciseIdx === fromIdx) setExerciseIdx(toIdx);
    else if (currentExerciseIdx === toIdx) setExerciseIdx(fromIdx);

    debouncedSaveWorkoutData(AppState);
    window.inProgressWorkout = { ...AppState.savedData, originalWorkout: AppState.currentWorkout };

    // Re-render the jump sheet in place
    renderJumpSheetContent();
}

function renderJumpSheetContent() {
    const exercises = AppState.currentWorkout.exercises;
    const done = exercises.filter((ex, i) => {
        const saved = AppState.savedData?.exercises?.[`exercise_${i}`] || {};
        return saved.completed;
    }).length;
    const toGo = exercises.length - done;

    const body = exercises.map((ex, i) => {
        const saved = AppState.savedData?.exercises?.[`exercise_${i}`] || {};
        const isComplete = saved.completed === true;
        const isCurrent = i === currentExerciseIdx;
        const group = saved.group || ex.group;
        const exName = getExerciseName(ex);
        const targetSets = ex.sets || 3;
        const completedSets = (saved.sets || []).filter(s => s.completed).length;

        const supersetBadge = group ? `<span class="js-row__superset">SS ${group}</span>` : '';

        if (reorderMode) {
            return `
                <div class="js-row ${isCurrent ? 'current' : ''}">
                    <div class="js-row__reorder-btns">
                        <button class="js-row__move" onclick="awMoveExercise(${i}, -1)" ${i === 0 ? 'disabled' : ''} aria-label="Move up">
                            <i class="fas fa-chevron-up"></i>
                        </button>
                        <button class="js-row__move" onclick="awMoveExercise(${i}, 1)" ${i === exercises.length - 1 ? 'disabled' : ''} aria-label="Move down">
                            <i class="fas fa-chevron-down"></i>
                        </button>
                    </div>
                    <div class="js-row__info">
                        <div class="js-row__name">${i + 1}. ${escapeHtml(exName)}${supersetBadge}</div>
                        <div class="js-row__meta">${isComplete ? `${completedSets} sets done` : `${completedSets}/${targetSets} sets`}</div>
                    </div>
                </div>
            `;
        }

        let status = '';
        if (isComplete) status = '<div class="js-row__status done">✓</div>';
        else if (isCurrent) status = '<div class="js-row__status current">●</div>';

        return `
            <div class="js-row ${isCurrent ? 'current' : ''}" onclick="awJumpTo(${i}); awCloseSheet();">
                ${guideThumbHtml(exName) || '<div class="js-row__icon js-row__icon--equip"><i class="fas fa-dumbbell"></i></div>'}
                <div class="js-row__info">
                    <div class="js-row__name">${i + 1}. ${escapeHtml(exName)}${supersetBadge}</div>
                    <div class="js-row__meta">${isComplete ? `${completedSets} sets done` : `${completedSets}/${targetSets} sets`}</div>
                </div>
                ${status}
            </div>
        `;
    }).join('');

    openSheet({
        title: AppState.savedData?.workoutType || 'Workout',
        subtitle: `${done} done · ${toGo} to go`,
        body,
        // UD-2 — the list's own actions only. Add and Finish have their doors
        // (⋮ menu; the footer flips to Finish when every set is done).
        actions: [
            {
                label: reorderMode
                    ? '<i class="fas fa-check"></i> Done reordering'
                    : '<i class="fas fa-arrows-alt-v"></i> Reorder',
                onClick: 'awToggleReorder()',
                primary: reorderMode,
            },
            ...(!reorderMode ? [
                { label: 'Superset', onClick: 'awOpenSupersetSheet()' },
            ] : []),
            { label: 'Close', onClick: 'awCloseSheet(); awEndReorder();', primary: !reorderMode },
        ],
    });
}

export function awEndReorder() {
    reorderMode = false;
    renderAll(); // re-render pills to reflect new order
}

// ===================================================================
// BOTTOM SHEET UTILITY
// ===================================================================

// SH-3a — every active-workout sheet (equipment, add exercise, superset,
// machine settings, the "All" list…) renders through the shared primitive
// (js/core/ui/sheet.js): keyboard inset, page lock, inert, focus, Escape,
// swipe-down, stacking. Bodies and their handlers are unchanged; the sheet
// keeps id "aw-sheet" so in-place updates (chips, lists) still find it, and
// re-opening it re-renders in place.
function openSheet({ title, titleColor, subtitle, body, actions }) {
    openSheetPrimitive({
        id: 'aw-sheet', titleHTML: title, titleColor, subtitle, bodyHTML: body, actions,
    });
}

function closeSheetImmediate() {
    closeSheet('aw-sheet', { immediate: true });
}

export function awCloseSheet() {
    closeSheet('aw-sheet');
}

// ===================================================================
// AUTOFILL — load last session defaults for all exercises
// ===================================================================

export async function loadAutofillForAllExercises({ trigger = 'start', reseed = false } = {}) {
    const exercises = AppState.currentWorkout.exercises;
    // In the background: only an exercise that hurt lately needs it.
    loadPainNotes().then((notes) => {
        const today = AppState.getTodayDateString();
        if (exercises === AppState.currentWorkout?.exercises && exercises.some(ex => toAskAbout(notes, getExerciseName(ex), today))) renderAll();
    });
    for (let i = 0; i < exercises.length; i++) {
        await loadAutofillForExercise(i, { trigger, reseed });
    }
}

/**
 * Silent equipment-leak detector. Fires captureWarning when the last-session
 * autofill surfaces an equipment that shouldn't be linked to the exercise —
 * the class of bug the 6/9 "Shoulder Press paired with Standing Arm" report
 * caught. Cheap enough to run on every autofill: bails out early on the
 * happy path, only escalates to the async import + Firestore write when a
 * suspicious signal exists.
 *
 * Signal criteria (any one triggers a log):
 *   1) The surfaced equipment name doesn't exist in AppState._cachedEquipment
 *      at all (indicates history from a deleted/renamed record leaking in).
 *   2) The surfaced equipment doesn't include the current gym in its
 *      locations[] AND we're at a known gym (indicates the fallback tier
 *      pulled a session from a different gym after location-match failed).
 *   3) The surfaced equipment's exerciseTypes[] doesn't include the current
 *      exercise name (indicates the equipment was never actually linked to
 *      this exercise — the exact "leak" symptom).
 */
async function maybeLogEquipmentLeak({
    exerciseIdx,
    exerciseName,
    queryEquipment,
    queryLocation,
    lastSession,
    templateEquipment,
    userPickedEquipment,
    sameMachine = false,
}) {
    if (!lastSession || !lastSession.equipment) return;
    const surfaced = lastSession.equipment;

    // Skip the happy path: strict tier matched (query equipment === returned
    // equipment) means the resolution chain worked as intended, no leak.
    if (queryEquipment && surfaced === queryEquipment) return;

    // A machine is picked and the history came off a different one: its
    // numbers don't seed (sameMachine gate), nothing is adopted onto the
    // exercise, and the card says "from <machine>". The 11/06 + 11/08 warnings
    // were exactly this — summer sessions on machines since renamed/merged.
    if (queryEquipment && !sameMachine) return;

    // Skip supersets — the equipment surfaced is legitimately shared with a
    // grouped partner exercise (Calf Raise + Leg Press was the 7/2 false
    // positive). Explicit group on the exercise OR on savedEx.
    const exercise = AppState.currentWorkout?.exercises?.[exerciseIdx];
    const savedEx = AppState.savedData?.exercises?.[`exercise_${exerciseIdx}`];
    if (exercise?.group || savedEx?.group) return;

    const cachedEquipment = Array.isArray(AppState._cachedEquipment) ? AppState._cachedEquipment : [];
    const surfacedLC = surfaced.toLowerCase();
    const problem = surfacedMachineProblem({ surfaced, asked: queryEquipment, exercise: exerciseName, docs: cachedEquipment });
    if (!problem) return;
    const match = problem.machine;

    // Workout-partner heuristic: if the surfaced equipment is assigned to
    // ANY exercise in the current workout, it's likely a legitimate
    // relationship — either implicit superset that lost the group flag or
    // shared-equipment cluster. Also covers the case where the current
    // workout template has this equipment on another exercise.
    const workoutExercises = AppState.currentWorkout?.exercises || [];
    const surfacedIsWorkoutPartner = workoutExercises.some((ex, i) => {
        if (i === exerciseIdx) return false;
        const partnerEq = AppState.savedData?.exercises?.[`exercise_${i}`]?.equipment
            || ex.equipment
            || null;
        return partnerEq && partnerEq.toLowerCase() === surfacedLC;
    });
    if (surfacedIsWorkoutPartner) return;

    const missingFromLibrary = problem.missing;
    const locationMismatch = !!queryLocation && !!match &&
        !(match.locations || []).some(l => l && l.toLowerCase() === queryLocation.toLowerCase());
    const notLinkedToExercise = problem.notLinked;

    // Only trigger on GENUINE leak signals: equipment doesn't exist in the
    // library, or it exists but isn't linked to this exercise. Location
    // mismatch alone is not a leak — it's the location fallback tier
    // working as designed (user at gym A, no history there, fell back to
    // gym B session). Kept in context if some other signal fires so the
    // resolution chain is visible.
    if (!missingFromLibrary && !notLinkedToExercise) return;

    try {
        const { captureWarning } = await import('../utils/error-handler.js');
        captureWarning(
            `Autofill equipment leak: "${exerciseName}" surfaced "${surfaced}"`, // copy-ok: goes to the error log
            'loadAutofillForExercise',
            {
                exerciseName,
                surfacedEquipment: surfaced,
                queryEquipment,
                queryLocation,
                templateEquipment,
                userPickedEquipment,
                lastSessionDate: lastSession.date || null,
                lastSessionLocation: lastSession.location || null,
                signals: {
                    missingFromLibrary,
                    locationMismatch,
                    notLinkedToExercise,
                },
                // Enough of the matched record (if any) to see what was picked.
                matchedEquipmentSummary: match ? {
                    id: match.id || null,
                    name: match.name || null,
                    locations: match.locations || [],
                    exerciseTypesCount: (match.exerciseTypes || []).length,
                    hasCatalogRef: !!match.catalogRef,
                } : null,
                cachedEquipmentCount: cachedEquipment.length,
            }
        );
    } catch {
        // Diagnostic must never break autofill.
    }
}

// Per-slot generation counter: a newer autofill for the same exercise slot
// supersedes an older one still waiting on the network. Without it, quick
// A→B→C taps let the last resolver own the card and the first own the rows.
const _autofillGen = new Map();

/** Which path asked for an autofill — rides on every autofill_trace (AP-2). */
const AUTOFILL_TRIGGERS = ['start', 'resume', 'edit', 'equipment', 'replace', 'insert', 'location', 'coach', 'intent'];

/**
 * One structured autofill_trace per prefill (AP-2): what was asked, what the
 * history lookup returned, and whether rows were seeded (and if not, why).
 * Quiet + session-only, so it lands on the Error Log page for "screenshot
 * this when it looks wrong" without touching the badge or the persisted
 * store. Diagnostic must never break autofill.
 */
async function logAutofillTrace(trace) {
    try {
        const { captureTrace } = await import('../utils/error-handler.js');
        captureTrace(`autofill_trace: ${trace.exerciseName} · ${trace.trigger}`, 'loadAutofillForExercise', trace);
    } catch {
        // never break autofill
    }
}

/**
 * Load last-session history for one exercise and seed its set rows.
 *
 * `reseed` is for paths that CHANGE what the slot is (replace, add, switch
 * machine): render has already padded blank rows by then, so every untouched
 * row is replaced from the new history. Start/resume leave it off — there a
 * row with numbers in it may be a program adjustment that re-seeding from raw
 * history would undo, so only all-blank rows get filled.
 *
 * `trigger` names the path (AUTOFILL_TRIGGERS) for the trace.
 */
export async function loadAutofillForExercise(idx, { reseed = false, trigger = null } = {}) {
    const exercise = AppState.currentWorkout.exercises[idx];
    if (!exercise) return;
    const t0 = Date.now();
    const gen = (_autofillGen.get(idx) || 0) + 1;
    _autofillGen.set(idx, gen);
    const superseded = () => _autofillGen.get(idx) !== gen;
    const exName = getExerciseName(exercise);
    const key = `exercise_${idx}`;
    const savedEx = AppState.savedData?.exercises?.[key];
    // AP-6: what today's session is for (deload / heavy / build). Set once at
    // start or resume; every seed and nudge below reads it.
    const intent = intentFor(exercise, AppState.savedData?.sessionIntent || null);
    // Prefer the equipment the USER actually picked for this exercise (which
    // lives on savedEx after awSelectEquipment) over the template's default.
    // Without this, autofill ran with the template's stale equipment and
    // overwrote whatever the user just chose — and on a reordered exercise it
    // could point to a machine that wasn't even at the current gym.
    let equipName = savedEx?.equipment || exercise.equipment || null;
    let equipId = savedEx?.equipment ? (savedEx.equipmentId || null) : (exercise.equipmentId || null);
    // Location-aware autofill: prefer last-session matches at the current gym
    // so users on multiple gyms get the right numbers for "this exercise here".
    const sessionLoc = AppState.savedData?.location;
    const locName = typeof sessionLoc === 'object' ? sessionLoc?.name : sessionLoc;

    const trace = {
        exerciseIdx: idx,
        exerciseName: exName,
        trigger: AUTOFILL_TRIGGERS.includes(trigger) ? trigger : (trigger || 'unknown'),
        gen,
        reseed,
        superseded: false,
        queryEquipment: equipName,
        queryEquipmentId: equipId,
        queryLocation: locName || null,
        queryLocationType: typeof sessionLoc,
        intent: intent ? { mode: intent.mode, source: intent.source, weightPct: intent.weightPct ?? null } : null,
        resolved: null,
        seed: null,
        unit: {
            exerciseUnit: AppState.exerciseUnits?.[idx] || null,
            globalUnit: AppState.globalUnit || null,
        },
        durationMs: null,
    };
    const finishTrace = () => {
        trace.durationMs = Date.now() - t0;
        logAutofillTrace(trace);
    };
    const bail = () => {
        trace.superseded = true;
        finishTrace();
    };

    // Ensure the equipment cache is loaded so the hero can resolve base weight /
    // plate-loaded type on the very first render. Without this the plate button
    // (and base-weight label) were missing until the user opened the equipment
    // sheet — which is what populated the cache — so a machine already loaded on
    // the exercise showed no plate calculator until re-selected.
    if (!AppState._cachedEquipment || AppState._cachedEquipment.length === 0) {
        try {
            const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
            AppState._cachedEquipment = await new FirebaseWorkoutManager(AppState).getUserEquipment();
        } catch (e) { debugLog('equipment cache load failed', e); }
        if (superseded()) return bail();
    }

    // An undone plan change can bring back a machine that was combined with
    // another since. Its old name is an alias there, so the row follows it.
    const machine = machineOf(equipName, equipId, AppState._cachedEquipment);
    if (equipId && machine && machine.id !== equipId) {
        Object.assign(savedEx?.equipment ? savedEx : exercise, { equipment: machine.name, equipmentId: machine.id });
        equipName = machine.name;
        equipId = machine.id;
    }

    // Equipment-change call sites pass a stale `_lastSessionSets` from the
    // previous equipment. Clear it so the card doesn't flash old data while
    // the new query is in flight, and so a null result on the new equipment
    // genuinely hides the card instead of leaving stale data on screen.
    delete exercise._lastSessionSets;
    delete exercise._noHistory;
    delete exercise._lastSessionDaysAgo;
    delete exercise._lastSessionEquipment;
    delete exercise._overloadNudge;
    delete exercise._progression;
    delete exercise._rotateSuggestion;
    delete exercise._lastSessionOtherMachine;
    delete exercise._formVideoUrl;
    delete exercise._lastNote;
    delete exercise._noteStart;

    // Resolve the form video for this exercise+equipment combo so the hero
    // can show a one-tap play button without an async render. The priority
    // (the machine's own footage → the exercise's general example) lives in
    // resolveFormVideo. Failures are non-fatal — the button just doesn't show.
    try {
        const { resolveFormVideo } = await import('./form-video.js');
        const formVideo = await resolveFormVideo(exName, equipName, equipId);
        exercise._formVideoUrl = formVideo?.url || null;
        exercise._formVideoIsDefault = formVideo?.source === 'exercise';
    } catch {
        exercise._formVideoUrl = null;
    }
    if (superseded()) return bail();

    try {
        // preferBuild: seed from the last NON-deload session when one exists
        // (a deload's 65% rows must not become next week's starting point).
        const lastSession = await getLastSessionDefaults(exName, equipName, locName, equipId, { preferBuild: true });
        if (superseded()) return bail();
        // History from a DIFFERENT machine stays on the card as a labelled
        // reference ("from X") but never seeds the rows or a bump target —
        // a new machine starts fresh (10/23: "for prefill, I'd just start fresh").
        const sameMachine = historyFromSameMachine(equipName, equipId, lastSession);
        trace.resolved = lastSession ? {
            found: true,
            tier: lastSession.tier || null,
            cacheHit: !!lastSession.cacheHit,
            sameMachine,
            equipment: lastSession.equipment || null,
            equipmentId: lastSession.equipmentId || null,
            location: lastSession.location || null,
            date: lastSession.date || null,
            recovery: !!lastSession.recovery,
            setsCount: (lastSession.sets || []).length,
            sourceUnits: [...new Set((lastSession.sets || []).map(s => s.originalUnit || 'lbs'))],
            platesKnownCount: (lastSession.sets || []).filter(s => typeof s._plateWeight === 'number' && s._equipBaseWeight > 0).length,
        } : { found: false };
        // A barbell: the bar picked today, else the one from last time.
        const gear = getEquipmentDoc(equipName, equipId);
        const bar = isBarbell(gear) ? (savedEx?.bar || (sameMachine && lastSession?.bar) || null) : null;
        if (bar && lastSession && sameMachine) lastSession.sets = setsForBar(lastSession.sets, bar);
        trace.baseWeight = withBar(gear, bar)?.baseWeight || 0;
        exercise._noHistory = !lastSession?.sets?.length;
        // Silent health check: if the surfaced last-session equipment
        // doesn't exist in the user's library, or came from an exercise
        // history record that never actually linked this equipment, that's
        // an equipment-leak signal (the 6/9 report class). Auto-log with
        // the full resolution chain so I can see any remaining leak paths
        // my write-side fix didn't close. Non-blocking, best-effort.
        maybeLogEquipmentLeak({
            exerciseIdx: idx,
            exerciseName: exName,
            queryEquipment: equipName,
            queryLocation: locName,
            lastSession,
            templateEquipment: exercise.equipment || null,
            userPickedEquipment: savedEx?.equipment || null,
            sameMachine,
        });
        if (lastSession && lastSession.sets) {
            exercise._lastSessionSets = lastSession.sets;
            exercise._lastSessionDate = lastSession.date || null;
            // Capture the source equipment so the card can show "from <other
            // machine>" when the strict-match-failed fallback fired.
            exercise._lastSessionEquipment = lastSession.equipment || null;
            exercise._lastSessionOtherMachine = !sameMachine;
            exercise._lastNote = lastSession.notes || '';
            // Calculate days ago from the date string (YYYY-MM-DD)
            if (lastSession.date) {
                const sessionDate = new Date(lastSession.date + 'T12:00:00');
                const today = new Date();
                today.setHours(12, 0, 0, 0);
                exercise._lastSessionDaysAgo = Math.round((today - sessionDate) / (1000 * 60 * 60 * 24));
            }

            // No progression target off another machine's numbers.
            if (sameMachine) {
                // Smart overload nudge — multi-session progression coaching for the
                // last-session card. Reads the cached workout log (cheap); a failure
                // just leaves the simple last-session fallback in renderLastSessionCard.
                try {
                    const allWorkouts = await loadAllWorkouts(AppState);
                    trace.allWorkoutsCount = Array.isArray(allWorkouts) ? allWorkouts.length : null;
                    const nudgeUnit = AppState.exerciseUnits?.[idx] || AppState.globalUnit || 'lbs';
                    // Deload sessions are left out (AP-7) — a light week isn't a strength signal.
                    // AU-12 — this machine's series only (sameMachine already gates the nudge).
                    const sessions = buildExerciseSessions(allWorkouts, exName, nudgeUnit, {
                        machine: equipName || equipId ? { name: equipName, id: equipId } : null,
                        bar,
                    });
                    const repTarget = exercise.defaultReps || exercise.reps || null;
                    // Plate-aware jump: without 2.5s the smallest real barbell
                    // move is 10, not 5 — one increment feeds BOTH the advisory
                    // string and the seeded targets so they can never disagree.
                    // A pin stack that moves in its own steps uses those.
                    const plates = nudgeUnit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs;
                    const plainInc = weightIncrement(nudgeUnit, plates, getEquipmentDoc(equipName, equipId)?.weightStep);
                    // Near the top of a pin stack the last step is what's left of it.
                    const onStack = stepOnStack(sessions[0]?.topWeight, stackOf(gear, nudgeUnit), plainInc);
                    const progInc = onStack.inc;
                    exercise._progressionInc = progInc;
                    exercise._progressionSessions = sessions; // AU-3: plate-relative card nudge
                    // AU-11 (2/2) — set rows (and live mode, which reads _progression) pass today:
                    // a lift untouched for 6+ weeks restarts at its last weight.
                    const todayStr = AppState.getTodayDateString?.() || null;
                    exercise._overloadNudge = computeOverloadNudge(sessions, nudgeUnit, repTarget, progInc, intent, todayStr);
                    // 5.7.3 — structured target next to the advisory string: today's
                    // recommended weight/reps + a stall flag. A deload intent
                    // short-circuits to action 'deload' (no bump, no stall rung).
                    exercise._progression = progressionTarget(sessions, nudgeUnit, repTarget, progInc, intent, todayStr);
                    // Nothing heavier on the stack: no step up, and no "drop back" for staying there.
                    if (onStack.full && !isBodyweightExercise(exercise) && ['bump', 'start', 'consolidate', 'chase-rep', 'back-off', 'rotate'].includes(exercise._progression?.action) && !exercise._progression.warning) {
                        exercise._progression = fullStackTarget(sessions[0], repTarget);
                        exercise._overloadNudge = fullStackLine(exercise._progression);
                    }
                    // CP-4 — stall rung 3 hands off to the variety engine: name
                    // the stalest same-pattern machine at this gym in the nudge.
                    // Equipment may not be cached yet; then the plain string stands.
                    if (exercise._progression?.rotate && Array.isArray(AppState._cachedEquipment)) {
                        const library = AppState.exerciseDatabase || [];
                        const { swaps } = selectRotation({
                            exercises: [{ machine: exName, role: 'accessory', equipment: AppState.savedData?.exercises?.[key]?.equipment || exercise.equipment }],
                            equipment: AppState._cachedEquipment, location: locName || null,
                            lookup: (n) => library.find(e => (e.name || e.machine) === n),
                        });
                        if (swaps[0]) {
                            exercise._rotateSuggestion = swaps[0];
                            exercise._overloadNudge = `${exercise._progression.weight} ${nudgeUnit} has had its run — swap in ${swaps[0].to} (${swaps[0].equipment}, ${swaps[0].reason})`;
                        }
                    }
                } catch (e) {
                    debugLog('overload nudge failed', e);
                }
            }
            if (superseded()) return bail();
        }

        if (!AppState.savedData.exercises[key]) {
            AppState.savedData.exercises[key] = { sets: [] };
        }
        const sx = AppState.savedData.exercises[key];

        // Copy equipment from template ONLY if the user hasn't already
        // chosen something. Overwriting sx.equipment unconditionally was
        // the source of the "machines linked to exercises that don't have
        // them" report after a reorder — autofill clobbered the user's
        // pick with the template's default.
        if (!sx.equipment && exercise.equipment && !sx.equipmentExplicitNone) sx.equipment = exercise.equipment;
        // If the user hasn't picked equipment AND there's no template
        // default, but the last session at this gym used something, adopt
        // that. Makes "no equipment set" workflows pull through cleanly.
        // Only adopt history equipment that still resolves to a real
        // library doc. An unresolvable name is exactly the "started as
        // the wrong machine" leak: on 7/21 "Pec Deck" surfaced "Gymleco",
        // which matched nothing in the library (missingFromLibrary), yet
        // was written onto the exercise as though the user had picked it.
        if (!sx.equipment && !sx.equipmentExplicitNone && lastSession?.equipment && lastSession.location === locName) {
            const adopted = getEquipmentDoc(lastSession.equipment, lastSession.equipmentId || null);
            if (adopted) {
                sx.equipment = adopted.name || lastSession.equipment;
                // Name and id move together (D5) — an adopted name with a
                // stale or missing id sent id-first resolvers to the wrong doc.
                sx.equipmentId = adopted.id || null;
            }
        }
        if (bar && !sx.bar && sx.equipment) sx.bar = bar;
        if (exercise.group) sx.group = exercise.group;
        // Lighter for a sore joint: marked, so it doesn't count as getting weaker.
        if (exercise.lighter > 0) sx.lighter = exercise.lighter; else delete sx.lighter;
        // A deload week's effort cap shows as the RPE "aim" whatever path started it.
        if (intent?.mode === 'deload' && intent.rpeTarget && !exercise._rpeTarget) exercise._rpeTarget = intent.rpeTarget;

        const fromHistory =!!(lastSession && lastSession.sets && sameMachine);
        const progUnit = AppState.exerciseUnits?.[idx] || AppState.globalUnit || 'lbs';
        let seeded = fromHistory
            ? seedSetsFromLastSession(
                lastSession.sets, exercise._progression, intent, progUnit,
                exercise._progressionInc || (progUnit === 'kg' ? 2.5 : 5),
                { alreadyLight: !!lastSession.recovery, fallbackUnit: AppState.globalUnit || 'lbs', fromTarget: !isBodyweightExercise(exercise) && seedFromTarget(exercise, lastSession), targetSets: plannedSetCount(exercise) })
            // No history on this machine — template defaults. The template's
            // weight only when there's no history anywhere (a NEW machine
            // starts fresh) and the gear has no base weight (a template
            // number can't say whether it's plates or a total).
            : seedSetsFromTemplate(exercise, intent, {
                useTemplateWeight: !lastSession && !(getEquipmentDoc(equipName, equipId)?.baseWeight > 0)
                    && !isBuiltInWeight(exercise, AppState.globalUnit || 'lbs'),
                inc: exercise._progressionInc || weightIncrement(progUnit, progUnit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs),
                unit: progUnit,
            });

        // "Next time start at 62": their own number beats ours. Not in a lighter week, and not one that can't be meant.
        const asked = fromHistory && intent?.mode !== 'deload' && !isBodyweightExercise(exercise) ? startWeightIn(lastSession.notes) : null;
        if (asked) {
            const last = lastSession.sets.filter(s => s.weight > 0 && s.type !== 'warmup');
            const weight = convertWeight(asked.weight, asked.unit || last[0]?.originalUnit || progUnit, progUnit);
            const most = Math.max(0, ...last.map(s => convertWeight(s.weight, s.originalUnit || 'lbs', progUnit)));
            if (most > 0 && weight >= most * 0.4 && weight <= most * 1.6) {
                const plates = gear?.baseWeight > 0 || bar;
                seeded = startAt(seeded, weight, progUnit, convertWeight).map(s => (plates && s.weight > 0 ? { ...s, _plateWeight: s.weight } : s));
                exercise._noteStart = weight;
            }
        }

        const before = sx.sets || [];
        const allBlank = before.every(isBlankSet);
        trace.seed = {
            source: fromHistory ? 'history' : 'template',
            setsBefore: before.length,
            untouchedBefore: before.filter(s => !isTouchedSet(s)).length,
            attempted: reseed || allBlank,
            setsSeeded: 0,
            reasonNotSeeded: null,
        };
        if (reseed || allBlank) {
            sx.sets = mergeSeededSets(sx.sets, seeded);
            trace.seed.setsSeeded = sx.sets.filter(s => !isTouchedSet(s)).length;
        } else {
            trace.seed.reasonNotSeeded = 'rows already hold numbers (start/resume keeps them)';
        }
        // ?debug overlay + mismatch check read this (AP-2).
        exercise._autofillDebug = {
            trigger: trace.trigger, gen,
            query: equipName || null,
            from: lastSession?.equipment || null,
            tier: lastSession?.tier || null,
            sameMachine,
            source: trace.seed.source,
            seeded: trace.seed.setsSeeded,
            total: (sx.sets || []).length,
            recovery: !!lastSession?.recovery,
            seedUnit: progUnit,
            intent: intent?.mode || 'build',
        };
    } catch (err) {
        debugLog('Autofill failed for', exName, err);
        trace.error = err?.message || String(err);
    }

    finishTrace();

    // Re-render so the exercise that's currently in view picks up the freshly
    // loaded last-session card / placeholders. Fire-and-forget callers don't
    // have to remember to do this themselves — and the only cost on a no-op
    // path is one extra renderAll, which is cheap.
    if (idx === currentExerciseIdx) {
        renderAll();
    }
}

// ===================================================================
// UTILITIES
// ===================================================================

function formatElapsed(totalSeconds) {
    const h = Math.floor(totalSeconds / 3600);
    const m = Math.floor((totalSeconds % 3600) / 60);
    const s = totalSeconds % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function formatTimer(seconds) {
    if (seconds <= 0) return '0:00';
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
}

function getCategory(exercise) {
    const cat = (exercise.category || '').toLowerCase();
    if (cat.includes('push') || cat.includes('chest') || cat.includes('tricep')) return 'push';
    if (cat.includes('pull') || cat.includes('back') || cat.includes('bicep')) return 'pull';
    if (cat.includes('leg') || cat.includes('quad') || cat.includes('hamstring') || cat.includes('glute') || cat.includes('calf')) return 'legs';
    if (cat.includes('cardio')) return 'cardio';
    if (cat.includes('core') || cat.includes('ab')) return 'core';
    if (cat.includes('shoulder')) return 'push';
    if (cat.includes('arm')) return 'pull';
    return 'default';
}

/** Bodyweight detection — same as exercise-ui.js */
const BODYWEIGHT_PATTERNS = /pull.?up|chin.?up|dip(?!.*press)|push.?up|bodyweight|body weight|muscle.?up|inverted row|pistol squat|burpee|plank|l-sit|handstand|toes.?to.?bar|hanging|captain/i;

function isBodyweightExercise(exercise) {
    if (exercise.equipment || exercise.equipmentId) {
        const eq = getEquipmentDoc(exercise.equipment, exercise.equipmentId);
        if (eq?.equipmentType === 'Bodyweight') return true;
    }
    const name = exercise.machine || exercise.name || '';
    if (/seated dip/i.test(name)) return false; // a machine with its own weight, not a dip
    return BODYWEIGHT_PATTERNS.test(name);
}

/** What the weight box says when nothing was added to your own weight. */
const ONLY_BODY = 'Body weight';

/**
 * Lifted with your own weight, so an empty weight box means that and not "no
 * weight yet". Wider than isBodyweightExercise, which also adds your weight to
 * the total: a crunch is done with your own weight, but doesn't lift all of it.
 */
function ownWeight(exercise, equipDoc) {
    if (isBodyweightExercise(exercise)) return true;
    if (equipDoc && !/bodyweight|bench|rack/i.test(equipDoc.equipmentType || '')) return false;
    return (findInLibrary(getExerciseName(exercise), AppState.exerciseDatabase || []) || exercise).equipmentType === 'Bodyweight';
}

export function startDurationTimer() {
    clearDurationTimer();

    // Recompute elapsed from AppState.workoutStartTime on every tick instead
    // of incrementing a local counter. iOS pauses setInterval when backgrounded;
    // a counter-based approach loses those seconds forever, but timestamp-based
    // math catches up as soon as the interval resumes.
    const tick = () => {
        if (!AppState.workoutStartTime) return;
        const elapsed = Math.floor((Date.now() - AppState.workoutStartTime.getTime()) / 1000);
        const elapsedEl = document.querySelector('.aw-title__elapsed');
        if (elapsedEl) elapsedEl.textContent = formatElapsed(elapsed);
    };

    tick();
    durationInterval = setInterval(tick, 1000);
}

function clearDurationTimer() {
    if (durationInterval) {
        clearInterval(durationInterval);
        durationInterval = null;
    }
}

// The rest keeps counting: it stopped here until Dec 29, so one that ran out in
// Settings or on any other page neither chimed nor buzzed. stopRest() ends it.
function cleanup() {
    clearDurationTimer();
    exerciseMenuOpen = false;
    workoutMenuOpen = false;
    closeSheetImmediate();
}

// Cleanup: getLocationImports was a stub helper that nothing called.
// Real location helpers are in features/location-service.js.

// Export current index for external use
/**
 * AP-10 — flag THIS session as a deload (or undo it) without a program.
 * Rewrites the intent, then re-seeds every untouched row so the numbers on
 * screen follow: lighter with ↓ markers, or back to last time's targets.
 * Logged and typed sets are never touched.
 */
export async function awToggleSessionDeload() {
    if (!AppState.savedData) return;
    const { sessionOnlyDeloadIntent, MANUAL_DELOAD_WEIGHT_PCT } = await import('../features/session-intent.js');
    const wasDeload = AppState.savedData.sessionIntent?.mode === 'deload';
    if (wasDeload) {
        AppState.savedData.sessionIntent = {
            mode: 'build', weightPct: null, setDelta: null, repRange: null, rpeTarget: null,
            label: null, week: null, weeks: null, source: 'none', reason: 'Lighter session turned off',
        };
        if (/deload|recovery|light(?:er)? (?:week|session)/i.test(AppState.savedData.sessionLabel || '')) delete AppState.savedData.sessionLabel;
    } else {
        AppState.savedData.sessionIntent = sessionOnlyDeloadIntent();
        AppState.savedData.sessionLabel = 'Lighter session';
    }
    haptic('tap');
    await loadAutofillForAllExercises({ trigger: 'intent', reseed: true });
    renderAll();
    debouncedSaveWorkoutData(AppState);
    showNotification(wasDeload
        ? 'Back to a normal session'
        : `Lighter session — open sets are ${Math.abs(MANUAL_DELOAD_WEIGHT_PCT)}% lighter`, 'success', 2500);
}

export function getCurrentExerciseIdx() { return currentExerciseIdx; }
export function setCurrentExerciseIdx(idx) { setExerciseIdx(idx); }

/**
 * Where the workout is, for Home: the exercise they're on, how many are done,
 * what comes after this rest, and the rest itself when there is one.
 */
export function whereInWorkout(exercises, saved) {
    // Before it's opened again after a restart, the workout is only in inProgressWorkout.
    const data = AppState.savedData?.exercises ? AppState.savedData : { ...window.inProgressWorkout, exercises: saved };
    const idx = resumeExerciseIdx(data, exercises);
    const exercise = exercises[idx];
    const setsOf = (i) => (saved[`exercise_${i}`]?.sets || []).filter(s => s?.completed).length;
    const wanted = (i) => Math.max(saved[`exercise_${i}`]?.sets?.length || 0, Number(exercises[i]?.sets) || 3);
    const isDone = (i) => Boolean(saved[`exercise_${i}`]?.completed) || setsOf(i) >= wanted(i);
    const next = !exercise ? null : isDone(idx) ? (idx + 1 < exercises.length ? 'the next exercise' : 'you’re finished') : `set ${setsOf(idx) + 1} of ${wanted(idx)}`;
    return {
        name: exercise ? getExerciseName(exercise) : '', next,
        done: exercises.filter((_, i) => isDone(i)).length,
        rest: restTimerActive || restTimerDone ? { endsAt: restTimerEndsAt, duration: restTimerDuration, over: restTimerDone } : null,
    };
}

/**
 * Move the lift screen to `idx` and remember it on savedData (saved with the
 * workout). Every change of exercise goes through here, so the stored
 * position is only ever written by this workout — never a leftover from the
 * last one.
 */
function setExerciseIdx(idx) {
    currentExerciseIdx = idx;
    if (AppState.savedData) AppState.savedData.currentExerciseIdx = idx;
}

/**
 * Which exercise the lift screen opens on: the remembered position when it
 * still points at an exercise; otherwise (a doc saved before it was stored)
 * the last exercise with a logged set, or the one after it when that one is
 * done; a fresh workout opens on the first. Pure.
 */
export function resumeExerciseIdx(savedData, exercises) {
    const n = exercises?.length || 0;
    if (!n) return 0;
    const stored = savedData?.currentExerciseIdx;
    if (Number.isInteger(stored) && stored >= 0 && stored < n) return stored;
    const logged = (i) => (savedData?.exercises?.[`exercise_${i}`]?.sets || []).filter(s => s?.completed).length;
    let last = -1;
    for (let i = 0; i < n; i++) if (logged(i) > 0) last = i;
    if (last < 0) return 0;
    const finished = logged(last) >= (Number(exercises[last]?.sets) || 3);
    return finished && last + 1 < n ? last + 1 : last;
}

// Same-file window wiring for handlers rendered only by this module's own
// template strings — immune to main.js version skew (prod caches JS 1 year).
window.awOpenCatalogQuickAdd = awOpenCatalogQuickAdd;
window.awSharedOpenCatalogQuickAdd = awSharedOpenCatalogQuickAdd;
window.awSkipEquipment = awSkipEquipment;
window.awSomethingElse = awSomethingElse;
window.awKeepInPlan = awKeepInPlan;
window.awNextMorning = awNextMorning;
window.awPinPlate = awPinPlate;
window.awEquipFastPath = awEquipFastPath;
window.awSharedPickSuggestedMachine = awSharedPickSuggestedMachine;
window.awSharedEquipFastPath = awSharedEquipFastPath;
window.awPickSuggestedMachine = awPickSuggestedMachine;
window.awAddCatalogMachine = awAddCatalogMachine;
window.awEquipAddCreate = awEquipAddCreate;
window.awEquipAddUseExisting = awEquipAddUseExisting;
window.awEquipAddExpand = awEquipAddExpand;
window.awToggleSessionDeload = awToggleSessionDeload;
window.awSharedAddCatalogMachine = awSharedAddCatalogMachine;
window.awQuickEditEquipment = awQuickEditEquipment;
window.awOpenSettingsSheet = awOpenSettingsSheet;
window.awSettingsField = awSettingsField;
window.awSettingsAdd = awSettingsAdd;
window.awSettingsRemove = awSettingsRemove;
window.awSaveSettingsSheet = awSaveSettingsSheet;

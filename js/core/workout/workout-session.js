// Workout Session Module - core/workout/workout-session.js
// Handles workout session lifecycle: start, pause, complete, cancel, resume, edit

import { AppState } from '../utils/app-state.js';
import { showNotification, setHeaderMode, stopActiveWorkoutRestTimer, escapeHtml, openModal, closeModal, formatSet, unitLabel } from '../ui/ui-helpers.js';
import { setBottomNavVisible, navigateTo, setWorkoutActiveState, enterSection } from '../ui/navigation.js';
import { saveWorkoutData, clearLastSessionCache, historyChanged, loadAllWorkouts } from '../data/data-manager.js';
import {
    detectLocation,
    setSessionLocation,
    getSessionLocation,
    resetLocationState,
    updateLocationIndicator,
    getCurrentCoords,
    getCurrentPosition,
    getLastGeoError,
    geoErrorText,
    findNearbyLocation,
    matchRadius,
    calculateDistance,
} from '../features/location-service.js';
import { renderActiveWorkout, renderAll, loadAutofillForAllExercises, savedRowOf } from './active-workout-ui.js';
import { rowAtGym } from '../features/machine-switch.js';
import { gymIdOf } from '../ui/gear-note.js';
import { decideGym } from '../features/gym-ask.js';
import { haptic } from '../utils/haptics.js';
import { formatDuration, getDayName } from '../utils/date-helpers.js';
import { confirmSheet, promptSheet, saveWorkoutSheet } from '../ui/confirm-sheet.js';
import { once } from '../ui/busy.js';
import { closeAllSheets } from '../ui/sheet.js';
import { getSessionIntent, weekOverrideOf } from '../features/session-intent.js';
import { stripSessionFields, templateSetCount, lastWorkingSet } from '../utils/template-helpers.js';
import { setRowEquipment, loggedMachine, completedTemplateRows } from '../data/equipment-row.js';
import { askForDay, asksForDay, daysFromSheet } from './completion-week.js';
import { setDaysOf, weekIsTheirs, weekNow } from '../ui/own-week-ui.js';
import { dayNames, daysOf, listed, nameFor } from '../features/own-week.js';
import { namesAsPlanned } from '../features/session-swap.js';
import { forNowOn } from '../features/for-now.js';
import { sessionMarks, todaysVersion } from '../features/just-today.js';
import { findWorkout } from '../features/plan-sessions.js';
import { copyOf, dropCopy, onlyOnThisPage } from '../data/workout-copies.js';
import { workoutLogged } from '../data/shared-gyms-data.js';
import { restSummary, restWords } from '../features/rest-summary.js';
import { forgottenFinish } from '../features/health.js';
import { healthFinished, healthResumed, healthStarted, healthStopped } from './health-link.js';
import { isOnline, serverLooksReachable, WRITE_ACK_WAIT_MS } from '../data/offline.js';

// ===================================================================
// TEMPLATE CHANGE DETECTION
// ===================================================================

function detectTemplateChanges(currentExercises, originalWorkout) {
    const original = originalWorkout?.exercises || [];
    if (!currentExercises || original.length === 0) return null;

    // By the names the saved workout knows them by: a swap for today only is no change.
    const currentNames = namesAsPlanned(currentExercises);
    const originalNames = original.map(ex => ex.machine || ex.name || 'Unknown');

    const added = currentNames.length - originalNames.length;
    const reordered = currentNames.length === originalNames.length &&
        currentNames.some((name, i) => name !== originalNames[i]);
    const swapped = currentNames.filter(n => !originalNames.includes(n));

    if (added !== 0 || reordered || swapped.length > 0) {
        const details = [];
        if (added > 0) details.push(`${added} exercise(s) added`);
        if (added < 0) details.push(`${Math.abs(added)} exercise(s) removed`);
        if (reordered) details.push('exercises reordered');
        if (swapped.length > 0) details.push(`${swapped.length} exercise(s) swapped`);
        const gone = originalNames.filter(n => !currentNames.includes(n));
        const said = [
            swapped.length ? `You added ${listed(swapped)}.` : added > 0 ? 'You added an exercise a second time.' : '',
            gone.length ? `You left out ${listed(gone)}.` : added < 0 ? 'You did an exercise once instead of twice.' : '',
            !swapped.length && reordered ? 'You changed the order.' : '',
        ].filter(Boolean).join(' ');
        return { hasChanges: true, details, said };
    }
    return null;
}

window.addEventListener('bigsurf:workout-sent', () => document.getElementById('completion-on-phone')?.remove());

// Listen for exercise rename events to refresh active workout UI
window.addEventListener('exerciseRenamed', (event) => {
    // If we have an active workout, refresh the exercises display
    if (AppState.currentWorkout) {
        renderActiveWorkout();
        // Close exercise modal if open and re-open with refreshed data
        const { exerciseIndex } = event.detail;
        if (typeof exerciseIndex === 'number') {
            // v2 wizard handles its own navigation
        }
    }
});

// ===================================================================
// CORE WORKOUT LIFECYCLE
// ===================================================================

/**
 * AP-6 — decide once what this session is for (deload / heavy / build) and
 * stamp it on savedData BEFORE autofill, so every seed, nudge and marker —
 * from any entry path (hero, Workouts tab, history repeat, freestyle) — reads
 * the same answer. Persisted with the doc (saveWorkoutData deep-clones
 * savedData), so resume sees it too. A deload also writes the sessionLabel
 * the deload detector, history chip and completion chip already read.
 * Never blocks a start: on any failure the session is a plain build.
 */
async function stampSessionIntent({ freestyle = false } = {}) {
    try {
        if (AppState._activeProgram === undefined) {
            const { loadActiveProgram } = await import('../features/program-session.js');
            await loadActiveProgram();
        }
        const program = AppState._activeProgram || null;
        const intent = getSessionIntent({
            program,
            today: AppState.savedData.date,
            manualDeload: weekOverrideOf(AppState.settings),
            sessionLabel: AppState.savedData.sessionLabel || null,
            freestyle,
        });
        // TP-7 c — on a trip: the session counts as showing up, but stays out
        // of the main lifts' trends (progression.js) unless it's the same machine.
        try {
            const [{ loadPlanSummary }, { travelOn }] = await Promise.all([
                import('../features/plan.js'), import('../features/gym-profile.js'),
            ]);
            const trip = travelOn(AppState.savedData.date, (await loadPlanSummary()).events || []);
            if (trip) intent.travel = { name: trip.name, level: trip.level || 'hotel' };
            else if (forNowOn(AppState.settings, AppState.savedData.date)?.has) intent.travel = { name: 'A trip', level: 'hotel' };
        } catch { /* no events — a plain session */ }
        AppState.savedData.sessionIntent = intent;
        if (intent.mode === 'deload') {
            if (!AppState.savedData.sessionLabel) AppState.savedData.sessionLabel = intent.label || 'Lighter week';
            if (intent.source === 'program' && program?.id && !AppState.savedData.basedOn) AppState.savedData.basedOn = program.id;
        }
    } catch (e) {
        console.error('❌ Session intent failed (plain session):', e);
    }
}

/**
 * Start a saved workout. Resolves true only when a NEW session started —
 * false when it was refused, kept the running workout, or a start was already
 * in flight. Callers that change the session after starting (a plan week's
 * set change, the coach's one-session tweaks) must check it: on "Keep current
 * workout" they used to land on the running session, a set per tap (11/11).
 *
 * Single-flight: the prefix (today's doc, GPS) takes seconds at the gym, and
 * a second Start tap in that window ran a second start over the same session,
 * so every exercise autofilled twice and the week's set change landed twice.
 *
 * `workout`: one that isn't saved, such as a ready-made one, as { name, category, exercises }.
 */
export async function startWorkout(workoutType, { planWeek = true, templateId = null, workout = null } = {}) {
    return (await once('start-workout', () => startWorkoutNow(workoutType, { planWeek, templateId, given: workout }))) === true;
}

/** A plan's workout and one of their own can share a name (plan-sessions.js). */
const savedWorkout = (key) => findWorkout(AppState.workoutPlans, key, { weekPlan: AppState._weekPlan });

async function startWorkoutNow(workoutType, { planWeek = true, templateId = null, given = null } = {}) {
    if (!AppState.currentUser) {
        showNotification('Sign in to start a workout', 'warning');
        return;
    }

    // Check if there's already a workout for today
    const { loadTodaysWorkout } = await import('../data/data-manager.js');
    const todaysWorkout = await loadTodaysWorkout(AppState);

    if (todaysWorkout) {
        if (todaysWorkout.completedAt && !todaysWorkout.cancelledAt) {
            // There's already a COMPLETED workout today - warn about overriding
            const workoutName = todaysWorkout.workoutType || 'Unknown';
            const confirmed = await confirmSheet({
                title: `Replace today's "${workoutName}" workout?`,
                message: "You already completed a workout today. Starting a new one overwrites its progress, PRs, and stats.",
                confirmLabel: 'Start new workout',
                cancelLabel: 'Keep workout',
                destructive: true,
            });

            if (!confirmed) {
                // Navigate back to dashboard
                navigateTo('dashboard');
                return;
            }
            // User confirmed - proceed to start new workout (will overwrite completed one)
        } else if (!todaysWorkout.completedAt && !todaysWorkout.cancelledAt) {
            // There's an in-progress workout - existing behavior
            const workoutName = todaysWorkout.workoutType || 'Unknown';
            const confirmed = await confirmSheet({
                title: `Cancel "${workoutName}" and start a new workout?`,
                message: CANCEL_WORKOUT_MESSAGE,
                confirmLabel: 'Start new workout',
                cancelLabel: 'Keep current workout',
                destructive: true,
            });

            if (!confirmed) {
                // "Keep current workout" means resume it, not bounce to the
                // dashboard. If the load-time check didn't register the
                // session (e.g. its name isn't a saved template), rebuild the
                // in-progress state from the doc here so Continue works.
                if (!window.inProgressWorkout) {
                    const plan = savedWorkout(todaysWorkout.templateId) || savedWorkout(todaysWorkout.workoutType);
                    const original = todaysWorkout.originalWorkout || plan || null;
                    if (original && Array.isArray(original.exercises)) {
                        window.inProgressWorkout = { ...todaysWorkout, originalWorkout: original };
                    }
                }
                if (window.inProgressWorkout) {
                    continueInProgressWorkout();
                } else {
                    navigateTo('dashboard');
                }
                return;
            }

            // User confirmed - cancel the current workout (mark it as cancelled in Firebase)
            // Mark the existing workout as cancelled and save
            AppState.savedData = {
                ...todaysWorkout,
                cancelledAt: new Date().toISOString(),
            };
            await saveWorkoutData(AppState);

            // Clear in-progress workout reference
            window.inProgressWorkout = null;
        }
        // If cancelled workout exists, proceed without warning
    }

    // Detect location via GPS
    const gymAsk = await initializeWorkoutLocation();

    // Find the workout plan (refresh from Firebase if not found in cache)
    let workout = given || savedWorkout(templateId) || savedWorkout(workoutType);

    // If not found in cache, try refreshing from Firebase
    if (!workout) {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const workoutManager = new FirebaseWorkoutManager(AppState);
        AppState.workoutPlans = await workoutManager.getUserWorkoutTemplates();

        workout = savedWorkout(templateId) || savedWorkout(workoutType);
    }

    if (!workout) {
        showNotification(`Workout "${workoutType}" not found. It may have been deleted.`, 'error');
        return;
    }

    // TP-8 — this plan week's version of each accessory (alternates switch on
    // the plan's cadence; main lifts never). The saved workout is untouched;
    // each version keeps its own history, so the set rows seed from it.
    // First what they agreed with their trainer for today only (just-today.js).
    const today = todaysVersion(workout, AppState.settings, AppState.getTodayDateString());
    const marks = today ? sessionMarks(workout.exercises, today.rows) : [];
    if (today) workout = { ...workout, exercises: today.rows };
    workout = await resolveForPlanWeek(workout);

    // Clear last-session cache so autofill freshly queries Firestore for this
    // workout's exercises. Without this, a previous workout's null hits stay
    // cached and the new workout gets blank placeholders.
    clearLastSessionCache();

    // Set up workout state - DEEP CLONE to avoid modifying the template.
    // A saved row can carry session-only `_` fields written by an older
    // "Update workout" (`_addedLive` turned the row's planned set count off for
    // good); a fresh session starts without them.
    AppState.stopRest?.(); // a rest from the workout before isn't this one's
    AppState.currentWorkout = JSON.parse(JSON.stringify(workout));
    AppState.currentWorkout.exercises = (AppState.currentWorkout.exercises || []).map((row, i) => ({ ...rowHere(stripSessionFields(row), getSessionLocation()), ...marks[i] }));
    AppState.workoutStartTime = new Date();
    // Normalize display name: callers may pass a Firestore id (e.g. "chest___push")
    // rather than the pretty name. Resolve via the found plan.
    const displayName = workout.name || workout.day || workoutType;
    AppState.savedData = {
        workoutType: displayName,
        date: AppState.getTodayDateString(),
        startedAt: new Date().toISOString(),
        exercises: {},
        version: '2.0',
        location: getSessionLocation() || null,
        ...(gymAsk ? { gymAsk } : {}),
        templateId: workout.id || null,
        templateIsDefault: workout.isDefault || false,
        ...(today ? { justToday: true } : {}),
    };

    // Snapshot the initial template for change detection at completion.
    // Persisted on AppState.savedData (so it lands in Firestore) AND mirrored
    // on window for in-memory reads. The window copy alone isn't enough —
    // iOS can tear down the PWA between start and completion; on resume
    // only the Firestore-backed field survives.
    AppState.savedData.initialTemplateSnapshot = {
        exercises: workout.exercises.map(ex => ({
            machine: ex.machine || ex.name,
            name: ex.name || ex.machine,
        })),
    };
    window._initialTemplateSnapshot = AppState.savedData.initialTemplateSnapshot;

    // Initialize exercise units
    AppState.exerciseUnits = {};

    await stampSessionIntent();

    const workoutNameElement = document.getElementById('current-workout-name');
    if (workoutNameElement) {
        workoutNameElement.textContent = displayName;
    }

    // Show the active workout. SH-6 — through the page system, so the back
    // stack and the system-back guard know we're here (a system back used
    // to leave the app mid-workout when the guard wasn't armed); not
    // navigateTo, which would close the open sheets.
    enterSection('active-workout');

    // Hide main header AND bottom nav — during a workout the aw-footer is the
    // only bottom bar (two stacked bars read as clutter). X exits back to the
    // app; the nav returns on any navigateTo. workout-active still set so the
    // FAB pulses once the user leaves mid-session.
    setHeaderMode(false);
    setBottomNavVisible(false);
    setWorkoutActiveState(true);

    // Start duration timer (v1 — v2 has its own)
    startWorkoutTimer();

    // V2 wizard UI: load autofill then render
    await loadAutofillForAllExercises();
    await applyOverrideSetDelta();
    // The plan week's set / rep / effort changes, from every start path —
    // they used to land only from Home's hero (Dec 2026). Home and the
    // coach's one-session tweaks pass planWeek: false and apply their own.
    if (planWeek) await applyPlanWeek();
    renderActiveWorkout();
    if (gymAsk) import('./gym-ask-ui.js').then((m) => m.nameTheGym()).catch((error) => console.warn('Naming the gym failed:', error)); // nothing waits for it

    // Initialize window.inProgressWorkout so saveWorkoutData can update it
    // This ensures exercise additions/deletions persist when closing/reopening workout
    window.inProgressWorkout = {
        ...AppState.savedData,
        originalWorkout: AppState.currentWorkout,
    };

    // Save initial state
    await saveWorkoutData(AppState);

    // 5.6.2 — usage stats on the template doc (fire-and-forget merge write):
    // most-used floats to the top of the library, cleanup finds the never-used.
    bumpTemplateUsage(AppState.savedData?.workoutType);
    healthStarted(); // nothing waits for it
    return true;
}

/** 5.6.0 — auto-archive a kind:'oneOff' template after its first completion. */
async function archiveOneOffTemplate(workoutType) {
    try {
        if (!workoutType || !AppState.currentUser) return;
        const t = savedWorkout(AppState.savedData?.templateId) || savedWorkout(workoutType);
        if (!t?.id || t.kind !== 'oneOff' || t.archived) return;
        const { db, doc, setDoc } = await import('../data/firebase-config.js');
        await setDoc(doc(db, 'users', AppState.currentUser.uid, 'workoutTemplates', t.id),
            { archived: true, lastUpdated: new Date().toISOString() }, { merge: true });
        t.archived = true;
    } catch (e) {
        console.error('❌ One-off auto-archive failed:', e);
    }
}

/** Denormalized usageCount/lastUsedDate on the template doc (5.6.2). */
async function bumpTemplateUsage(workoutType) {
    try {
        if (!workoutType || !AppState.currentUser) return;
        const t = savedWorkout(AppState.savedData?.templateId) || savedWorkout(workoutType);
        // Built-in starters aren't the user's: writing a use count under a
        // starter's id created a nameless doc in their own workouts, and
        // that hid all six starters the next day (Dec 2026).
        if (!t?.id || t.isDefault) return;
        const { db, doc, setDoc } = await import('../data/firebase-config.js');
        const usageCount = (t.usageCount || 0) + 1;
        const lastUsedDate = AppState.getTodayDateString();
        await setDoc(doc(db, 'users', AppState.currentUser.uid, 'workoutTemplates', t.id),
            { usageCount, lastUsedDate }, { merge: true });
        t.usageCount = usageCount;
        t.lastUsedDate = lastUsedDate;
    } catch (e) {
        console.error('❌ Template usage bump failed:', e);
    }
}

/**
 * Phase 7 — start a workout with NO template (the improviser: "it's leg day,
 * I'll pick machines as I go"). Opens the active-workout wizard with zero
 * exercises and pops the add-exercise sheet immediately. Parallel to
 * startWorkout (per the active-workout safety rule — no refactor of the
 * template path); the today's-workout conflict guard is duplicated on purpose.
 *
 * @param {string|null} focus - optional focus label (e.g. 'Legs') → workoutType
 *   becomes "Freestyle — Legs"; null → plain "Freestyle".
 */
export async function startFreestyleWorkout(focus = null, seedExercises = null) {
    // Same single-flight key as startWorkout — one start at a time, whichever kind.
    return once('start-workout', () => startFreestyleWorkoutNow(focus, seedExercises));
}

async function startFreestyleWorkoutNow(focus, seedExercises) {
    if (!AppState.currentUser) {
        showNotification('Sign in to start a workout', 'warning');
        return;
    }

    // Respect an existing workout today — same guard as startWorkout.
    const { loadTodaysWorkout } = await import('../data/data-manager.js');
    const todaysWorkout = await loadTodaysWorkout(AppState);
    if (todaysWorkout && !todaysWorkout.cancelledAt) {
        const name = todaysWorkout.workoutType || 'Unknown';
        if (todaysWorkout.completedAt) {
            const ok = await confirmSheet({
                title: `Replace today's "${name}" workout?`,
                message: 'You already completed a workout today. Starting a new one overwrites its progress, PRs, and stats.',
                confirmLabel: 'Start new workout',
                cancelLabel: 'Keep workout',
                destructive: true,
            });
            if (!ok) { navigateTo('dashboard'); return; }
        } else {
            const ok = await confirmSheet({
                title: `Cancel "${name}" and start a new workout?`,
                message: CANCEL_WORKOUT_MESSAGE,
                confirmLabel: 'Start new workout',
                cancelLabel: 'Keep current workout',
                destructive: true,
            });
            if (!ok) { navigateTo('dashboard'); return; }
            AppState.savedData = { ...todaysWorkout, cancelledAt: new Date().toISOString() };
            await saveWorkoutData(AppState);
            window.inProgressWorkout = null;
        }
    }

    const gymAsk = await initializeWorkoutLocation();
    clearLastSessionCache();

    const displayName = focus ? `Freestyle — ${focus}` : 'Freestyle';
    // Synthetic, template-less workout — no id, no substitutions. Usually an
    // empty list ("add as you go"); Repeat on a past freestyle session seeds it
    // with that session's exercises instead (deep-cloned — never mutate history).
    const seeded = Array.isArray(seedExercises) && seedExercises.length > 0;
    AppState.stopRest?.();
    AppState.currentWorkout = {
        name: displayName,
        category: (focus || '').toLowerCase() || 'other',
        exercises: seeded ? JSON.parse(JSON.stringify(seedExercises)) : [],
    };
    AppState.workoutStartTime = new Date();
    AppState.savedData = {
        workoutType: displayName,
        date: AppState.getTodayDateString(),
        startedAt: new Date().toISOString(),
        exercises: {},
        version: '2.0',
        location: getSessionLocation() || null,
        ...(gymAsk ? { gymAsk } : {}),
        templateId: null,
        templateIsDefault: false,
        isFreestyle: true,
    };
    // No template to diff against — empty snapshot so completion "changed?"
    // detection treats every added exercise as freestyle (offers Save as workout).
    AppState.savedData.initialTemplateSnapshot = { exercises: [] };
    window._initialTemplateSnapshot = AppState.savedData.initialTemplateSnapshot;
    AppState.exerciseUnits = {};
    await stampSessionIntent({ freestyle: true });

    // Show the active-workout section (mirrors startWorkout).
    enterSection('active-workout');

    setHeaderMode(false);
    setBottomNavVisible(false); // single bottom bar during workouts (aw-footer)
    setWorkoutActiveState(true);

    startWorkoutTimer();
    await loadAutofillForAllExercises();
    renderActiveWorkout();
    if (gymAsk) import('./gym-ask-ui.js').then((m) => m.nameTheGym()).catch((error) => console.warn('Naming the gym failed:', error)); // nothing waits for it

    window.inProgressWorkout = { ...AppState.savedData, originalWorkout: AppState.currentWorkout };
    await saveWorkoutData(AppState);
    healthStarted(); // nothing waits for it

    // Freestyle memory — precompute the "Recent" section (his own recently
    // freestyled exercises) before the add sheet auto-opens, so it renders in
    // the first paint instead of popping in. History is usually already cached.
    try {
        const [{ loadAllWorkouts }, mem] = await Promise.all([
            import('../data/data-manager.js'),
            import('../features/freestyle-memory.js'),
        ]);
        AppState._freestyleRecent = mem.getRecentFreestyleExercises(await loadAllWorkouts(AppState));
    } catch {
        AppState._freestyleRecent = [];
    }

    // Drop straight into picking the first exercise — the whole point of
    // freestyle is "add as you go", so don't make them find a menu. Pass the
    // focus so the sheet's body-part filter is already parked on it (Legs/Core/
    // Cardio map 1:1; Push/Pull span body parts and fall back to All). A seeded
    // repeat already has its exercises — no sheet.
    //
    // Readiness check-in (Phase 5) lives in the live coach sheet now — asked
    // there on first open, so workout start is zero-popup on every path.
    if (!seeded && typeof window.awAddExercise === 'function') window.awAddExercise(focus);
}

// Readiness check-in (Phase 5) moved into the live coach sheet (coach-live.js)
// — asked inline on first coach open instead of as a start-of-workout popup.
// The readiness field on the workout doc and its coach-context read are
// unchanged; only where it's collected moved.

export function pauseWorkout() {
    if (!AppState.currentWorkout) return;

    // Save current state
    AppState.savedData.pausedAt = new Date().toISOString();
    saveWorkoutData(AppState);

    // Stop timers
    AppState.clearTimers();
}

/**
 * Drop sets the user never actually logged — autofill placeholders left
 * unchecked (completed !== true) — and any exercise left with no logged sets.
 * Without this, finishing a workout early persisted last session's pre-filled
 * numbers as if they'd been done: they showed up in history, counted toward
 * the summary, and could even record false PRs. Mutates the exercises map in
 * place. Fresh completions only — callers skip it for historical edits, whose
 * sets may pre-date the `completed` flag. Internal to this module (nothing
 * imports it), so it stays a plain function — no cross-module export.
 */
function pruneUnloggedSets(savedData) {
    const exMap = savedData?.exercises;
    if (!exMap) return;
    for (const key of Object.keys(exMap)) {
        const ex = exMap[key];
        if (ex && Array.isArray(ex.sets)) {
            ex.sets = ex.sets.filter(s => s && s.completed === true);
        }
        if (!ex || !ex.sets || ex.sets.length === 0) {
            delete exMap[key];
        }
    }
}

/**
 * The session just saved becomes that workout's first one. It stayed
 * "Freestyle", so the new workout read "Not done yet" minutes after doing it
 * and Home couldn't tell what comes next. Never blocks the save.
 */
async function nameSessionAfterSave(workoutData, name, templateId) {
    if (!workoutData.workoutId) return;
    try {
        const { patchWorkout } = await import('../data/data-manager.js');
        const change = { workoutType: name, templateId, isFreestyle: false };
        await patchWorkout(AppState, workoutData.workoutId, change);
        Object.assign(workoutData, change);
        await historyChanged(AppState);
    } catch (err) {
        console.error('Naming the session after saving failed:', err);
    }
}

/**
 * Save a workout made up on the day as one of theirs, and name today's after it.
 * @returns {Promise<string|null>} its id, or null when it wasn't saved
 */
async function saveFreestyle(workoutData, name, suggestedDays = []) {
    // The saved id comes from the name, so the same name replaces the old one.
    const same = (AppState.workoutPlans || []).find(t => !t.isDefault && (t.name || '').toLowerCase() === name.toLowerCase());
    if (same && !(await confirmSheet({
        title: `Replace your "${same.name}" workout?`,
        message: 'You already have a workout with this name.',
        confirmLabel: 'Replace it',
        cancelLabel: 'Keep it',
        destructive: true,
    }))) return null;
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const workoutManager = new FirebaseWorkoutManager(AppState);
        const templateId = await workoutManager.saveWorkoutTemplate({
            ...(same ? { id: same.id } : {}),
            name,
            exercises: completedTemplateRows(workoutData, AppState._cachedEquipment),
            suggestedDays,
        });
        await nameSessionAfterSave(workoutData, name, templateId);
        // Keep the selector in sync so the new workout is startable immediately.
        AppState.workoutPlans = await workoutManager.getUserWorkoutTemplates();
        return templateId;
    } catch (err) {
        console.error('Error saving freestyle as workout:', err);
        showNotification("Couldn't save workout", 'error');
        return null;
    }
}

/**
 * A week override's set delta (AP-23b — "add a set this week", "−2 sets")
 * on a session that isn't the program's own (the program's levers land via
 * its hero adjustment). Same governor-free helper the program uses: rows
 * follow, completed and typed rows are never touched.
 */
async function applyOverrideSetDelta() {
    const intent = AppState.savedData?.sessionIntent;
    if (intent?.source !== 'manual' || !intent.setDelta || !AppState.currentWorkout) return;
    try {
        const { applySetDeltaToExercise } = await import('../features/program-session.js');
        AppState.currentWorkout.exercises.forEach((ex, i) => {
            applySetDeltaToExercise(ex, AppState.savedData.exercises?.[`exercise_${i}`], intent.setDelta);
        });
    } catch (e) {
        console.error('❌ Week override set delta failed:', e);
    }
}

/** applyPlanWeekToNewSession, never fatal: on failure it's a plain session. */
async function applyPlanWeek() {
    try {
        const { applyPlanWeekToNewSession } = await import('../features/program-session.js');
        await applyPlanWeekToNewSession();
    } catch (e) {
        console.error('❌ Plan week on start failed:', e);
    }
}

/** A saved row as it is at the session's gym ("From now on" there). */
function rowHere(row, gym) {
    return rowAtGym(row, gym, gymIdOf(gym), AppState.exerciseDatabase || []);
}

/** The gym was corrected: what isn't started or changed by hand becomes that gym's version. */
function fitRowsToGym() {
    const rows = AppState.currentWorkout?.exercises || [];
    const all = AppState.savedData?.exercises || {};
    const at = AppState.savedData?.location;
    const gym = (typeof at === 'object' ? at?.name : at) || null;
    rows.forEach((row, i) => {
        const key = `exercise_${i}`;
        const stored = savedRowOf(row);
        if (!stored || row._switch || row.variantOf || row._addedLive || (all[key]?.sets || []).some(s => s?.completed)) return;
        const own = (r) => `${(r.machine || r.name || '').toLowerCase()}|${r.equipment || ''}`;
        if (!row._atGym && own(row) !== own(stored)) return; // picked by hand
        const dose = Object.fromEntries(['sets', 'reps', '_rpeTarget', '_weekSetDelta'].filter(k => row[k] != null).map(k => [k, row[k]]));
        const next = rowHere({ ...stripSessionFields(JSON.parse(JSON.stringify(stored))), ...dose }, gym);
        if (own(next) === own(row)) return;
        rows[i] = next;
        if (all[key]?.group) all[key] = { sets: [], group: all[key].group };
        else delete all[key];
    });
}

/**
 * After the session's gym changes mid-workout (D8): history is gym-aware, so
 * re-run autofill — untouched rows re-seed for the new gym, typed and logged
 * rows stay — and stay on the exercise in view. renderActiveWorkout() used to
 * run here, which never re-seeded and jumped back to exercise 1.
 */
function refreshWorkoutForGym() {
    fitRowsToGym();
    clearLastSessionCache();
    renderAll();
    loadAutofillForAllExercises({ trigger: 'location', reseed: true })
        .catch(err => console.error('❌ Autofill after gym change failed:', err));
}

/**
 * Finish the running workout: save, PRs, summary. Single-flight (B1) — a
 * second tap while the PR check or the save is still awaiting used to run
 * the whole thing twice (the old guard looked for a `.btn-finish` button
 * that no longer exists).
 */
export function completeWorkout() {
    return once('finish-workout', completeWorkoutNow);
}

async function completeWorkoutNow() {
    if (!AppState.currentWorkout) return;

    // Stop duration timer and rest timer display
    AppState.clearTimers();
    AppState.stopRest?.(); // now, not after the records are checked below
    stopActiveWorkoutRestTimer();
    setWorkoutActiveState(false);

    const isEditingHistorical = window.editingHistoricalWorkout === true;
    let finishedLate = null;

    // Update saved data with completion info
    if (isEditingHistorical) {
        // Editing historical workout - preserve original duration and completedAt
        // Only update completedAt if it wasn't already set
        if (!AppState.savedData.completedAt) {
            AppState.savedData.completedAt = new Date().toISOString();
        }
        // Preserve original duration - use stored value, existing value, or calculate
        if (window.editingWorkoutOriginalDuration && window.editingWorkoutOriginalDuration > 0) {
            AppState.savedData.totalDuration = window.editingWorkoutOriginalDuration;
        } else if (!AppState.savedData.totalDuration || AppState.savedData.totalDuration <= 0) {
            // Fallback: calculate from timestamps or default to 1 hour
            if (AppState.savedData.startedAt && AppState.savedData.completedAt) {
                const durationMs = new Date(AppState.savedData.completedAt) - new Date(AppState.savedData.startedAt);
                AppState.savedData.totalDuration = Math.floor(durationMs / 1000);
            } else {
                AppState.savedData.totalDuration = 3600; // Default 1 hour
            }
        }
    } else {
        // New workout - calculate duration normally
        AppState.savedData.completedAt = new Date().toISOString();
        AppState.savedData.totalDuration = Math.floor((new Date() - AppState.workoutStartTime) / 1000);
        // Finish pressed long after the last set: the workout ended there.
        finishedLate = forgottenFinish(AppState.savedData, +AppState.workoutStartTime);
        if (finishedLate) Object.assign(AppState.savedData, finishedLate.ended);
    }

    // Drop unlogged (autofill-only) sets and empty exercises so finishing early
    // doesn't persist last session's pre-filled numbers as if done — this also
    // keeps them out of PR detection and the summary below. Fresh completions
    // only; historical edits keep their existing sets.
    if (!isEditingHistorical) {
        pruneUnloggedSets(AppState.savedData);
    }
    // Where the lift screen was is in-progress state — a finished doc doesn't keep it.
    delete AppState.savedData.currentExerciseIdx;
    delete AppState.savedData.gymAsk;
    for (const ex of Object.values(AppState.savedData.exercises || {})) delete ex?.equipmentPicked;

    // Fire-and-forget save — don't block UI on Firebase write
    saveWorkoutData(AppState).catch(err => {
        console.error('Error saving completed workout:', err);
    });

    // Capture workout data for summary and template before reset clears it
    const savedDataSnapshot = JSON.parse(JSON.stringify(AppState.savedData));
    // At a shared gym, using a machine says it's there.
    if (!isEditingHistorical) workoutLogged(savedDataSnapshot).catch(() => {});
    const completedWorkoutData = savedDataSnapshot;

    // Process PRs in background — don't block completion flow
    let newPRs = [];
    if (!isEditingHistorical) {
        try {
            const { PRTracker } = await import('../features/pr-tracker.js');
            newPRs = await PRTracker.processWorkoutForPRs(savedDataSnapshot) || [];
        } catch (err) {
            // PR detection failed — not critical, continue to summary
            console.error('PR detection failed:', err);
        }
    } else {
        // Historical edit — rebuild PRs so corrected values (e.g. fixed typos) are reflected
        try {
            const { PRTracker } = await import('../features/pr-tracker.js');
            await PRTracker.refreshRecords();
        } catch (err) {
            console.error('PR rebuild after historical edit failed:', err);
        }
    }

    // A different machine today is one day's choice (four-fixes PR 4). The
    // old auto-sync copied it into the saved workout by POSITION — reordering
    // swapped two rows' machines, and Leg Extension done in the Leg Press
    // slot put Leg Press on the leg extension machine. The summary now lists
    // each change with "From now on" (completion-switches.js).

    // Detect structural changes (reorder, swap, add, remove) for template update prompt.
    // Compare current exercises against the INITIAL template snapshot. Prefer the
    // persisted copy on savedData so resumed workouts (where the window mirror was
    // lost to PWA teardown) still get the prompt.
    // Not after a version that was only for today: "from now on" would save that one too.
    let templateChanges = null;
    if (!isEditingHistorical && !AppState.savedData?.justToday) {
        const currentExercises = AppState.currentWorkout?.exercises || [];
        const initialSnapshot = AppState.savedData?.initialTemplateSnapshot
            || window._initialTemplateSnapshot;
        if (initialSnapshot?.exercises) {
            templateChanges = detectTemplateChanges(currentExercises, initialSnapshot);
        }
    }
    window._initialTemplateSnapshot = null;

    // Reset state BEFORE showing summary (critical order!)
    AppState.reset();
    resetLocationState(); // the next workout may be at another gym
    AppState.clearTimers();
    stopActiveWorkoutRestTimer();

    // Clear in-progress workout since it's now completed
    window.inProgressWorkout = null;
    clearLastSessionCache();
    // Invalidate the dashboard's full-history cache so the just-completed
    // workout shows up in body-part stats / streaks on next render, and
    // re-read it now for the exercise and machine pages.
    historyChanged(AppState);

    // 5.6.0 — one-off templates auto-archive after their first completed use:
    // built for one occasion, then out of the way (unarchive brings it back).
    archiveOneOffTemplate(AppState.savedData?.workoutType);

    // Clear editing flags if we were editing a historical workout
    window.editingHistoricalWorkout = false;
    window.editingWorkoutDate = null;
    window.editingWorkoutOriginalDuration = null;

    // Reset buttons to normal mode
    updateWorkoutButtonsForEditMode(false);

    // Show completion summary modal (or go to dashboard for historical edits)
    document.getElementById('active-workout-pill')?.remove();

    if (!isEditingHistorical) {
        haptic('complete');
        window._lastCompletedWorkout = completedWorkoutData;
        try {
            showWorkoutSummary(completedWorkoutData, newPRs, templateChanges, finishedLate);
        } catch (err) {
            // Never leave the user hanging on a blank screen. If rendering the
            // summary modal throws for any reason, log + surface + fall back
            // to the dashboard so they at least see something.
            console.error('Workout summary modal failed:', err);
            showNotification("Workout saved — couldn't show summary", 'error');
            navigateTo('dashboard');
        }
    } else {
        navigateTo('dashboard');
    }
}

// Sum reps×weight across a saved workout's exercises. Mirrors the summary's own
// (unit-naive) summation so a current-vs-prior delta compares like with like.
function computeWorkoutVolume(workout) {
    let vol = 0;
    const exs = workout?.exercises;
    if (!exs) return 0;
    Object.values(exs).forEach(ex => {
        (ex.sets || []).forEach(s => {
            if (s.reps && s.weight) vol += s.reps * s.weight;
        });
    });
    return vol;
}

const clockTime = (iso) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

/** They really were there until they pressed Finish: put that time back. */
async function endedLater(workoutData, pressed) {
    document.getElementById('completion-ended')?.remove();
    Object.assign(workoutData, pressed);
    const box = document.getElementById('completion-duration');
    if (box) box.textContent = formatDuration(pressed.totalDuration);
    showRests(workoutData);
    try {
        const { patchWorkout } = await import('../data/data-manager.js');
        await patchWorkout(AppState, workoutData.workoutId, pressed);
    } catch (err) {
        console.error('❌ Changing when the workout ended failed:', err);
        showNotification("Couldn't change the time. Try again from History.", 'error');
    }
}

/** How the rests went, next to the same workout last time. Nothing when there's too little to say. */
async function showRests(workoutData) {
    const draw = (before) => {
        const el = document.getElementById('completion-rest');
        const words = restWords(workoutData, before);
        if (!el || !words) return;
        el.innerHTML = `<div class="srow"><div class="srow-info"><div class="srow-name">${words.title}</div>${words.line ? `<div class="srow-desc">${words.line}</div>` : ''}</div></div>`;
        el.classList.remove('hidden');
    };
    draw(null);
    if (!restSummary(workoutData)) return;
    try {
        const before = (await loadAllWorkouts(AppState))
            .filter(w => w.workoutType === workoutData.workoutType && w.completedAt && !w.cancelledAt && (w.workoutId || w.id) !== workoutData.workoutId && restSummary(w))
            .sort((a, b) => b.completedAt.localeCompare(a.completedAt))[0];
        if (before) draw(before);
    } catch (err) {
        console.error('❌ Comparing the rests failed:', err);
    }
}

// Progressive enhancement for the completion modal: find the previous workout of
// the same type and fill in a volume delta. Async + best-effort — if history
// can't load or there's no prior session, the line just stays hidden.
async function hydratePriorComparison(workoutData, currentVolume) {
    try {
        const el = document.getElementById('completion-compare');
        if (!el || !currentVolume) return;

        const type = workoutData.workoutType;
        if (!type) return;

        const all = await loadAllWorkouts(AppState);

        // Freestyle sessions compare like-for-like by declared-or-DERIVED focus
        // (an unlabeled leg day still matches last week's "Freestyle — Legs");
        // exact-label matching silently lost the comparison whenever the focus
        // chip was skipped one of the weeks. Template workouts keep exact match.
        let prior;
        let compareName = type;
        const mem = await import('../features/freestyle-memory.js');
        if (mem.isFreestyleWorkout(workoutData)) {
            const match = mem.findPriorComparableFreestyle(all, workoutData);
            if (!match) return; // no comparable session → no noise
            prior = match.workout;
            compareName = `${match.key} freestyle`;
        } else {
            prior = all
                .filter(w => w.workoutType === type && w.id !== workoutData.workoutId)
                .sort((a, b) => (b.completedAt || '').localeCompare(a.completedAt || ''))[0];
        }
        if (!prior) return;

        const priorVol = computeWorkoutVolume(prior);
        if (!priorVol) return;

        const unit = AppState.globalUnit || 'lbs';
        const priorStr = priorVol >= 1000 ? `${(priorVol / 1000).toFixed(1)}k` : `${priorVol}`;
        const pct = Math.round(((currentVolume - priorVol) / priorVol) * 100);
        const dir = pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat';
        const icon = dir === 'up' ? 'fa-arrow-trend-up' : dir === 'down' ? 'fa-arrow-trend-down' : 'fa-equals';
        const label = pct === 0
            ? `Same volume as last ${escapeHtml(compareName)} — ${priorStr} ${unitLabel(unit)}`
            : `${pct > 0 ? '+' : ''}${pct}% volume vs. last ${escapeHtml(compareName)} · ${priorStr} ${unitLabel(unit)}`;

        el.innerHTML = `<i class="fas ${icon}"></i> ${label}`;
        el.classList.add(`completion-compare--${dir}`);
        el.classList.remove('hidden');
    } catch (err) {
        // Never let a missing comparison break the recap.
        console.error('Prior-session comparison failed:', err);
    }
}

/**
 * Show workout completion summary modal with stats, PRs, and notes
 */
export function showWorkoutSummary(workoutData, newPRs = [], templateChanges = null, finishedLate = null) {
    const modal = document.getElementById('workout-completion-modal');
    const content = document.getElementById('workout-completion-content');
    if (!modal || !content) {
        // Fallback to dashboard if modal not found — surface this so we know
        // when it happens instead of silently skipping the recap.
        console.error('Workout summary modal element missing', { modal: !!modal, content: !!content });
        showNotification("Workout saved — couldn't show summary", 'warning');
        navigateTo('dashboard');
        return;
    }

    // Calculate stats
    let totalSets = 0;
    let totalVolume = 0;
    let exerciseCount = 0;
    if (workoutData.exercises) {
        exerciseCount = Object.keys(workoutData.exercises).length;
        Object.values(workoutData.exercises).forEach(ex => {
            if (ex.sets) {
                ex.sets.forEach(s => {
                    if (s.reps && s.weight) {
                        totalSets++;
                        totalVolume += s.reps * s.weight;
                    }
                });
            }
        });
    }

    // Format duration
    const durationStr = formatDuration(workoutData.totalDuration || 0);

    // Format volume — the summary sums raw reps×weight, so label it with the
    // user's working unit rather than leaving a bare number (18,420 — of what?).
    const volumeUnit = AppState.globalUnit || 'lbs';
    const volumeStr = totalVolume >= 1000 ? `${(totalVolume / 1000).toFixed(1)}k` : `${totalVolume}`;

    // PR section — this is the earned-hype moment, so it leads the recap (above
    // the stats grid) with gold emphasis. Kept as "New PRs" per copy rules
    // (no exclamation; the PR itself is the celebration).
    // An exercise's first numbers aren't a record yet: they're what to beat.
    const firstNames = new Set(newPRs?.filter(pr => pr.type === 'first').map(pr => pr.exercise));
    const records = newPRs?.filter(pr => !firstNames.has(pr.exercise)) || [];
    const firsts = [...firstNames].map(name => newPRs.filter(pr => pr.exercise === name).at(-1));
    const prRow = (pr) => `
                    <div class="completion-pr-item">
                        <strong>${escapeHtml(pr.exercise)}</strong>
                        <span class="completion-pr-item__value">${formatSet({ reps: pr.reps, weight: pr.weight, originalUnit: pr.unit }, volumeUnit, { effort: false })}</span>
                    </div>`;
    let prsHtml = '';
    if (records.length > 0) {
        prsHtml = `
            <div class="completion-prs completion-prs--hero">
                <h3><i class="fas fa-trophy completion-prs__trophy"></i> ${records.length === 1 ? 'New PR' : `${records.length} new PRs`}</h3>
                ${records.map(prRow).join('')}
            </div>
        `;
    }
    if (firsts.length > 0) {
        prsHtml += `
            <div class="completion-prs completion-prs--first">
                <h3>To beat next time</h3>
                ${firsts.map(prRow).join('')}
            </div>
        `;
    }

    const onDays = workoutData.templateId && weekIsTheirs() ? daysOf(weekNow(), workoutData.templateId) : [];
    const askDay = exerciseCount > 0 && !(templateChanges?.hasChanges && workoutData.templateId) && asksForDay(workoutData);

    content.innerHTML = `
        <div class="completion-summary">
            <div class="completion-header">
                <i class="fas fa-check-circle completion-header__icon"></i>
                <h2>Workout complete</h2>
                <p class="completion-workout-name">${escapeHtml(workoutData.workoutType || 'Workout')}</p>
                <p class="completion-workout-name hidden" id="completion-on-phone">Saved on this phone. It uploads when you have signal.</p>
                ${workoutData.sessionLabel ? `<span class="chip chip--sm completion-session-chip"><i class="fas fa-flag-checkered"></i> ${escapeHtml(workoutData.sessionLabel)}${workoutData.basedOn ? ' · from your plan' : ''}</span>` : ''}
            </div>

            ${prsHtml}

            <div class="completion-stats-grid" id="completion-stats">
                <div class="completion-stat">
                    <span class="completion-stat-value" id="completion-duration">${durationStr}</span>
                    <span class="completion-stat-label">Duration</span>
                </div>
                <div class="completion-stat">
                    <span class="completion-stat-value">${totalSets}</span>
                    <span class="completion-stat-label">Sets</span>
                </div>
                <div class="completion-stat">
                    <span class="completion-stat-value">${volumeStr}</span>
                    <span class="completion-stat-label">Volume · ${unitLabel(volumeUnit)}</span>
                </div>
                <div class="completion-stat">
                    <span class="completion-stat-value">${exerciseCount}</span>
                    <span class="completion-stat-label">Exercises</span>
                </div>
            </div>

            ${finishedLate ? `<p class="completion-health" id="completion-ended">Ended at your last set, ${clockTime(finishedLate.ended.completedAt)}. <button type="button" class="btn-text" id="completion-ended-later">I was there until ${clockTime(finishedLate.pressed.completedAt)}</button></p>` : ''}
            <div class="group completion-rest hidden" id="completion-rest"></div>
            <p class="completion-health hidden" id="completion-health" aria-live="polite"></p>

            <div class="completion-switches" id="completion-switches"></div>

            <div class="completion-compare hidden" id="completion-compare"></div>

            ${templateChanges?.hasChanges && workoutData.templateId ? `
            <div class="completion-template-changes" id="template-changes-banner">
                <div class="template-changes-text">
                    <span><b>Keep your changes${onDays.length ? ` for every ${dayNames(onDays)}` : ''}?</b><br>${escapeHtml(templateChanges.said)}</span>
                </div>
                <div class="template-changes-actions">
                    <button class="btn btn-secondary btn-small" id="dismiss-template-changes-btn">Just today</button>
                    <button class="btn btn-primary btn-small" id="save-template-changes-btn">From now on</button>
                </div>
                <button class="btn-text" id="save-as-new-template-btn">Save as a new workout</button>
            </div>
            ` : ''}

            <div class="completion-switches" id="completion-week"></div>

            ${!workoutData.templateId && exerciseCount > 0 && !askDay ? (
                (AppState.settings?.freestyleSaveDismissals || 0) >= 3
                    // Dismissed a few times → he's a committed freestyler. Keep the
                    // door open but drop the sales pitch to a quiet one-liner.
                    ? `
            <div class="completion-save-subtle" id="freestyle-save-banner">
                <button class="btn-text" id="save-freestyle-btn"><i class="fas fa-bookmark"></i> Save as workout</button>
            </div>
            `
                    : `
            <div class="completion-template-changes" id="freestyle-save-banner">
                <div class="template-changes-text">
                    <i class="fas fa-bookmark"></i>
                    <span>Liked this one? Save it to start again with one tap.</span>
                </div>
                <div class="template-changes-actions">
                    <button class="btn btn-primary btn-small" id="save-freestyle-btn">Save as workout</button>
                    <button class="btn-text" id="dismiss-freestyle-btn" aria-label="Dismiss"><i class="fas fa-times"></i></button>
                </div>
            </div>
            `) : ''}

            <div class="completion-notes-section">
                <label for="workout-notes">How did it feel?</label>
                <textarea id="workout-notes" placeholder="Add notes…" rows="2"></textarea>
            </div>

            <div class="completion-actions">
                <button class="btn btn-primary btn-full" id="completion-done-btn">Done</button>
            </div>
        </div>
    `;

    // Open modal
    modal?.setAttribute('aria-label', 'Workout complete');
    openModal('workout-completion-modal');

    // Any close path (X button, backdrop tap, Escape) must return the user
    // to the dashboard — the workout is done and #active-workout underneath
    // is stale/empty (7/8 report: "finished workout, clicked down, stayed
    // on active workout screen"). Done button navigates itself; this catches
    // every other exit.
    // "How did it feel?" is saved on every one of them, and when the phone is
    // locked with the words still in the box.
    const uid = AppState.currentUser?.uid;
    let savedNotes = '';
    const saveNotes = async () => {
        const words = document.getElementById('workout-notes')?.value || '';
        if (words === savedNotes || !workoutData.workoutId || AppState.currentUser?.uid !== uid) return;
        savedNotes = words;
        try {
            const { patchWorkout } = await import('../data/data-manager.js');
            await patchWorkout(AppState, workoutData.workoutId, { workoutNotes: words });
        } catch (err) {
            savedNotes = '';
            console.error('Error saving workout notes:', err);
            showNotification("Couldn't save your notes. Try again.", 'error');
        }
    };
    const onHide = () => { if (document.hidden) saveNotes(); };
    document.addEventListener('visibilitychange', onHide);
    modal.addEventListener('close', () => {
        document.removeEventListener('visibilitychange', onHide);
        saveNotes();
        navigateTo('dashboard');
    }, { once: true });

    // Async-hydrate a "vs. last {type}" volume delta once prior history loads.
    // Still not on the server: say where it is. At once when we know there's no signal.
    const sayWhereItIs = () => {
        const line = document.getElementById('completion-on-phone');
        line?.classList.toggle('hidden', copyOf(AppState.currentUser?.uid, workoutData.workoutId)?.sent !== false);
        if (line && onlyOnThisPage(AppState.currentUser?.uid)) line.textContent = "This phone couldn't store it. Keep Big Surf open until it has uploaded.";
    };
    if (isOnline() && serverLooksReachable()) setTimeout(sayWhereItIs, WRITE_ACK_WAIT_MS);
    else {
        sayWhereItIs();
        setTimeout(sayWhereItIs, WRITE_ACK_WAIT_MS); // a full phone says so a moment later
    }

    // Best-effort progressive enhancement — the modal is already usable without it.
    hydratePriorComparison(workoutData, totalVolume);
    showRests(workoutData);
    document.getElementById('completion-ended-later')?.addEventListener('click', () => endedLater(workoutData, finishedLate.pressed));
    healthFinished(workoutData, { tiles: document.getElementById('completion-stats'), line: document.getElementById('completion-health') });
    import('./completion-switches.js').then(m => m.showSwitches(document.getElementById('completion-switches'), workoutData))
        .catch(e => console.error('❌ Switches on the finish screen failed:', e));

    if (askDay) {
        const type = (workoutData.workoutType || '').replace(/^Freestyle( — )?/, '').trim();
        const taken = (AppState.workoutPlans || []).map(t => t.name || t.day);
        const rows = workoutData.templateId ? [] : completedTemplateRows(workoutData, AppState._cachedEquipment);
        askForDay(document.getElementById('completion-week'), workoutData, {
            name: type && !taken.some(n => (n || '').toLowerCase() === type.toLowerCase()) ? type : nameFor(rows, AppState.exerciseDatabase || [], taken),
            save: (picked) => saveFreestyle(workoutData, picked.name),
        });
    }

    // Done button handler
    document.getElementById('completion-done-btn')?.addEventListener('click', () => {
        closeModal('workout-completion-modal');
        navigateTo('dashboard');
    });

    // Template changes: save or dismiss. For default templates we save the
    // user-modified version as a custom override (overridesDefault: defaultId)
    // so the original default stays intact for other users; for custom
    // templates we update in place. Either path uses saveWorkoutTemplate
    // since updateWorkoutTemplate doesn't set overridesDefault.
    document.getElementById('save-template-changes-btn')?.addEventListener('click', async () => {
        try {
            const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
            const workoutManager = new FirebaseWorkoutManager(AppState);

            // Build updated exercises from the completed workout
            // In exercise order, on the machines you logged, name and id together.
            const stored = workoutData.templateIsDefault ? null
                : (AppState.workoutPlans || []).find(t => t.id === workoutData.templateId)?.exercises;
            const updatedExercises = completedTemplateRows(workoutData, AppState._cachedEquipment, { stored: Array.isArray(stored) ? stored : null });

            if (workoutData.templateIsDefault) {
                // Defaults are shared seed data — we can't mutate them. Save
                // the modifications as a custom override; the dedup in
                // getUserWorkoutTemplates will show this version going forward.
                await workoutManager.saveWorkoutTemplate({
                    id: workoutData.templateId,
                    name: workoutData.workoutType,
                    exercises: updatedExercises,
                    overridesDefault: workoutData.templateId,
                });
            } else {
                await workoutManager.updateWorkoutTemplate(workoutData.templateId, {
                    exercises: updatedExercises,
                });
            }
            // Home and Your week list its exercises: the new ones, right away.
            AppState.workoutPlans = await workoutManager.getUserWorkoutTemplates();

            const banner = document.getElementById('template-changes-banner');
            if (banner) banner.innerHTML = '<i class="fas fa-check completion-template-saved"></i> Workout updated';
            showNotification('Workout updated', 'success');
        } catch (err) {
            console.error('Error updating template:', err);
            showNotification("Couldn't update workout", 'error');
        }
    });

    // Save the modified workout under a brand new name instead of overwriting
    // the source template. Keeps the original intact and adds a new template
    // to the user's library.
    document.getElementById('save-as-new-template-btn')?.addEventListener('click', async () => {
        const suggested = `${workoutData.workoutType || 'Workout'} (modified)`;
        const newName = await promptSheet({
            title: 'Name this new workout',
            initialValue: suggested,
            confirmLabel: 'Save workout',
        });
        if (!newName || !newName.trim()) return;

        try {
            const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
            const workoutManager = new FirebaseWorkoutManager(AppState);

            // In exercise order, on the machines you logged, name and id together.
            const updatedExercises = completedTemplateRows(workoutData, AppState._cachedEquipment);

            // Omit id so saveWorkoutTemplate generates a fresh one from the
            // new name — keeps the source template untouched.
            await workoutManager.saveWorkoutTemplate({
                name: newName.trim(),
                exercises: updatedExercises,
            });

            const banner = document.getElementById('template-changes-banner');
            if (banner) banner.innerHTML = `<i class="fas fa-check completion-template-saved"></i> Saved as "${escapeHtml(newName.trim())}"`;
            showNotification(`Saved as "${newName.trim()}"`, 'success');
        } catch (err) {
            console.error('Error saving as new template:', err);
            showNotification("Couldn't save new workout", 'error');
        }
    });

    document.getElementById('dismiss-template-changes-btn')?.addEventListener('click', () => {
        document.getElementById('template-changes-banner')?.remove();
    });

    // Graduation path (Phase 7): a freestyle workout has no source template, so
    // offer to save it as a reusable one — an improviser organically becomes a
    // routine user. Saves in place (stays in the completion modal), mirroring
    // the save-as-new path; no navigation away to the editor.
    document.getElementById('save-freestyle-btn')?.addEventListener('click', async () => {
        const suggested = workoutData.workoutType && workoutData.workoutType !== 'Freestyle'
            ? workoutData.workoutType.replace(/^Freestyle — /, '')
            : '';
        const picked = await saveWorkoutSheet({ initialValue: suggested, today: getDayName().toLowerCase() });
        if (!picked) return;
        const theirs = weekIsTheirs();
        const id = await saveFreestyle(workoutData, picked.name, theirs ? [] : picked.days);
        if (!id) return;
        // In a week they set themselves, a day is a day: it goes on the week.
        if (theirs && picked.days.length) await setDaysOf(id, daysFromSheet(picked.days));
        const banner = document.getElementById('freestyle-save-banner');
        if (banner) banner.innerHTML = `<i class="fas fa-check completion-template-saved"></i> Saved as "${escapeHtml(picked.name)}"`;
        showNotification(`Saved as "${picked.name}"`, 'success');
    });

    document.getElementById('dismiss-freestyle-btn')?.addEventListener('click', async () => {
        document.getElementById('freestyle-save-banner')?.remove();
        // Count the dismissal (persisted in settings — no localStorage in this
        // app). After 3, the banner renders as the subtle one-line variant.
        try {
            const { updateSetting } = await import('../ui/settings-ui.js');
            updateSetting('freestyleSaveDismissals', (AppState.settings?.freestyleSaveDismissals || 0) + 1);
        } catch { /* cosmetic counter — never block completion */ }
    });
}

/**
 * TP-8 — a workout started from the plan gets that week's alternates.
 * Anything missing (no program, no plan, no alternates) → the workout as written.
 */
async function resolveForPlanWeek(workout) {
    try {
        const rows = workout?.exercises || [];
        if (!rows.some(r => Array.isArray(r?.alternates) && r.alternates.length)) return workout;
        if (AppState._activeProgram === undefined) {
            const { loadActiveProgram } = await import('../features/program-session.js');
            await loadActiveProgram();
        }
        const program = AppState._activeProgram;
        if (!program?.startDate) return workout;
        const { deriveProgramWeek } = await import('../features/week-targets.js');
        const { week, finished } = deriveProgramWeek(program, AppState.getTodayDateString());
        if (finished) return workout;
        const [{ loadPlanSummary }, { resolveWeekExercises, DEFAULT_VARIETY_CADENCE }] = await Promise.all([
            import('../features/plan.js'), import('../features/exercise-rotation.js'),
        ]);
        const { plan } = await loadPlanSummary();
        return { ...workout, exercises: resolveWeekExercises(rows, week, plan?.varietyCadence || DEFAULT_VARIETY_CADENCE) };
    } catch (e) {
        console.error('❌ Plan-week variants skipped (workout as written):', e);
        return workout;
    }
}

export async function updateExistingTemplate(workoutData) {
    if (!workoutData.templateId || !AppState.currentUser) return;

    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const workoutManager = new FirebaseWorkoutManager(AppState);

        // The saved rows keep what this rebuild doesn't know about (main-lift
        // role, movement, swap history, TP-8 alternates). A row done on this
        // week's alternate goes back to its slot as written — only its sets
        // and reps update — so "Update workout" never collapses an alternation.
        const storedRows = (AppState.workoutPlans || []).find(t => t.id === workoutData.templateId)?.exercises || [];
        const storedOf = (n) => storedRows.find(r => (r?.machine || r?.name) === n) || null;

        // Build updated template from actual workout performance
        const exercises = (workoutData.originalWorkout?.exercises || []).flatMap((ex, i) => {
            const key = `exercise_${i}`;
            const actual = workoutData.exercises?.[key];
            const name = ex.machine || ex.name || workoutData.exerciseNames?.[key] || 'Unknown';
            const stored = storedOf(ex.variantOf || ex._inPlanAs || name);
            // Extra today, or standing in for today: the saved row stays as it is.
            if (ex._inPlanAs === false) return [];
            if (ex._inPlanAs && stored) return [stored];

            // The set count is the plan's, not the row count: prefilled rows
            // you never did and warmups used to count, so each "Update workout"
            // grew the plan (11/11). Reps and weight come from the last
            // working set you actually logged.
            const sets = templateSetCount(ex, actual);
            let reps = ex.reps || 10;
            let weight = ex.weight || 0;
            const lastSet = lastWorkingSet(actual?.sets);
            if (lastSet?.reps) reps = lastSet.reps;
            if (lastSet?.weight) weight = lastSet.weight;

            if (ex.variantOf && stored) return { ...stored, sets, reps };
            const machine = ex._atGym && stored ? { name: stored.equipment, id: stored.equipmentId } : loggedMachine(actual, ex);
            const row = {
                ...(stored || {}),
                machine: name,
                name: name,
                bodyPart: ex.bodyPart || stored?.bodyPart || '',
                equipmentLocation: ex.equipmentLocation || '',
                sets,
                reps,
                weight,
                video: ex.video || '',
            };
            // The machine you used, name and id together — this used to drop
            // the id when the machine changed instead of saving the new one.
            return setRowEquipment(row, machine, AppState._cachedEquipment);
        });

        await workoutManager.updateWorkoutTemplate(workoutData.templateId, {
            exercises,
            name: workoutData.workoutType,
            day: workoutData.workoutType,
        });

        // Refresh cached plans
        AppState.workoutPlans = await workoutManager.getUserWorkoutTemplates();

        showNotification('Workout updated', 'success');
    } catch (error) {
        console.error('Error updating template:', error);
        showNotification("Couldn't update workout", 'error');
    }
}

export function toggleWorkoutOverflowMenu() {
    toggleWorkoutOverflow();
}

export function closeWorkoutOverflowMenu() {
    closeWorkoutOverflow();
}

export function toggleWorkoutOverflow() {
    const menu = document.getElementById('workout-overflow-menu');
    if (!menu) return;

    const isHidden = menu.classList.contains('hidden');
    menu.classList.toggle('hidden');

    if (isHidden) {
        // Close on outside tap
        const closeHandler = (e) => {
            if (!menu.contains(e.target) && !e.target.closest('.compact-hero__overflow')) {
                menu.classList.add('hidden');
                document.removeEventListener('click', closeHandler);
            }
        };
        setTimeout(() => document.addEventListener('click', closeHandler), 10);
    }
}

export function closeWorkoutOverflow() {
    const menu = document.getElementById('workout-overflow-menu');
    if (menu) {
        menu.classList.add('hidden');
    }
}

/**
 * Update the compact hero progress bar and stats.
 * Call after each set completion, exercise completion, or set count change.
 */
export function updateWorkoutProgress() {
    const exercises = AppState.currentWorkout?.exercises || [];
    const saved = AppState.savedData?.exercises || {};

    let totalSets = 0;
    let completedSets = 0;
    let completedExercises = 0;

    exercises.forEach((ex, i) => {
        const sets = saved[`exercise_${i}`]?.sets || [];
        const exSets = ex.sets || 3;
        totalSets += exSets;
        const done = sets.filter(s => s.reps && s.weight).length;
        completedSets += done;
        if (done >= exSets && done > 0) completedExercises++;
    });

    const percent = totalSets > 0 ? (completedSets / totalSets) * 100 : 0;

    const fill = document.getElementById('workout-progress-fill');
    if (fill) fill.style.width = `${percent}%`;

    const setCount = document.getElementById('set-count');
    const setTotal = document.getElementById('set-total');
    const exDone = document.getElementById('exercise-done-count');
    const exTotal = document.getElementById('exercise-total');

    if (setCount) setCount.textContent = completedSets;
    if (setTotal) setTotal.textContent = totalSets;
    if (exDone) exDone.textContent = completedExercises;
    if (exTotal) exTotal.textContent = exercises.length;

    // Also update legacy elements if they exist
    const progressDisplay = document.getElementById('workout-progress-display');
    if (progressDisplay) progressDisplay.textContent = `${completedSets}/${totalSets}`;
    const exercisesCount = document.getElementById('workout-exercises-count');
    if (exercisesCount) exercisesCount.textContent = `${completedExercises}/${exercises.length}`;

    // Make footer prominent when at least one exercise is done
    const footer = document.getElementById('workout-footer');
    if (footer) {
        footer.classList.toggle('workout-footer--ready', completedExercises > 0);
    }
}

/**
 * Show a mid-workout summary preview without completing the workout.
 * Opens the completion modal in read-only preview mode.
 */
export function showMidWorkoutSummary() {
    if (!AppState.currentWorkout) return;

    const exercises = AppState.currentWorkout.exercises || [];
    const saved = AppState.savedData?.exercises || {};

    let totalSets = 0;
    let totalVolume = 0;
    let exerciseCount = 0;

    exercises.forEach((ex, i) => {
        const exData = saved[`exercise_${i}`];
        if (exData?.sets) {
            exerciseCount++;
            exData.sets.forEach(s => {
                if (s.reps && s.weight) {
                    totalSets++;
                    totalVolume += s.reps * s.weight;
                }
            });
        }
    });

    // B2 — the start time and the name live on the saved session (savedData)
    // and the clock (workoutStartTime), not on currentWorkout (the plan).
    const startedAt = AppState.workoutStartTime || AppState.savedData?.startedAt;
    const elapsed = startedAt ? Math.floor((Date.now() - new Date(startedAt).getTime()) / 1000) : 0;
    const durationStr = formatDuration(elapsed);
    const workoutName = AppState.savedData?.workoutType || AppState.currentWorkout?.name || 'Workout';

    const volumeStr = totalVolume >= 1000 ? `${(totalVolume / 1000).toFixed(1)}k` : `${totalVolume}`;

    const modal = document.getElementById('workout-completion-modal');
    const content = document.getElementById('workout-completion-content');
    if (!modal || !content) return;

    content.innerHTML = `
        <div class="completion-summary">
            <div class="completion-header">
                <i class="fas fa-chart-bar completion-hero__chart"></i>
                <h2>Session so far</h2>
                <p class="completion-workout-name">${escapeHtml(workoutName)}</p>
            </div>

            <div class="completion-stats-grid">
                <div class="completion-stat">
                    <span class="completion-stat-value">${durationStr}</span>
                    <span class="completion-stat-label">Elapsed</span>
                </div>
                <div class="completion-stat">
                    <span class="completion-stat-value">${totalSets}</span>
                    <span class="completion-stat-label">Sets</span>
                </div>
                <div class="completion-stat">
                    <span class="completion-stat-value">${volumeStr}</span>
                    <span class="completion-stat-label">Volume</span>
                </div>
                <div class="completion-stat">
                    <span class="completion-stat-value">${exerciseCount}/${exercises.length}</span>
                    <span class="completion-stat-label">Exercises</span>
                </div>
            </div>

            <div class="completion-actions">
                <button class="btn btn-primary" onclick="closeModal('workout-completion-modal')">
                    <i class="fas fa-arrow-left"></i> Back to workout
                </button>
            </div>
        </div>
    `;

    // The dialog is shared with the completion summary — name it for this use.
    modal.setAttribute('aria-label', 'Session so far');
    openModal('workout-completion-modal');
}

export async function saveActiveWorkoutAsTemplate() {
    if (!AppState.currentWorkout) {
        showNotification('No active workout', 'warning');
        return;
    }

    // Build a snapshot of the current workout state
    const snapshot = {
        workoutType: AppState.savedData.workoutType || AppState.currentWorkout.day || '',
        exercises: AppState.savedData.exercises || {},
        exerciseNames: AppState.savedData.exerciseNames || {},
        originalWorkout: {
            exercises: AppState.currentWorkout.exercises || [],
        },
        templateId: AppState.savedData.templateId || null,
        templateIsDefault: AppState.savedData.templateIsDefault || false,
    };

    const canUpdate = snapshot.templateId && !snapshot.templateIsDefault && !AppState.savedData.justToday;

    if (canUpdate) {
        // Offer choice: update existing or save new. Cancel (or backdrop/Escape)
        // takes the save-as-new path — same as native confirm's Cancel did.
        const choice = await confirmSheet({
            title: `Update "${snapshot.workoutType}"?`,
            message: 'Replaces its exercises and weights with your current session, or save them as a new workout instead.',
            confirmLabel: 'Update workout',
            cancelLabel: 'Save as new',
        });
        if (choice) {
            updateExistingTemplate(snapshot);
        } else if (window.saveWorkoutAsTemplate) {
            window.saveWorkoutAsTemplate(snapshot);
        }
    } else if (window.saveWorkoutAsTemplate) {
        window.saveWorkoutAsTemplate(snapshot);
    }
}

// UD-2 — one sentence for what cancelling does, wherever it's asked (the ⋮
// menu, the Home hero, starting another workout). It's true: history,
// records and streaks all leave a cancelled workout out.
export const CANCEL_WORKOUT_MESSAGE = "Sets you've logged won't be in your history. To keep them, finish the workout instead.";

/**
 * Cancel the running workout — THE confirm for it (callers don't show their
 * own). They said yes to it, so nothing pops up after. Resolves true when the
 * workout was cancelled.
 */
export async function cancelWorkout(skipConfirmation = false) {
    // The dashboard pill can be shown from window.inProgressWorkout alone
    // (a resumable workout from a previous session) without AppState.currentWorkout
    // ever being restored. Without this fallback, tapping Cancel from that state
    // would hit the early return and silently do nothing. Hydrate savedData from
    // the in-progress record so the rest of the function can mark it cancelled
    // and persist to Firestore.
    if (!AppState.currentWorkout && window.inProgressWorkout) {
        AppState.savedData = { ...window.inProgressWorkout };
    }
    if (!AppState.currentWorkout && !AppState.savedData?.workoutId) return false;

    if (!skipConfirmation) {
        const confirmed = await confirmSheet({
            title: 'Cancel this workout?',
            message: CANCEL_WORKOUT_MESSAGE,
            confirmLabel: 'Cancel workout',
            cancelLabel: 'Keep lifting',
            destructive: true,
        });
        if (!confirmed) return false;
    }

    AppState.savedData.cancelledAt = new Date().toISOString();
    if (!window.editingHistoricalWorkout) healthStopped();

    // Fire-and-forget save — don't block UI on Firebase write
    saveWorkoutData(AppState).catch(err => {
        console.error('Error saving cancelled workout:', err);
    });

    AppState.reset();
    resetLocationState();
    AppState.clearTimers();
    setWorkoutActiveState(false);
    document.getElementById('active-workout-pill')?.remove();
    stopActiveWorkoutRestTimer();

    // Clear in-progress workout since it's been cancelled
    window.inProgressWorkout = null;

    // Clear editing flags if we were editing a historical workout
    window.editingHistoricalWorkout = false;
    window.editingWorkoutDate = null;
    window.editingWorkoutOriginalDuration = null;

    // Reset buttons to normal mode
    updateWorkoutButtonsForEditMode(false);

    navigateTo('dashboard');
    return true;
}

/** Finished or cancelled on another device; its sets and this one's are together already. */
export function closeWorkoutEndedElsewhere({ cancelled = false } = {}) {
    healthStopped();
    AppState.reset();
    resetLocationState();
    setWorkoutActiveState(false);
    document.getElementById('active-workout-pill')?.remove();
    stopActiveWorkoutRestTimer();
    window.inProgressWorkout = null;
    closeAllSheets();
    historyChanged(AppState);
    navigateTo('dashboard');
    showNotification(`This workout was ${cancelled ? 'cancelled' : 'finished'} on another device. All your sets are kept.`, 'info', 6000);
}

export function cancelCurrentWorkout() {
    cancelWorkout();
}

// ===================================================================
// IN-PROGRESS WORKOUT MANAGEMENT
// ===================================================================

export function continueInProgressWorkout() {
    // Still live in memory (the user backed out to Home): just go back to it —
    // the route revives the rest countdown and the elapsed clock. This used to
    // also require !window.inProgressWorkout, but a live workout always has
    // that snapshot, so every return ran the cold resume below: the countdown
    // sat frozen until autofill re-read history for every exercise (11/02).
    // A workout open for a history edit isn't the live one.
    if (AppState.currentWorkout && !window.editingHistoricalWorkout) {
        navigateTo('active-workout');
        return;
    }
    if (!window.inProgressWorkout) {
        return;
    }

    // Restore workout state
    AppState.currentWorkout = window.inProgressWorkout.originalWorkout;
    AppState.savedData = window.inProgressWorkout;
    AppState.exerciseUnits = window.inProgressWorkout.exerciseUnits || {};

    // CRITICAL: Restore start time from saved data
    if (window.inProgressWorkout.startedAt) {
        AppState.workoutStartTime = new Date(window.inProgressWorkout.startedAt);
    } else {
        AppState.workoutStartTime = new Date();
    }

    // B4 — one page system: enterSection hides every other section (the old
    // hand-written list missed Plan, Goals, Settings, Coach, the editor and
    // Equipment, which stayed visible under a resumed workout), records the
    // back stack and syncs the system-back guard. It also hides the logo bar.
    closeAllSheets();
    enterSection('active-workout');
    setBottomNavVisible(false);
    setWorkoutActiveState(true);

    // Set workout name in header
    const workoutNameElement = document.getElementById('current-workout-name');
    if (workoutNameElement) {
        workoutNameElement.textContent = window.inProgressWorkout.workoutType;
    }

    // Resume timer (v1 — v2 has its own)
    startWorkoutTimer();

    // V2 wizard UI. A doc saved before intents existed gets one now (legacy
    // deload label → deload) — before autofill, so the card reads it.
    const intentReady = AppState.savedData.sessionIntent
        ? Promise.resolve()
        : stampSessionIntent({ freestyle: !!AppState.savedData.isFreestyle });
    // Render even when the history read fails — renderActiveWorkout is what
    // restarts the timers.
    intentReady
        .then(() => loadAutofillForAllExercises({ trigger: 'resume' }))
        .catch(err => console.error('❌ Autofill on resume failed:', err))
        .then(() => renderActiveWorkout());
    healthResumed(); // nothing waits for it

    // Restore location from saved data
    if (window.inProgressWorkout.location) {
        setSessionLocation(window.inProgressWorkout.location);
        updateLocationIndicator(window.inProgressWorkout.location);
    }

    // Clear in-progress state
    // DON'T clear this - keep it so we can resume again if user navigates away
    // It will be cleared when workout is completed or cancelled
    // window.inProgressWorkout = null;
}

// ===================================================================
// EDIT HISTORICAL WORKOUT
// ===================================================================

/**
 * Edit a historical workout - loads it into the active workout UI
 * @param {string} dateStr - The date of the workout to edit (YYYY-MM-DD)
 */
export async function editHistoricalWorkout(docIdOrDate) {
    if (!AppState.currentUser) {
        showNotification('Sign in to edit workouts', 'warning');
        return;
    }

    // Guard: editing history overwrites AppState.currentWorkout / savedData /
    // exerciseUnits, which pollutes any in-progress active workout. The
    // inProgressWorkout doc on window + Firestore stays intact so the user
    // can resume from dashboard — but they should understand that's required.
    const hasActive = !window.editingHistoricalWorkout
        && (AppState.currentWorkout || window.inProgressWorkout);
    if (hasActive) {
        const ok = await confirmSheet({
            title: 'Set aside your active workout?',
            message: 'Editing this workout pauses your active session — resume it from the dashboard when you\'re done.',
            confirmLabel: 'Edit workout',
            cancelLabel: 'Not now',
        });
        if (!ok) return;
    }

    // Load the workout data from Firebase by document ID
    const { loadWorkoutById } = await import('../data/data-manager.js');
    const workoutData = await loadWorkoutById(AppState, docIdOrDate);

    if (!workoutData) {
        showNotification("Couldn't load workout data", 'error');
        return;
    }

    // Close the workout detail modal if open
    if (window.workoutHistory) {
        window.workoutHistory.closeWorkoutDetailModal();
    }

    // Set flag to indicate we're editing a historical workout
    window.editingHistoricalWorkout = true;
    // Use the actual date from workout data (not the docId)
    window.editingWorkoutDate = workoutData.date || docIdOrDate;

    // Reconstruct the workout structure for the active workout UI
    // Use originalWorkout if available, otherwise reconstruct from exercises
    let workoutExercises = [];

    if (workoutData.originalWorkout && workoutData.originalWorkout.exercises) {
        // Use the saved template structure. Name uses exerciseNames first
        // (authoritative — saveWorkoutData writes it from currentWorkout
        // at save time) before falling back to originalWorkout, since the
        // originalWorkout slot can still carry a pre-swap predecessor on
        // older docs. Equipment fallback to originalWorkout.equipment is
        // gated on the slot's name still matching the authoritative name —
        // otherwise we'd inherit the predecessor's equipment.
        workoutExercises = workoutData.originalWorkout.exercises.map((ex, index) => {
            const key = `exercise_${index}`;
            const savedExercise = workoutData.exercises?.[key] || {};
            const authoritativeName = workoutData.exerciseNames?.[key]
                || ex.machine
                || ex.name
                || null;
            const originalName = ex.machine || ex.name || null;
            const originalSlotNameMatches = !!authoritativeName && originalName === authoritativeName;
            return {
                machine: authoritativeName,
                sets: ex.sets || 3,
                reps: ex.reps || 10,
                weight: ex.weight || 0,
                video: ex.video || '',
                equipment: savedExercise.equipment
                    || (originalSlotNameMatches ? ex.equipment : null)
                    || null,
                equipmentLocation: savedExercise.equipmentLocation
                    || (originalSlotNameMatches ? ex.equipmentLocation : null)
                    || null,
            };
        });
    } else if (workoutData.exerciseNames) {
        // Reconstruct from exerciseNames and exercises data
        const exerciseKeys = Object.keys(workoutData.exerciseNames).sort();
        workoutExercises = exerciseKeys.map((key) => {
            const name = workoutData.exerciseNames[key];
            const savedExercise = workoutData.exercises?.[key] || {};
            return {
                machine: name,
                sets: 3,
                reps: 10,
                weight: 0,
                video: '',
                equipment: savedExercise.equipment || null,
                equipmentLocation: savedExercise.equipmentLocation || null,
            };
        });
    }

    // Set up the current workout state. The live one, if any, is set aside, its rest too.
    AppState.stopRest?.();
    AppState.currentWorkout = {
        day: workoutData.workoutType,
        name: workoutData.workoutType,
        exercises: workoutExercises,
    };

    // Reset once-per-session UX flags
    AppState._autofillHintShown = false;

    // Restore saved data (sets, reps, weights, notes)
    // Use the actual date from workoutData, not the docId
    AppState.savedData = {
        ...workoutData,
        date: workoutData.date, // Preserve original date
    };

    // Restore exercise units
    AppState.exerciseUnits = workoutData.exerciseUnits || {};

    // Set location from saved workout (or clear if none)
    if (workoutData.location) {
        setSessionLocation(workoutData.location);
    } else {
        setSessionLocation(null);
    }

    // For historical edits, don't lock the location - allow changes
    // resetLocationState is not needed since we're editing, not starting fresh

    // Store the original duration - DON'T recalculate when editing
    // If no duration stored, calculate from timestamps or use a reasonable default
    if (workoutData.totalDuration && workoutData.totalDuration > 0) {
        window.editingWorkoutOriginalDuration = workoutData.totalDuration;
    } else if (workoutData.startedAt && workoutData.completedAt) {
        // Calculate from timestamps (result in seconds)
        const durationMs = new Date(workoutData.completedAt) - new Date(workoutData.startedAt);
        window.editingWorkoutOriginalDuration = Math.floor(durationMs / 1000);
    } else {
        // Default to 1 hour if no duration info available
        window.editingWorkoutOriginalDuration = 3600;
    }

    // DON'T set workoutStartTime - we'll use the stored duration instead
    AppState.workoutStartTime = null;

    // Hide all sections and show active workout
    const sections = [
        'workout-selector',
        'dashboard',
        'workout-history-section',
        'muscle-group-detail-section',
        'exercise-detail-section',
        'composition-detail-section',
        'exercise-manager-section',
        'location-management-section',
    ];
    sections.forEach((sectionId) => {
        const section = document.getElementById(sectionId);
        if (section) section.classList.add('hidden');
    });

    const activeWorkout = document.getElementById('active-workout');
    if (activeWorkout) activeWorkout.classList.remove('hidden');

    // Set workout name in header with (Editing) indicator
    const workoutNameElement = document.getElementById('current-workout-name');
    if (workoutNameElement) {
        workoutNameElement.textContent = `${workoutData.workoutType} (Editing)`;
    }

    // Update section title to "Edit Workout"
    const sectionTitle = document.getElementById('active-workout-title');
    if (sectionTitle) {
        sectionTitle.innerHTML = '<i class="fas fa-edit"></i> Edit workout';
    }

    // Show close button for edit mode (X in top right)
    const closeBtn = document.getElementById('edit-workout-close-btn');
    if (closeBtn) closeBtn.classList.remove('hidden');

    // Hide header and nav for workout view (no hamburger needed - has X to close)
    setHeaderMode(false);
    setBottomNavVisible(false);

    // Display static duration (don't start a live timer when editing)
    displayStaticDuration(workoutData.totalDuration);

    // V2 wizard UI for editing
    loadAutofillForAllExercises({ trigger: 'edit' }).then(() => renderActiveWorkout());
}

/**
 * Update workout action buttons for edit mode vs new workout mode
 */
function updateWorkoutButtonsForEditMode(isEditing) {
    const cancelBtn = document.querySelector('.btn-workout-action.btn-cancel');
    const finishBtn = document.querySelector('.btn-workout-action.btn-finish');
    const sectionTitle = document.getElementById('active-workout-title');
    const closeBtn = document.getElementById('edit-workout-close-btn');

    if (isEditing) {
        // Edit mode: Cancel = discard edits, Finish = save changes
        if (cancelBtn) {
            cancelBtn.innerHTML = '<i class="fas fa-times"></i> Discard';
            cancelBtn.onclick = discardEditedWorkout;
        }
        if (finishBtn) {
            finishBtn.innerHTML = '<i class="fas fa-check"></i> Save';
        }
        // Edit mode title and close button handled in enterWorkoutEditMode
    } else {
        // Normal mode: Cancel = cancel workout, Finish = complete workout
        if (cancelBtn) {
            cancelBtn.innerHTML = '<i class="fas fa-times"></i> Cancel workout';
            cancelBtn.onclick = cancelWorkout;
        }
        if (finishBtn) {
            finishBtn.innerHTML = '<i class="fas fa-check"></i> Finish';
        }
        // Reset section title to "Active Workout"
        if (sectionTitle) {
            sectionTitle.innerHTML = '<i class="fas fa-dumbbell"></i> Active workout';
        }
        // Hide close button
        if (closeBtn) closeBtn.classList.add('hidden');
    }
}

/**
 * Discard edits to a historical workout (don't delete, just exit without saving)
 */
export async function discardEditedWorkout() {
    // Clear editing flags
    window.editingHistoricalWorkout = false;
    window.editingWorkoutDate = null;
    window.editingWorkoutOriginalDuration = null;

    // Reset buttons to normal mode
    updateWorkoutButtonsForEditMode(false);

    // Clear current workout state
    AppState.currentWorkout = null;
    AppState.savedData = {};
    resetLocationState(); // the old workout's gym isn't where they are

    // Navigate back to history
    navigateTo('history');
}

export async function discardInProgressWorkout() {
    if (!window.inProgressWorkout) {
        return;
    }

    const confirmDiscard = await confirmSheet({
        title: `Discard "${window.inProgressWorkout.workoutType}" workout?`,
        message: "This permanently deletes your progress and can't be undone.",
        confirmLabel: 'Discard workout',
        cancelLabel: 'Keep workout',
        destructive: true,
    });

    if (!confirmDiscard) {
        return;
    }

    try {
        healthStopped();
        // Store workout info BEFORE clearing variables
        const workoutToDelete = {
            workoutId: window.inProgressWorkout.workoutId,
            workoutType: window.inProgressWorkout.workoutType,
            userId: AppState.currentUser?.uid,
        };

        // Clear in-progress workout state immediately for responsive UI
        window.inProgressWorkout = null;

        // DELETE from Firebase in background
        if (workoutToDelete.userId && workoutToDelete.workoutId) {
            dropCopy(workoutToDelete.userId, workoutToDelete.workoutId);
            import('../data/firebase-config.js').then(({ deleteDoc, doc, db }) => {
                const workoutRef = doc(db, 'users', workoutToDelete.userId, 'workouts', workoutToDelete.workoutId);
                deleteDoc(workoutRef).catch(err => console.error('Error deleting workout from Firebase:', err));
            });
        }

        // Clear any related UI state
        AppState.reset();

        // Stay on dashboard
        navigateTo('dashboard');
    } catch (error) {
        console.error('Error during discard process:', error);
        showNotification("Couldn't discard workout — try again", 'error');
    }
}

// ===================================================================
// WORKOUT SELECTOR AND IN-PROGRESS CHECK
// ===================================================================

export async function showWorkoutSelector() {
    const workoutSelector = document.getElementById('workout-selector');
    const activeWorkout = document.getElementById('active-workout');
    const historySection = document.getElementById('workout-history-section');

    // If user has an active workout in progress, show that instead of selector
    if (AppState.currentWorkout && AppState.savedData.workoutType) {
        if (workoutSelector) workoutSelector.classList.add('hidden');
        if (activeWorkout) activeWorkout.classList.remove('hidden');
        if (historySection) historySection.classList.add('hidden');

        // Re-render v2 wizard UI to ensure UI is up to date
        renderActiveWorkout();
        return; // Don't show selector or check for in-progress workout
    }

    // No active workout - show selector
    if (workoutSelector) workoutSelector.classList.remove('hidden');
    if (activeWorkout) activeWorkout.classList.add('hidden');
    if (historySection) historySection.classList.add('hidden');

    // In-progress workout check removed - dashboard banner handles this now
}

// ===================================================================
// WORKOUT DURATION TIMER
// ===================================================================

export function startWorkoutTimer() {
    const durationDisplay = document.getElementById('workout-duration');
    if (!durationDisplay) return;

    // Clear any existing timer first to prevent duplicates
    if (AppState.workoutDurationTimer) {
        clearInterval(AppState.workoutDurationTimer);
        AppState.workoutDurationTimer = null;
    }

    const startTime = AppState.workoutStartTime || new Date();

    const updateDuration = () => {
        const elapsed = Math.floor((new Date() - startTime) / 1000);
        const minutes = Math.floor(elapsed / 60);
        const seconds = elapsed % 60;
        durationDisplay.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
    };

    updateDuration();
    AppState.workoutDurationTimer = setInterval(updateDuration, 1000);
}

// Display a static duration (used when editing historical workouts - no live timer)
export function displayStaticDuration(totalSeconds) {
    const durationDisplay = document.getElementById('workout-duration');
    if (!durationDisplay) return;

    // Clear any existing timer
    if (AppState.workoutDurationTimer) {
        clearInterval(AppState.workoutDurationTimer);
        AppState.workoutDurationTimer = null;
    }

    if (totalSeconds && totalSeconds > 0) {
        const minutes = Math.floor(totalSeconds / 60);
        const seconds = totalSeconds % 60;
        durationDisplay.textContent = `${minutes}:${seconds.toString().padStart(2, '0')}`;
    } else {
        durationDisplay.textContent = '--:--';
    }
}

export function updateWorkoutDuration() {
    if (AppState.workoutDurationTimer) {
        // Timer is already running
        return;
    }
    startWorkoutTimer();
}

// ===================================================================
// LOCATION MANAGEMENT
// ===================================================================

/**
 * Work out which gym a new workout is at. Never opens anything and never waits
 * for an answer: when it isn't sure, it returns the question and the lift
 * screen asks it in a bar (features/gym-ask.js).
 * @returns {Promise<{kind: 'which'|'confirm', latitude?: number, longitude?: number}|null>}
 */
async function initializeWorkoutLocation() {
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const workoutManager = new FirebaseWorkoutManager(AppState);
        const savedLocations = await workoutManager.getUserLocations();

        // Already set (e.g. from the Gyms page): count the visit and go.
        const existing = getSessionLocation();
        if (existing) {
            const loc = savedLocations.find((l) => l.name === existing);
            // Visit bookkeeping never holds up the start (it read-then-writes,
            // which waits on the network on bad signal). It catches its own errors.
            if (loc) workoutManager.updateLocationVisit(loc.id);
            return null;
        }

        resetLocationState();
        const settings = AppState.settings || {};
        const detected = settings.autoDetectLocation === false ? {} : await detectLocation(savedLocations);
        const { gym, ask } = decideGym(detected, {
            hasSavedGyms: savedLocations.length > 0,
            closed: settings.gymAskClosed,
            closedWithoutGps: settings.gymAskClosedNoGps === true,
        });
        if (gym) {
            setSessionLocation(gym.name);
            // An unsure match counts as a visit once it's confirmed.
            if (!ask) workoutManager.updateLocationVisit(gym.id); // not awaited, see above
        }
        // Say it when the phone gave no position, rather than just asking.
        if (ask?.kind === 'which' && ask.latitude == null && settings.autoDetectLocation !== false && getLastGeoError()) {
            ask.notFound = true;
        }
        return ask;
    } catch (error) {
        console.error('\u274C Error initializing workout location:', error);
        // Don't block workout start on location errors
        return null;
    }
}

/**
 * Yes or × on the gym bar: stop asking, here and next time at this spot. The
 * bar's own element goes; a full re-render would lose a number being typed.
 */
export async function awCloseGymAsk() {
    const ask = AppState.savedData?.gymAsk;
    document.getElementById('aw-gym-ask')?.remove();
    if (!ask) return;
    delete AppState.savedData.gymAsk;

    const { updateSetting } = await import('../ui/settings-ui.js');
    if (ask.latitude != null) {
        const spot = { latitude: ask.latitude, longitude: ask.longitude };
        updateSetting('gymAskClosed', [...(AppState.settings?.gymAskClosed || []), spot].slice(-20));
    } else {
        updateSetting('gymAskClosedNoGps', true);
    }
    await saveWorkoutData(AppState);

    const gym = AppState.savedData?.location;
    if (ask.kind !== 'confirm' || !gym) return;
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const workoutManager = new FirebaseWorkoutManager(AppState);
        const loc = (await workoutManager.getUserLocations()).find((l) => l.name === gym);
        if (loc) await workoutManager.updateLocationVisit(loc.id);
    } catch (err) {
        console.error('❌ Error updating location visit:', err);
    }
}
window.awCloseGymAsk = awCloseGymAsk;

// ===================================================================
// WORKOUT LOCATION CHANGE (during active workout)
// ===================================================================

/**
 * Change workout location (called when user clicks location indicator).
 * Allowed even after sets are logged — GPS matching can pick the wrong gym
 * when saved gyms sit within each other's radius (adjacent casino gyms on
 * the Strip), and the user must be able to correct it mid-workout.
 */
export async function changeWorkoutLocation() {
    const modal = document.getElementById('workout-location-selector-modal');
    const listContainer = document.getElementById('workout-saved-locations-list');
    const newNameInput = document.getElementById('workout-location-new-name');

    if (!modal || !listContainer) return;

    try {
        // Load saved locations
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const workoutManager = new FirebaseWorkoutManager(AppState);
        const savedLocations = await workoutManager.getUserLocations();

        // Store for later use
        window._locationSelectorData = { savedLocations, workoutManager };

        // Populate location list — nearest first when GPS is available, so
        // overlapping gyms (two casinos on the same block) are easy to tell apart.
        if (savedLocations.length === 0) {
            listContainer.innerHTML = '';
        } else {
            const coords = getCurrentCoords();
            const sorted = savedLocations
                .map((loc) => ({
                    ...loc,
                    _distance: coords && loc.latitude && loc.longitude
                        ? calculateDistance(coords.latitude, coords.longitude, loc.latitude, loc.longitude)
                        : null,
                }))
                .sort((a, b) => (a._distance ?? Infinity) - (b._distance ?? Infinity));

            const currentLocation = getSessionLocation();
            listContainer.textContent = '';
            sorted.forEach((loc) => {
                const option = document.createElement('div');
                option.className = 'location-option' + (loc.name === currentLocation ? ' selected' : '');
                option.dataset.locationId = loc.id;
                option.dataset.locationName = loc.name;
                option.addEventListener('click', () => window.selectWorkoutLocationOption(option));

                const nameSpan = document.createElement('span');
                nameSpan.className = 'location-option-name';
                nameSpan.textContent = loc.name;
                option.appendChild(nameSpan);

                const metaSpan = document.createElement('span');
                metaSpan.className = 'location-option-visits';
                if (loc._distance !== null) {
                    metaSpan.textContent = distanceText(loc._distance);
                } else {
                    metaSpan.textContent = `${loc.visitCount || 0} visits`;
                }
                option.appendChild(metaSpan);

                listContainer.appendChild(option);
            });
        }

        // The first gym: a name is all there is to give, nothing to change or keep.
        const first = savedLocations.length === 0;
        const title = modal.querySelector('.modal-header h3');
        if (title) title.textContent = first ? 'Which gym is this?' : 'Change gym';
        modal.querySelector('.form-section-divider')?.classList.toggle('hidden', first);
        const close = modal.querySelector('.modal-actions .btn-secondary');
        if (close) close.textContent = first ? 'Not now' : 'Keep current';
        if (newNameInput) newNameInput.placeholder = first ? 'Your gym’s name' : 'New gym name';

        // Clear new name input
        if (newNameInput) newNameInput.value = '';

        // Show modal
        openModal(modal);
        findGymInSelector(window._locationSelectorData);
    } catch (error) {
        console.error('\u274C Error loading locations:', error);
        showNotification("Couldn't load your gyms — try again", 'error');
    }
}

const distanceText = (m) => (m < 1000 ? `${Math.round(m)} m away` : `${(m / 1000).toFixed(1)} km away`);

/**
 * The gym list is open: look for the person again, since the try at the start
 * may have failed. Fills in distances and picks their gym if nothing is picked.
 * Never reorders the list, which would move a row out from under a thumb.
 */
async function findGymInSelector(data) {
    const status = document.getElementById('workout-location-status');
    if (!status) return;
    const look = !window.editingHistoricalWorkout && AppState.settings?.autoDetectLocation !== false;
    status.classList.toggle('hidden', !look);
    if (!look) return;
    status.textContent = 'Finding where you are…';

    const coords = await getCurrentPosition();
    if (window._locationSelectorData !== data) return; // closed, or opened again
    if (!coords) {
        status.textContent = `${geoErrorText(getLastGeoError()?.label)} ${data.savedLocations.length ? 'Pick your gym below.' : 'Type its name below.'}`;
        return;
    }
    data.here = coords;

    const rows = [...document.querySelectorAll('#workout-saved-locations-list .location-option')];
    for (const row of rows) {
        const loc = data.savedLocations.find((l) => l.id === row.dataset.locationId);
        if (!loc?.latitude || !loc.longitude) continue;
        row.querySelector('.location-option-visits').textContent =
            distanceText(calculateDistance(coords.latitude, coords.longitude, loc.latitude, loc.longitude));
    }

    const near = findNearbyLocation(data.savedLocations, coords, matchRadius(coords));
    status.textContent = near ? `You're near ${near.name}.` : data.savedLocations.length ? 'No saved gym near you. Pick one, or add this one.' : 'Name it once. Next time it’s found on its own.';
    const typed = document.getElementById('workout-location-new-name')?.value.trim();
    if (near && !typed && !rows.some((r) => r.classList.contains('selected'))) {
        rows.find((r) => r.dataset.locationId === near.id)?.classList.add('selected');
    }
}

/**
 * Select a location from the list (workout location selector)
 */
export function selectWorkoutLocationOption(element) {
    // Remove selected from all
    document
        .querySelectorAll('#workout-saved-locations-list .location-option')
        .forEach((el) => el.classList.remove('selected'));
    // Add selected to clicked
    element.classList.add('selected');
    // Clear new name input
    const newNameInput = document.getElementById('workout-location-new-name');
    if (newNameInput) newNameInput.value = '';
}

/**
 * Close workout location selector modal
 */
export function closeWorkoutLocationSelector() {
    const modal = document.getElementById('workout-location-selector-modal');
    if (modal) closeModal(modal);
    window._locationSelectorData = null;
}

/**
 * Confirm workout location change
 */
export async function confirmWorkoutLocationChange() {
    const selectedOption = document.querySelector('#workout-saved-locations-list .location-option.selected');
    const newNameInput = document.getElementById('workout-location-new-name');
    const newName = newNameInput?.value.trim();

    let locationName = null;

    if (newName) {
        // User entered a new location name
        locationName = newName;

        // Save new location to Firebase
        try {
            const { workoutManager } = window._locationSelectorData || {};
            if (workoutManager) {
                // After a reload the position only lives in the question itself.
                const asked = AppState.savedData?.gymAsk;
                const coords = getCurrentCoords() || (asked?.latitude != null ? asked : null);
                await workoutManager.saveLocation({
                    name: newName,
                    latitude: coords?.latitude || null,
                    longitude: coords?.longitude || null,
                });
            }
        } catch (error) {
            console.error('\u274C Error saving new location:', error);
        }
    } else if (selectedOption) {
        // User selected an existing location
        locationName = selectedOption.dataset.locationName;

        // Update visit count
        try {
            const { workoutManager, savedLocations = [], here } = window._locationSelectorData || {};
            if (workoutManager) {
                const id = selectedOption.dataset.locationId;
                const gym = savedLocations.find((l) => l.id === id);
                // A gym saved without a place can never be found. They're there now.
                if (gym && !gym.latitude) {
                    const placing = import('../ui/shared-gym-ui.js').then((m) => m.placeFromPhone(gym, here));
                    if (!gym.placeId) await placing; // one from Apple's map is compared with it first, and nothing waits for that
                }
                await workoutManager.updateLocationVisit(id);
            }
        } catch (error) {
            console.error('\u274C Error updating location visit:', error);
        }
    }

    if (locationName) await setWorkoutGym(locationName);

    closeWorkoutLocationSelector();
}

/** The workout is at this gym, whatever it thought before. */
async function setWorkoutGym(locationName) {
    setSessionLocation(locationName);
    updateLocationIndicator(locationName);

    // Update saved workout data
    if (AppState.savedData) {
        AppState.savedData.location = locationName;
        delete AppState.savedData.gymAsk;
        await saveWorkoutData(AppState);
    }

    // Re-render the V2 wizard so the header shows the corrected gym
    if (AppState.currentWorkout) refreshWorkoutForGym();

    // Equipment already used this session was associated with the old gym.
    // Add the corrected gym to the ones they picked here (idempotent); one
    // filled in from the plan may only be at their usual gym. The old
    // association is left alone — it may be a real one from past sessions;
    // the equipment library is the place to prune it.
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const workoutManager = new FirebaseWorkoutManager(AppState);
        const exercises = AppState.savedData?.exercises || {};
        const usedNames = new Set();
        for (const key of Object.keys(exercises)) {
            const ex = exercises[key];
            if (ex?.equipment && ex.equipmentPicked && (ex.sets || []).some((s) => s.completed)) {
                usedNames.add(ex.equipment.toLowerCase());
            }
        }
        if (usedNames.size > 0) {
            const allEquipment = await workoutManager.getUserEquipment();
            for (const eq of allEquipment) {
                if (eq.name && usedNames.has(eq.name.toLowerCase())) {
                    await workoutManager.addLocationToEquipment(eq.id, locationName);
                }
            }
        }
    } catch (err) {
        console.error('❌ Error re-associating equipment with corrected location:', err);
    }
}

/** A saved gym they said they're at, from the question on the lift screen. */
export async function useGymInWorkout(gym) {
    if (!AppState.savedData) return;
    const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
    new FirebaseWorkoutManager(AppState).updateLocationVisit(gym.id); // not awaited: it catches its own errors
    await setWorkoutGym(gym.name);
}

// @vitest-environment jsdom
// Kevin cancelled a workout, started another, and the old rest was still
// counting (Dec 28, 2026). However a workout ends, its rest ends with it: the
// countdown, the picture's border, Home, the buzz, and the alert on the phone.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { store, push, signOut } = vi.hoisted(() => ({
    store: new Map(),
    push: { scheduleRestNotification: vi.fn(async () => 'id'), cancelRestNotification: vi.fn(async () => {}), isFCMAvailable: () => true, initializeFCM: vi.fn(async () => false) },
    signOut: vi.fn(async () => {}),
}));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return { ...createFirestoreMock(store), auth: { currentUser: { uid: 'u1' } }, functions: {}, signOut, httpsCallable: () => async () => ({ data: {} }), onAuthStateChanged: vi.fn(), signInWithPopup: vi.fn(), signInWithRedirect: vi.fn(), getRedirectResult: vi.fn(async () => null), provider: {}, onSnapshot: vi.fn(() => () => {}) };
});
vi.mock('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js', () => ({ GoogleAuthProvider: class {} }));
vi.mock('../../js/core/utils/push-notification-manager.js', () => push);
vi.mock('../../js/core/ui/confirm-sheet.js', async (orig) => ({ ...(await orig()), confirmSheet: vi.fn(async () => true) }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: vi.fn() }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const session = await import('../../js/core/workout/workout-session.js');
const app = await import('../../js/core/app-initialization.js');

const PUSH_DAY = { id: 'push', name: 'Push', isCustom: true, exercises: [{ name: 'Bench Press', machine: 'Bench Press', sets: 3, reps: 8 }] };
const counting = () => aw.whereInWorkout(AppState.currentWorkout?.exercises || [], {}).rest !== null;
const old = () => {
    AppState.currentWorkout = structuredClone(PUSH_DAY);
    AppState.savedData = { workoutId: 'w1', workoutType: 'Push', date: AppState.getTodayDateString(), startedAt: new Date().toISOString(), exercises: { exercise_0: { sets: [{ reps: 8, weight: 135, originalUnit: 'lbs', completed: false }] } } };
    window.inProgressWorkout = { ...AppState.savedData, originalWorkout: AppState.currentWorkout };
    AppState.workoutStartTime = new Date();
    aw.renderAll();
    aw.awToggleSet(0, 0);
};

beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    document.body.innerHTML = '<div id="dashboard"></div><div id="active-workout"></div>';
    navigator.vibrate = vi.fn(() => true);
    window.matchMedia = () => ({ matches: false });
    AppState.currentUser = { uid: 'u1' };
    AppState.settings = {};
    AppState.exerciseUnits = {};
    AppState.exerciseDatabase = [];
    AppState.workoutPlans = [structuredClone(PUSH_DAY)];
    window.cancelWorkout = session.cancelWorkout;
    old();
    expect(counting()).toBe(true);
    expect(push.scheduleRestNotification).toHaveBeenCalled();
    push.cancelRestNotification.mockClear();
});
afterEach(async () => {
    aw.stopRest();
    AppState.reset();
    await new Promise(r => setTimeout(r, 10));
});

const over = () => {
    expect(counting()).toBe(false);
    expect(push.cancelRestNotification).toHaveBeenCalled();
};

describe('the rest ends with the workout', () => {
    it.each([
        ['cancelled from the menu', () => aw.awCancelWorkout()],
        ['cancelled from Home', () => session.cancelWorkout(true)],
        ['discarded', () => session.discardInProgressWorkout()],
        ['finished', () => session.completeWorkout()],
        ['signed out of', () => app.signOutUser()],
    ])('%s', async (_how, end) => {
        await end();
        over();
        // The next one starts with no countdown and no border on the picture.
        AppState.currentUser = { uid: 'u1' };
        AppState.currentWorkout = structuredClone(PUSH_DAY);
        AppState.savedData = { exercises: {} };
        document.body.innerHTML = '<div id="active-workout"></div>';
        aw.renderAll();
        expect(document.getElementById('aw-rest-banner').classList.contains('hidden')).toBe(true);
        expect(document.querySelector('.rest-ring')).toBeNull();
    });

    it('the alert is called off before the finish screen has done its sums', () => {
        session.completeWorkout();
        over();
    });

    it.each([
        ['a saved workout', () => session.startWorkout('Push')],
        ['a freestyle one', () => session.startFreestyleWorkout()],
    ])('starting %s while one is still running', async (_what, start) => {
        await start();
        over();
        expect(AppState.savedData.workoutId).not.toBe('w1');
    });

    it('signing out waits for the alert, but not forever', async () => {
        vi.useFakeTimers();
        push.cancelRestNotification.mockImplementation(() => new Promise(() => {}));
        const done = app.signOutUser();
        await vi.advanceTimersByTimeAsync(2000);
        expect(signOut).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1500);
        await done;
        expect(signOut).toHaveBeenCalled();
        vi.useRealTimers();
        push.cancelRestNotification.mockImplementation(async () => {});
    });
});

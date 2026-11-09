// @vitest-environment jsdom
// 11/02 bug log: "Countdown clock wasn't counting when went to Main page and
// back to workout." continueInProgressWorkout's in-memory branch required
// !window.inProgressWorkout, but a live workout always carries that snapshot,
// so every return from Home ran the cold resume: savedData restored from the
// snapshot, autofill re-read for every exercise, and the rest countdown froze
// until that finished. A live workout must take the route that revives the
// timers (navigateTo('active-workout') → showActiveWorkout).

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { nav } = vi.hoisted(() => ({ nav: { navigateTo: [], enterSection: [] } }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({
    ...(await orig()),
    navigateTo: (v) => nav.navigateTo.push(v),
    enterSection: (v) => nav.enterSection.push(v),
}));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { continueInProgressWorkout } = await import('../../js/core/workout/workout-session.js');

function liveWorkout() {
    AppState.currentWorkout = { name: 'Push A', exercises: [{ name: 'Bench Press', sets: 4, reps: 8 }] };
    AppState.savedData = { workoutType: 'Push A', exercises: { exercise_0: { sets: [{ reps: 8, weight: 135, completed: true }] } } };
    // What every logged set leaves behind (logSet / start / reorder).
    window.inProgressWorkout = { ...AppState.savedData, originalWorkout: AppState.currentWorkout };
}

beforeEach(() => {
    nav.navigateTo.length = 0;
    nav.enterSection.length = 0;
    window.editingHistoricalWorkout = false;
    document.body.innerHTML = '<div id="active-workout"></div>';
});

describe('continueInProgressWorkout — back from Home to a live workout', () => {
    it('goes straight back to the live workout (timers revive on the route), no cold resume', () => {
        liveWorkout();
        const saved = AppState.savedData;
        continueInProgressWorkout();
        expect(nav.navigateTo).toEqual(['active-workout']);
        expect(nav.enterSection).toEqual([]);
        expect(AppState.savedData).toBe(saved); // not swapped for the snapshot
    });

    it('a workout open for a history edit is not the live one — cold resume restores the snapshot', () => {
        liveWorkout();
        const snapshot = window.inProgressWorkout;
        AppState.currentWorkout = { name: 'Legs (history)', exercises: [] };
        window.editingHistoricalWorkout = true;
        continueInProgressWorkout();
        expect(nav.navigateTo).toEqual([]);
        expect(nav.enterSection).toEqual(['active-workout']);
        expect(AppState.savedData).toBe(snapshot);
    });

    it('after a reload (nothing in memory) the saved doc resumes', () => {
        liveWorkout();
        AppState.currentWorkout = null;
        continueInProgressWorkout();
        expect(nav.enterSection).toEqual(['active-workout']);
    });
});

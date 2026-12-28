// @vitest-environment jsdom
// 11/08 report: "Every time I leave a workout, go to the home page or
// somewhere else, then back, it doesn't go to my last set — it goes back to
// the first exercise." renderActiveWorkout reset the index to 0, and it runs
// on every return (resume, the Workouts tab), after a coach change, a machine
// edit, an exercise rename. The position now lives on savedData.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');

const done = (n) => Array.from({ length: n }, () => ({ reps: 8, weight: 100, originalUnit: 'lbs', completed: true }));
const open = (n) => Array.from({ length: n }, () => ({ reps: 8, weight: 100, originalUnit: 'lbs', completed: false }));

function setUpWorkout(saved = {}) {
    AppState.currentWorkout = {
        name: 'Push A',
        exercises: ['Bench Press', 'Incline Press', 'Shoulder Press', 'Lateral Raise'].map((name) => ({ name, sets: 3, reps: 8 })),
    };
    AppState.savedData = { workoutType: 'Push A', exercises: saved };
    AppState.exerciseUnits = {};
    AppState.globalUnit = 'lbs';
    AppState.workoutStartTime = new Date();
}

const shownIdx = () => document.querySelector('#active-workout .aw-set-row')?.dataset.exIdx;

Element.prototype.scrollIntoView = () => {};

beforeEach(() => {
    vi.useFakeTimers();
    window.editingHistoricalWorkout = false;
    document.body.innerHTML = '<div id="active-workout"></div>';
});
afterEach(() => vi.useRealTimers());

describe('lift screen — comes back where you were', () => {
    it('skipped ahead to the 4th exercise → a re-render stays on the 4th', () => {
        setUpWorkout({ exercise_0: { sets: done(3) } });
        aw.renderActiveWorkout();
        aw.awJumpTo(3);
        aw.renderActiveWorkout(); // back from Home / Workouts tab / a coach change
        expect(shownIdx()).toBe('3');
        expect(AppState.savedData.currentExerciseIdx).toBe(3);
    });

    it('a fresh workout opens on the first exercise', () => {
        setUpWorkout();
        aw.renderActiveWorkout();
        expect(shownIdx()).toBe('0');
    });

    it('removing an exercise before the current one keeps you on the same exercise', () => {
        setUpWorkout();
        aw.renderActiveWorkout();
        aw.awJumpTo(2);
        aw.removeExerciseAt(0);
        aw.renderActiveWorkout();
        expect(AppState.currentWorkout.exercises[Number(shownIdx())].name).toBe('Shoulder Press');
    });

    it('editing a past workout starts at the top', () => {
        setUpWorkout({ exercise_0: { sets: done(3) } });
        AppState.savedData.currentExerciseIdx = 2;
        window.editingHistoricalWorkout = true;
        aw.renderActiveWorkout();
        expect(shownIdx()).toBe('0');
    });
});

describe('resumeExerciseIdx — no stored position (saved before it was kept)', () => {
    const exercises = [{ sets: 3 }, { sets: 3 }, { sets: 3 }, { sets: 3 }];

    it('2 sets into the 3rd exercise → the 3rd', () => {
        const saved = { exercises: { exercise_0: { sets: done(3) }, exercise_1: { sets: done(3) }, exercise_2: { sets: [...done(2), ...open(1)] } } };
        expect(aw.resumeExerciseIdx(saved, exercises)).toBe(2);
    });

    it('finished the 3rd → the 4th', () => {
        const saved = { exercises: { exercise_2: { sets: done(3) } } };
        expect(aw.resumeExerciseIdx(saved, exercises)).toBe(3);
    });

    it('nothing logged → the 1st; a stored position out of range is ignored', () => {
        expect(aw.resumeExerciseIdx({ exercises: {} }, exercises)).toBe(0);
        expect(aw.resumeExerciseIdx({ currentExerciseIdx: 9, exercises: {} }, exercises)).toBe(0);
        expect(aw.resumeExerciseIdx({ currentExerciseIdx: 1, exercises: {} }, exercises)).toBe(1);
    });
});

describe('where the workout is, for Home', () => {
    it('says the exercise, the next set and what’s done', () => {
        setUpWorkout({ exercise_0: { sets: done(3) }, exercise_1: { sets: [...done(1), ...open(2)] } });
        AppState.savedData.currentExerciseIdx = 1;
        const at = () => aw.whereInWorkout(AppState.currentWorkout.exercises, AppState.savedData.exercises);
        expect(at()).toEqual({ name: 'Incline Press', next: 'set 2 of 3', done: 1, rest: null });
        AppState.savedData.exercises.exercise_1.sets = done(3);
        expect(at()).toMatchObject({ next: 'the next exercise', done: 2 });
    });
    it('a workout found at launch and not opened yet', () => {
        setUpWorkout();
        const { exercises } = AppState.currentWorkout;
        AppState.savedData = null;
        expect(aw.whereInWorkout(exercises, { exercise_0: { sets: done(1) } })).toMatchObject({ name: 'Bench Press', next: 'set 2 of 3', done: 0 });
        expect(aw.whereInWorkout([], {})).toMatchObject({ name: '', next: null, done: 0 });
    });
});

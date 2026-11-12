// @vitest-environment jsdom
// 11/06 + 11/11 bug reports: "keeps starting with way too many sets" /
// "continues to add more and more sets". Two start paths stacked the week's
// set change:
//  - a second Start tap while the first was still in its slow prefix (today's
//    doc, GPS) ran a second start over the same session — both traces show
//    every exercise autofilled twice at 'start' — and each run applied the
//    week's set change;
//  - "Keep current workout" resolved the start without a new session, and the
//    plan path applied the week's set change to the RUNNING workout anyway.
// startWorkout is single-flight and resolves true only for a new session;
// startWithAdjustment applies nothing unless it did.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { nav } = vi.hoisted(() => ({ nav: { navigateTo: [] } }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({
    ...(await orig()),
    navigateTo: (v) => nav.navigateTo.push(v),
    enterSection: () => {},
}));

const { sheet } = vi.hoisted(() => ({ sheet: { calls: 0, answer: null } }));
vi.mock('../../js/core/ui/confirm-sheet.js', async (orig) => ({
    ...(await orig()),
    confirmSheet: () => { sheet.calls++; return sheet.answer; },
}));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { startWorkout } = await import('../../js/core/workout/workout-session.js');
const { startProgramSession } = await import('../../js/core/features/program-session.js');

const TODAY = '2026-09-29';
// Week 2 of this plan adds a set (program-session.test.js#richProgram).
const program = {
    id: 'program_2', name: 'Shaped block', goal: 'hypertrophy', weeks: 6, startDate: '2026-09-21',
    trustLevel: 'auto_confirm',
    weekTargets: [{ week: 2, label: 'accumulate', setDelta: 1 }],
};

function runningWorkout() {
    AppState.currentWorkout = { name: 'Push A', exercises: [{ name: 'Smith Machine Bench', sets: 4, reps: 8 }] };
    AppState.savedData = {
        workoutType: 'Push A', date: TODAY,
        exercises: { exercise_0: { sets: [1, 2, 3, 4].map(() => ({ reps: 8, weight: 135, completed: false })) } },
    };
    window.inProgressWorkout = { ...AppState.savedData, originalWorkout: AppState.currentWorkout };
    store.set('users/u1/workouts/2026-09-29_1_a', { workoutType: 'Push A', date: TODAY, startedAt: `${TODAY}T10:00:00.000Z` });
}

beforeEach(() => {
    store.clear();
    nav.navigateTo.length = 0;
    sheet.calls = 0;
    sheet.answer = null;
    AppState.currentUser = { uid: 'u1' };
    AppState.getTodayDateString = () => TODAY;
    AppState._activeProgram = program;
    window.editingHistoricalWorkout = false;
    window.startWorkout = startWorkout;
});

describe('startWorkout — one start, and only a new session resolves true', () => {
    it('"Keep current workout" resolves false and goes back to the running workout', async () => {
        runningWorkout();
        sheet.answer = Promise.resolve(false);
        await expect(startWorkout('Push A')).resolves.toBe(false);
        expect(nav.navigateTo).toEqual(['active-workout']);
    });

    it('a plan week never adds its set to the running workout you kept', async () => {
        runningWorkout();
        sheet.answer = Promise.resolve(false);
        await startProgramSession('Push A');
        const ex = AppState.currentWorkout.exercises[0];
        expect(ex.sets).toBe(4);
        expect(ex._weekSetDelta).toBeUndefined();
        expect(AppState.savedData.exercises.exercise_0.sets).toHaveLength(4);
    });

    it('a second tap while the first start is still deciding is ignored', async () => {
        runningWorkout();
        let answer;
        sheet.answer = new Promise((r) => { answer = r; });
        const first = startWorkout('Push A');
        await Promise.resolve();
        await expect(startWorkout('Push A')).resolves.toBe(false);
        await expect(startProgramSession('Push A')).resolves.toBeUndefined();
        answer(false);
        await expect(first).resolves.toBe(false);
        expect(sheet.calls).toBe(1);
        expect(AppState.currentWorkout.exercises[0].sets).toBe(4);
    });

    it('signed out resolves false', async () => {
        AppState.currentUser = null;
        await expect(startWorkout('Push A')).resolves.toBe(false);
    });
});

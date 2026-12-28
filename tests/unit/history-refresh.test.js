// @vitest-environment jsdom
// Dec 2026: a machine changed in a past workout was saved, but the exercise's
// page kept the old one until a hard refresh. AppState.workouts (the list the
// exercise, muscle and machine pages read) was only refilled by Home, and the
// "last time" copies were never dropped. Real data-manager, in-memory Firestore.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const dm = await import('../../js/core/data/data-manager.js');

const PATH = 'users/u1/workouts/w1';
const workout = (equipment, weight = 100) => ({
    workoutId: 'w1', version: '3.0', workoutType: 'Leg Day', date: '2026-01-05',
    completedAt: '2026-01-05T13:00:00.000Z', cancelledAt: null, lastUpdated: '2026-01-05T13:00:00.000Z',
    exerciseNames: { exercise_0: 'Leg Press' },
    exercises: { exercise_0: { name: 'Leg Press', equipment, sets: [{ reps: 10, weight, originalUnit: 'lbs', completed: true }] } },
});
const machine = () => AppState.workouts[0]?.exercises.exercise_0.equipment;

beforeEach(async () => {
    store.clear();
    store.set(PATH, workout('Machine A'));
    AppState.currentUser = { uid: 'u1' };
    AppState.workouts = [];
    dm.clearAllWorkoutsCache();
    await dm.loadAllWorkouts(AppState);
});

describe('a change to a past workout reaches every page', () => {
    it('loading history fills the list the pages read', () => {
        expect(machine()).toBe('Machine A');
    });

    it('an edit is on that list as soon as the save returns', async () => {
        await dm.updateHistoricalWorkout(AppState, 'w1', { exercises: workout('Machine B').exercises });
        expect(machine()).toBe('Machine B');
    });

    it('"last time" follows the edit', async () => {
        expect((await dm.getLastSessionDefaults('Leg Press')).sets[0].weight).toBe(100);
        await dm.updateHistoricalWorkout(AppState, 'w1', { exercises: workout('Machine A', 140).exercises });
        expect((await dm.getLastSessionDefaults('Leg Press')).sets[0].weight).toBe(140);
    });

    it('a deleted workout leaves the list', async () => {
        await dm.deleteWorkoutById(AppState, 'w1');
        expect(AppState.workouts).toEqual([]);
    });

    it('tells the Workouts page to drop its own copy', async () => {
        const heard = vi.fn();
        window.addEventListener('bigsurf:history-stale', heard);
        await dm.updateHistoricalWorkout(AppState, 'w1', { notes: 'x' });
        window.removeEventListener('bigsurf:history-stale', heard);
        expect(heard).toHaveBeenCalled();
    });

    it("never hands one account's history to another", async () => {
        dm.clearAllWorkoutsCache();
        const reading = dm.loadAllWorkouts(AppState);
        AppState.currentUser = { uid: 'u2' };
        AppState.workouts = [];
        await reading;
        expect(AppState.workouts).toEqual([]);
    });
});

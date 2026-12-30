// Records used to change only when a live workout finished. Editing, deleting,
// adding or importing a past one left them wrong until "Rebuild PRs" was
// tapped (Dec 2026). Real data-manager and pr-tracker over an in-memory store.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const { store, control } = vi.hoisted(() => ({ store: new Map(), control: {} }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store, control);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: vi.fn() }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const dm = await import('../../js/core/data/data-manager.js');
const pr = await import('../../js/core/features/pr-tracker.js');

const UID = 'u1';
const RECORDS = `users/${UID}/stats/personalRecords`;
const put = (id, date, weight, extra = {}) => store.set(`users/${UID}/workouts/${id}`, {
    workoutType: 'Push', date, completedAt: `${date}T12:00:00.000Z`,
    exercises: { exercise_0: { equipment: 'Barbell', sets: [{ reps: 5, weight, originalUnit: 'lbs', completed: true }] } },
    exerciseNames: { exercise_0: 'Bench Press' }, ...extra,
});
const best = () => pr.getExercisePRs('Bench Press', 'Barbell')?.maxWeight?.weight;

beforeEach(async () => {
    store.clear();
    control.serverOffline = false;
    AppState.currentUser = { uid: UID };
    store.set(RECORDS, { exercisePRs: {}, locations: { Gym: { name: 'Gym', visitCount: 4 } }, currentLocation: 'Gym' });
    put('a', '2026-11-02', 185);
    put('b', '2026-11-09', 1155); // typed 1155 for 155
    await pr.loadPRData({ force: true });
    await pr.rebuildPRsFromHistory();
});

describe('records follow the history', () => {
    it('drops a mistyped record once the workout is corrected', async () => {
        expect(best()).toBe(1155);
        const fixed = { exercise_0: { equipment: 'Barbell', sets: [{ reps: 5, weight: 155, originalUnit: 'lbs', completed: true }] } };
        await dm.updateHistoricalWorkout(AppState, 'b', { exercises: fixed });
        await vi.waitFor(() => expect(best()).toBe(185));
        expect(store.get(RECORDS).exercisePRs['Bench Press'].Barbell.maxWeight.weight).toBe(185);
    });

    it('drops a record when its workout is deleted', async () => {
        await dm.deleteWorkoutById(AppState, 'b');
        await vi.waitFor(() => expect(best()).toBe(185));
    });

    it('counts a workout added afterwards', async () => {
        put('c', '2026-11-16', 2000);
        await dm.pastWorkoutsChanged(AppState);
        await vi.waitFor(() => expect(best()).toBe(2000));
    });

    it('two changes in a row end on the last one', async () => {
        const one = pr.refreshRecords();
        store.delete(`users/${UID}/workouts/b`);
        const two = pr.refreshRecords();
        await Promise.all([one, two]);
        expect(best()).toBe(185);
    });

    it('says so on the page that is open', async () => {
        const heard = vi.fn();
        const was = globalThis.window;
        globalThis.window = { dispatchEvent: (e) => heard(e.detail), addEventListener() {} };
        try { await pr.refreshRecords(); } finally { globalThis.window = was; }
        expect(heard).toHaveBeenCalledWith({ what: 'records' });
    });
});

describe('a rebuild never loses records', () => {
    it('leaves them alone offline, and catches up on the next launch', async () => {
        control.serverOffline = true;
        store.delete(`users/${UID}/workouts/b`);
        await pr.refreshRecords();
        expect(best()).toBe(1155);
        expect(store.get(RECORDS).needsRebuild).toBe(true);

        control.serverOffline = false;
        await pr.loadPRData({ force: true });
        await vi.waitFor(() => expect(best()).toBe(185));
        expect(store.get(RECORDS).needsRebuild).toBeUndefined();
    });

    it('says why when asked for by hand', async () => {
        control.serverOffline = true;
        expect(await pr.rebuildPRsFromHistory()).toMatchObject({ success: false, offline: true });
        expect(best()).toBe(1155);
    });

    it('keeps the gyms saved beside them, when nothing had been read yet', async () => {
        vi.resetModules();
        const { AppState: fresh } = await import('../../js/core/utils/app-state.js');
        fresh.currentUser = { uid: UID };
        const cold = await import('../../js/core/features/pr-tracker.js');
        await cold.rebuildPRsFromHistory();
        expect(store.get(RECORDS)).toMatchObject({ currentLocation: 'Gym', locations: { Gym: { visitCount: 4 } } });
    });
});

// An import does it too, and waits for it: import-backup.test.js.
describe('every way to change a past workout', () => {
    it.each([
        ['js/core/workout/workout-history.js', 1],
        ['js/core/workout/past-workout-save.js', 2],
        ['js/core/ui/equipment-library-ui.js', 2],
    ])('%s brings the records along', (file, times) => {
        expect(readFileSync(file, 'utf8').match(/await pastWorkoutsChanged\(/g)?.length).toBe(times);
    });
});

// @vitest-environment jsdom
// Dec 2026: records compared 95 kg with 180 lb as plain numbers, so a kg set
// never beat a lb record. Four machines showed too low a record (the Panatta
// calf machine read 180 lb when the best was 95 kg). Weight and volume are now
// compared in one unit; the record keeps the unit it was logged in, for display.
// Real pr-tracker, in-memory Firestore.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const pr = await import('../../js/core/features/pr-tracker.js');

const PR_DOC = 'users/u1/stats/personalRecords';
const CALF = 'Calf Raise Machine';
const EQ = 'Panatta Calf';

const records = () => pr.getExercisePRs(CALF, EQ);
const seed = async (equipmentPRs) => {
    // A copy: the mock hands back the stored object, and recording mutates it.
    const doc = { exercisePRs: equipmentPRs ? { [CALF]: { bodyPart: 'Legs', [EQ]: equipmentPRs } } : {}, locations: {}, currentLocation: null };
    store.set(PR_DOC, JSON.parse(JSON.stringify(doc)));
    await pr.loadPRData({ force: true });
};
const lbRecord = { maxWeight: { weight: 180, reps: 10, date: '2026-10-01', location: 'Gym', unit: 'lbs' },
    maxReps: { weight: 180, reps: 10, date: '2026-10-01', location: 'Gym', unit: 'lbs' },
    maxVolume: { weight: 180, reps: 10, volume: 1800, date: '2026-10-01', location: 'Gym', unit: 'lbs' } };
const workout = (date, sets, unit) => ({
    date, completedAt: `${date}T18:00:00Z`, cancelledAt: null, location: 'Gym',
    exerciseNames: { exercise_0: CALF },
    exercises: { exercise_0: { equipment: EQ, sets: sets.map(([reps, weight]) => ({ reps, weight, originalUnit: unit, type: 'working', completed: true })) } },
});

beforeEach(async () => {
    store.clear();
    AppState.currentUser = { uid: 'u1' };
    AppState.exerciseDatabase = [];
    await seed(null);
});

describe('recording a set beats a record in the other unit', () => {
    it('95 kg beats 180 lb, and the record stays in kg', async () => {
        await seed(lbRecord);
        await pr.recordPR(CALF, 10, 95, EQ, 'Gym', '2026-11-01', 'Legs', 'kg');
        expect(records().maxWeight).toMatchObject({ weight: 95, unit: 'kg', date: '2026-11-01' });
    });

    it('200 lb does not beat 100 kg (220 lb)', async () => {
        await pr.recordPR(CALF, 10, 100, EQ, 'Gym', '2026-10-01', 'Legs', 'kg');
        await pr.recordPR(CALF, 10, 200, EQ, 'Gym', '2026-11-01', 'Legs', 'lbs');
        expect(records().maxWeight).toMatchObject({ weight: 100, unit: 'kg' });
    });

    it('volume is compared in one unit too: 10 × 95 kg beats 10 × 180 lb', async () => {
        await seed(lbRecord);
        await pr.recordPR(CALF, 10, 95, EQ, 'Gym', '2026-11-01', 'Legs', 'kg');
        expect(records().maxVolume).toMatchObject({ volume: 950, unit: 'kg' });
    });

    it('a lighter kg set does not take the weight record', async () => {
        await seed(lbRecord);
        await pr.recordPR(CALF, 10, 80, EQ, 'Gym', '2026-11-01', 'Legs', 'kg'); // 176 lb
        expect(records().maxWeight).toMatchObject({ weight: 180, unit: 'lbs' });
    });

    it('an old record with no unit counts as lb', async () => {
        await seed({ maxWeight: { weight: 180, reps: 10, date: '2026-10-01', location: 'Gym' } });
        await pr.recordPR(CALF, 10, 85, EQ, 'Gym', '2026-11-01', 'Legs', 'kg'); // 187 lb
        expect(records().maxWeight).toMatchObject({ weight: 85, unit: 'kg' });
    });
});

describe('checking a set during a workout', () => {
    it('sees 95 kg as a weight record over 180 lb', async () => {
        await seed(lbRecord);
        expect(pr.checkForNewPR(CALF, 10, 95, EQ, null, 'kg').prType).toBe('maxWeight');
    });

    it('does not call 80 kg (176 lb) a weight record over 180 lb', async () => {
        await seed(lbRecord);
        expect(pr.checkForNewPR(CALF, 5, 80, EQ, null, 'kg').isNewPR).toBe(false);
    });

    it('counts more reps at the same weight in the other unit as a rep record', async () => {
        await seed({ ...lbRecord, maxWeight: { weight: 200, reps: 3, date: '2026-10-01', location: 'Gym', unit: 'lbs' } });
        // 82 kg = 180.8 lb: at least the rep record's weight, with more reps.
        expect(pr.checkForNewPR(CALF, 12, 82, EQ, null, 'kg').prType).toBe('maxReps');
    });

    it('leaves a same-unit check as it was when no unit is passed', async () => {
        await seed(lbRecord);
        expect(pr.checkForNewPR(CALF, 10, 185, EQ).prType).toBe('maxWeight');
        expect(pr.checkForNewPR(CALF, 5, 175, EQ).isNewPR).toBe(false);
    });
});

describe('finishing a workout and rebuilding from history', () => {
    it('a finished kg workout takes the record from a lb one', async () => {
        await seed(lbRecord);
        await pr.processWorkoutForPRs(workout('2026-11-01', [[10, 95]], 'kg'));
        expect(records().maxWeight).toMatchObject({ weight: 95, unit: 'kg' });
    });

    it('Rebuild PRs keeps the kg best when lb workouts came first', async () => {
        store.set('users/u1/workouts/a', workout('2026-10-01', [[10, 180]], 'lbs'));
        store.set('users/u1/workouts/b', workout('2026-11-01', [[10, 95], [10, 90]], 'kg'));
        const res = await pr.rebuildPRsFromHistory();
        expect(res.success).toBe(true);
        expect(records().maxWeight).toMatchObject({ weight: 95, unit: 'kg', date: '2026-11-01' });
        expect(records().maxVolume).toMatchObject({ volume: 950, unit: 'kg' });
    });
});

describe('other pages that pick a best', () => {
    const kgWorkout = workout('2026-11-01', [[10, 95]], 'kg');
    const lbWorkout = workout('2026-10-01', [[10, 180]], 'lbs');

    it('the muscle-group page shows a kg best in your unit, and it wins', async () => {
        const { getPRsForBodyPart } = await import('../../js/core/features/metrics/aggregators.js');
        AppState.globalUnit = 'lbs';
        const [best] = getPRsForBodyPart([lbWorkout, kgWorkout], 'legs');
        expect(best).toMatchObject({ weight: 209.4, date: '2026-11-01' });
        AppState.globalUnit = 'kg';
        expect(getPRsForBodyPart([lbWorkout], 'legs')[0].weight).toBe(81.6);
        AppState.globalUnit = 'lbs';
    });

    it("a machine's best record compares its exercises' records in one unit", async () => {
        const { computeEquipmentDetailStats } = await import('../../js/core/ui/equipment-library-ui.js');
        store.set(PR_DOC, JSON.parse(JSON.stringify({ exercisePRs: {
            [CALF]: { bodyPart: 'Legs', [EQ]: { maxWeight: { weight: 180, reps: 10, unit: 'lbs' } } },
            'Seated Calf Raise': { bodyPart: 'Legs', [EQ]: { maxWeight: { weight: 95, reps: 10, unit: 'kg' } } },
        }, locations: {}, currentLocation: null })));
        await pr.loadPRData({ force: true });
        AppState.workouts = [];
        const { pr: best } = computeEquipmentDetailStats({ name: EQ, exerciseTypes: [CALF, 'Seated Calf Raise'] });
        expect(best).toMatchObject({ weight: 95, unit: 'kg', exercise: 'Seated Calf Raise' });
    });
});

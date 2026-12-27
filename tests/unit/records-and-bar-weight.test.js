// Dec 2026 four-fixes PR 5: records filed a machine switched mid-workout
// under the PLANNED machine, and a 20 kg bar added 20 to a pound total.
// Real pr-tracker over the in-memory Firestore fake.

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: vi.fn() }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { processWorkoutForPRs } = await import('../../js/core/features/pr-tracker.js');

const UID = 'pr-user';

beforeEach(() => {
    store.clear();
    AppState.currentUser = { uid: UID };
    store.set(`users/${UID}/stats/personalRecords`, { exercisePRs: {} });
});

describe('records use the machine you logged', () => {
    it('an exercise switched mid-workout records under its real machine', async () => {
        await processWorkoutForPRs({
            date: '2026-12-20',
            exercises: { exercise_0: { equipment: 'Newtech High Row', sets: [{ reps: 8, weight: 320, type: 'working', originalUnit: 'lbs' }] } },
            exerciseNames: { exercise_0: 'Lat Pulldown' },
            originalWorkout: { exercises: [{ machine: 'Lat Pulldown', equipment: 'Panatta Convergent Lat Pulldown' }] },
        });
        const lat = store.get(`users/${UID}/stats/personalRecords`).exercisePRs['Lat Pulldown'];
        expect(lat['Newtech High Row']).toBeDefined();
        expect(lat['Panatta Convergent Lat Pulldown']).toBeUndefined();
    });

    it('with nothing logged, the plan\'s machine is still used', async () => {
        await processWorkoutForPRs({
            date: '2026-12-20',
            exercises: { exercise_0: { sets: [{ reps: 5, weight: 225, type: 'working', originalUnit: 'lbs' }] } },
            exerciseNames: { exercise_0: 'Bench Press' },
            originalWorkout: { exercises: [{ machine: 'Bench Press', equipment: 'Barbell' }] },
        });
        expect(store.get(`users/${UID}/stats/personalRecords`).exercisePRs['Bench Press'].Barbell).toBeDefined();
    });
});

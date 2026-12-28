// @vitest-environment jsdom
// Dec 2026: workouts from 2025 hold reps as text ('9', '10'). Compared as text,
// 9 beats 10, so "most reps" records were too low and the heaviest set on the
// exercise page could show the wrong reps. Real pr-tracker, in-memory Firestore.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const pr = await import('../../js/core/features/pr-tracker.js');
await import('../../js/core/features/metrics/range-filter.js');
const { aggregateExerciseStats } = await import('../../js/core/features/metrics/aggregators.js');

const LIFT = 'Lat Pulldown';
const EQ = 'Panatta';
const most = () => pr.getExercisePRs(LIFT, EQ).maxReps.reps;

beforeEach(async () => {
    store.clear();
    AppState.currentUser = { uid: 'u1' };
    AppState.exerciseDatabase = [];
    AppState.globalUnit = 'lbs';
    store.set('users/u1/stats/personalRecords', { exercisePRs: {}, locations: {}, currentLocation: null });
    await pr.loadPRData({ force: true });
});

describe('reps saved as text', () => {
    it('10 beats 9, in either order, and is stored as a number', async () => {
        await pr.recordPR(LIFT, '9', 100, EQ, 'Gym', '2025-10-01', 'Back', 'lbs');
        await pr.recordPR(LIFT, '10', 100, EQ, 'Gym', '2025-10-08', 'Back', 'lbs');
        await pr.recordPR(LIFT, '9', 100, EQ, 'Gym', '2025-10-15', 'Back', 'lbs');
        expect(most()).toBe(10);
    });

    it('a set of text reps is a new record only when it really has more', async () => {
        await pr.recordPR(LIFT, '10', 100, EQ, 'Gym', '2025-10-01', 'Back', 'lbs');
        expect(pr.checkForNewPR(LIFT, '9', 100, EQ).isNewPR).toBe(false);
        expect(pr.checkForNewPR(LIFT, '12', 100, EQ)).toMatchObject({ isNewPR: true, prType: 'maxReps' });
    });

    it('the heaviest set on the exercise page is the one with more reps', () => {
        const sets = ['9', '10', '9'].map((reps) => ({ reps, weight: 100, originalUnit: 'lbs' }));
        const stats = aggregateExerciseStats([{ date: '2025-10-01', completedAt: '2025-10-01T18:00:00Z',
            exerciseNames: { exercise_0: LIFT }, exercises: { exercise_0: { equipment: EQ, sets } } }], LIFT);
        expect(stats.heaviestSet.reps).toBe(10);
    });
});

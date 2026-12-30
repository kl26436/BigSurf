// @vitest-environment jsdom
// Undo is one thing: showNotification with { label: 'Undo' }. Taking a set off
// a past workout and deleting a gym used to draw their own toasts.
// (Deleting a gym: gyms-one-page.test.js.)

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const { box, done, more, openExercise, openPage, press, $, $$ } = await import('../fixtures/past-workout-page.js');

const set = (reps) => ({ reps, weight: 100, originalUnit: 'lbs', type: 'working', completed: true });
const undo = () => $('.app-toast .app-toast__undo');
const saved = () => Object.values(store.get('users/u1/workouts/w1').exercises)
    .map((e) => [e.name, e.sets.map((s) => s.reps)]);
const removeSecond = () => { more(1); press('remove-set'); };

beforeEach(() => {
    store.clear();
    const workout = {
        workoutType: 'Pull', date: '2026-11-03', completedAt: '2026-11-03T18:00:00.000Z',
        exerciseNames: { exercise_0: 'Row', exercise_1: 'Curl' },
        exercises: {
            exercise_0: { name: 'Row', sets: [set(10), set(9)] },
            exercise_1: { name: 'Curl', sets: [set(12), set(11), set(8)] },
        },
    };
    store.set('users/u1/workouts/w1', workout);
    Object.assign(AppState, { currentUser: { uid: 'u1' }, globalUnit: 'lbs', _cachedEquipment: [] });
    openPage(workout);
    openExercise('exercise_1');
});

describe('undo after taking a set off a past workout', () => {
    it('puts the set back where it was, and nothing was changed', async () => {
        removeSecond();
        expect($('.app-toast').textContent).toContain('Set removed');
        expect($$('.past-set')).toHaveLength(2);
        undo().click();
        expect(box(1, 'reps').value).toBe('11');
        await done();
        expect(saved()).toEqual([['Row', [10, 9]], ['Curl', [12, 11, 8]]]);
    });

    it('after Done there is one Undo, for all of it', async () => {
        removeSecond();
        const old = undo();
        await done();
        expect(saved()[1]).toEqual(['Curl', [12, 8]]);
        old.click(); // the sheet it belonged to is gone
        expect(saved()[1]).toEqual(['Curl', [12, 8]]);
        expect($$('.app-toast')).toHaveLength(1);
        expect($('.app-toast').textContent).toContain('Saved');
        undo().click();
        await vi.waitFor(() => expect(saved()[1]).toEqual(['Curl', [12, 11, 8]]));
    });
});

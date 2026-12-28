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
await import('../../js/core/workout/active-workout-ui.js');
const weh = await import('../../js/core/workout/edit-history-inline.js');

HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
HTMLDialogElement.prototype.close ||= function () { this.open = false; };

const set = (reps) => ({ reps, weight: 100, originalUnit: 'lbs', type: 'working', completed: true });
const undo = () => document.querySelector('.app-toast .app-toast__undo');
const saved = () => Object.values(store.get('users/u1/workouts/w1').exercises)
    .map((e) => [e.name, e.sets.map((s) => s.reps)]);

beforeEach(async () => {
    document.body.innerHTML = '<div id="workout-detail-section"><div id="workout-detail-content"></div></div>';
    store.clear();
    store.set('users/u1/workouts/w1', {
        workoutType: 'Pull', date: '2026-11-03',
        exerciseNames: { exercise_0: 'Row', exercise_1: 'Curl' },
        exercises: {
            exercise_0: { name: 'Row', sets: [set(10), set(9)] },
            exercise_1: { name: 'Curl', sets: [set(12), set(11), set(8)] },
        },
    });
    Object.assign(AppState, { currentUser: { uid: 'u1' }, globalUnit: 'lbs', _cachedEquipment: [] });
    await weh.enterHistoricalEditMode('w1');
    weh.wehSaveNotes('exercise_1', 'edited'); // so Save always writes
});

describe('undo after taking a set off a past workout', () => {
    it('puts the set back where it was', async () => {
        weh.wehRemoveSet('exercise_1', 1);
        expect(document.querySelector('.app-toast').textContent).toContain('Set 2 removed');
        undo().click();
        await weh.saveHistoricalEdits();
        expect(saved()).toEqual([['Row', [10, 9]], ['Curl', [12, 11, 8]]]);
    });

    it('never puts it in another exercise when one was removed in between', async () => {
        weh.wehRemoveSet('exercise_1', 1);
        const removing = weh.wehRemoveExercise('exercise_0');
        await vi.waitFor(() => expect(document.querySelector('dialog button')).not.toBeNull());
        [...document.querySelectorAll('dialog button')].find((b) => b.textContent.includes('Remove exercise')).click();
        await removing;
        undo().click();
        await weh.saveHistoricalEdits();
        expect(saved()).toEqual([['Curl', [12, 11, 8]]]);
    });

    it('does nothing once the changes are saved', async () => {
        weh.wehRemoveSet('exercise_1', 1);
        const button = undo();
        await weh.saveHistoricalEdits();
        button.click();
        expect(saved()[1]).toEqual(['Curl', [12, 8]]);
        expect(weh.isInEditMode()).toBe(false);
    });
});

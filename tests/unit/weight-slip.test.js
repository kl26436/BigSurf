// @vitest-environment jsdom
// 85, then 15 typed for 115: the question under the set, and its one-tap fix.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, toasts } = vi.hoisted(() => ({ store: new Map(), toasts: [] }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (message) => toasts.push(message) }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const PRTracker = await import('../../js/core/features/pr-tracker.js');
Element.prototype.scrollIntoView = () => {};

const sets = () => AppState.savedData.exercises.exercise_0.sets;
const ask = () => document.querySelector('.aw-weight-ask');
const tick = (i, weight, reps = 10) => {
    const [r, w] = document.querySelectorAll(`.aw-set-row[data-set-idx="${i}"] input`);
    r.value = reps;
    w.value = weight;
    aw.awToggleSet(0, i);
};
const asked = () => vi.waitFor(() => expect(ask()).not.toBeNull(), { timeout: 4000 });

function start(machine) {
    AppState._cachedEquipment = [machine];
    AppState.currentWorkout = { name: 'Push', exercises: [{ name: 'Seated Chest Press', machine: 'Seated Chest Press', sets: 3, reps: 10, equipment: machine.name, equipmentId: machine.id }] };
    AppState.savedData = { workoutId: 'w1', date: '2026-12-28', workoutType: 'Push', startedAt: 't1', exercises: { exercise_0: { equipment: machine.name, equipmentId: machine.id, sets: [] } } };
    aw.renderActiveWorkout();
}

beforeEach(() => {
    store.clear();
    toasts.length = 0;
    document.body.innerHTML = '<div class="app-container"></div><div id="active-workout"></div>';
    AppState.currentUser = { uid: 'u1' };
    AppState.exerciseDatabase = [{ name: 'Seated Chest Press', bodyPart: 'Chest', equipmentType: 'Machine' }];
    AppState.exerciseUnits = {};
});

describe('when a set was done', () => {
    it('is saved with the tick and goes with it', () => {
        start({ id: 'm', name: 'Acme Press', equipmentType: 'Selectorized' });
        tick(0, 85);
        expect(Math.abs(Date.now() - Date.parse(sets()[0].doneAt))).toBeLessThan(5000);
        aw.awToggleSet(0, 0);
        expect(sets()[0].doneAt).toBeUndefined();
    });
    it('is not made up for a past workout', () => {
        start({ id: 'm', name: 'Acme Press', equipmentType: 'Selectorized' });
        window.editingHistoricalWorkout = true;
        try { tick(0, 85); } finally { delete window.editingHistoricalWorkout; }
        expect(sets()[0]).toMatchObject({ completed: true });
        expect(sets()[0].doneAt).toBeUndefined();
    });
});

describe('a mistyped weight', () => {
    it('asks on a machine with no history, and one tap puts the right number in', async () => {
        start({ id: 'm', name: 'Acme Press', equipmentType: 'Selectorized' });
        tick(0, 85);
        tick(1, 15);
        await asked();
        expect(ask().textContent).toContain('15 lb is far below the 85 you just did. Did you mean 115?');
        expect([...ask().querySelectorAll('button')].map(b => b.textContent)).toEqual(['Use 115', 'Edit', "It's right"]);
        aw.awUseWeight(0, 1, 115);
        expect(sets()[1]).toMatchObject({ weight: 115, reps: 10, completed: true });
        expect(ask()).toBeNull();
        expect(sets()[2]?.weight ?? 115).toBe(115);
    });

    it('works in plates on a machine with its own weight', async () => {
        start({ id: 'm', name: 'Acme Press', equipmentType: 'Plate-Loaded', baseWeight: 75, baseWeightUnit: 'lbs' });
        tick(0, 85);
        tick(1, 15);
        await asked();
        aw.awUseWeight(0, 1, 115);
        expect(sets()[1]).toMatchObject({ _plateWeight: 115, weight: 190, completed: true });
    });

    it('an extra 0 is no record; "It\'s right" is not asked again', async () => {
        // Without a record to beat there is no celebration to hold back.
        await PRTracker.loadPRData({ force: true });
        await PRTracker.recordPR('Seated Chest Press', 10, 80, 'Acme Press', null, '2026-12-01', null, 'lbs', 'm');
        start({ id: 'm', name: 'Acme Press', equipmentType: 'Selectorized' });
        tick(0, 85);
        await vi.waitFor(() => expect(toasts.join()).toContain('PR'), { timeout: 4000 });
        toasts.length = 0;
        tick(1, 850);
        await asked();
        await new Promise(r => setTimeout(r, 60));
        expect(toasts.join()).not.toContain('PR');
        aw.awWeightIsRight(0, 1);
        expect(ask()).toBeNull();
        expect(sets()[1]).toMatchObject({ weight: 850, weightOk: true });
        await vi.waitFor(() => expect(toasts.join()).toContain('PR'), { timeout: 4000 }); // it waited for the answer
    });
});

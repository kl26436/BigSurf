// @vitest-environment jsdom
// Run sheet step 4 (annoying-taps 2.9): the lb | kg switch was one button, so
// tapping "lb" with lb already lit switched to kg. It's two buttons now:
// tapping the lit side does nothing. Real active-workout module in jsdom.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');

Element.prototype.scrollIntoView = () => {};

const side = (unit) => document.querySelector(`.aw-unit-seg button[data-unit="${unit}"]`);
// jsdom runs inline handlers in a global of its own, so read what the button
// would call and call the module's export the same way (window-wiring.test.js
// checks the handler is wired).
const tap = (unit) => {
    const call = side(unit).getAttribute('onclick');
    expect(call).toBe(`awSetUnit(0, '${unit}')`);
    aw.awSetUnit(0, unit);
};
const weight = () => AppState.savedData.exercises.exercise_0.sets[0].weight;

beforeEach(() => {
    document.body.innerHTML = '<div id="active-workout"></div>';
    AppState.currentWorkout = { name: 'Push A', exercises: [{ name: 'Bench Press', sets: 1, reps: 8, equipment: null }] };
    AppState.savedData = { workoutType: 'Push A', exercises: { exercise_0: { sets: [{ reps: 8, weight: 100, originalUnit: 'lbs', completed: true }] } } };
    AppState.exerciseUnits = {};
    AppState.globalUnit = 'lbs';
    AppState.workoutStartTime = new Date();
    aw.renderAll();
});

describe('the lb | kg switch', () => {
    it('is two buttons, with the lit one marked pressed', () => {
        expect(side('lbs').tagName).toBe('BUTTON');
        expect(side('kg').tagName).toBe('BUTTON');
        expect(side('lbs').getAttribute('aria-pressed')).toBe('true');
        expect(side('kg').getAttribute('aria-pressed')).toBe('false');
    });

    it('does nothing when the lit side is tapped', () => {
        tap('lbs');
        tap('lbs');
        expect(AppState.exerciseUnits[0] || 'lbs').toBe('lbs');
        expect(weight()).toBe(100);
        expect(side('lbs').classList.contains('on')).toBe(true);
    });

    it('switches, and converts the sets, when the other side is tapped', () => {
        tap('kg');
        expect(AppState.exerciseUnits[0]).toBe('kg');
        expect(weight()).toBeCloseTo(45.4, 1);
        expect(side('kg').classList.contains('on')).toBe(true);
        expect(side('kg').getAttribute('aria-pressed')).toBe('true');
        tap('kg'); // the lit side again: nothing
        expect(weight()).toBeCloseTo(45.4, 1);
    });

    it('there and back is the same number, not 365.1 for 365', () => {
        AppState.savedData.exercises.exercise_0.sets[0].weight = 365;
        tap('kg');
        expect(weight()).toBeCloseTo(165.6, 1);
        tap('lbs');
        expect(weight()).toBe(365);
        // A number changed in between is the one that counts.
        tap('kg');
        AppState.savedData.exercises.exercise_0.sets[0].weight = 100;
        tap('lbs');
        expect(weight()).toBeCloseTo(220.5, 1);
    });
});

describe('on a machine with a starting weight', () => {
    const boxes = () => document.querySelectorAll('.aw-set-row input[data-field="weight"]');
    const sled = { name: 'Leg Press', equipmentType: 'Plate-Loaded', baseWeight: 100, baseWeightUnit: 'lbs' };

    beforeEach(() => {
        AppState.currentUser = { uid: 'u1' };
        AppState.settings = {};
        store.clear();
        store.set('users/u1/equipment/lp', { ...sled });
        AppState._cachedEquipment = [{ id: 'lp', ...sled }, { id: 'other', name: 'Other' }];
        AppState.currentWorkout.exercises[0] = { name: 'Leg Press', sets: 2, reps: 10, equipment: 'Leg Press', equipmentId: 'lp' };
        AppState.savedData.exercises.exercise_0 = {
            equipment: 'Leg Press', equipmentId: 'lp',
            sets: [{ reps: 10, weight: 365, originalUnit: 'lbs', completed: false }, { reps: 10, weight: 365, originalUnit: 'lbs', completed: false }],
        };
        aw.renderAll();
    });

    // Wrong until Dec 2026: remembering the machine's unit emptied the list of
    // machines, so the plates typed next were saved without the sled.
    it('plates typed after a switch still get the starting weight', async () => {
        tap('kg');
        await vi.waitFor(() => expect(store.get('users/u1/equipment/lp').preferredUnit).toBe('kg'));
        expect(boxes()[0].placeholder).toBe('120.2');
        tap('lbs');
        await vi.waitFor(() => expect(store.get('users/u1/equipment/lp').preferredUnit).toBe('lbs'));
        await new Promise((r) => setTimeout(r, 0));
        expect(AppState._cachedEquipment).toHaveLength(2);
        aw.renderAll();
        expect(boxes()[0].placeholder).toBe('265');
        boxes()[0].value = '265';
        aw.awToggleSet(0, 0);
        expect(AppState.savedData.exercises.exercise_0.sets[0]).toMatchObject({ weight: 365, _plateWeight: 265, _equipBaseWeight: 100 });
    });
});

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
});

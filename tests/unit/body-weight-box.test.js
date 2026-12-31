// @vitest-environment jsdom
// Lifting your own weight: an empty box says "Body weight", not "lbs".
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(new Map()));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));
const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
Element.prototype.scrollIntoView = () => {};

const box = (i = 0) => document.querySelectorAll('[data-field="weight"]')[i];
const says = (i) => box(i).value || box(i).placeholder;
const header = () => document.querySelectorAll('.aw-sets-header__label')[2].textContent;
const sets = () => AppState.savedData.exercises.exercise_0.sets;

function start(name, { rows = [], equipment = null, more = {} } = {}) {
    AppState.currentWorkout = { name: 'Core', exercises: [{ name, machine: name, sets: 3, reps: 10, equipment, ...more }] };
    AppState.savedData = { workoutType: 'Core', date: '2026-12-31', exercises: { exercise_0: { equipment, sets: rows } } };
    aw.renderActiveWorkout();
}
/** Type it and tick it, as a thumb does. */
function log(i, reps, weight) {
    aw.awUpdateSet(0, i, 'reps', String(reps));
    aw.awUpdateSet(0, i, 'weight', String(weight));
    document.querySelectorAll('[data-field="reps"]')[i].value = reps;
    box(i).value = weight;
    aw.awToggleSet(0, i);
    aw.renderActiveWorkout();
}

beforeEach(() => {
    document.body.innerHTML = '<div id="active-workout"></div>';
    Object.assign(AppState, {
        currentUser: { uid: 'u' }, globalUnit: 'lbs', settings: {}, exerciseUnits: {}, currentSessionBodyWeightLbs: 180, _cachedLocations: [],
        exerciseDatabase: [{ name: 'Crunch', equipmentType: 'Bodyweight' }, { name: 'Bench Press', equipmentType: 'Barbell' }],
        _cachedEquipment: [{ id: 'bar', name: 'Barbell', equipmentType: 'Barbell', baseWeight: 45 }, { id: 'ab', name: 'Ab Machine', equipmentType: 'Machine' }],
    });
});

describe('the weight box', () => {
    it.each(['Hanging Leg Raise', 'Pull-Up', 'Chest Dip', 'Crunch'])('%s with 0 says Body weight, before and after the tick', (name) => {
        start(name);
        expect(says(0)).toBe('Body weight');
        log(0, 12, 0);
        expect(says(0)).toBe('Body weight');
        expect(header()).toBe('Added');
    });
    it('the total still has your weight in it, and added weight shows as what you added', () => {
        start('Hanging Leg Raise');
        log(0, 12, 0);
        log(1, 8, 25);
        expect(sets()[0]).toMatchObject({ weight: 180, addedWeight: 0, bodyWeight: 180 });
        expect(sets()[1]).toMatchObject({ weight: 205, addedWeight: 25 });
        expect(says(1)).toBe('25');
    });
    it('a crunch is saved as it was, without your weight in its total', () => {
        start('Crunch');
        log(0, 20, 0);
        expect(sets()[0].isBodyweight).toBeUndefined();
        expect(sets()[0].weight).toBe(0);
    });
    it('switching to kilos keeps the words', () => {
        start('Hanging Leg Raise', { rows: [{ reps: 10, weight: null, completed: false }] });
        aw.awSetUnit(0, 'kg');
        expect(says(0)).toBe('Body weight');
    });
    it('bars and machines are left alone', () => {
        start('Bench Press', { equipment: 'Barbell' });
        expect(says(0)).toBe('lbs');
        expect(header()).toBe('Plates');
        start('Crunch', { equipment: 'Ab Machine' });
        expect(says(0)).toBe('lbs');
        expect(header()).toBe('Weight');
    });
    it('last time reads as reps, not as times 0', () => {
        start('Hanging Leg Raise', { more: { _lastSessionDate: '2026-12-28', _lastSessionSets: [{ reps: 12, weight: 0 }, { reps: 10, weight: 0 }] } });
        const last = document.querySelector('.aw-last').textContent;
        expect(last).toContain('12 · 10');
        expect(last).toContain('body weight');
        expect(last).not.toContain('×0');
    });
});

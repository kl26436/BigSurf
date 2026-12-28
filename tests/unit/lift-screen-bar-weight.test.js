// @vitest-environment jsdom
// Dec 2026 four-fixes PR 5 (lift screen): a 20 kg bar added 20 to a pound
// total, an exercise with no machine showed its own name as the machine, and
// a double tap on Barbell made three Barbells. Real active-workout module.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');

Element.prototype.scrollIntoView = () => {};

function setUp(exercise, sets) {
    AppState.currentUser = { uid: 'u1' };
    AppState.currentWorkout = { name: 'Push A', exercises: [{ sets: sets.length, reps: 8, ...exercise }] };
    AppState.savedData = {
        workoutType: 'Push A', date: '2026-12-27',
        exercises: { exercise_0: { equipment: exercise.equipment || null, equipmentId: exercise.equipmentId || null, sets } },
    };
    AppState.exerciseUnits = {};
    AppState.globalUnit = 'lbs';
    AppState.workoutStartTime = new Date();
    AppState.currentSessionBodyWeightLbs = 180;
}

beforeEach(() => {
    document.body.innerHTML = '<div id="active-workout"></div>';
    AppState._cachedEquipment = [
        { id: 'eq_bar', name: 'Olympic Incline Bench', equipmentType: 'Barbell', baseWeight: 20, baseWeightUnit: 'kg' },
    ];
});

describe('equipBaseIn', () => {
    it('converts the bar to the set\'s unit', () => {
        const bar = AppState._cachedEquipment[0];
        expect(aw.equipBaseIn(bar, 'lbs')).toBe(44.1);
        expect(aw.equipBaseIn(bar, 'kg')).toBe(20);
        expect(aw.equipBaseIn({ baseWeight: 45 }, 'lbs')).toBe(45); // no unit on old docs = lb
        expect(aw.equipBaseIn({ baseWeight: 0, baseWeightUnit: 'kg' }, 'lbs')).toBe(0);
    });
});

describe('a 20 kg bar on a pound set', () => {
    it('20 kg bar plus 50 lb of plates totals 94.1 lb', () => {
        setUp({ name: 'Incline Bench Press', machine: 'Incline Bench Press', equipment: 'Olympic Incline Bench', equipmentId: 'eq_bar' },
            [{ reps: null, weight: null, completed: false }]);
        aw.renderAll();
        const input = document.querySelector('.aw-sets .aw-set-row input[data-field="weight"]')
            || document.querySelectorAll('.aw-sets .aw-set-row input')[1];
        const reps = document.querySelectorAll('.aw-sets .aw-set-row input')[0];
        reps.value = '8';
        input.value = '50';
        aw.awToggleSet(0, 0);
        const set = AppState.savedData.exercises.exercise_0.sets[0];
        expect(set.weight).toBeCloseTo(94.1, 5);
        expect(set._plateWeight).toBe(50);
        expect(set._equipBaseWeight).toBe(44.1);
    });

    it('the set row shows the plates, not total minus 20', () => {
        setUp({ name: 'Incline Bench Press', machine: 'Incline Bench Press', equipment: 'Olympic Incline Bench', equipmentId: 'eq_bar' },
            [{ reps: 8, weight: 94.1, originalUnit: 'lbs', completed: false }]);
        aw.renderAll();
        const input = document.querySelectorAll('.aw-sets .aw-set-row input')[1];
        expect(Number(input.placeholder)).toBe(50);
    });
});

describe('no machine', () => {
    it('an exercise with no machine never shows its own name as one', () => {
        AppState.settings = { ...AppState.settings, showMachineAlways: true };
        setUp({ name: 'Bench Press', machine: 'Bench Press' }, [{ reps: 8, weight: 135, originalUnit: 'lbs', completed: false }]);
        aw.renderAll();
        expect(document.querySelector('.aw-equip-line__name').textContent.trim()).toBe('Which machine?');
    });

    it('a bodyweight exercise follows the same setting (machine-display.test.js)', () => {
        const show = (showMachineAlways) => {
            AppState.settings = { ...AppState.settings, showMachineAlways };
            setUp({ name: 'Pull-up', machine: 'Pull-up' }, [{ reps: 8, weight: 0, originalUnit: 'lbs', completed: false }]);
            aw.renderAll();
            return document.querySelector('.aw-equip-line__name')?.textContent.trim();
        };
        expect(show(true)).toBe('Which machine?');
        expect(show(null)).toBeUndefined();
    });
});

describe('quick Barbell / Dumbbells / Cable buttons', () => {
    it('run once per tap', () => {
        const src = fs.readFileSync('js/core/workout/active-workout-ui.js', 'utf8');
        expect(src).toMatch(/export function awEquipFastPath[\s\S]{0,120}once\('equip-fast-path'/);
        expect(src).toMatch(/export function awSharedEquipFastPath[\s\S]{0,120}once\('equip-fast-path'/);
    });
});

// Dec 2026 (four-fixes PR 8): built-in weights are pounds with no unit, so a
// kg user was offered a 300 kg leg press.
import { describe, it, expect } from 'vitest';
import { builtInWeight, localizeBuiltIn, relocalizeBuiltIns } from '../../js/core/data/builtin-weights.js';

describe('builtInWeight', () => {
    it('300 lb reads 135 kg', () => expect(builtInWeight(300, 'kg')).toBe(135));
    it('pounds pass through', () => expect(builtInWeight(300, 'lbs')).toBe(300));
    it('never below 2.5 kg unless it was 0', () => {
        expect(builtInWeight(2, 'kg')).toBe(2.5);
        expect(builtInWeight(0, 'kg')).toBe(0);
    });
});

describe('relocalizeBuiltIns', () => {
    const state = () => ({
        globalUnit: 'lbs',
        workoutPlans: [
            { isDefault: true, exercises: [{ name: 'Leg Press', weight: 300 }, { name: 'Plank', weight: 0 }] },
            { isDefault: false, exercises: [{ name: 'Leg Press', weight: 140 }] },
        ],
        exerciseDatabase: [
            { name: 'Seated Chest Press', weight: 110, isDefault: true },
            { name: 'Leg Press', weight: 90, isDefault: true, isOverridden: true },
            { name: 'My Curl', weight: 20, isCustom: true },
        ],
    });

    it('kg → lb → kg doesn\'t drift', () => {
        const s = state();
        relocalizeBuiltIns(s);
        s.globalUnit = 'kg';
        relocalizeBuiltIns(s);
        expect(s.workoutPlans[0].exercises[0].weight).toBe(135);
        expect(s.exerciseDatabase[0].weight).toBe(50);
        s.globalUnit = 'lbs';
        relocalizeBuiltIns(s);
        expect(s.workoutPlans[0].exercises[0].weight).toBe(300);
        s.globalUnit = 'kg';
        relocalizeBuiltIns(s);
        relocalizeBuiltIns(s);
        expect(s.workoutPlans[0].exercises[0].weight).toBe(135);
        expect(s.workoutPlans[0].exercises[1].weight).toBe(0);
    });

    it('the user\'s own workouts and edited or custom exercises don\'t change', () => {
        const s = state();
        s.globalUnit = 'kg';
        relocalizeBuiltIns(s);
        expect(s.workoutPlans[1].exercises[0].weight).toBe(140);
        expect(s.exerciseDatabase[1].weight).toBe(90);
        expect(s.exerciseDatabase[2].weight).toBe(20);
    });

    it('a row with no weight is left alone', () => {
        const row = { name: 'Plank' };
        localizeBuiltIn(row, 'kg');
        expect(row).toEqual({ name: 'Plank' });
    });
});

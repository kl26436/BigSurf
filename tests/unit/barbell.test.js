// One Barbell; the row says which bar. Made-up numbers.
import { describe, it, expect } from 'vitest';
import { barsFor, withBar, setsForBar } from '../../js/core/features/barbell.js';
import { buildExerciseSessions } from '../../js/core/features/progression.js';

const barbell = { id: 'b', name: 'Barbell', equipmentType: 'Barbell', baseWeight: 45, baseWeightUnit: 'lbs' };
const ez = { name: 'EZ bar', weight: 30, unit: 'lbs' };
const olympic = { name: 'Olympic bar', weight: 45, unit: 'lbs' };
const kg = { name: 'Olympic bar (kg)', weight: 20, unit: 'kg' };

describe('bars', () => {
    it('the picked bar is what the gear weighs', () => {
        expect(withBar(barbell, ez)).toMatchObject({ id: 'b', baseWeight: 30 });
        expect(withBar(barbell, null)).toBe(barbell);
        const press = { name: 'Press', equipmentType: 'Plate-Loaded', baseWeight: 90 };
        expect(withBar(press, ez)).toBe(press);
    });
    it('your own bar replaces the usual one of that name', () => {
        const list = barsFor({ bars: [{ name: 'EZ bar', weight: 22, unit: 'lbs' }, { name: 'Safety bar', weight: 65, unit: 'lbs' }] });
        expect(list.map((b) => `${b.name} ${b.weight}`)).toEqual(['Olympic bar 45', 'Olympic bar (kg) 20', 'EZ bar 22', 'Safety bar 65']);
    });
    it("last time's plates are worked out for today's bar", () => {
        const known = { weight: 50, reps: 8, originalUnit: 'lbs', _plateWeight: 50, _equipBaseWeight: 30 };
        expect(setsForBar([known], olympic)[0]).toMatchObject({ weight: 35, _plateWeight: 35, _equipBaseWeight: 45 });
        expect(setsForBar([known], ez)[0]).toBe(known);
        expect(setsForBar([{ weight: 80, reps: 8, originalUnit: 'lbs' }], ez)[0]).toMatchObject({ weight: 50, _equipBaseWeight: 30 });
        expect(setsForBar([known], kg)[0]).toMatchObject({ weight: 35.9, _equipBaseWeight: 44.1 });
        expect(setsForBar([{ weight: 30, reps: 8, originalUnit: 'lbs' }], olympic)[0].weight).toBe(0);
    });
    it('progression compares lifts on different bars by their totals', () => {
        const w = (date, set) => ({ date, completedAt: date, exerciseNames: { exercise_0: 'Curl' }, exercises: { exercise_0: { equipment: 'Barbell', equipmentId: 'b', sets: [{ reps: 8, originalUnit: 'lbs', completed: true, ...set }] } } });
        const log = [w('2026-01-01', { weight: 80 }), w('2026-01-08', { weight: 85, _plateWeight: 55, _equipBaseWeight: 30 }), w('2026-01-15', { weight: 95, _plateWeight: 50, _equipBaseWeight: 45 })];
        const tops = (bar) => buildExerciseSessions(log, 'Curl', 'lbs', { machine: { name: 'Barbell', id: 'b' }, bar }).map((s) => s.topWeight);
        expect(tops(ez)).toEqual([65, 55, 50]);
        expect(tops(null)).toEqual([50, 55, 80]);
    });
});

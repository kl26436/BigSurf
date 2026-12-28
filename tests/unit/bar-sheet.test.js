import { describe, it, expect, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', () => ({}));
const { barText, currentBar, readNewBar } = await import('../../js/core/workout/bar-sheet.js');
const { setWithBase } = await import('../../js/core/data/starting-weight.js');

const barbell = { name: 'Barbell', equipmentType: 'Barbell', baseWeight: 45, baseWeightUnit: 'lbs' };

describe('which bar', () => {
    it('shows the bar on the exercise, else the one the Barbell entry weighs', () => {
        expect(barText({ name: 'EZ bar', weight: 30, unit: 'lbs' })).toBe('EZ bar, 30 lb');
        expect(currentBar(barbell, null).name).toBe('Olympic bar');
        expect(currentBar({ ...barbell, baseWeight: 33 }, null)).toBeNull();
    });
    it('switching bars keeps the plates and changes the total', () => {
        const set = { reps: 10, weight: 95, originalUnit: 'lbs', completed: true, _plateWeight: 50, _equipBaseWeight: 45 };
        expect(setWithBase(set, { weight: 30, unit: 'lbs' }, { bar: true, hadBase: true })).toMatchObject({ weight: 80, _plateWeight: 50 });
    });
    it('a new bar needs a name and a weight', () => {
        expect(readNewBar(' Short bar ', '25', 'lbs')).toEqual({ name: 'Short bar', weight: 25, unit: 'lbs' });
        expect(readNewBar('', '25', 'lbs')).toBeNull();
        expect(readNewBar('Short bar', '0', 'lbs')).toBeNull();
    });
});

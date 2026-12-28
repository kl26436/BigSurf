// Dec 2026 new-user re-check: after logging 5 × 225 the next rows still
// offered 8 × 135, so a first workout meant typing every number of every set.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../js/core/ui/ui-helpers.js', () => ({ convertWeight: (w) => w, showNotification: () => {} }));
const { fillDownFrom } = await import('../../js/core/workout/set-seeding.js');
const { isBuiltInWeight, localizeBuiltIn } = await import('../../js/core/data/builtin-weights.js');

const blank = () => ({ weight: null, reps: 8, completed: false });
const done = (o = {}) => ({ weight: 225, reps: 5, completed: true, _userEdited: true, originalUnit: 'lbs', ...o });

describe('the rows below follow the set you just logged', () => {
    it('fills every untouched row, still unticked', () => {
        const sets = [done(), blank(), blank()];
        expect(fillDownFrom(sets, 0)).toBe(2);
        expect(sets[2]).toEqual({ weight: 225, reps: 5, completed: false, originalUnit: 'lbs' });
    });

    it('leaves typed and logged rows alone, and never goes up', () => {
        const typed = { weight: 235, reps: 3, completed: false, _userEdited: true };
        const sets = [blank(), done(), typed, done({ weight: 200 }), blank()];
        expect(fillDownFrom(sets, 1)).toBe(1);
        expect(sets[0].weight).toBeNull();
        expect(sets[2]).toBe(typed);
        expect(sets[3].weight).toBe(200);
    });

    it('keeps the unit it was typed in', () => {
        const sets = [done({ weight: 100, originalUnit: 'kg' }), blank()];
        fillDownFrom(sets, 0);
        expect(sets[1].originalUnit).toBe('kg');
    });

    it('copies the plates, not the total, on a machine with its own weight', () => {
        const sets = [done({ weight: 165, _plateWeight: 90, _equipBaseWeight: 75 }), blank()];
        fillDownFrom(sets, 0);
        expect(sets[1]).toMatchObject({ weight: 90, _plateWeight: 90 });
    });

    it('copies the added weight, not body weight', () => {
        const sets = [done({ isBodyweight: true, bodyWeight: 180, addedWeight: 25, weight: 205 }), blank()];
        fillDownFrom(sets, 0);
        expect(sets[1].weight).toBe(25);
        const plain = [done({ isBodyweight: true, bodyWeight: 180, addedWeight: 0, weight: 180 }), blank()];
        fillDownFrom(plain, 0);
        expect(plain[1].weight).toBeNull();
    });

    it('with a last session, only rows it left blank, keeping their reps', () => {
        const sets = [done(), { weight: 205, reps: 6, completed: false }, blank()];
        expect(fillDownFrom(sets, 0, { onlyBlank: true })).toBe(1);
        expect(sets[1].weight).toBe(205);
        expect(sets[2]).toMatchObject({ weight: 225, reps: 8 });
    });

    it('a warm-up sets nothing', () => {
        const sets = [done({ type: 'warmup', weight: 45 }), blank()];
        expect(fillDownFrom(sets, 0)).toBe(0);
    });
});

describe('the app’s own weights are not offered as yours', () => {
    it('knows a built-in number in either unit, and a weight you changed', () => {
        const row = localizeBuiltIn({ weight: 135 }, 'lbs');
        expect(isBuiltInWeight(row, 'lbs')).toBe(true);
        localizeBuiltIn(row, 'kg');
        expect(isBuiltInWeight(row, 'kg')).toBe(true);
        expect(isBuiltInWeight({ ...row, weight: 80 }, 'kg')).toBe(false);
        expect(isBuiltInWeight({ weight: 135 }, 'lbs')).toBe(false);
    });
});

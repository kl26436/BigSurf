// scripts/lib/changed-sets.mjs: finding what earlier versions of the app got wrong.
import { describe, it, expect } from 'vitest';
import { lostSince, wasEdited, wrongBodyweight } from '../../scripts/lib/changed-sets.mjs';

const w = (sets, more = {}) => ({ completedAt: '2026-12-01T18:00:00Z', lastUpdated: '2026-12-01T18:00:01Z', exercises: { exercise_0: { name: 'Pull-Up', sets } }, exerciseNames: { exercise_0: 'Pull-Up' }, ...more });
const logged = { reps: 8, weight: 190, completed: true, _userEdited: true, originalUnit: 'lbs', isBodyweight: true, bodyWeight: 180, bodyWeightUnit: 'lbs', addedWeight: 10, rpe: 8 };
const stripped = { reps: 8, weight: 190, completed: true, originalUnit: 'lbs', type: 'working' };

describe('finding changed sets', () => {
    it('knows a workout the old editor saved from one that was only logged', () => {
        expect(wasEdited(w([stripped], { lastUpdated: '2026-12-05T10:00:00Z' }))).toBe(true);
        expect(wasEdited(w([logged]))).toBe(false);
    });
    it('lists what an older file still has', () => {
        expect(lostSince(w([stripped]), w([logged])).map((l) => l.field)).toEqual(['rpe', 'isBodyweight', 'bodyWeight', 'bodyWeightUnit', 'addedWeight']);
        expect(lostSince(w([logged]), w([logged]))).toEqual([]);
    });
    it('finds body weight counted twice, and pounds added to kilos', () => {
        expect(wrongBodyweight(w([logged]))).toEqual([]);
        expect(wrongBodyweight(w([{ ...logged, addedWeight: 195, weight: 375 }]))[0].why).toBe('body weight counted twice');
        expect(wrongBodyweight(w([{ ...logged, originalUnit: 'kg', bodyWeight: 176.4, weight: 186.4 }]))[0].why).toBe('pounds added to kilos');
    });
});

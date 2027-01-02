// The line about rest on the finish screen, and a Finish pressed long after the last set.
import { describe, it, expect } from 'vitest';
import { restSummary, restWords } from '../../js/core/features/rest-summary.js';
import { forgottenFinish } from '../../js/core/features/health.js';

const T0 = Date.parse('2027-01-05T17:00:00Z');
/** Sets ticked with these gaps between them, in seconds. */
const workout = (gaps, over = {}) => {
    let t = T0;
    const sets = [0, ...gaps].map((g) => ({ completed: true, restSec: 90, doneAt: new Date(t += g * 1000).toISOString() }));
    return { totalDuration: 52 * 60, exercises: { exercise_0: { sets } }, ...over };
};

describe('how the rests went', () => {
    it('the set itself is not rest', () => expect(restSummary(workout([150, 140, 170, 150]))).toEqual({ rests: 4, onTime: 4, extraMin: 0 }));
    it('adds up what ran over', () => expect(restSummary(workout([150, 150, 390, 390]))).toEqual({ rests: 4, onTime: 2, extraMin: 8 }));
    it('leaves out sets ticked together, a phone call and supersets', () => {
        expect(restSummary(workout([5, 5, 1500, 150]))).toBe(null);
        const w = workout([150, 150, 150, 150]);
        w.exercises.exercise_0.group = 'A';
        expect(restSummary(w)).toBe(null);
    });
    it('says what sticking to the timer would have made it', () => {
        expect(restWords(workout([150, 150, 390, 390]), workout([150, 530, 530, 530]))).toEqual({ title: 'Back on time for 2 of 4 rests', line: 'Sticking to your rest timer would have made it 44 min. Long rests added 8 min, last time 19.' });
        expect(restWords(workout([150, 150, 150, 150]))).toEqual({ title: 'Back on time for all 4 rests', line: '' });
    });
    it('a workout from before sets had a time says nothing', () => expect(restWords({ exercises: { exercise_0: { sets: Array(6).fill({ completed: true }) } } })).toBe(null));
});

describe('a Finish pressed late', () => {
    const at = (min) => new Date(T0 + min * 60000).toISOString();
    const w = (min) => ({ completedAt: at(min), totalDuration: min * 60, exercises: { exercise_0: { sets: [{ completed: true, doneAt: at(50) }] } } });
    it('ends shortly after the last set, and keeps what was pressed', () => expect(forgottenFinish(w(180), T0)).toEqual({ ended: { completedAt: at(52), totalDuration: 52 * 60 }, pressed: { completedAt: at(180), totalDuration: 180 * 60 } }));
    it('a normal finish is left alone', () => { expect(forgottenFinish(w(75), T0)).toBe(null); expect(forgottenFinish({ completedAt: at(180), exercises: {} }, T0)).toBe(null); });
});

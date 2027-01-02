// A Finish pressed long after the last set.
import { describe, it, expect } from 'vitest';
import { forgottenFinish } from '../../js/core/features/health.js';

const T0 = Date.parse('2027-01-05T17:00:00Z');

describe('a Finish pressed late', () => {
    const at = (min) => new Date(T0 + min * 60000).toISOString();
    const w = (min) => ({ completedAt: at(min), totalDuration: min * 60, exercises: { exercise_0: { sets: [{ completed: true, doneAt: at(50) }] } } });
    it('ends shortly after the last set, and keeps what was pressed', () => expect(forgottenFinish(w(180), T0)).toEqual({ ended: { completedAt: at(52), totalDuration: 52 * 60 }, pressed: { completedAt: at(180), totalDuration: 180 * 60 } }));
    it('a normal finish is left alone', () => { expect(forgottenFinish(w(75), T0)).toBe(null); expect(forgottenFinish({ completedAt: at(180), exercises: {} }, T0)).toBe(null); });
});

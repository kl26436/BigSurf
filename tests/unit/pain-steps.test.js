// What the app says when something hurts, and that both copies say the same.
import { describe, it, expect } from 'vitest';
import { painStep } from '../../js/core/features/program-path.js';
import server from '../../functions/program-path.js';

describe('painStep', () => {
    it.each([
        [{ score: 0 }, 'carry-on'], [{ score: 3 }, 'carry-on'], [{ score: 4 }, 'ease'], [{ score: 5 }, 'ease'], [{ score: 6 }, 'swap'], [{ score: 10 }, 'swap'],
        [{ score: 2, nextDay: true }, 'ease'], [{ score: 7, nextDay: true }, 'swap'], [{ score: 1, warning: true }, 'stop'], [{ score: 9, warning: true }, 'stop'],
    ])('%o → %s', (at, step) => {
        expect(painStep(at).do).toBe(step);
        expect(server.painStep(at)).toEqual(painStep(at));
    });
});

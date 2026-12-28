import { describe, it, expect } from 'vitest';
import { loggedTotal } from '../../js/core/workout/set-seeding.js';

describe('loggedTotal', () => {
    it("adds the machine's own weight back to last time's plates", () => {
        expect(loggedTotal({ weight: 40, _plateWeight: 40, _equipBaseWeight: 30 })).toBe(70);
        expect(loggedTotal({ weight: 200 })).toBe(200);
        expect(loggedTotal({ weight: 200, _plateWeight: 200, _equipBaseWeight: 0 })).toBe(200);
    });
});

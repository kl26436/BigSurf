// The "Autofill equipment leak" warning is for real mix-ups, not old names.
import { describe, it, expect } from 'vitest';
import { machineOf, surfacedMachineProblem } from '../../js/core/data/equipment-row.js';

const curl = { id: 'a', name: 'Test 80 — Leg Curl', aliases: ['Edition 80 Leg Curl'], exerciseTypes: ['Leg Curl Machine'] };
const row = { id: 'b', name: 'Test Row', exerciseTypes: ['Seated Row Machine'] };
const docs = [curl, row];

describe('surfacedMachineProblem', () => {
    it('an old name of the machine you asked for is fine', () => {
        expect(surfacedMachineProblem({ surfaced: 'Edition 80 Leg Curl', asked: curl.name, exercise: 'Leg Curl Machine', docs })).toBeNull();
    });
    it('an old name with nothing picked finds the machine', () => {
        expect(surfacedMachineProblem({ surfaced: 'Edition 80 Leg Curl', exercise: 'Leg Curl Machine', docs }))
            .toEqual({ machine: curl, missing: false, notLinked: false });
    });
    it('a machine never linked to the exercise is still reported', () => {
        expect(surfacedMachineProblem({ surfaced: 'Test Row', exercise: 'Leg Curl Machine', docs })).toMatchObject({ notLinked: true });
    });
    it('a name nobody has is still reported', () => {
        expect(surfacedMachineProblem({ surfaced: 'Gone', exercise: 'Leg Curl Machine', docs })).toMatchObject({ missing: true, machine: null });
    });
});

describe('machineOf', () => {
    const bar = { id: 'b1', name: 'Barbell', aliases: ['EZ Curl Bar', 'Shared'] };
    const docs = [bar, { id: 'm', name: 'Leg Press', aliases: ['Shared'] }];
    it('finds a combined machine by its old name when its id is gone', () => {
        expect(machineOf('EZ Curl Bar', 'gone', docs)).toBe(bar);
    });
    it('goes by id first, then by name', () => {
        expect(machineOf('Barbell', 'm', docs).id).toBe('m');
        expect(machineOf('barbell', null, docs)).toBe(bar);
    });
    it('never guesses', () => {
        expect(machineOf('Shared', 'gone', docs)).toBeNull();
        expect(machineOf('Leg Curl', 'gone', docs)).toBeNull();
        expect(machineOf('Barbell', 'b1', null)).toBeNull();
    });
});

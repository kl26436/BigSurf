// CP-7 — discovery surfaces: unmapped docs.

import { describe, it, expect } from 'vitest';
import { unmappedEquipment } from '../../js/core/features/equipment-discovery.js';

describe('unmappedEquipment', () => {
    it('lists nameless docs first, then docs with no exercise mapping', () => {
        const out = unmappedEquipment([
            { id: 'a', name: 'Pec Deck', exerciseTypes: ['Pec Deck'] },
            { id: 'b', name: 'Newtech Incline Chest Press 2', exerciseTypes: [] },
            { id: 'c', name: '', exerciseTypes: [] },
            { id: 'd', name: 'Arsenal ISO Multi Row' },
        ]);
        expect(out).toEqual([
            { id: 'c', name: '', reason: 'no name' },
            { id: 'd', name: 'Arsenal ISO Multi Row', reason: 'no exercises' },
            { id: 'b', name: 'Newtech Incline Chest Press 2', reason: 'no exercises' },
        ]);
        expect(unmappedEquipment([])).toEqual([]);
    });
});

const catalog = [{
    name: 'Panatta', brand: 'Panatta',
    lines: [{
        name: 'Fit Evo', slug: 'fit-evo', type: 'Selectorized',
        machines: [
            { id: 'panatta/fit-evo/chest-press', name: 'Chest Press', bodyPart: 'Chest' },
            { id: 'panatta/fit-evo/super-horizontal-row', name: 'Super Horizontal Row', bodyPart: 'Back' },
            { id: 'panatta/fit-evo/leg-extension', name: 'Leg Extension', bodyPart: 'Legs' },
            { id: 'panatta/fit-evo/pullover', name: 'Pullover', bodyPart: 'Back' },
        ],
    }],
}];

const owned = (fn, gym = 'Absolute Recomp') => ({ name: `Panatta Fit Evo ${fn}`, brand: 'Panatta', line: 'Fit Evo', function: fn, locations: [gym] });

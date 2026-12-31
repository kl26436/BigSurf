// A gym's list shows each machine once, also when two people listed it in different ways.
import { describe, it, expect } from 'vitest';
import { machinesListed } from '../../js/core/features/gym-list.js';
import { listedRef } from '../../js/core/features/machine-finds.js';

const machine = (id, name) => ({ id, name, type: 'Selectorized', uses: [{ exercise: 'Chest Press' }] });
const catalog = [{ name: 'Panatta', lines: [
    { name: 'SEC', type: 'Selectorized', machines: [machine('panatta/sec/chest-press', 'Chest Press')] },
    { name: 'Fit Evo', type: 'Selectorized', machines: [machine('panatta/fit-evo/chest-press', 'Chest Press')] },
] }];
const refOf = (m) => listedRef(m, catalog);
const own = (line, over = {}) => ({ id: `own-${line}`, name: `Panatta ${line} — Chest Press`, brand: 'Panatta', line, function: 'Chest Press', equipmentType: 'Selectorized', ...over });
const listing = (id, line, over = {}) => ({ id, maker: 'Panatta', line, name: 'Chest Press', loads: 'Selectorized', state: 'listed', checked: 'maker', ...over });
const SEC = 'panatta--sec--chest-press';
const FIT = 'panatta--fit-evo--chest-press';
const TYPED = 'new--panatta--chest-press--selectorized';
const list = (mine, listings, over = {}) => machinesListed(mine, listings, { exercisesOf: () => [], refOf, ...over });

describe('each machine once', () => {
    it('yours has no link to the machine list, and somebody else picked it from there', () => {
        const all = list([own('SEC')], [listing(SEC, 'SEC')]);
        expect(all.map((m) => [m.id, m.listedIds])).toEqual([['own-SEC', [SEC]]]);
    });
    it('it is there both ways: typed by one, picked by another', () => {
        expect(list([own('SEC')], [listing(TYPED, 'SEC'), listing(SEC, 'SEC')])).toHaveLength(1);
        expect(list([], [listing(TYPED, 'SEC'), listing(SEC, 'SEC')]).map((m) => [m.id, m.listedIds])).toEqual([[SEC, [SEC, TYPED]]]);
    });
    it('the same name in another line is another machine', () => {
        const all = list([own('Fit Evo'), own('SEC')], [listing(TYPED, 'SEC'), listing(FIT, 'Fit Evo')]);
        expect(all.map((m) => [m.id, m.listedIds])).toEqual([['own-Fit Evo', [FIT]], ['own-SEC', [TYPED]]]);
        expect(list([], [listing(SEC, 'SEC'), listing(FIT, 'Fit Evo')])).toHaveLength(2);
        expect(list([own('SEC')], [listing(FIT, 'Fit Evo')])).toHaveLength(2);
    });
    it('"Not here" on one hides it under both ids, and one doubt does not outweigh a line that is sure', () => {
        expect(list([], [listing(TYPED, 'SEC'), listing(SEC, 'SEC')], { hidden: [TYPED] })).toEqual([]);
        expect(list([own('SEC')], [listing(TYPED, 'SEC', { proven: false }), listing(SEC, 'SEC')])[0].note).toBeUndefined();
    });
});

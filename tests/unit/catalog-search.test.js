// Tests for the equipment pickers' inline catalog search
// (js/core/data/catalog-search.js). Imports the real module — it's pure, so
// no Firebase/DOM mocks needed.
//
// What this guards: the mid-workout "add the machine I'm standing at" flow.
// A result here becomes a one-tap row that creates + gym-tags + selects an
// equipment doc, so a machine the user already owns must never show up as an
// "add" row (that's the duplicate-equipment vector).

import { describe, it, expect } from 'vitest';
import {
    equipNameKey,
    ownedEquipmentKeys,
    searchCatalogMachines,
    inferEquipmentType,
    matchesAllTokens,
    matchesWithTypos,
    findMachines,
    catalogLinkCandidate,
} from '../../js/core/data/catalog-search.js';
import { EQUIPMENT_CATALOG } from '../../js/core/data/equipment-catalog.js';
import { augmentStaticCatalog } from '../../js/core/data/equipment-catalog-helpers.js';

const CATALOG = [
    {
        name: 'Hammer Strength',
        lines: [
            {
                name: 'Iso-Lateral',
                type: 'Plate-Loaded',
                machines: [
                    { id: 'hs-iso-bench', name: 'Iso-Lateral Bench Press', type: 'Plate-Loaded', bodyPart: 'Chest' },
                    { id: 'hs-iso-row', name: 'Iso-Lateral Row', type: 'Plate-Loaded', bodyPart: 'Back' },
                ],
            },
        ],
    },
    {
        name: 'Life Fitness',
        lines: [
            {
                name: 'Signature',
                type: 'Selectorized',
                machines: [
                    { id: 'lf-leg-press', name: 'Leg Press', type: 'Selectorized', bodyPart: 'Legs' },
                    { id: 'lf-hack', name: 'Hack Squat', bodyPart: 'Legs' },
                ],
            },
        ],
    },
];

describe('equipNameKey', () => {
    it('collapses case, separators and spacing', () => {
        expect(equipNameKey('Hammer Strength — Chest Press')).toBe('hammer strength chest press');
        expect(equipNameKey('Hammer Strength  Chest   Press')).toBe('hammer strength chest press');
    });

    it('survives null and empty input', () => {
        expect(equipNameKey(null)).toBe('');
        expect(equipNameKey('')).toBe('');
    });
});

describe('ownedEquipmentKeys', () => {
    it('collects catalogRefs plus names, with the maker when it is known', () => {
        const owned = ownedEquipmentKeys([
            { catalogRef: 'hs-iso-bench', name: 'Hammer Strength — Iso-Lateral Bench Press', brand: 'Hammer Strength', function: 'Iso-Lateral Bench Press' },
            { name: 'Hack Squat' },
        ]);
        expect(owned.refs.has('hs-iso-bench')).toBe(true);
        expect(owned.names.has('hammer strength iso lateral bench press')).toBe(true);
        // What it does isn't its name: every maker has a bench press.
        expect(owned.names.has('iso lateral bench press')).toBe(false);
        expect(owned.names.has('hack squat')).toBe(true);
    });

    it('handles equipment with no catalogRef or function', () => {
        const owned = ownedEquipmentKeys([{ name: 'Squat Rack' }]);
        expect(owned.refs.size).toBe(0);
        expect(owned.names.has('squat rack')).toBe(true);
    });
});

describe('matchesAllTokens', () => {
    it('matches every word in any order, ignoring separators', () => {
        expect(matchesAllTokens('Hammer Strength — Chest Press', 'hammer chest')).toBe(true);
        expect(matchesAllTokens('Hammer Strength — Chest Press', 'chest hammer')).toBe(true);
        expect(matchesAllTokens('Hammer Strength — Chest Press', 'hammer row')).toBe(false);
        expect(matchesAllTokens('Anything', '  ')).toBe(false);
    });
});

describe('searchCatalogMachines', () => {
    it('finds a machine from words spread across brand and name', () => {
        const hits = searchCatalogMachines('hammer row', CATALOG);
        expect(hits.map((h) => h.catalogRef)).toEqual(['hs-iso-row']);
    });

    it('finds a machine by name substring', () => {
        const hits = searchCatalogMachines('hack', CATALOG);
        expect(hits.map((h) => h.catalogRef)).toEqual(['lf-hack']);
        expect(hits[0].brandName).toBe('Life Fitness');
    });

    it('ignores queries shorter than two characters', () => {
        expect(searchCatalogMachines('h', CATALOG)).toEqual([]);
        expect(searchCatalogMachines('', CATALOG)).toEqual([]);
    });

    it('matches on brand, line and type as well as machine name', () => {
        expect(searchCatalogMachines('hammer', CATALOG).length).toBe(2);
        expect(searchCatalogMachines('selectorized', CATALOG).map((h) => h.catalogRef).sort())
            .toEqual(['lf-hack', 'lf-leg-press']);
    });

    it('ranks name-prefix above name-substring above brand/line match', () => {
        // "iso" prefixes both Iso-Lateral machine names; "Iso-Lateral" is also
        // the line name, so ranking (not just matching) decides the order.
        const hits = searchCatalogMachines('iso', CATALOG);
        expect(hits.map((h) => h.name)).toEqual(['Iso-Lateral Bench Press', 'Iso-Lateral Row']);

        const rowFirst = searchCatalogMachines('row', CATALOG);
        expect(rowFirst[0].name).toBe('Iso-Lateral Row');
    });

    it('excludes machines the user already owns by catalogRef', () => {
        const owned = ownedEquipmentKeys([{ catalogRef: 'lf-hack', name: 'Whatever it got renamed to' }]);
        expect(searchCatalogMachines('hack', CATALOG, { owned })).toEqual([]);
    });

    it('excludes machines the user owns under a normalized-equal name', () => {
        // Added by hand, so no catalogRef — name normalization is the only guard
        // against offering to add a second copy.
        const owned = ownedEquipmentKeys([{ name: 'hack   squat' }]);
        expect(searchCatalogMachines('hack', CATALOG, { owned })).toEqual([]);
    });

    it('caps results at max', () => {
        expect(searchCatalogMachines('e', CATALOG, { max: 1 }).length).toBeLessThanOrEqual(1);
        expect(searchCatalogMachines('press', CATALOG, { max: 1 }).length).toBe(1);
    });

    it('falls back to the line type and Multi-Use body part', () => {
        const [hack] = searchCatalogMachines('hack', CATALOG);
        expect(hack.type).toBe('Selectorized'); // machine has no type; line does
        expect(hack.bodyPart).toBe('Legs');
    });

    it('tolerates a missing or malformed catalog', () => {
        expect(searchCatalogMachines('press', null)).toEqual([]);
        expect(searchCatalogMachines('press', [{ name: 'Brand' }])).toEqual([]);
        expect(searchCatalogMachines('press', [{ name: 'Brand', lines: [{ name: 'Line' }] }])).toEqual([]);
    });

    // The pickers must hand this the AUGMENTED catalog: the raw export keys the
    // brand as `brand:` and gives machines no id, so reading it directly yields
    // undefined catalogRefs — which is what makes an added machine unlinkable.
    it('returns real, fully-identified results against the shipped catalog', () => {
        const hits = searchCatalogMachines('leg press', augmentStaticCatalog(EQUIPMENT_CATALOG));
        expect(hits.length).toBeGreaterThan(0);
        hits.forEach((h) => {
            expect(h.catalogRef).toBeTruthy();
            expect(h.brandName).toBeTruthy();
            expect(h.type).toBeTruthy();
        });
        expect(hits.some((h) => h.name.toLowerCase().includes('leg press'))).toBe(true);
    });
});

describe('inferEquipmentType', () => {
    it.each([
        ['Cable crossover', 'Cable'],
        ['Lat pulldown', 'Cable'],
        ['Adjustable dumbbell', 'Dumbbell'],
        ['Smith machine', 'Barbell'],
        ['Incline bench', 'Bench'],
        ['Squat rack', 'Rack'],
        ['Concept 2 rower', 'Cardio'],
        ['Hammer chest press', 'Plate-Loaded'],
    ])('types %s as %s', (name, expected) => {
        expect(inferEquipmentType(name)).toBe(expected);
    });

    it('defaults to Machine for anything it cannot place', () => {
        expect(inferEquipmentType('Belt squat')).toBe('Machine');
        expect(inferEquipmentType('')).toBe('Machine');
        expect(inferEquipmentType(null)).toBe('Machine');
    });

    it('matches whole words only, so "bike" inside another word does not win', () => {
        expect(inferEquipmentType('Bikefit trainer')).toBe('Machine');
    });
});

describe('catalogLinkCandidate (AP-14)', () => {
    const doc = (extra) => ({ name: 'Life Fitness Leg Press', brand: 'Life Fitness', createdVia: 'picker', ...extra });

    it('one same-brand machine starting with the function → that machine', () => {
        expect(catalogLinkCandidate(doc({ function: 'Leg Press' }), CATALOG)).toMatchObject({ catalogRef: 'lf-leg-press', brandName: 'Life Fitness' });
        // No function: the name minus the brand.
        expect(catalogLinkCandidate(doc({}), CATALOG)?.catalogRef).toBe('lf-leg-press');
    });

    it('nothing for linked, non-picker, brandless, other-brand or ambiguous docs', () => {
        expect(catalogLinkCandidate(doc({ catalogRef: 'x' }), CATALOG)).toBeNull();
        expect(catalogLinkCandidate(doc({ createdVia: 'catalog' }), CATALOG)).toBeNull();
        expect(catalogLinkCandidate(doc({ brand: '' }), CATALOG)).toBeNull();
        expect(catalogLinkCandidate(doc({ brand: 'Hammer Strength', name: 'Hammer Strength Leg Press' }), CATALOG)).toBeNull();
        // Two Hammer Strength machines start with "Iso-Lateral" → don't guess.
        expect(catalogLinkCandidate({ name: 'Hammer Strength Iso-Lateral', brand: 'Hammer Strength', createdVia: 'picker' }, CATALOG)).toBeNull();
    });
});

describe('the same machine from another maker', () => {
    const press = (maker, ...lines) => ({
        name: maker,
        lines: lines.map((line) => ({ name: line, type: 'Machine', machines: [{ id: `${maker}/${line}`, name: 'Chest Press' }] })),
    });
    const MAKERS = [press('Panatta', 'Fit Evo'), press('Hoist', 'Club', 'Roc-It'), press('Life Fitness', 'Axiom')];
    const left = (eq) => searchCatalogMachines('chest press', MAKERS, { owned: ownedEquipmentKeys([eq]) }).map((h) => h.catalogRef).sort();

    it('stays in the search when you own one maker\'s', () => {
        const others = ['Hoist/Club', 'Hoist/Roc-It', 'Life Fitness/Axiom'];
        expect(left({ catalogRef: 'Panatta/Fit Evo', name: 'Panatta — Chest Press', brand: 'Panatta', function: 'Chest Press' })).toEqual(others);
        // Linked, but saved with only what it does as its name.
        expect(left({ catalogRef: 'Panatta/Fit Evo', name: 'Chest Press' })).toEqual(others);
        // Not linked: maker plus name still says which one it is.
        expect(left({ name: 'Panatta — Chest Press', brand: 'Panatta', function: 'Chest Press' })).toEqual(others);
        expect(left({ name: 'Chest Press', brand: 'Panatta' })).toEqual(others);
    });

    it('and so does the same maker\'s in another line', () => {
        expect(left({ catalogRef: 'Hoist/Club', name: 'Hoist — Chest Press', brand: 'Hoist', function: 'Chest Press' }))
            .toEqual(['Hoist/Roc-It', 'Life Fitness/Axiom', 'Panatta/Fit Evo']);
    });
});

describe('typos', () => {
    const real = augmentStaticCatalog(EQUIPMENT_CATALOG);
    const refs = (q, opts) => searchCatalogMachines(q, real, { max: 50, ...opts }).map((h) => h.catalogRef);

    it('a slip in the maker finds what the right spelling finds', () => {
        const right = refs('Arsenal Strength incline press');
        expect(right.length).toBeGreaterThan(0);
        for (const q of ['Aresenal Strength incline press', 'Aresenal Strength - incline press', 'Arsnal Strenght incline press', 'aresena incline press']) {
            expect(refs(q)).toEqual(right);
        }
        expect(refs('Panata chest press')).toEqual(refs('Panatta chest press'));
    });

    it('never adds rows to a search that works, nor when you own what it found', () => {
        expect(refs('chest press')).toEqual(refs('chest press', { typos: false }));
        const owned = ownedEquipmentKeys([{ catalogRef: 'lf-hack', name: 'Life Fitness — Hack Squat', brand: 'Life Fitness' }]);
        expect(searchCatalogMachines('hack squat', CATALOG, { owned })).toEqual([]);
    });

    it('short words, numbers and first letters have to be right', () => {
        expect(matchesWithTypos('Panatta Super Low Row', 'panatta super high row')).toBe(false);
        expect(matchesWithTypos('Hoist Decline Press', 'hoist incline press')).toBe(false);
        expect(matchesWithTypos('Leg Press 45', 'leg press 46')).toBe(false);
        expect(matchesWithTypos('Hammer Strength Row', 'hamer strenth row')).toBe(true);
        expect(matchesWithTypos('Anything', ' ')).toBe(false);
    });

    it('findMachines: as typed, then any order, then typos', () => {
        const list = ['Arsenal Reloaded Incline Fly', 'Arsenal Alpha Incline Bench', 'Hoist Incline Fly'];
        const find = (q) => findMachines(list, q, (x) => x);
        expect(find('incline fly')).toEqual([list[0], list[2]]);
        expect(find('arsenal incline')).toEqual([list[0], list[1]]);
        expect(find('aresenal fly')).toEqual([list[0]]);
        expect(find('treadmill')).toEqual([]);
        expect(find('')).toBe(list);
    });
});

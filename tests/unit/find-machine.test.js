// Finding a machine by maker or name - core/features/find-machine.js.
import { describe, it, expect } from 'vitest';
import { findListed, findMakers, findOwn, hasQuestion, makersIn, makersOf, onlyAMaker, splitTyped, allListed } from '../../js/core/features/find-machine.js';

const m = (id, name, over = {}) => ({ id, name, bodyPart: 'Back', ...over });
const CATALOG = [
    { name: 'Hammer Strength', lines: [
        { name: 'Plate-Loaded', type: 'Plate-Loaded', machines: [m('h1', 'Iso-Lateral Front Lat Pulldown', { startingWeight: { lb: 2 }, videos: ['https://v.test/1'] }), m('h2', 'Iso-Lateral Wide Pulldown', { videos: ['https://v.test/2'] }), m('h3', 'Iso-Lateral Incline Press'), m('h4', 'Linear Leg Press')] },
        { name: 'Select', type: 'Selectorized', machines: [m('h5', 'Lat Pulldown')] }] },
    { name: 'Hoist', lines: [{ name: 'ROC-IT', type: 'Selectorized', machines: [m('o1', 'Chest Press')] }] },
    { name: 'Glutebuilder', lines: [{ name: '', type: 'Plate-Loaded', machines: [m('g1', 'Hip Thrust')] }] },
];
const names = (list) => list.map((x) => x.name);
const makers = makersIn(CATALOG);

describe('a search in the big list', () => {
    it('takes a label’s short words, in any order, plainest name first', () => {
        expect(names(findListed('iso pulldown', CATALOG))).toEqual(['Iso-Lateral Wide Pulldown', 'Iso-Lateral Front Lat Pulldown']);
        expect(names(findListed('pull down hammer', CATALOG))).toHaveLength(3);
        expect(names(findListed('lat pulldown', CATALOG))[0]).toBe('Lat Pulldown');
        expect(names(findListed('hammer inc', CATALOG))).toEqual(['Iso-Lateral Incline Press']);
    });
    it('stays with one maker once it’s picked', () => {
        expect(names(findListed('press', CATALOG, { maker: 'Hoist' }))).toEqual(['Chest Press']);
        expect(names(findListed('press', CATALOG, { maker: 'Hammer Strength' }))).toEqual(['Iso-Lateral Incline Press', 'Linear Leg Press']);
    });
    it('forgives a slip', () => expect(names(findListed('hamer inclien', CATALOG))).toEqual(['Iso-Lateral Incline Press']));
    it('finds nothing without a word, or a list', () => {
        expect(findListed(' - ', CATALOG)).toEqual([]);
        expect(findListed('press', null)).toEqual([]);
        expect(allListed(undefined)).toEqual([]);
    });
});

describe('makers', () => {
    it('with how many machines each has', () => expect(makers).toEqual([{ name: 'Glutebuilder', machines: 1 }, { name: 'Hammer Strength', machines: 5 }, { name: 'Hoist', machines: 1 }]));
    it.each([['ham', 'Hammer Strength'], ['strength', 'Hammer Strength'], ['hammer strength iso', 'Hammer Strength'], ['glute builder', 'Glutebuilder'], ['hamer', 'Hammer Strength']])('%s finds %s', (typed, maker) => {
        expect(names(findMakers(typed, makers))).toContain(maker);
    });
    it('knows when only a maker was typed', () => {
        expect(onlyAMaker('hammer', makers)).toBe(true);
        expect(onlyAMaker('Glute Builder', makers)).toBe(true);
        expect(onlyAMaker('hammer press', makers)).toBe(false);
        expect(onlyAMaker('h', makers)).toBe(false);
    });
    it('of their own machines, once each', () => expect(makersOf([{ brand: 'Hoist' }, { brand: 'Unknown' }, {}, { brand: 'Hoist' }, { brand: 'Arsenal' }])).toEqual(['Arsenal', 'Hoist']));
});

describe('what was typed carries over', () => {
    it.each([
        ['iso press', {}, { name: 'Iso press', maker: '' }],
        ['hammer strength iso press', {}, { name: 'Iso press', maker: 'Hammer Strength' }],
        ['ISO Press', { maker: 'Hoist' }, { name: 'ISO Press', maker: 'Hoist' }],
        ['hoist press', { maker: 'Hoist' }, { name: 'Press', maker: 'Hoist' }],
        ['Hoist', {}, { name: '', maker: 'Hoist' }],
        ['  ', {}, { name: '', maker: '' }],
    ])('%j', (typed, o, out) => expect(splitTyped(typed, { makers, ...o })).toEqual(out));
});

describe('a machine with an open question', () => {
    const vague = (over = {}) => ({ name: 'Hammer Strength — ISO Pulldown', brand: 'Hammer Strength', function: 'ISO Pulldown', equipmentType: 'Plate-Loaded', ...over });
    it('is one the list has a few of, until somebody says which', () => {
        expect(hasQuestion(vague(), CATALOG)).toBe(true);
        expect(hasQuestion(vague({ findsNo: ['unsure'] }), CATALOG)).toBe(true);
        for (const over of [{ catalogRef: 'h1' }, { findsNo: ['list'] }, { brand: null }, { equipmentType: 'Barbell' }, { function: 'Neck Thing' }]) expect(hasQuestion(vague(over), CATALOG)).toBe(false);
        expect(hasQuestion(vague(), null)).toBe(false);
    });
    it('is asked again once the same machine changed', () => {
        const eq = vague();
        expect(hasQuestion(eq, CATALOG)).toBe(true);
        eq.function = 'Neck Thing';
        expect(hasQuestion(eq, CATALOG)).toBe(false);
    });
});

it('their own machines, by the start of each word', () => {
    const own = [{ id: 1, brand: 'Hammer Strength', name: 'Hammer Strength — High Row', function: 'High Row' }, { id: 2, brand: 'Hoist', name: 'Row' }];
    expect(findOwn('row', own).map((x) => x.id)).toEqual([1, 2]);
    expect(findOwn('row', own, { maker: 'Hoist' }).map((x) => x.id)).toEqual([2]);
    expect(findOwn('ham hi', own).map((x) => x.id)).toEqual([1]);
    expect(findOwn('', own)).toEqual([]);
});

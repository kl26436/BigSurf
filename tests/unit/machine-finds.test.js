// @vitest-environment jsdom
// Someone walks the gym and types in what the label says. What the app fills in, what it asks, and what it leaves alone.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return { ...createFirestoreMock(store), arrayUnion: (...v) => v, arrayRemove: () => [], deleteField: () => null };
});

import { AppState } from '../../js/core/utils/app-state.js';
import { Config } from '../../js/core/utils/config.js';
import { normalizeFirestoreBrand } from '../../js/core/data/equipment-catalog-helpers.js';
import { FirebaseWorkoutManager } from '../../js/core/data/firebase-workout-manager.js';
import { openEquipmentDetail } from '../../js/core/ui/equipment-library-ui.js';
import { findsLine, likelyExercises, listedRef, listMatches, nameWords, newMachineFields, toAsk, twinOf, weightFor } from '../../js/core/features/machine-finds.js';

const V = (n) => `https://vimeo.com/${n}`;
const m = (line, slug, name, over = {}) => ({ id: `hammer-strength/${line}/${slug}`, slug, name, uses: [{ exercise: 'Lat Pulldown', basis: 'maker' }], ...over });
const CATALOG = [normalizeFirestoreBrand({ slug: 'hammer-strength', name: 'Hammer Strength', lines: [
    { name: 'Plate-Loaded', slug: 'plate-loaded', type: 'Plate-Loaded', machines: [
        m('plate-loaded', 'front', 'Iso-Lateral Front Lat Pulldown', { videos: [V(1111111)], startingWeight: { status: 'published', lb: 2 }, tell: 'Underhand grips' }),
        m('plate-loaded', 'wide', 'Iso-Lateral Wide Pulldown', { videos: [V(2222222)], startingWeight: { status: 'published', lb: 4 } }),
        m('plate-loaded', 'high-row', 'Iso-Lateral High Row', { videos: [V(3333333)], startingWeight: { status: 'published', lb: 6 }, uses: [{ exercise: 'High Row Machine', basis: 'maker' }] }),
    ] },
    { name: 'MTS', slug: 'mts', type: 'Selectorized', machines: [m('mts', 'front', 'Iso-Lateral Front Pulldown')] },
] })];
const LIBRARY = [{ name: 'Lat Pulldown', bodyPart: 'Back' }, { name: 'High Row Machine', bodyPart: 'Back' }, { name: 'Leg Press', bodyPart: 'Legs' }];
const iso = (over = {}) => ({ id: 'iso', name: 'Hammer Strength — Iso Pulldown', brand: 'Hammer Strength', line: null, function: 'Iso Pulldown', equipmentType: 'Plate-Loaded',
    baseWeight: 0, baseWeightUnit: 'lbs', exerciseTypes: [], exerciseVideos: {}, locations: ['Gym'], lastUsed: '2026-12-29', ...over });
const names = (eq) => listMatches(eq, CATALOG).fits.map((f) => f.machine.name);

describe('which machine it is', () => {
    it('reads the words that tell machines apart', () => {
        expect(nameWords('Iso-Lateral Front Lat Pull Down Machine')).toEqual(['iso', 'front', 'pulldown']);
        expect(nameWords('Abdominal Crunches')).toEqual(nameWords('Ab Crunch'));
    });
    it('a short label fits two machines: both are asked, the pin version is not', () => {
        expect(names(iso())).toEqual(['Iso-Lateral Front Lat Pulldown', 'Iso-Lateral Wide Pulldown']);
        expect(listMatches(iso(), CATALOG).sure).toBeNull();
        expect(names(iso({ equipmentType: 'Machine' }))).toContain('Iso-Lateral Front Pulldown');
    });
    it('is only sure when the whole name says it and nothing else fits', () => {
        expect(listMatches(iso({ function: 'iso lateral high row' }), CATALOG).sure.catalogRef).toBe('hammer-strength/plate-loaded/high-row');
        const { sure, fits } = listMatches(iso({ function: 'High Row' }), CATALOG);
        expect([sure, fits.length]).toEqual([null, 1]);
    });
    it('a name said in full is that machine, though a longer one fits too', () => {
        const list = (...machines) => [normalizeFirestoreBrand({ slug: 'hs', name: 'Hammer Strength', lines: [{ name: 'Plate-Loaded', slug: 'p', type: 'Plate-Loaded', machines }] })];
        const both = list({ id: 'hs/p/v', slug: 'v', name: 'V-Squat' }, { id: 'hs/p/r', slug: 'r', name: 'Reverse V-Squat' });
        const mine = iso({ function: 'V-Squat' });
        expect([listedRef(mine, both), toAsk(mine, both).fits]).toEqual(['hs/p/v', []]);
        expect(listedRef({ ...mine, findsNo: ['list'] }, both)).toBe('');
        expect(toAsk({ ...mine, findsNo: ['unsure'] }, both).fits.map((f) => f.machine.name)).toEqual(['V-Squat']);
        const stack = [{ ...both[0], lines: [...both[0].lines, { id: 's', slug: 's', name: 'Select', type: 'Selectorized', machines: [{ id: 'hs/s/v', slug: 'v', name: 'Seated V-Squat' }] }] }];
        expect(listedRef({ ...mine, equipmentType: 'Machine' }, stack)).toBe(''); // nobody said how it loads
    });
    it('only asks when the answer changes something, and there is something to see it by', () => {
        const [a, b] = ['Insignia Series', 'Signature Series'];
        const list = (...over) => [normalizeFirestoreBrand({ slug: 'lf', name: 'Life Fitness', lines: [a, b].map((name, i) => ({ name, slug: `l${i}`, type: 'Selectorized', machines: [{ id: `lf/l${i}/x`, slug: 'x', name: 'Leg Extension', uses: [{ exercise: 'Leg Extension' }], ...over[i] }] })) })];
        const mine = (over) => iso({ brand: 'Life Fitness', function: 'Leg Extension', equipmentType: 'Selectorized', ...over });
        const asked = (catalog, over) => toAsk(mine(over), catalog).fits.length;
        expect(asked(list({}, {}))).toBe(0); // the same thing twice
        expect(asked(list({ startingWeight: { lb: 5 } }, {}))).toBe(0); // it matters, but nobody could tell
        expect(asked(list({ startingWeight: { lb: 5 }, tell: 'A knob for the weight' }, {}))).toBe(2);
        expect(asked(list({ videos: [V(1)] }, { videos: [V(2)] }))).toBe(2);
        expect(asked(list({ videos: [V(1)] }, { videos: [V(2)] }), { video: V(3) })).toBe(0); // it has one
        expect(listedRef(mine({ line: b }), list({}, {}))).toBe('lf/l1/x'); // "Series" is no reason to offer the other one
    });
    it('never guesses across makers, without one, or for free weights', () => {
        for (const over of [{ brand: 'Matrix' }, { brand: null }, { brand: 'Unknown' }, { equipmentType: 'Barbell' }, { function: 'Iso Leg Press' }, { function: 'Machine' }]) expect(names(iso(over))).toEqual([]);
    });
});

describe('when it is added', () => {
    const add = (over, owner = true) => newMachineFields(iso(over), CATALOG, { owner, today: '2026-12-30', library: LIBRARY });
    it('unsure: fills in only what all of them share, and looks nothing up', () => {
        expect(add()).toEqual({ exerciseTypes: ['Lat Pulldown'], listedFor: ['Lat Pulldown'] });
        expect(add({ exerciseTypes: ['Leg Press'] })).toEqual({});
    });
    it('sure: becomes that machine', () => {
        expect(add({ function: 'Iso High Row' })).toEqual({ catalogRef: 'hammer-strength/plate-loaded/high-row', line: null, lookup: { state: 'list', on: '2026-12-30' } });
    });
    it('not in the list: the owner’s waits for a search, anyone else’s doesn’t', () => {
        expect(add({ function: 'Super Leg Press' }).lookup).toEqual({ state: 'waiting', on: '2026-12-30' });
        expect(add({ function: 'Super Leg Press' }, false)).toEqual({ exerciseTypes: ['Leg Press'], listedFor: ['Leg Press'] });
    });
    it('saves weight, exercise and video with a sure one, and keeps a weight that was typed', async () => {
        store.clear();
        AppState.currentUser = { uid: 'u1' };
        AppState.equipmentCatalog = CATALOG;
        AppState.exerciseDatabase = LIBRARY;
        AppState._cachedEquipment = null;
        const manager = new FirebaseWorkoutManager(AppState);
        const save = async (name, over) => { const { id } = await manager.getOrCreateEquipment(name, { brand: 'Hammer Strength', function: 'Iso High Row', equipmentType: 'Plate-Loaded', ...over }); return store.get(`users/u1/equipment/${id}`); };
        expect(await save('A', { baseWeight: 0 })).toMatchObject({ baseWeight: 6, exerciseTypes: ['High Row Machine'], exerciseVideos: { 'High Row Machine': V(3333333) }, lookup: { state: 'list' } });
        expect(await save('C', { equipmentType: 'Machine', baseWeight: 0 })).toMatchObject({ equipmentType: 'Plate-Loaded', baseWeight: 6 });
        expect(await save('B', { baseWeight: 10 })).toMatchObject({ baseWeight: 10, exerciseTypes: ['High Row Machine'] });
    });
});

describe('a twin', () => {
    const other = (over) => iso({ id: 'o', name: 'Hammer — Iso Pull Down', function: 'Iso-Lateral Pull Down', ...over });
    it('finds the same machine twice', () => {
        expect(twinOf(iso(), [iso(), other()]).id).toBe('o');
        expect(twinOf(iso({ catalogRef: 'a/b/c' }), [other({ catalogRef: 'a/b/c', function: 'Renamed' })]).id).toBe('o');
    });
    it('not another line, kind, listed machine, or one they said is different', () => {
        for (const o of [other({ equipmentType: 'Selectorized' }), other({ brand: 'Matrix' }), other({ function: 'Wide Pulldown' })]) expect(twinOf(iso(), [o])).toBeNull();
        expect(twinOf(iso({ line: 'MTS' }), [other({ line: 'Select' })])).toBeNull();
        expect(twinOf(iso({ catalogRef: 'a/b/c' }), [other({ catalogRef: 'a/b/d' })])).toBeNull();
        expect(twinOf(iso({ findsNo: ['o'] }), [other()])).toBeNull();
        expect(twinOf(iso(), [other({ findsNo: ['iso'] })])).toBeNull();
    });
});

it('says what was found and what wasn’t, and nothing about machines nobody looked up', () => {
    const line = (lookup, over) => findsLine(iso({ lookup, ...over }), null);
    expect(line(undefined)).toBe('');
    expect(line({ state: 'done', video: false, weight: null, askedWeight: true })).toBe('We looked online and found no video or starting weight.');
    expect(line({ state: 'done', video: true, weight: null, askedWeight: false }, { video: V(1) })).toBe('Found a video online.');
    expect(line({ state: 'done', video: false, weight: { lb: 4 }, askedWeight: true })).toBe('Found its starting weight online. No video found.');
    expect(findsLine(iso({ lookup: { state: 'list' } }), { name: 'X', videos: [] })).toBe('Filled in from the machine list: X. The list has no starting weight or video for it.');
    expect(weightFor(iso({ baseWeight: 5 }), { startingWeight: { lb: 2 } })).toBeNull();
    expect(weightFor(iso({ findsNo: ['weight'] }), { startingWeight: { lb: 2 } })).toBeNull();
    expect(likelyExercises(iso({ findsNo: ['list'] }), CATALOG, LIBRARY)).toEqual({ names: ['Lat Pulldown'], from: 'name' });
});

describe('its page', () => {
    const KEY = 'users/u1/equipment/iso';
    const page = () => document.getElementById('equipment-library-content').textContent.replace(/\s+/g, ' ');
    const open = async (over = {}, uid = 'u1') => {
        store.clear();
        store.set(`users/${uid}/equipment/iso`, iso(over));
        AppState.currentUser = { uid };
        AppState._cachedEquipment = null;
        // The page keeps its own copy of the machines: have it read them again.
        document.body.innerHTML = '<div id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></div>';
        await openEquipmentDetail('nothing-has-this-id');
        await openEquipmentDetail('iso');
    };
    beforeEach(() => { AppState.equipmentCatalog = CATALOG; AppState.exerciseDatabase = LIBRARY; AppState.workouts = []; AppState.savedData = null; AppState.globalUnit = 'lbs'; });

    it('asks which one, and a pick fills in everything on a machine without sets', async () => {
        await open({ exerciseTypes: ['Lat Pulldown'] });
        expect(page()).toContain('Is it one of these?');
        expect(page()).toContain('Underhand grips · Starts at 2 lb');
        await window.pickListMachine('iso', 'hammer-strength/plate-loaded/front');
        expect(store.get(KEY)).toMatchObject({ name: 'Hammer Strength — Iso Pulldown', catalogRef: 'hammer-strength/plate-loaded/front', line: null, baseWeight: 2, exerciseTypes: ['Lat Pulldown'], exerciseVideos: { 'Lat Pulldown': V(1111111) } });
        expect(page()).not.toContain('Is it one of these?');
        expect(page()).toContain('Filled in from the machine list: Iso-Lateral Front Lat Pulldown.');
    });
    it('a "pulldown" the app took for a cable machine becomes what the list says, its guessed 5 lb included', async () => {
        await open({ equipmentType: 'Cable', baseWeight: 5 });
        await window.pickListMachine('iso', 'hammer-strength/plate-loaded/wide');
        expect(store.get(KEY)).toMatchObject({ equipmentType: 'Plate-Loaded', baseWeight: 4 });
        AppState.workouts = [{ exercises: { a: { equipmentId: 'iso' } } }];
        await open({ equipmentType: 'Cable', baseWeight: 5 });
        await window.pickListMachine('iso', 'hammer-strength/plate-loaded/wide');
        expect(store.get(KEY)).toMatchObject({ equipmentType: 'Plate-Loaded', baseWeight: 5 });
    });
    it('with a set logged, today or before, the weight is offered instead', async () => {
        for (const seen of [{ workouts: [{ exercises: { a: { equipmentId: 'iso' } } }] }, { savedData: { exercises: { a: { equipmentId: 'iso' } } } }]) {
            Object.assign(AppState, { workouts: [], savedData: null }, seen);
            await open();
            await window.pickListMachine('iso', 'hammer-strength/plate-loaded/wide');
            expect(store.get(KEY).baseWeight).toBe(0);
            expect(page()).toContain('Use starting weight 4 lb');
            await window.sayNoToFind('iso', 'weight');
            expect(page()).not.toContain('Use starting weight');
        }
    });
    it('keeps a weight and a video that are already there', async () => {
        await open({ baseWeight: 25, exerciseTypes: ['Lat Pulldown'], exerciseVideos: { 'Lat Pulldown': V(9) } });
        await window.pickListMachine('iso', 'hammer-strength/plate-loaded/front');
        expect(store.get(KEY)).toMatchObject({ baseWeight: 25, exerciseVideos: { 'Lat Pulldown': V(9) } });
    });
    it('"Not sure" while adding keeps the question on its page; "None of these" ends it, and sends only the owner’s to the search', async () => {
        await open({ findsNo: ['unsure'] });
        expect(page()).toContain('Is it one of these?');
        await window.sayNoToFind('iso', 'list');
        expect(page()).not.toContain('Is it one of these?');
        expect(store.get(KEY).lookup).toBeUndefined();
        expect(page()).not.toContain('Look it up online');
        await open({}, Config.ADMIN_UID);
        await window.sayNoToFind('iso', 'list');
        expect(store.get(`users/${Config.ADMIN_UID}/equipment/iso`).lookup.state).toBe('waiting');
        expect(page()).toContain('Looking it up online');
    });
});

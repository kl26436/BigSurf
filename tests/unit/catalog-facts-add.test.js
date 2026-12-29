// Adding a catalog machine brings along what the catalog knows about it
// (scripts/load-catalog-facts.mjs put it there): starting weight, exercises,
// video. One place does it, FirebaseWorkoutManager#getOrCreateEquipment, which
// every way of adding a catalog machine goes through. Real module over the
// shared in-memory Firestore mock.

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', () => ({
    showNotification: vi.fn(),
    convertWeight: vi.fn((w) => w),
    escapeHtml: vi.fn((s) => s),
}));

import { FirebaseWorkoutManager } from '../../js/core/data/firebase-workout-manager.js';
import { AppState } from '../../js/core/utils/app-state.js';
import { fitProblem } from '../../js/core/features/equipment-fit.js';
import { catalogExercises, normalizeFirestoreBrand } from '../../js/core/data/equipment-catalog-helpers.js';

const UID = 'facts';
const REF = 'acme/plate-loaded/viking-press';
const NAME = 'Acme — Viking Press';
const VIDEO = 'https://vimeo.com/1';
const FACTS = {
    uses: [
        { exercise: 'Shoulder Press Machine', pattern: 'vertical-push', basis: 'maker' },
        { exercise: 'Calf Raise Machine', pattern: 'calf', basis: 'maker', how: 'shoulder pads folded out' },
        { exercise: 'Not In This Library', pattern: 'calf', basis: 'name' },
    ],
    startingWeight: { status: 'published', lb: 17.6, source: 'https://acme.example', checked: '2026-12-27' },
    videos: [VIDEO, 'https://vimeo.com/2'],
};
const catalog = (facts) => [normalizeFirestoreBrand({
    slug: 'acme', name: 'Acme',
    lines: [{ name: 'Plate-Loaded', slug: 'plate-loaded', type: 'Plate-Loaded', machines: [{ id: REF, slug: 'viking-press', name: 'Viking Press', ...facts }] }],
})];
const add = (over = {}) => new FirebaseWorkoutManager(AppState).getOrCreateEquipment(NAME, {
    brand: 'Acme', line: 'Plate-Loaded', function: 'Viking Press', equipmentType: 'Plate-Loaded',
    baseWeight: 0, baseWeightUnit: 'lbs', catalogRef: REF, ...over,
});
const saved = () => [...store.entries()].filter(([k]) => k.startsWith(`users/${UID}/equipment/`)).map(([, v]) => v);

beforeEach(() => {
    store.clear();
    AppState.currentUser = { uid: UID };
    AppState._cachedEquipment = null;
    AppState._cachedLocations = [];
    AppState.exerciseDatabase = [{ name: 'Shoulder Press Machine' }, { name: 'Calf Raise Machine' }, { name: 'Landmine Press' }];
    AppState.equipmentCatalog = catalog(FACTS);
});

describe('adding a catalog machine', () => {
    it('saves its starting weight, the exercises you have, and its video', async () => {
        const created = await add();
        expect(saved()).toHaveLength(1);
        expect(saved()[0]).toMatchObject({
            baseWeight: 18, baseWeightUnit: 'lbs', startingWeight: FACTS.startingWeight, uses: FACTS.uses,
            exerciseTypes: ['Shoulder Press Machine', 'Calf Raise Machine'],
            exerciseVideos: { 'Shoulder Press Machine': VIDEO, 'Calf Raise Machine': VIDEO },
        });
        expect(created).toMatchObject({ baseWeight: 18, exerciseTypes: ['Shoulder Press Machine', 'Calf Raise Machine'] });
    });

    it('keeps the exercise you added it for, and shows the video there too', async () => {
        await add({ exerciseTypes: ['Landmine Press'] });
        expect(saved()[0].exerciseTypes).toEqual(['Landmine Press', 'Shoulder Press Machine', 'Calf Raise Machine']);
        expect(saved()[0].exerciseVideos['Landmine Press']).toBe(VIDEO);
    });

    it("only suggests exercises guessed from the machine's name: links you can change, never a saved fact", async () => {
        AppState.equipmentCatalog = catalog({ ...FACTS, uses: [{ exercise: 'Shoulder Press Machine', pattern: 'vertical-push', basis: 'name' }] });
        await add();
        expect(saved()[0]).not.toHaveProperty('uses');
        expect(saved()[0]).toMatchObject({ exerciseTypes: ['Shoulder Press Machine'], exerciseVideos: { 'Shoulder Press Machine': VIDEO } });
        store.clear();
        AppState._cachedEquipment = null;
        await add({ exerciseTypes: ['Landmine Press'] });
        expect(saved()[0].exerciseTypes).toEqual(['Landmine Press']);
    });

    it('saves the starting weight in kg for someone who lifts in kg', async () => {
        await add({ baseWeightUnit: 'kg' });
        expect(saved()[0]).toMatchObject({ baseWeight: 8, baseWeightUnit: 'kg' });
    });

    it('adds nothing when the catalog knows nothing', async () => {
        AppState.equipmentCatalog = catalog({});
        await add({ baseWeight: 5, exerciseTypes: ['Landmine Press'] });
        expect(saved()[0]).toMatchObject({ baseWeight: 5, exerciseTypes: ['Landmine Press'], exerciseVideos: {} });
        expect(saved()[0]).not.toHaveProperty('startingWeight');
        expect(saved()[0]).not.toHaveProperty('uses');
    });

    it('leaves the weight of a machine you already own alone', async () => {
        // Sets logged on it read as plates only, so the weight can't change under them.
        store.set(`users/${UID}/equipment/mine`, { id: 'mine', name: NAME, baseWeight: 0, exerciseTypes: ['Landmine Press'], lastUsed: '2026-01-01' });
        await add();
        expect(saved()).toHaveLength(1);
        expect(saved()[0]).toMatchObject({ baseWeight: 0, exerciseTypes: ['Landmine Press'] });
    });
});

describe('exercises the app only suggests', () => {
    const GUESS = [{ exercise: 'Shoulder Press Machine', pattern: 'vertical-push', basis: 'name' }];
    const own = (fields) => store.set(`users/${UID}/equipment/mine`, { id: 'mine', name: NAME, baseWeight: 0, lastUsed: '2026-01-01', ...fields });
    const suggest = () => add({ suggestedExercises: ['Shoulder Press Machine'], sameCatalogMachineAt: 'Gym' });

    it('are never added next to links the machine already has', async () => {
        own({ exerciseTypes: ['Landmine Press'] });
        await suggest();
        expect(saved()).toHaveLength(1);
        expect(saved()[0].exerciseTypes).toEqual(['Landmine Press']);
    });

    it('are never added to a machine whose exercises were looked up or confirmed', async () => {
        for (const known of [{ uses: FACTS.uses }, { confirmedFor: ['Landmine Press'] }]) {
            store.clear();
            AppState._cachedEquipment = null;
            own({ exerciseTypes: [], ...known });
            await suggest();
            expect(saved()[0].exerciseTypes).toEqual([]);
        }
    });

    it('fill in a machine you own that has none', async () => {
        own({ exerciseTypes: [] });
        await suggest();
        expect(saved()[0].exerciseTypes).toEqual(['Shoulder Press Machine']);
        expect(saved()[0]).not.toHaveProperty('listedFor'); // looked up, or worked out here: not the list's own guess
        AppState.equipmentCatalog = catalog({ uses: GUESS });
        own({ exerciseTypes: [], catalogRef: REF });
        await suggest();
        expect(saved()[0].listedFor).toEqual(['Shoulder Press Machine']);
    });

    it('are passed as suggestions by every page that works them out itself', () => {
        for (const file of ['js/core/ui/equipment-library-ui.js', 'js/core/features/machine-id.js']) {
            const code = readFileSync(file, 'utf8');
            expect(code).toContain('suggestedExercises:');
            expect(code, file).not.toMatch(/exerciseTypes: (suggestMachineExercises|\(data\.identified\.exercises)/);
        }
    });

    it('link a new machine, and give way to an exercise you picked', async () => {
        AppState.equipmentCatalog = catalog({});
        await suggest();
        expect(saved()[0].exerciseTypes).toEqual(['Shoulder Press Machine']);
        store.clear();
        AppState._cachedEquipment = null;
        await add({ exerciseTypes: ['Landmine Press'], suggestedExercises: ['Shoulder Press Machine'] });
        expect(saved()[0].exerciseTypes).toEqual(['Landmine Press']);
        expect(saved()[0]).not.toHaveProperty('suggestedExercises');
    });

    it('an exercise you picked is still added to a machine you own', async () => {
        own({ exerciseTypes: ['Landmine Press'] });
        await add({ exerciseTypes: ['Calf Raise Machine'], suggestedExercises: ['Shoulder Press Machine'] });
        expect(saved()[0].exerciseTypes).toEqual(['Landmine Press', 'Calf Raise Machine']);
    });

    it("the machine list's own guess is remembered, so the app doesn't question it", async () => {
        AppState.equipmentCatalog = catalog({ uses: [...GUESS, { exercise: 'Calf Raise Machine', pattern: 'calf', basis: 'name' }] });
        await suggest();
        expect(saved()[0].listedFor).toEqual(['Shoulder Press Machine', 'Calf Raise Machine']);
        for (const exercise of ['Shoulder Press Machine', 'Calf Raise Machine']) expect(fitProblem({ exercise, doc: saved()[0] }), exercise).toBeNull();
        expect(fitProblem({ exercise: 'Leg Extension', doc: saved()[0] })?.why).toBe('movement');
    });
});

describe('catalogExercises', () => {
    it('lists the uses that exist in the library, spelled the library way', () => {
        expect(catalogExercises({ uses: FACTS.uses }, ['calf raise machine', 'Shoulder Press Machine'])).toEqual(['Shoulder Press Machine', 'calf raise machine']);
        expect(catalogExercises({}, ['Calf Raise Machine'])).toEqual([]);
        expect(catalogExercises(null, null)).toEqual([]);
    });
});

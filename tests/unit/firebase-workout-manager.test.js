// LB-2 — exercise labels survive the round trip through the real
// FirebaseWorkoutManager over the shared in-memory Firestore mock:
// `pattern` is no longer stripped on the default-library read, an override
// saved with empty tags no longer erases the built-in's tags, and saves
// carry (validated) `pattern` through.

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
    openModal: vi.fn(),
    closeModal: vi.fn(),
}));

import { AppState } from '../../js/core/utils/app-state.js';
import { FirebaseWorkoutManager } from '../../js/core/data/firebase-workout-manager.js';
import { validateExerciseData } from '../../js/core/utils/validation.js';

const UID = 'labels-user';
let mgr;

beforeEach(() => {
    store.clear();
    AppState.currentUser = { uid: UID };
    mgr = new FirebaseWorkoutManager(AppState);
});

describe('getDefaultExercises keeps the CP-1 labels', () => {
    it('pattern (and role/progression when present) come through the read', async () => {
        store.set('exercises/hip_thrust', {
            name: 'Hip Thrust Machine', bodyPart: 'Glutes', tags: ['glutes'], pattern: 'hip-dominant',
            role: 'primary', progression: 'double',
        });
        store.set('exercises/pec_deck', { name: 'Pec Deck', bodyPart: 'Chest', tags: ['chest'] });
        const list = await mgr.getDefaultExercises();
        const hip = list.find(e => e.name === 'Hip Thrust Machine');
        expect(hip.pattern).toBe('hip-dominant');
        expect(hip.role).toBe('primary');
        expect(hip.progression).toBe('double');
        const pec = list.find(e => e.name === 'Pec Deck');
        expect(pec.pattern).toBeNull(); // null = inferred at read time
        expect(pec).not.toHaveProperty('role');
    });
});

describe('mergeExercisesWithOverrides', () => {
    const defaults = [{ id: 'hip', name: 'Hip Thrust Machine', bodyPart: 'Glutes', tags: ['glutes', 'hamstrings'], pattern: 'hip-dominant' }];

    it('an override with empty tags keeps the built-in tags and pattern', () => {
        const [m] = mgr.mergeExercisesWithOverrides(defaults, [], [{ originalId: 'hip', name: 'Hip Thrust Machine', bodyPart: 'Core', tags: [] }]);
        expect(m.bodyPart).toBe('Core');
        expect(m.tags).toEqual(['glutes', 'hamstrings']);
        expect(m.pattern).toBe('hip-dominant');
        expect(m.isOverridden).toBe(true);
    });

    it('an override with its own tags wins', () => {
        const [m] = mgr.mergeExercisesWithOverrides(defaults, [], [{ originalName: 'hip thrust machine', tags: ['glutes'] }]);
        expect(m.tags).toEqual(['glutes']);
    });

    it("someone's own exercise takes the place of a built-in with the same name", () => {
        const mine = { id: 'c1', name: ' hip thrust machine', bodyPart: 'Legs', isCustom: true };
        const list = mgr.mergeExercisesWithOverrides([...defaults, { id: 'leg', name: 'Leg Press' }], [mine], []);
        expect(list.map(e => e.id)).toEqual(['leg', 'c1']);
        expect(list[1]).toMatchObject({ name: ' hip thrust machine', bodyPart: 'Legs', isCustom: true });
        expect(mgr.mergeExercisesWithOverrides(defaults, [], []).map(e => e.id)).toEqual(['hip']);
    });
});

describe('saves carry pattern through', () => {
    it('a custom exercise stores its pattern', async () => {
        const id = await mgr.saveCustomExercise({ name: 'Reverse Glute-Ham Raise', bodyPart: 'Glutes', equipmentType: 'Machine', tags: ['glutes'], pattern: 'hip-dominant' });
        expect(store.get(`users/${UID}/customExercises/${id}`).pattern).toBe('hip-dominant');
    });

    it('an invalid pattern is dropped (null = infer it), never stored', async () => {
        const id = await mgr.saveCustomExercise({ name: 'Odd One', bodyPart: 'Legs', equipmentType: 'Machine', pattern: 'hinge' });
        expect(store.get(`users/${UID}/customExercises/${id}`).pattern).toBeNull();
    });

    it('a first edit of a built-in writes an override with tags and pattern', async () => {
        const id = await mgr.saveUniversalExercise({
            id: 'back_ext', name: 'Back Extension Machine', bodyPart: 'Back', equipmentType: 'Machine',
            tags: ['lower back', 'glutes'], pattern: 'hip-dominant', isDefault: true,
        }, true);
        const doc = store.get(`users/${UID}/exerciseOverrides/${id}`);
        expect(doc.tags).toEqual(['lower back', 'glutes']);
        expect(doc.pattern).toBe('hip-dominant');
    });
});

describe('validateExerciseData', () => {
    it('keeps a valid pattern, drops an unknown one, normalizes tags', () => {
        expect(validateExerciseData({ name: 'x', pattern: 'calf' }).pattern).toBe('calf');
        expect(validateExerciseData({ name: 'x', pattern: 'Hinge' }).pattern).toBeNull();
        expect(validateExerciseData({ name: 'x' })).not.toHaveProperty('pattern');
        expect(validateExerciseData({ name: 'x', tags: ['Calves', 'calves', ''] }).tags).toEqual(['calves']);
    });
});

// "Standing calf raise still doesn't have anything" (Dec 27, 2026): the search
// was right, but the exercise in the list had lost its other names.
describe('other names (`aka`) reach the list however the exercise is stored', () => {
    const CALF = { name: 'Calf Raise Machine', bodyPart: 'Legs', equipmentType: 'Machine' };
    const aka = ['Standing Calf Raise Machine'];
    const found = async () => mgr.searchExercises(await mgr.getExerciseLibrary(), 'standing calf raise').map(e => e.name);

    it('the library has the name twice and only the second copy has them', async () => {
        store.set('exercises/a_old', { ...CALF, weight: 90 });
        store.set('exercises/b_new', { ...CALF, weight: 50, aka, learn: 1 });
        const list = await mgr.getExerciseLibrary();
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ id: 'a_old', weight: 90, aka, learn: 1 });
        expect(await found()).toEqual([CALF.name]);
    });

    it('their own exercise has the same name and the built-in is hidden', async () => {
        store.set('exercises/calf', { ...CALF, aka });
        store.set(`users/${UID}/customExercises/mine`, { ...CALF, name: 'Calf raise machine' });
        store.set(`users/${UID}/hiddenExercises/calf`, { originalId: 'calf' });
        expect(await found()).toEqual(['Calf raise machine']);
    });

    it('their edited copy, with none or with its own', async () => {
        store.set('exercises/calf', { ...CALF, aka });
        store.set(`users/${UID}/exerciseOverrides/calf`, { ...CALF, originalId: 'calf', aka: [] });
        expect(await found()).toEqual([CALF.name]);
        store.set(`users/${UID}/exerciseOverrides/calf`, { ...CALF, originalId: 'calf', aka: ['Donkey'] });
        expect((await mgr.getExerciseLibrary())[0].aka).toEqual(['Donkey', ...aka]);
    });
});

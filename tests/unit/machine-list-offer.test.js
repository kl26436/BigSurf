// @vitest-environment jsdom
// A machine added before the list knew what it's for has nothing under "Used
// for". Its page offers what the list says now, and adds it only on a tap: an
// exercise someone took off on purpose leaves no trace, so it can't fill itself.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const mock = createFirestoreMock(store);
    // This page saves with updateDoc and arrayUnion; the mock keeps plain values.
    return { ...mock, arrayUnion: (...v) => v, arrayRemove: () => [], deleteField: () => null };
});

import { AppState } from '../../js/core/utils/app-state.js';
import { normalizeFirestoreBrand } from '../../js/core/data/equipment-catalog-helpers.js';
import { addListedExercises, assignExerciseToEquipment, openEquipmentDetail } from '../../js/core/ui/equipment-library-ui.js';

const REF = 'acme/plate-loaded/leg-press-hack';
const VIDEO = 'https://www.youtube.com/watch?v=yyC_u0jyTEs';
const list = (basis) => [normalizeFirestoreBrand({
    slug: 'acme', name: 'Acme',
    lines: [{ name: 'Plate-Loaded', slug: 'plate-loaded', type: 'Plate-Loaded', machines: [{
        id: REF, slug: 'leg-press-hack', name: 'Leg Press Hack', videos: [VIDEO], startingWeight: { status: 'published', lb: 100 },
        uses: [{ exercise: 'Leg Press', pattern: 'knee-dominant', basis }, { exercise: 'Hack Squat Machine', pattern: 'knee-dominant', basis }, { exercise: 'Not Here', basis }],
    }] }],
})];
const KEY = 'users/u1/equipment/';
const save = (id, over = {}) => store.set(KEY + id, {
    name: 'Acme — Leg Press Hack', equipmentType: 'Plate-Loaded', catalogRef: REF, baseWeight: 0,
    lastUsed: '2026-12-20', exerciseTypes: [], exerciseVideos: {}, locations: [], ...over,
});
const page = () => document.getElementById('equipment-library-content').textContent.replace(/\s+/g, ' ');

beforeEach(() => {
    store.clear();
    AppState.currentUser = { uid: 'u1' };
    AppState._cachedEquipment = null;
    AppState.exerciseDatabase = [{ name: 'Leg Press', bodyPart: 'Legs' }, { name: 'Hack Squat Machine', bodyPart: 'Legs' }, { name: 'Calf Raise Machine', bodyPart: 'Legs' }];
    AppState.equipmentCatalog = list('name');
    document.body.innerHTML = '<div id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></div>';
});

describe('a machine from the list with nothing under "Used for"', () => {
    it('offers what the list says, and saves nothing until it is tapped', async () => {
        save('a1');
        const before = JSON.stringify(store.get(`${KEY}a1`));
        await openEquipmentDetail('a1');
        expect(page()).toContain('Add Leg Press and Hack Squat Machine');
        expect(page()).not.toContain('Not Here');
        expect(JSON.stringify(store.get(`${KEY}a1`))).toBe(before);
    });

    it('adds them on a tap, as the list\'s guess, and leaves the weight alone', async () => {
        save('a2');
        await openEquipmentDetail('a2');
        await addListedExercises('a2');
        const doc = store.get(`${KEY}a2`);
        expect(doc.exerciseTypes).toEqual(['Leg Press', 'Hack Squat Machine']);
        expect(doc.listedFor).toEqual(['Leg Press', 'Hack Squat Machine']);
        expect(doc.uses).toBeUndefined();
        expect(doc.exerciseVideos).toEqual({ 'Leg Press': VIDEO, 'Hack Squat Machine': VIDEO });
        expect(doc.baseWeight).toBe(0);
        expect(doc.startingWeight).toBeUndefined();
        expect(doc.lastUsed).toBe('2026-12-20');
        expect(page()).toContain('2 exercises');
        expect(page()).not.toContain('from the machine list');
    });

    it('"+ Add" under Used for picks from the library\'s pictures, and saves the one tapped', async () => {
        save('a5');
        AppState.exerciseDatabase = [{ name: 'Leg Press', bodyPart: 'Legs' }, { name: 'Calf Raise Machine', bodyPart: 'Legs' }];
        await openEquipmentDetail('a5');
        assignExerciseToEquipment('a5');
        document.querySelector('#exercise-pick-sheet [data-pick-exercise="Calf Raise Machine"]').click();
        await vi.waitFor(() => expect(store.get(`${KEY}a5`).exerciseTypes).toEqual(['Calf Raise Machine']));
        expect(document.querySelector('#exercise-pick-sheet.visible')).toBeNull();
    });

    it('keeps what a maker says as looked up, and never replaces uses or a video already there', async () => {
        AppState.equipmentCatalog = list('maker');
        const uses = [{ exercise: 'Calf Raise Machine', pattern: 'calf', basis: 'maker' }];
        save('a3', { uses, exerciseVideos: { 'Leg Press': 'https://a.test/mine' } });
        save('a4');
        for (const id of ['a3', 'a4']) { await openEquipmentDetail(id); await addListedExercises(id); }
        expect(store.get(`${KEY}a3`).uses).toEqual(uses);
        expect(store.get(`${KEY}a3`).exerciseVideos['Leg Press']).toBe('https://a.test/mine');
        expect(store.get(`${KEY}a4`).uses).toHaveLength(3);
    });
});

describe('everything else stays as it was', () => {
    it('offers nothing on a machine with an exercise, one of a maker not in the list with a name that says nothing, or one the list says nothing about', async () => {
        save('b1', { exerciseTypes: ['Calf Raise Machine'] });
        save('b2', { catalogRef: null, name: 'Blue one', brand: 'Other Maker' });
        save('b3', { catalogRef: 'acme/plate-loaded/gone' });
        for (const id of ['b1', 'b2', 'b3']) {
            await openEquipmentDetail(id);
            expect(page()).not.toContain('Add Leg Press');
            const before = JSON.stringify(store.get(KEY + id));
            await addListedExercises(id);
            expect(JSON.stringify(store.get(KEY + id))).toBe(before);
        }
        await openEquipmentDetail('b2');
        expect(page()).toContain('No exercises yet');
    });
});

// @vitest-environment jsdom
// Dec 2026 four-fixes PR 3: a machine's name and id move together. Several
// screens changed only the name, so a row pointed at two machines and history
// blended them. Real modules: equipment-row (pure), the workout manager over
// the in-memory Firestore, the shared picker, and the history editor.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { setRowEquipment, reconcileRowEquipment, machinesNamed } = await import('../../js/core/data/equipment-row.js');
const { FirebaseWorkoutManager } = await import('../../js/core/data/firebase-workout-manager.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const { __testing: history } = await import('../../js/core/workout/edit-history-inline.js');

Element.prototype.scrollIntoView = () => {};

const A = { id: 'eq_a', name: 'Panatta Convergent Lat Pulldown' };
const B = { id: 'eq_b', name: 'Newtech High Row' };
const SMITH_1 = { id: 'eq_s1', name: 'Smith Machine' };
const SMITH_2 = { id: 'eq_s2', name: 'Smith Machine' };
const RENAMED = { id: 'eq_r', name: 'Arsenal Linear Leg Press', aliases: ['Leg Press Machine'] };
const DOCS = [A, B, SMITH_1, SMITH_2, RENAMED];

describe('setRowEquipment', () => {
    it('switching machine A to B gives B\'s id', () => {
        const row = { name: 'Lat Pulldown', equipment: A.name, equipmentId: A.id };
        expect(setRowEquipment(row, { name: B.name, id: B.id }, DOCS)).toMatchObject({ equipment: B.name, equipmentId: B.id });
    });

    it('with no id, looks the name up — and drops the old id when it can\'t say', () => {
        const row = { equipment: A.name, equipmentId: A.id };
        expect(setRowEquipment(row, { name: B.name }, DOCS).equipmentId).toBe(B.id);
        const shared = setRowEquipment(row, { name: 'Smith Machine' }, DOCS);
        expect(shared.equipment).toBe('Smith Machine');
        expect(shared).not.toHaveProperty('equipmentId');
    });

    it('two machines sharing a name: the picked one\'s id is kept', () => {
        const row = setRowEquipment({}, { name: 'Smith Machine', id: SMITH_2.id }, DOCS);
        expect(row.equipmentId).toBe(SMITH_2.id);
    });

    it('an empty name clears both', () => {
        const row = setRowEquipment({ name: 'Squat', equipment: A.name, equipmentId: A.id }, { name: '' }, DOCS);
        expect(row.equipment).toBeNull();
        expect(row).not.toHaveProperty('equipmentId');
        expect(row.name).toBe('Squat');
    });

    it('never mutates the row it was given', () => {
        const row = { equipment: A.name, equipmentId: A.id };
        setRowEquipment(row, { name: B.name, id: B.id }, DOCS);
        expect(row).toEqual({ equipment: A.name, equipmentId: A.id });
    });
});

describe('reconcileRowEquipment (the repair rule)', () => {
    it('the name matches its own machine → left alone (keeps a same-name choice)', () => {
        const row = { equipment: 'Smith Machine', equipmentId: SMITH_2.id };
        expect(reconcileRowEquipment(row, DOCS)).toBe(row);
    });

    it('the name matches exactly one other machine → that machine\'s id', () => {
        // The split row the post-workout sync made: name says B, id says A.
        expect(reconcileRowEquipment({ equipment: B.name, equipmentId: A.id }, DOCS).equipmentId).toBe(B.id);
    });

    it('several machines, none its id → the id is removed', () => {
        const out = reconcileRowEquipment({ equipment: 'Smith Machine', equipmentId: A.id }, DOCS);
        expect(out.equipment).toBe('Smith Machine');
        expect(out).not.toHaveProperty('equipmentId');
    });

    it('a renamed machine keeps its id (old name, good id)', () => {
        const renamedNoAlias = { id: 'eq_old', name: 'Hammer Strength Iso Row' };
        const row = { equipment: 'Iso Row (old name)', equipmentId: renamedNoAlias.id };
        expect(reconcileRowEquipment(row, [...DOCS, renamedNoAlias])).toBe(row);
    });

    it('an old name kept as an alias still counts as its own machine', () => {
        const row = { equipment: 'Leg Press Machine', equipmentId: RENAMED.id };
        expect(reconcileRowEquipment(row, DOCS)).toBe(row);
    });

    it('no id yet → stamps one only when the name is unique', () => {
        expect(reconcileRowEquipment({ equipment: B.name }, DOCS).equipmentId).toBe(B.id);
        expect(reconcileRowEquipment({ equipment: 'Smith Machine' }, DOCS)).not.toHaveProperty('equipmentId');
    });

    it('exact names and aliases only — a near name is not a match', () => {
        const row = { equipment: 'Newtech High Rows', equipmentId: A.id };
        expect(reconcileRowEquipment(row, DOCS)).toBe(row);
        expect(machinesNamed('Newtech High Rows', DOCS)).toEqual([]);
    });

    it('saving with no equipment list loaded changes nothing', () => {
        const row = { equipment: B.name, equipmentId: A.id };
        expect(reconcileRowEquipment(row, [])).toBe(row);
        expect(reconcileRowEquipment(row, undefined)).toBe(row);
    });
});

describe('the workout manager repairs rows on both saves', () => {
    const UID = 'pr3-user';
    let mgr;
    beforeEach(() => {
        store.clear();
        AppState.currentUser = { uid: UID };
        AppState._cachedEquipment = DOCS;
        mgr = new FirebaseWorkoutManager(AppState);
    });

    it('saveWorkoutTemplate fixes a split row and stamps a unique name', async () => {
        await mgr.saveWorkoutTemplate({
            id: 'pull', name: 'Pull day',
            exercises: [
                { name: 'Lat Pulldown', equipment: B.name, equipmentId: A.id },
                { name: 'Row', equipment: B.name },
            ],
        });
        const saved = store.get(`users/${UID}/workoutTemplates/pull`);
        expect(saved.exercises.map(e => e.equipmentId)).toEqual([B.id, B.id]);
    });

    it('updateWorkoutTemplate does the same (it stamped nothing before)', async () => {
        await mgr.updateWorkoutTemplate('pull', {
            exercises: [{ name: 'Lat Pulldown', equipment: B.name, equipmentId: A.id }],
        });
        expect(store.get(`users/${UID}/workoutTemplates/pull`).exercises[0].equipmentId).toBe(B.id);
    });

    it('an update without exercises leaves them alone', async () => {
        await mgr.updateWorkoutTemplate('pull', { archived: true });
        expect(store.get(`users/${UID}/workoutTemplates/pull`)).not.toHaveProperty('exercises');
    });
});

describe('the shared picker hands back the id', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        AppState.currentUser = { uid: 'u1' };
        AppState.savedData = {};
        AppState._cachedEquipment = [SMITH_1, SMITH_2];
    });

    it('each row carries its machine\'s id, so two Smiths are told apart', async () => {
        await aw.openSharedEquipmentSheet({ exerciseName: 'Smith Bench', currentEquipment: null, onSelect: () => {} });
        const rows = [...document.querySelectorAll('.js-row[onclick^="awSharedSelectEquipment"]')]
            .map(r => r.getAttribute('onclick'));
        expect(rows).toContain(`awSharedSelectEquipment('Smith Machine', 'eq_s1')`);
        expect(rows).toContain(`awSharedSelectEquipment('Smith Machine', 'eq_s2')`);
        aw.awSharedCancelEquipment();
    });

    it('onSelect gets (name, id); None gets no id', async () => {
        const picks = [];
        await aw.openSharedEquipmentSheet({ exerciseName: 'Smith Bench', onSelect: (n, id) => picks.push([n, id]) });
        await aw.awSharedSelectEquipment('Smith Machine', 'eq_s2');
        await aw.openSharedEquipmentSheet({ exerciseName: 'Smith Bench', onSelect: (n, id) => picks.push([n, id]) });
        await aw.awSharedSelectEquipment('', 'eq_s2');
        expect(picks).toEqual([['Smith Machine', 'eq_s2'], ['', null]]);
    });
});

describe('the history editor keeps ids', () => {
    const workout = {
        workoutType: 'Pull day', date: '2026-11-04',
        exerciseNames: { exercise_0: 'Lat Pulldown' },
        exercises: { exercise_0: { name: 'Lat Pulldown', equipment: B.name, equipmentId: B.id, sets: [{ reps: 8, weight: 200 }] } },
        originalWorkout: { exercises: [{ name: 'Lat Pulldown', machine: 'Lat Pulldown', equipment: A.name, equipmentId: A.id }] },
    };

    it('loads the id with the exercise and writes it back in both places', () => {
        const state = history.buildEditStateFromWorkout('w1', workout);
        expect(state.exercises.exercise_0.equipmentId).toBe(B.id);
        const patch = history.deriveSavePayload(state);
        expect(patch.exercises.exercise_0.equipmentId).toBe(B.id);
        expect(patch.originalWorkout.exercises[0]).toMatchObject({ equipment: B.name, equipmentId: B.id });
    });

    it('an exercise with no machine saves no id', () => {
        const bare = { ...workout, exercises: { exercise_0: { name: 'Lat Pulldown', sets: [] } }, originalWorkout: null };
        const state = history.buildEditStateFromWorkout('w2', bare);
        const patch = history.deriveSavePayload(state);
        expect(patch.exercises.exercise_0).not.toHaveProperty('equipmentId');
    });
});

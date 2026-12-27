// @vitest-environment jsdom
// Dec 2026 four-fixes PR 4: one day's machine stopped rewriting the saved
// workout. The old post-workout sync matched rows BY POSITION: reordering
// swapped two rows' machines, and Leg Extension done in the Leg Press slot
// put Leg Press on the leg extension machine (Kevin's Nov 10 Leg Day).
// Now the summary lists real changes, matched by exercise name, with
// "Use from now on". Real modules over the in-memory Firestore.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { machineChanges, completedTemplateRows } = await import('../../js/core/data/equipment-row.js');
const { exerciseKeysInOrder } = await import('../../js/core/utils/template-helpers.js');
const session = await import('../../js/core/workout/workout-session.js');

const PRESS = { id: 'eq_press', name: 'Arsenal Linear Leg Press' };
const EXT = { id: 'eq_ext', name: 'Panatta Monolith — Leg Extension' };
const PANATTA = { id: 'eq_lat', name: 'Panatta Convergent Lat Pulldown' };
const HIGH_ROW = { id: 'eq_row', name: 'Newtech High Row' };

const legDay = {
    id: 'leg_day', name: 'Leg Day — Strength',
    exercises: [
        { name: 'Leg Press', machine: 'Leg Press', equipment: PRESS.name, equipmentId: PRESS.id, sets: 3, reps: 10 },
        { name: 'Leg Extension', machine: 'Leg Extension', equipment: EXT.name, equipmentId: EXT.id, sets: 3, reps: 12 },
    ],
};

/** A finished workout in the saved shape: exercise_N + exerciseNames. */
function done(rows) {
    const exercises = {};
    const exerciseNames = {};
    rows.forEach(([name, eq], i) => {
        exercises[`exercise_${i}`] = { name, equipment: eq?.name || null, equipmentId: eq?.id || null, sets: [{ reps: 10, weight: 100, completed: true }] };
        exerciseNames[`exercise_${i}`] = name;
    });
    return { templateId: 'leg_day', workoutType: 'Leg Day — Strength', exercises, exerciseNames };
}

describe('machineChanges', () => {
    it('reordering reports no changes', () => {
        expect(machineChanges(done([['Leg Extension', EXT], ['Leg Press', PRESS]]), legDay)).toEqual([]);
    });

    it('Leg Extension done in the Leg Press slot reports none', () => {
        const w = done([['Leg Extension', EXT], ['Leg Extension', EXT]]);
        expect(machineChanges(w, legDay)).toEqual([]);
        // …and with Leg Press skipped entirely, still nothing to change.
        expect(machineChanges(done([['Leg Extension', EXT]]), legDay)).toEqual([]);
    });

    it('a real switch reports one, by exercise name', () => {
        const pull = { exercises: [{ name: 'Lat Pulldown', equipment: PANATTA.name, equipmentId: PANATTA.id }] };
        const w = done([['Lat Pulldown', HIGH_ROW]]);
        expect(machineChanges(w, pull)).toEqual([{
            index: 0, exercise: 'Lat Pulldown',
            from: { name: PANATTA.name, id: PANATTA.id },
            to: { name: HIGH_ROW.name, id: HIGH_ROW.id },
        }]);
    });

    it('an alternate listed on the row reports none', () => {
        const pull = { exercises: [{ name: 'Lat Pulldown', equipment: PANATTA.name, alternates: [{ name: 'Lat Pulldown', equipment: HIGH_ROW.name, equipmentId: HIGH_ROW.id }] }] };
        expect(machineChanges(done([['Lat Pulldown', HIGH_ROW]]), pull)).toEqual([]);
    });

    it('the same machine (id, or name when ids are missing) reports none', () => {
        expect(machineChanges(done([['Leg Press', PRESS], ['Leg Extension', EXT]]), legDay)).toEqual([]);
        expect(machineChanges(done([['Leg Press', { name: 'arsenal linear  leg press' }]]), legDay)).toEqual([]);
    });

    it('an exercise saved twice is skipped, and so is one done twice', () => {
        const twice = { exercises: [{ name: 'Cable Fly', equipment: 'A' }, { name: 'Cable Fly', equipment: 'B' }] };
        expect(machineChanges(done([['Cable Fly', HIGH_ROW]]), twice)).toEqual([]);
        const pull = { exercises: [{ name: 'Lat Pulldown', equipment: PANATTA.name }] };
        expect(machineChanges(done([['Lat Pulldown', HIGH_ROW], ['Lat Pulldown', PANATTA]]), pull)).toEqual([]);
    });

    it('a row with no machine yet, done on one, is offered', () => {
        const bare = { exercises: [{ name: 'Lat Pulldown' }] };
        expect(machineChanges(done([['Lat Pulldown', HIGH_ROW]]), bare)).toHaveLength(1);
    });

    it('no machine logged today is not a change', () => {
        expect(machineChanges(done([['Leg Press', null]]), legDay)).toEqual([]);
    });
});

describe('completedTemplateRows (Update workout / Save as new / Save as workout)', () => {
    it('11 exercises keep their order (exercise_10 after exercise_9)', () => {
        const names = Array.from({ length: 11 }, (_, i) => `Exercise ${i + 1}`);
        const w = done(names.map(n => [n, null]));
        expect(exerciseKeysInOrder(w.exercises).slice(-3)).toEqual(['exercise_8', 'exercise_9', 'exercise_10']);
        expect(completedTemplateRows(w).map(r => r.name)).toEqual(names);
    });

    it('saves the logged machine with ITS id, not the plan slot\'s', () => {
        const w = done([['Lat Pulldown', HIGH_ROW]]);
        w.originalWorkout = { exercises: [{ name: 'Lat Pulldown', equipment: PANATTA.name, equipmentId: PANATTA.id, sets: 3 }] };
        expect(completedTemplateRows(w)[0]).toMatchObject({ equipment: HIGH_ROW.name, equipmentId: HIGH_ROW.id });
    });

    it('nothing logged on a slot keeps the plan\'s machine and id', () => {
        const w = done([['Lat Pulldown', null]]);
        w.originalWorkout = { exercises: [{ name: 'Lat Pulldown', equipment: PANATTA.name, equipmentId: PANATTA.id, sets: 3 }] };
        expect(completedTemplateRows(w)[0]).toMatchObject({ equipment: PANATTA.name, equipmentId: PANATTA.id });
    });
});

describe('finishing no longer rewrites the saved workout', () => {
    it('the position-matched sync is gone from completion', () => {
        const src = fs.readFileSync('js/core/workout/workout-session.js', 'utf8');
        expect(src).not.toMatch(/syncEquipmentToTemplate\s*\(/);
    });
});

describe('Workout complete: "Use from now on"', () => {
    const UID = 'pr4-user';
    const pull = {
        id: 'pull', name: 'Pull day',
        exercises: [
            { name: 'Lat Pulldown', machine: 'Lat Pulldown', equipment: PANATTA.name, equipmentId: PANATTA.id, sets: 3, reps: 10 },
            { name: 'Seated Row', machine: 'Seated Row', equipment: HIGH_ROW.name, equipmentId: HIGH_ROW.id, sets: 3, reps: 10 },
        ],
    };
    const finished = () => {
        const w = done([['Seated Row', HIGH_ROW], ['Lat Pulldown', HIGH_ROW]]); // reordered + one real switch
        return { ...w, templateId: 'pull', workoutType: 'Pull day' };
    };

    beforeEach(() => {
        store.clear();
        document.body.innerHTML = '<div id="workout-completion-modal" class="modal"><div id="workout-completion-content"></div></div>';
        AppState.currentUser = { uid: UID };
        AppState._cachedEquipment = [PANATTA, HIGH_ROW, PRESS, EXT];
        AppState.workoutPlans = [JSON.parse(JSON.stringify(pull))];
        store.set(`users/${UID}/workoutTemplates/pull`, JSON.parse(JSON.stringify(pull)));
    });

    it('shows one line for the real change, none for the reorder', () => {
        session.showWorkoutSummary(finished(), []);
        const lines = [...document.querySelectorAll('.completion-machine-change__text')].map(e => e.textContent.trim());
        expect(lines).toEqual(['Lat Pulldown: used Newtech High Row today.']);
    });

    it('doing nothing leaves the saved workout on the usual machine', () => {
        session.showWorkoutSummary(finished(), []);
        expect(store.get(`users/${UID}/workoutTemplates/pull`).exercises[0]).toMatchObject({ equipment: PANATTA.name, equipmentId: PANATTA.id });
    });

    it('the button moves that one row — name and id — and nothing else', async () => {
        session.showWorkoutSummary(finished(), []);
        document.querySelector('[data-use-machine="0"]').click();
        await vi.waitFor(() => {
            expect(document.querySelector('.completion-machine-change').textContent).toContain('now uses Newtech High Row');
        });
        const saved = store.get(`users/${UID}/workoutTemplates/pull`).exercises;
        expect(saved[0]).toMatchObject({ name: 'Lat Pulldown', equipment: HIGH_ROW.name, equipmentId: HIGH_ROW.id, sets: 3 });
        expect(saved[1]).toMatchObject({ name: 'Seated Row', equipment: HIGH_ROW.name, equipmentId: HIGH_ROW.id });
        expect(AppState.workoutPlans[0].exercises[0].equipmentId).toBe(HIGH_ROW.id);
    });

    it('finds the row by name again, even if the saved workout was reordered since', async () => {
        const moved = { ...pull, exercises: [pull.exercises[1], pull.exercises[0]] };
        store.set(`users/${UID}/workoutTemplates/pull`, JSON.parse(JSON.stringify(moved)));
        const ok = await session.useMachineFromNowOn('pull', { exercise: 'Lat Pulldown', to: { name: HIGH_ROW.name, id: HIGH_ROW.id } });
        expect(ok).toBe(true);
        const saved = store.get(`users/${UID}/workoutTemplates/pull`).exercises;
        expect(saved.map(r => r.name)).toEqual(['Seated Row', 'Lat Pulldown']);
        expect(saved[1].equipmentId).toBe(HIGH_ROW.id);
    });

    it('built-in starters get no lines', () => {
        session.showWorkoutSummary({ ...finished(), templateIsDefault: true }, []);
        expect(document.querySelector('.completion-machine-changes')).toBeNull();
    });
});

describe('Update workout during a workout (updateExistingTemplate)', () => {
    const UID = 'pr4-update';
    beforeEach(() => {
        store.clear();
        AppState.currentUser = { uid: UID };
        AppState._cachedEquipment = [PANATTA, HIGH_ROW];
        const pull = { id: 'pull', name: 'Pull day', exercises: [{ name: 'Lat Pulldown', machine: 'Lat Pulldown', equipment: PANATTA.name, equipmentId: PANATTA.id, sets: 3, reps: 10 }] };
        AppState.workoutPlans = [pull];
        store.set(`users/${UID}/workoutTemplates/pull`, JSON.parse(JSON.stringify(pull)));
    });

    it('saves the new machine\'s id instead of deleting it', async () => {
        await session.updateExistingTemplate({
            templateId: 'pull', workoutType: 'Pull day',
            exercises: { exercise_0: { equipment: HIGH_ROW.name, equipmentId: HIGH_ROW.id, sets: [{ reps: 10, weight: 120, completed: true }] } },
            exerciseNames: { exercise_0: 'Lat Pulldown' },
            originalWorkout: { exercises: [{ name: 'Lat Pulldown', machine: 'Lat Pulldown', equipment: PANATTA.name, equipmentId: PANATTA.id, sets: 3, reps: 10 }] },
        });
        expect(store.get(`users/${UID}/workoutTemplates/pull`).exercises[0]).toMatchObject({ equipment: HIGH_ROW.name, equipmentId: HIGH_ROW.id });
    });
});

describe('exercise 10 never loads before exercise 2 where the order is saved', () => {
    const eleven = () => Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`exercise_${i}`, { name: `Exercise ${i + 1}`, sets: [] }]));
    const names = Array.from({ length: 11 }, (_, i) => `Exercise ${i + 1}`);

    it('normalizeExercisesToArray (the workout editor and "Use from now on" save this)', async () => {
        const { normalizeExercisesToArray } = await import('../../js/core/utils/template-helpers.js');
        expect(normalizeExercisesToArray(eleven()).map(e => e.name)).toEqual(names);
    });

    it('normalizeWorkoutToTemplate with no plan copy (history → Save as workout)', async () => {
        const { normalizeWorkoutToTemplate } = await import('../../js/core/utils/template-helpers.js');
        expect(normalizeWorkoutToTemplate({ workoutType: 'Big day', exercises: eleven() }).exercises.map(e => e.name)).toEqual(names);
    });

    it('a saved workout stored as exercise_N reads back in order', async () => {
        store.clear();
        AppState.currentUser = { uid: 'order-user' };
        store.set('users/order-user/workoutTemplates/big', { name: 'Big day', exercises: eleven() });
        const { FirebaseWorkoutManager } = await import('../../js/core/data/firebase-workout-manager.js');
        const list = await new FirebaseWorkoutManager(AppState).getUserWorkoutTemplates();
        expect(list.find(t => t.id === 'big').exercises.map(e => e.name)).toEqual(names);
    });

    it('no alphabetical exercise-key sort is left in the app', () => {
        const files = ['js/core/utils/template-helpers.js', 'js/core/data/firebase-workout-manager.js', 'js/core/ui/template-selection.js', 'js/core/workout/workout-session.js'];
        for (const f of files) expect(fs.readFileSync(f, 'utf8')).not.toMatch(/Object\.keys\([\w.?]*exercises[\w.?]*\)\s*\.sort\(\)/);
    });
});

// @vitest-environment jsdom
// Other names for an exercise: both searches find them, and a folded
// exercise's saved data moves to the kept name without touching machines.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import seed from '../../data/exercises.json';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { nameMatches } = await import('../../js/core/features/exercise-taxonomy.js');
const { FirebaseWorkoutManager } = await import('../../js/core/data/firebase-workout-manager.js');
const { filterAddExerciseList } = await import('../../js/core/workout/active-workout-ui.js');
const { AppState } = await import('../../js/core/utils/app-state.js');
const { filterLibraryExercises, toLibraryRow } = await import('../../js/core/ui/exercise-manager-ui.js');
const { planNameMoves } = await import('../../scripts/lib/exercise-name-moves.mjs');

const mgr = new FirebaseWorkoutManager({ currentUser: { uid: 'u1' }, globalUnit: 'lbs' });
const addList = (q) => mgr.searchExercises(seed, q).map(e => e.name);
const liftSheet = (q) => filterAddExerciseList(seed, 'All', q).map(e => e.name);
const library = (q) => filterLibraryExercises(seed.map(toLibraryRow), { search: q }).map(e => e.name);

describe('search', () => {
    it.each([['add-exercise list', addList], ['exercise library', library], ['add list while lifting', liftSheet]])('%s finds other names', (_, search) => {
        expect(search('standing calf raise')).toEqual(['Calf Raise Machine']);
        expect(search('converging')).toEqual(['Seated Chest Press']);
        expect(search('knee tuck')).toEqual(['Hanging Leg Raise']);
    });
    it.each([['add-exercise list', addList], ['exercise library', library], ['add list while lifting', liftSheet]])('%s ignores hyphens, spaces and apostrophes', (_, search) => {
        expect(search('push up')).toEqual(expect.arrayContaining(['Push-Up', 'Incline Push-Up', 'Diamond Push-Up']));
        expect(search('pullup')).toContain('Pull-Up');
        for (const q of ['captains chair', "captain's chair", 'captain\u2019s chair']) expect(search(q)).toEqual(["Captain's Chair Leg Raise"]);
    });
    // Dec 27: "nothing comes up for smith bench press"
    it.each([['add-exercise list', addList], ['exercise library', library], ['add list while lifting', liftSheet]])('%s finds a name when a word is left out or out of order', (_, search) => {
        expect(search('smith bench press')).toEqual(['Smith Machine Bench Press', 'Smith Machine Incline Bench Press']);
        expect(search('press bench smith')).toEqual(['Smith Machine Bench Press', 'Smith Machine Incline Bench Press']);
        expect(search('smith bench deadlift')).toEqual([]);
    });
    it('still finds by body part and equipment, and an empty search shows everything', () => {
        expect(addList('kettlebell')).toContain('Kettlebell Swing');
        expect(addList('chest').length).toBeGreaterThan(10);
        expect(addList('')).toHaveLength(seed.filter(e => !e.extra).length);
        expect(nameMatches({ name: 'Leg Press' }, 'xyz')).toBe(false);
    });
});

describe('less common exercises', () => {
    const list = [{ name: 'Lateral Raise', bodyPart: 'Shoulders' }, { name: 'Side-Lying Lateral Raise', bodyPart: 'Shoulders', extra: true }];
    const names = (l) => l.map(e => e.name);
    const browse = {
        'add-exercise list': (q) => names(mgrWith().searchExercises(list, q)),
        'exercise library': (q) => names(filterLibraryExercises(list.map(toLibraryRow), { search: q, done: new Set((AppState.workouts || []).flatMap(w => Object.values(w.exerciseNames)).map(n => n.toLowerCase())) })),
        'add list while lifting': (q) => names(filterAddExerciseList(list, 'All', q)),
    };
    const mgrWith = () => new FirebaseWorkoutManager(AppState);
    beforeEach(() => { AppState.workouts = []; });
    it.each(Object.keys(browse))('%s hides them until someone searches or has done one', (where) => {
        expect(browse[where]('')).toEqual(['Lateral Raise']);
        expect(browse[where]('lateral')).toEqual(names(list));
        AppState.workouts = [{ exerciseNames: { exercise_0: 'Side-Lying Lateral Raise' } }];
        expect(browse[where]('')).toEqual(names(list));
    });
    it('asking for more shows them all', () => {
        expect(names(mgr.searchExercises(list, '', { all: true }))).toEqual(names(list));
        expect(names(filterLibraryExercises(list.map(toLibraryRow), { all: true }))).toEqual(names(list));
    });
    it('the live library passes their labels through', async () => {
        store.clear();
        store.set('exercises/x', { name: 'Zottman Curl', bodyPart: 'Arms', extra: true, addOn: 'also', like: 'Dumbbell Bicep Curls' });
        expect((await mgr.getDefaultExercises())[0]).toMatchObject({ extra: true, addOn: 'also', like: 'Dumbbell Bicep Curls' });
    });
});

describe('the live library', () => {
    beforeEach(() => store.clear());
    it('passes the labels through, keeps a weight of 0, and hides a folded exercise', async () => {
        store.set('exercises/a', { name: 'Push-Up', bodyPart: 'Chest', weight: 0, learn: 1, joints: ['wrist'], aka: ['Press-Up'], setup: 'bar' });
        store.set('exercises/b', { name: 'Converging Chest Press', bodyPart: 'Chest', retiredInto: 'Seated Chest Press' });
        store.set('exercises/c', { name: 'Leg Press', bodyPart: 'Legs' });
        const list = await mgr.getDefaultExercises();
        expect(list.map(e => e.name)).toEqual(['Push-Up', 'Leg Press']);
        expect(list[0]).toMatchObject({ weight: 0, learn: 1, joints: ['wrist'], aka: ['Press-Up'], setup: 'bar' });
        expect(list[1].weight).toBe(50);
        expect(list[1]).not.toHaveProperty('aka');
    });
});

describe('moving saved data to the kept name', () => {
    const OLD = 'Converging Chest Press';
    const NEW = 'Seated Chest Press';
    const data = () => ({
        workouts: [{
            id: 'w1', date: '2026-10-01', exerciseNames: { exercise_0: OLD, exercise_1: 'Pec Deck' },
            exercises: { exercise_0: { name: OLD, equipment: OLD, sets: [{ reps: 8, weight: 100 }], notes: 'n' }, exercise_1: { name: 'Pec Deck', sets: [] } },
            originalWorkout: { name: 'Push', exercises: [{ machine: OLD, sets: 3 }, null] },
            initialTemplateSnapshot: { exercises: [{ machine: OLD, name: OLD }] },
        }, { id: 'w2', exerciseNames: { exercise_0: 'Leg Press' }, exercises: { exercise_0: { name: 'Leg Press' } } }],
        workoutTemplates: [{ id: 't1', name: 'Push', exercises: [{ machine: OLD, equipment: OLD, sets: 3 }] }],
        equipment: [
            { id: 'e1', name: OLD, function: 'Chest Press', exerciseTypes: [NEW, OLD], exerciseSettings: { [OLD]: [{ label: 'Seat', value: '4' }] } },
            { id: 'e2', name: 'Hoist Chest Press', exerciseTypes: ['Hanging Leg Raise / Cable Knee Tuck', NEW] },
        ],
        stats: [{ id: 'personalRecords', exercisePRs: { [OLD]: { eq: { maxWeight: { weight: 100 } } } } }],
    });
    it('moves every place an exercise name is kept, and leaves machines and sets alone', () => {
        const { writes } = planNameMoves(data());
        const of = (c) => writes.find(w => w.collection === c).patch;
        expect(writes.map(w => `${w.collection}/${w.id}`)).toEqual(['workouts/w1', 'workoutTemplates/t1', 'equipment/e1', 'stats/personalRecords']);
        expect(of('workouts').exerciseNames).toEqual({ exercise_0: NEW, exercise_1: 'Pec Deck' });
        expect(of('workouts').exercises.exercise_0).toEqual({ name: NEW, equipment: OLD, sets: [{ reps: 8, weight: 100 }], notes: 'n' });
        expect(of('workouts').originalWorkout).toEqual({ name: 'Push', exercises: [{ machine: NEW, sets: 3 }, null] });
        expect(of('workoutTemplates').exercises[0]).toEqual({ machine: NEW, equipment: OLD, sets: 3 });
        expect(of('equipment')).toEqual({ exerciseTypes: [NEW], exerciseSettings: { [NEW]: [{ label: 'Seat', value: '4' }] } });
        expect(Object.keys(of('stats').exercisePRs)).toEqual([NEW]);
        expect(writes[0].before.exerciseNames.exercise_0).toBe(OLD);
    });
    it('points out a link that never fitted, and records it can\'t join', () => {
        const d = data();
        d.stats[0].exercisePRs[NEW] = { eq2: {} };
        const { writes, look } = planNameMoves(d);
        expect(look).toHaveLength(2);
        expect(look[0]).toMatch(/Hoist Chest Press.*Remove that link by hand/);
        expect(look[1]).toMatch(/Rebuild PRs/);
        expect(writes.some(w => w.collection === 'stats' || w.id === 'e2')).toBe(false);
    });
    it('a second run has nothing to do', () => {
        const d = data();
        for (const w of planNameMoves(d).writes) Object.assign(d[w.collection].find(x => x.id === w.id), w.patch);
        expect(planNameMoves(d).writes).toEqual([]);
    });
});

describe('the lift screen', () => {
    it('a seated dip machine has its own weight; a dip and a captain\'s chair use the body\'s', async () => {
        const { AppState } = await import('../../js/core/utils/app-state.js');
        const aw = await import('../../js/core/workout/active-workout-ui.js');
        Element.prototype.scrollIntoView = () => {};
        const total = (name) => {
            document.body.innerHTML = '<div id="active-workout"></div>';
            const sets = [{ reps: 10, weight: 50, completed: true }];
            Object.assign(AppState, {
                currentUser: { uid: 'u1' }, exerciseUnits: {}, globalUnit: 'lbs', workoutStartTime: new Date(), currentSessionBodyWeightLbs: 180, _cachedEquipment: [],
                currentWorkout: { name: 'Arms', exercises: [{ name, machine: name, sets: 1, reps: 10 }] },
                savedData: { workoutType: 'Arms', date: '2026-12-27', exercises: { exercise_0: { sets } } },
            });
            aw.renderAll();
            return /180/.test(document.getElementById('active-workout').textContent);
        };
        expect([total('Seated Dip Machine'), total('Chest Dip'), total("Captain's Chair Leg Raise")]).toEqual([false, true, true]);
    });
});

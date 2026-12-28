// @vitest-environment jsdom
// "When I search in the exercises page nothing comes up for smith bench press,
// even though it's listed on my workout" (Dec 27, 2026). Two causes: the search
// wanted the typed words as one unbroken piece, and a name that's only in a
// saved workout or the log was never in the list being searched.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map(), showExerciseDetail: vi.fn(), back: false }));
vi.mock('../../js/core/data/firebase-config.js', async () => ({
    ...(await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store),
    arrayUnion: (...v) => ({ __arrayUnion: v }), arrayRemove: (...v) => ({ __arrayRemove: v }), deleteField: () => ({ __delete: true }),
}));
vi.mock('../../js/core/ui/navigation.js', async (importOriginal) => ({ ...(await importOriginal()), navigateBack: vi.fn(), isGoingBack: () => h.back, showExerciseDetail: h.showExerciseDetail }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const ui = await import('../../js/core/ui/exercise-manager-ui.js');
const { usedOutsideLibrary, loggedExercises } = await import('../../js/core/features/used-exercises.js');
const { FirebaseWorkoutManager } = await import('../../js/core/data/firebase-workout-manager.js');
const { filterAddExerciseList } = await import('../../js/core/workout/active-workout-ui.js');

const { muscleKey } = await import('../../js/core/features/muscle-map.js');
const LIBRARY = [
    { id: 'a', name: 'Seated Chest Press', bodyPart: 'Chest', equipmentType: 'Machine' },
    { id: 'b', name: 'Bench Press', bodyPart: 'Chest', equipmentType: 'Barbell' },
    { id: 'c', name: 'Hanging Leg Raise', bodyPart: 'Core', equipmentType: 'Bodyweight', aka: ['Old Leg Raise'] },
];
const SMITH = { id: 's', name: 'Smith Machine Bench Press', bodyPart: 'Chest', equipmentType: 'Machine' };
const TEMPLATES = [
    { id: 'push', name: 'Push', exercises: [{ machine: 'Smith Machine Bench Press', bodyPart: 'Chest' }, { name: 'bench press' }, { name: '45 Degree Linear Row' }] },
    { id: 'old', name: 'Old', archived: true, exercises: [{ name: 'Forgotten Thing' }] },
];
const LOG = [{ date: '2026-10-01', exerciseNames: { exercise_0: 'MaxPump Evolution — Standing Lateral Raise & Fly', exercise_1: 'Old Leg Raise' }, exercises: { exercise_0: { sets: [] }, exercise_1: { sets: [{ reps: 10, completed: true }] } } }];
const names = (list) => list.map(r => r.name);

describe('"smith bench press" finds Smith Machine Bench Press on every list', () => {
    const lib = [...LIBRARY, SMITH];
    it('the Exercises page', () => {
        expect(names(ui.filterLibraryExercises(lib.map(ui.toLibraryRow), { search: 'smith bench press' }))).toEqual([SMITH.name]);
    });
    it('the workout editor', () => {
        expect(names(new FirebaseWorkoutManager(AppState).searchExercises(lib, 'smith bench press'))).toEqual([SMITH.name]);
    });
    it('adding one while you lift', () => {
        expect(names(filterAddExerciseList(lib, 'All', 'smith bench press'))).toEqual([SMITH.name]);
    });
});

describe('exercises that are only in your workouts', () => {
    it('come from saved workouts and the log, once, without the ones the list already has', () => {
        const used = usedOutsideLibrary(LIBRARY, TEMPLATES, [...LOG, { exercises: { exercise_0: { name: 'smith machine bench press' } } }]);
        expect(used.map(u => [u.name, u.usedIn])).toEqual([
            ['Smith Machine Bench Press', 'workout'], ['45 Degree Linear Row', 'workout'], ['MaxPump Evolution — Standing Lateral Raise & Fly', 'log'],
        ]);
        expect(usedOutsideLibrary([...LIBRARY, SMITH], TEMPLATES, []).map(u => u.name)).toEqual(['45 Degree Linear Row']);
        expect(usedOutsideLibrary(null, null, null)).toEqual([]);
    });

    it('leaves out what was only in a cancelled workout', () => {
        const log = [{ cancelledAt: '2026-01-01T00:00:00Z', exercises: { exercise_0: { name: 'Test' } }, exerciseNames: { exercise_0: 'Test' } }];
        expect(usedOutsideLibrary(LIBRARY, [], log)).toEqual([]);
        expect(usedOutsideLibrary(LIBRARY, [], [{ ...log[0], cancelledAt: null }]).map(u => u.name)).toEqual(['Test']);
    });

    describe('on the Exercises page', () => {
        beforeEach(async () => {
            h.store.clear();
            document.body.innerHTML = `
                <section id="exercise-manager-section" class="content-section hidden">
                    <input id="exercise-search-input"><button id="exercise-filter-btn"></button>
                    <div id="exercise-muscle-row"></div>
                    <div class="content-section-body"><div id="exercise-manager-grid"></div></div>
                </section>`;
            AppState.currentUser = { uid: 'u1' };
            AppState.exerciseDatabase = LIBRARY;
            AppState.workoutPlans = TEMPLATES;
            AppState.workouts = LOG;
            await ui.openExerciseManager();
        });
        const cards = () => [...document.querySelectorAll('#exercise-manager-grid .ex-tile__name')].map(n => n.textContent.trim());
        const search = (q) => { document.getElementById('exercise-search-input').value = q; ui.filterExerciseLibrary(); };

        it('a search finds one in a saved workout, and the tap opens its page', () => {
            search('smith bench press');
            expect(cards()).toEqual(['Smith Machine Bench Press']);
            document.querySelector('.ex-tile__open').click();
            expect(h.showExerciseDetail).toHaveBeenCalledWith('Smith Machine Bench Press', 'how');
        });

        it('a search finds one that’s only in the log; browsing leaves it out', () => {
            ui.selectBodyPartCategory('');
            expect(cards()).toContain('45 Degree Linear Row');
            expect(cards().join()).not.toContain('MaxPump');
            search('maxpump');
            expect(cards()).toEqual(['MaxPump Evolution — Standing Lateral Raise & Fly']);
        });

        it('opens on every exercise, with the ones you do first and what you did last', () => {
            expect(cards()[0]).toBe('Hanging Leg Raise'); // logged under its old name
            const grid = document.getElementById('exercise-manager-grid');
            expect([...grid.querySelectorAll('.group-label')].map(e => e.textContent)).toEqual(['Ones you do', 'All the others']);
            expect(grid.textContent).toContain('10 reps');
            expect(cards().slice(1)).toEqual([...cards().slice(1)].sort((a, b) => a.localeCompare(b)));
            search('press');
            expect(grid.querySelector('.group-label')).toBeNull();
        });

        it('a muscle and a search work together, and a miss offers everything', () => {
            ui.selectBodyPartCategory('Chest');
            expect(cards()).not.toContain('Hanging Leg Raise');
            search('hanging');
            expect(cards()).toEqual([]);
            const all = [...document.querySelectorAll('#exercise-manager-grid button')].find(b => b.textContent === 'Look in all exercises');
            expect(all.getAttribute('onclick')).toBe('searchAllExercises()');
            ui.searchAllExercises();
            expect(cards()).toEqual(['Hanging Leg Raise']);
            expect(document.querySelector('.muscle-pick[aria-pressed="true"]')).toBeNull();
        });

        it('a body part opens into its muscles, and one of them narrows it', () => {
            const row = () => [...document.querySelectorAll('.muscle-pick')].map(b => b.textContent.trim());
            expect(row()).toEqual(['Chest', 'Back', 'Shoulders', 'Arms', 'Legs', 'Glutes', 'Core', 'Cardio']);
            ui.selectBodyPartCategory('Back');
            expect(row().slice(0, 2)).toEqual(['All', 'Back']);
            const both = cards();
            ui.selectMuscle('lats');
            expect(cards().length).toBeGreaterThan(0);
            expect(cards().every(n => both.includes(n) && muscleKey(n) === 'lats')).toBe(true);
            ui.selectMuscle('lats');
            expect(cards()).toEqual(both);
            ui.selectBodyPartCategory('');
            expect(row()).toContain('Chest');
        });

        it('the filter sheet narrows by equipment, marks its button, and clears', () => {
            ui.openExerciseFilters();
            const sheet = () => document.getElementById('exercise-filter-sheet').textContent.replace(/\s+/g, ' ');
            ui.filterByEquipment('Bodyweight');
            expect(cards()).toEqual(['Hanging Leg Raise']);
            expect(sheet()).toContain('Show 1 exercise');
            expect(document.getElementById('exercise-filter-btn').className).toContain('has-filter');
            ui.clearExerciseFilters();
            expect(cards().length).toBeGreaterThan(3);
            expect(document.getElementById('exercise-filter-btn').className).not.toContain('has-filter');
            ui.closeExerciseFilters();
        });

        it('opening it again starts fresh; coming back from an exercise keeps what you had', async () => {
            ui.selectBodyPartCategory('Chest');
            search('bench press');
            h.back = true;
            ui.openExerciseManager();
            expect(cards()).toEqual(['Bench Press', 'Smith Machine Bench Press']);
            h.back = false;
            ui.openExerciseManager();
            expect(document.getElementById('exercise-search-input').value).toBe('');
            expect(cards()).toContain('Hanging Leg Raise');
        });
    });
});

describe('what the log says about each one', () => {
    it('counts workouts with a set logged, under old names too, and not cancelled ones', () => {
        const w = (name, o = {}) => ({ exercises: { exercise_0: { name, sets: [{ reps: 8, weight: 50 }] } }, ...o });
        const n = loggedExercises(LIBRARY, [
            w('Hanging Leg Raise'), w('Old Leg Raise'), w('hanging leg raise', { cancelledAt: 'x' }),
            { exerciseNames: { exercise_0: 'Bench Press' }, exercises: { exercise_0: { sets: [] } } },
        ]);
        expect([...n].map(([k, v]) => [k, v.times])).toEqual([['hanging leg raise', 2]]);
    });
    it('remembers the heaviest set of the last time, whichever order the log is in', () => {
        const w = (date, ...sets) => ({ date, exercises: { exercise_0: { name: 'Bench Press', sets } } });
        const set = (weight, reps, originalUnit = 'lbs') => ({ weight, reps, originalUnit });
        const last = (...log) => loggedExercises(LIBRARY, log).get('bench press');
        const now = w('2026-12-20', set(100, 8), set(50, 5, 'kg'), set(105, 8));
        expect(last(now, w('2026-12-01', set(200, 5))).top).toEqual(set(50, 5, 'kg'));
        expect(last(w('2026-12-01', set(200, 5)), now)).toMatchObject({ times: 2, date: '2026-12-20' });
        expect(last(w('2026-12-01', { completed: true, duration: 60 })).top).toBeNull();
    });
});

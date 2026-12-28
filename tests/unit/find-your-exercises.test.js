// @vitest-environment jsdom
// "When I search in the exercises page nothing comes up for smith bench press,
// even though it's listed on my workout" (Dec 27, 2026). Two causes: the search
// wanted the typed words as one unbroken piece, and a name that's only in a
// saved workout or the log was never in the list being searched.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map(), showExerciseDetail: vi.fn() }));
vi.mock('../../js/core/data/firebase-config.js', async () => ({
    ...(await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store),
    arrayUnion: (...v) => ({ __arrayUnion: v }), arrayRemove: (...v) => ({ __arrayRemove: v }), deleteField: () => ({ __delete: true }),
}));
vi.mock('../../js/core/ui/navigation.js', async (importOriginal) => ({ ...(await importOriginal()), navigateBack: vi.fn(), showExerciseDetail: h.showExerciseDetail }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const ui = await import('../../js/core/ui/exercise-manager-ui.js');
const { usedOutsideLibrary } = await import('../../js/core/features/used-exercises.js');
const { FirebaseWorkoutManager } = await import('../../js/core/data/firebase-workout-manager.js');
const { filterAddExerciseList } = await import('../../js/core/workout/active-workout-ui.js');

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
const LOG = [{ date: '2026-10-01', exerciseNames: { exercise_0: 'MaxPump Evolution — Standing Lateral Raise & Fly', exercise_1: 'Old Leg Raise' }, exercises: { exercise_0: { sets: [] }, exercise_1: { sets: [] } } }];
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

    describe('on the Exercises page', () => {
        beforeEach(async () => {
            h.store.clear();
            document.body.innerHTML = `
                <section id="exercise-manager-section" class="content-section hidden">
                    <div id="exercise-category-view"><input id="exercise-search-input"></div>
                    <div id="exercise-list-view" class="hidden"><h2 id="exercise-list-title"></h2><div id="exercise-list-search"><input id="exercise-list-search-input"></div><div id="exercise-movement-chips"></div><div id="exercise-manager-grid"></div></div>
                </section>`;
            AppState.currentUser = { uid: 'u1' };
            AppState.exerciseDatabase = LIBRARY;
            AppState.workoutPlans = TEMPLATES;
            AppState.workouts = LOG;
            await ui.openExerciseManager();
        });
        const cards = () => [...document.querySelectorAll('.exercise-card-name')].map(n => n.textContent.trim());
        const search = (q) => { document.getElementById('exercise-search-input').value = q; ui.handleExerciseSearch(); };

        it('a search finds one in a saved workout, and the tap opens its page', () => {
            search('smith bench press');
            expect(cards()).toEqual(['Smith Machine Bench Press']);
            expect(document.getElementById('exercise-manager-grid').textContent).toContain('In your workouts');
            document.querySelector('.exercise-card-new').click();
            expect(h.showExerciseDetail).toHaveBeenCalledWith('Smith Machine Bench Press');
        });

        it('a search finds one that’s only in the log; browsing leaves it out', () => {
            ui.selectBodyPartCategory('');
            expect(cards()).toContain('45 Degree Linear Row');
            expect(cards().join()).not.toContain('MaxPump');
            search('maxpump');
            expect(cards()).toEqual(['MaxPump Evolution — Standing Lateral Raise & Fly']);
        });

        it('an old search never hides the next list', () => {
            const box = document.getElementById('exercise-list-search-input');
            search('smith');
            box.value = ''; // cleared in the list: everything, not what "smith" left behind
            ui.filterExerciseLibrary();
            expect(cards()).toContain('Hanging Leg Raise');
            box.value = 'smith';
            ui.showCategoryView();
            ui.selectBodyPartCategory('Core');
            expect(cards()).toEqual(['Hanging Leg Raise']);
        });
    });
});

// @vitest-environment jsdom
// The less common exercises in the lists, and "Something extra" once everything
// planned is done. Runs the real lift screen and Add exercise sheet.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';

const h = vi.hoisted(() => ({ store: new Map(), toasts: [] }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (msg) => h.toasts.push(msg) }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));

const { groupOfMuscle, muscleKey } = await import('../../js/core/features/muscle-map.js');
const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const manager = await import('../../js/core/ui/exercise-manager-ui.js');
const { clearWeekChanges } = await import('../../js/core/features/plan-changes.js');
const pain = await import('../../js/core/features/pain-notes.js');
const { clearAllWorkoutsCache } = await import('../../js/core/data/data-manager.js');
const { namesAsPlanned } = await import('../../js/core/features/session-swap.js');
const { completedTemplateRows } = await import('../../js/core/data/equipment-row.js');
const { usualExercises } = await import('../../js/core/features/exercise-taxonomy.js');
const LIB = JSON.parse(fs.readFileSync('data/exercises.json', 'utf8'));

const TODAY = '2027-01-13';
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 0)); };
const set = (completed = true) => ({ reps: 10, weight: 100, originalUnit: 'lbs', completed });
const rows = () => ['Leg Press', 'Leg Extension'].map(name => ({ name, machine: name, sets: 1, reps: 10 }));
const session = () => AppState.currentWorkout.exercises;
const text = (sel) => document.querySelector(sel)?.textContent.replace(/\s+/g, ' ').trim() || '';
const listNames = () => [...document.querySelectorAll('#aw-add-exercise-list .ex-tile__name')].map(e => e.textContent);

function start({ done = [true, true], intent = null, freestyle = false } = {}) {
    AppState.workoutPlans = [{ id: 'legs', name: 'Legs', exercises: rows() }];
    AppState.currentWorkout = { id: 'legs', name: 'Legs', exercises: rows() };
    AppState.savedData = {
        workoutType: 'Legs', templateId: 'legs', date: TODAY, startedAt: `s${Math.random()}`, isFreestyle: freestyle,
        ...(intent ? { sessionIntent: { mode: intent } } : {}),
        exercises: Object.fromEntries(done.map((d, i) => [`exercise_${i}`, { sets: [set(d)] }])),
    };
}

Element.prototype.scrollIntoView = () => {};
beforeEach(() => {
    h.store.clear(); h.toasts.length = 0;
    document.body.innerHTML = '<div id="active-workout"></div><div id="exercise-manager-section"><div id="exercise-manager-grid"></div></div>';
    Object.assign(AppState, {
        currentUser: { uid: 'u1' }, exerciseDatabase: LIB, globalUnit: 'lbs', settings: {}, workouts: [], _cachedEquipment: [], _cachedLocations: [],
        exerciseUnits: {}, _weekPlan: { days: { mon: 'legs' } }, workoutStartTime: new Date(), getTodayDateString: () => TODAY,
    });
    pain.clearPainNotes(); clearWeekChanges(); clearAllWorkoutsCache();
    start();
});

describe('something extra', () => {
    it('is offered once every planned set is ticked, with a reason', async () => {
        aw.renderAll();
        await vi.waitFor(() => expect(text('#aw-something-extra')).not.toBe(''), 5000); // the first look loads the rules
        expect(text('#aw-something-extra')).toMatch(/^Got a few minutes\? .+, 2 (×|holds).+\.$/);
        aw.awAddExercise(); await flush();
        const list = text('#aw-add-exercise-list');
        expect(list.startsWith('Something extra')).toBe(true);
        expect(document.querySelectorAll('[onclick^="awAddExtra"]').length).toBeGreaterThan(0);
        expect(document.querySelectorAll('[onclick^="awAddExtra"]').length).toBeLessThanOrEqual(3);
    });
    it('not before, not on a lighter day, and not when adding as you go', async () => {
        for (const o of [{ done: [true, false] }, { intent: 'deload' }, { freestyle: true }]) {
            start(o); aw.renderAll(); await flush();
            expect(text('#aw-something-extra'), JSON.stringify(o)).toBe('');
            aw.awAddExercise(); await flush();
            expect(text('#aw-add-exercise-list'), JSON.stringify(o)).not.toContain('Something extra');
        }
    });
    it('adds two sets for today, and Update workout leaves it out', async () => {
        aw.renderAll(); await flush(); aw.awAddExercise(); await flush();
        const name = listNames()[0];
        window.awAddExtra(0); await flush();
        expect(session()).toHaveLength(3);
        expect(session()[2]).toMatchObject({ name, sets: 2, _inPlanAs: false, _addOn: true });
        expect(document.querySelectorAll('.aw-set-row').length).toBe(2);
        expect(namesAsPlanned(session())).toEqual(['Leg Press', 'Leg Extension']);
        const w = { exercises: AppState.savedData.exercises, exerciseNames: Object.fromEntries(session().map((e, i) => [`exercise_${i}`, e.name])), originalWorkout: { exercises: session() } };
        expect(completedTemplateRows(w, [], { stored: AppState.workoutPlans[0].exercises }).map(r => r.name)).toEqual(['Leg Press', 'Leg Extension']);
        expect(h.toasts.at(-1)).toContain('Your saved workout stays the same');
    });
    it('stops after two', async () => {
        for (let n = 0; n < 2; n += 1) {
            aw.renderAll(); await flush(); aw.awAddExercise(); await flush(); window.awAddExtra(0); await flush();
            AppState.savedData.exercises[`exercise_${2 + n}`].sets = [set(), set()];
        }
        aw.renderAll(); await flush();
        expect(session()).toHaveLength(4);
        expect(text('#aw-something-extra')).toBe('');
    });
});

describe('the lists', () => {
    const extras = LIB.filter(e => e.extra);
    it('stay short until “Show more exercises”, which counts what the filter has', async () => {
        start({ done: [false, false] }); aw.awAddExercise(); await flush();
        expect(text('.aw-add-ex-more')).toBe(`Show more exercises (${extras.length})`);
        aw.awSetAddFilter('Shoulders');
        const n = extras.filter(e => e.bodyPart === 'Shoulders').length;
        expect(text('.aw-add-ex-more')).toBe(`Show more exercises (${n})`);
        expect(listNames()).not.toContain('Side-Lying Lateral Raise');
        window.awShowLessCommon();
        expect(listNames()).toContain('Side-Lying Lateral Raise');
        expect(text('#aw-add-exercise-list')).toContain('Like Dumbbell Lateral Raise');
        expect(document.querySelector('.aw-add-ex-more')).toBe(null);
    });
    it('searching finds them after the ones people know', () => {
        const hits = aw.filterAddExerciseList(LIB, 'All', 'lateral raise').map(e => !!e.extra);
        expect(hits).toContain(true);
        expect(hits.indexOf(true)).toBeGreaterThan(hits.lastIndexOf(false));
        const lib = usualExercises(LIB, { search: 'x' }).map(e => !!e.extra);
        expect(lib.indexOf(true)).toBeGreaterThan(lib.lastIndexOf(false));
    });
    it('one you’ve done is an ordinary one', () => {
        AppState.workouts = [{ exerciseNames: { exercise_0: 'Zottman Curl' } }];
        expect(aw.filterAddExerciseList(LIB, 'Arms', '').some(e => e.name === 'Zottman Curl')).toBe(true);
    });
    it('the exercise library has the same button', async () => {
        manager.openExerciseManager(); await flush();
        manager.selectBodyPartCategory('Arms');
        const grid = document.getElementById('exercise-manager-grid');
        expect(grid.textContent).not.toContain('Zottman Curl');
        const n = Number(grid.textContent.match(/Show more exercises \((\d+)\)/)?.[1]);
        // Arms by its label, or by the muscle it's for (a triceps press labelled Chest).
        expect(n).toBe(extras.filter(e => e.bodyPart === 'Arms' || groupOfMuscle(muscleKey(e.name, e.bodyPart)) === 'Arms').length);
        window.showLessCommonExercises();
        expect(grid.textContent).toContain('Zottman Curl');
        expect(grid.textContent).toContain('Like ');
        expect(grid.textContent).not.toContain('Show more exercises');
    });
});

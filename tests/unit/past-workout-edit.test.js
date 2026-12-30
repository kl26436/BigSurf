// @vitest-environment jsdom
// Changing a past workout on its real screens, over the in-memory store.
// Before (Dec 2026): a number was lost when another set was tapped before the
// small tick, a note alone couldn't be saved, and the exercise, day, gym and
// name couldn't be changed at all.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, control } = vi.hoisted(() => ({ store: new Map(), control: { refuse: false } }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const mock = createFirestoreMock(store);
    return { ...mock, updateDoc: (...args) => (control.refuse ? Promise.reject(new Error('refused')) : mock.updateDoc(...args)) };
});

const { AppState } = await import('../../js/core/utils/app-state.js');
await import('../../js/core/workout/active-workout-ui.js');
const { box, done, more, openExercise, openPage, press, settled, tap, type, typeSet, $, $$ } = await import('../fixtures/past-workout-page.js');
const { addSavedPastWorkout } = await import('../../js/core/features/manual-workout.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');

const set = (reps, weight, more_ = {}) => ({ reps, weight, originalUnit: 'lbs', type: 'working', completed: true, ...more_ });
const PULL = {
    workoutType: 'Pull', date: '2026-11-03', startedAt: '2026-11-03T17:00:00.000Z', completedAt: '2026-11-03T18:00:00.000Z', totalDuration: 3600, location: 'Downtown',
    exerciseNames: { exercise_0: 'Row', exercise_1: 'Curl' },
    exercises: { exercise_0: { name: 'Row', sets: [set(10, 100), set(9, 100), set(8, 100)] }, exercise_1: { name: 'Curl', sets: [set(12, 30)] } },
};
const saved = (id = 'w1') => store.get(`users/u1/workouts/${id}`);
const sets = (key = 'exercise_0') => saved().exercises[key]?.sets.map((s) => `${s.reps}x${s.weight}`);
const undo = async () => { tap('.app-toast__undo'); await settled(); };
const page = () => $('#workout-detail-content').textContent.replace(/\s+/g, ' ');

beforeEach(() => {
    closeAllSheets();
    $$('.app-toast').forEach((t) => t.remove());
    store.clear();
    control.refuse = false;
    localStorage.clear(); // the phone's own copies
    store.set('users/u1/workouts/w1', JSON.parse(JSON.stringify(PULL)));
    Object.assign(AppState, {
        currentUser: { uid: 'u1' }, globalUnit: 'lbs', _cachedEquipment: [], _cachedLocations: [{ name: 'Downtown' }, { name: 'Iron House' }], workouts: [], workoutPlans: [], currentWorkout: null, savedData: {},
        exerciseDatabase: [{ name: 'Row', bodyPart: 'Back' }, { name: 'Pulldown', bodyPart: 'Back' }, { name: 'Curl', bodyPart: 'Arms' }],
    });
    openPage(PULL);
});

describe('an exercise of a past workout', () => {
    it('numbers in several sets are all kept, with nothing to tick, however it is closed', async () => {
        openExercise();
        typeSet(0, 'reps', '11');
        typeSet(1, 'weight', '105');
        more(2);
        expect(box(0, 'reps').value).toBe('11');
        closeAllSheets(); // swiped down, Back, or another page
        await settled();
        expect(sets()).toEqual(['11x100', '9x105', '8x100']);
        expect(page()).toContain('11 at 100, 9 at 105, 8 at 100 lb');
        await undo();
        expect(sets()).toEqual(['10x100', '9x100', '8x100']);
    });
    it('a note alone is saved; just looking saves nothing', async () => {
        openExercise();
        type($('#past-ex-note'), 'felt easy');
        await done();
        expect(saved().exercises.exercise_0.notes).toBe('felt easy');
        const before = saved();
        $$('.app-toast').forEach((t) => t.remove());
        openExercise();
        await done();
        expect(saved()).toBe(before);
        expect($('.app-toast')).toBeNull();
    });
    it('kind, effort, and a set added like the last one; an emptied one goes', async () => {
        openExercise();
        more(0);
        tap('[data-kind="warmup"]');
        tap('[data-effort="1"]');
        tap('[data-effort="1"]');
        press('add-set');
        typeSet(1, 'reps', ''); typeSet(1, 'weight', '');
        await done();
        expect(sets()).toEqual(['10x100', '8x100', '8x100']);
        expect(saved().exercises.exercise_0.sets[0]).toMatchObject({ type: 'warmup', rpe: 8 });
        expect(saved().exercises.exercise_0.sets[2]).not.toHaveProperty('rpe');
        expect(JSON.stringify(saved())).not.toContain('_new');
    });
    it('leaving the app with the sheet open saves what is typed', async () => {
        openExercise();
        typeSet(0, 'reps', '15');
        window.dispatchEvent(new window.Event('pagehide'));
        await settled();
        expect(sets()[0]).toBe('15x100');
        await done();
        await undo();
        expect(sets()[0]).toBe('10x100');
    });
    it('a refused save says so and shows what is really there', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        openExercise();
        typeSet(0, 'reps', '15');
        control.refuse = true;
        await done();
        await vi.waitFor(() => expect($$('.app-toast').map((t) => t.textContent)).toEqual(["Couldn't save that. Try again"]));
        expect(page()).toContain('10, 9, 8 at 100 lb');
    });
    it('taking it out, and back', async () => {
        openExercise();
        press('remove');
        await settled();
        expect(Object.values(saved().exerciseNames)).toEqual(['Curl']);
        await undo();
        expect(Object.values(saved().exerciseNames)).toEqual(['Row', 'Curl']);
    });
    it('the one being lifted right now is changed on the lift screen', () => {
        window.showExerciseDetail = vi.fn();
        openPage({ ...PULL, completedAt: null });
        Object.assign(AppState, { currentWorkout: { exercises: [] }, savedData: { workoutId: 'w1' } });
        openExercise();
        expect($('#past-exercise')).toBeNull();
        expect(window.showExerciseDetail).toHaveBeenCalledWith('Row');
    });
});

describe('it was another exercise', () => {
    it('likely ones first; some sets move, with what was typed, and come back', async () => {
        openExercise();
        typeSet(1, 'reps', '7');
        press('exercise');
        expect($$('[data-pick-exercise]').map((b) => b.dataset.pickExercise)).toEqual(['Pulldown', 'Curl']);
        tap('[data-move="0"]');
        tap('[data-pick-exercise="Pulldown"]');
        await settled();
        expect(saved().exerciseNames).toEqual({ exercise_0: 'Row', exercise_1: 'Pulldown', exercise_2: 'Curl' });
        expect([sets('exercise_0'), sets('exercise_1')]).toEqual([['10x100'], ['7x100', '8x100']]);
        expect($('.app-toast').textContent).toContain('2 sets moved to Pulldown');
        await undo();
        expect(sets()).toEqual(['10x100', '9x100', '8x100']);
    });
    it('with no set picked it asks for one and stays', () => {
        openExercise();
        press('exercise');
        $$('[data-move]').forEach((c) => c.click());
        tap('[data-pick-exercise="Pulldown"]');
        expect($('.app-toast').textContent).toContain('Tap a set to move first');
        expect($('#exercise-pick-sheet')).not.toBeNull();
    });
});

describe('the workout itself', () => {
    it('name, day, time, gym and note in one save, with one Undo', async () => {
        AppState.workoutPlans = [{ id: 't1', name: 'Pull' }];
        openPage({ ...PULL, templateId: 't1' });
        window.openPastDetails();
        await vi.waitFor(() => expect($$('#past-gym option')).toHaveLength(3));
        type($('#past-name'), 'Back day');
        type($('#past-date'), '2026-11-01');
        type($('#past-gym'), 'Iron House');
        type($('#past-note'), 'good one');
        tap('[data-min="5"]');
        tap('#past-details [data-do="done"]');
        await settled();
        expect(saved()).toMatchObject({ workoutType: 'Back day', date: '2026-11-01', location: 'Iron House', workoutNotes: 'good one', totalDuration: 3900 });
        expect($('#workout-detail-title').textContent).toBe('Back day'); // not its saved workout's name
        expect(page()).toContain('good one');
        await undo();
        expect(saved()).toMatchObject({ workoutType: 'Pull', date: '2026-11-03', location: 'Downtown', totalDuration: 3600 });
        expect($('#workout-detail-title').textContent).toBe('Pull');
    });
});

describe('a workout nobody logged', () => {
    it('goes in once with last time\'s numbers, opens, and can be taken off again', async () => {
        AppState.workouts = [{ ...PULL, id: 'w1' }];
        AppState.workoutPlans = [{ id: 't1', name: 'Pull', exercises: [{ machine: 'Row', sets: 3, reps: 10 }] }];
        document.body.insertAdjacentHTML('beforeend', '<input id="manual-workout-date" value="2026-11-10">');
        await Promise.all([addSavedPastWorkout('t1'), addSavedPastWorkout('t1')]);
        await settled();
        const added = [...store.keys()].filter((k) => k.includes('/workouts/2026-11-10'));
        expect(added).toHaveLength(1);
        expect(store.get(added[0]).exercises.exercise_0.sets.map((s) => s.reps)).toEqual([10, 9, 8]);
        expect($('#workout-detail-title').textContent).toBe('Pull');
        await undo();
        await vi.waitFor(() => expect(store.has(added[0])).toBe(false));
    });
    it('a day that has not been is refused', async () => {
        document.body.insertAdjacentHTML('beforeend', '<input id="manual-workout-date" value="2999-01-01">');
        AppState.workoutPlans = [{ id: 't1', name: 'Pull', exercises: [] }];
        await addSavedPastWorkout('t1');
        expect([...store.keys()]).toHaveLength(1);
        expect($('.app-toast').textContent).toContain('Pick a day that has been');
    });
});

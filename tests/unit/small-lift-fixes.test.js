// @vitest-environment jsdom
// Three small things from the December reviews: "Export session" downloaded
// every workout, the lb | kg switch on a past workout flipped whichever side
// was tapped, and saving an exercise twice made two.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
const { notify } = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: notify }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { FirebaseWorkoutManager } = await import('../../js/core/data/firebase-workout-manager.js');
const { exportSessionAsCSV, generateCSV } = await import('../../js/core/data/data-export-import.js');
const history = await import('../../js/core/workout/edit-history-inline.js');
const library = await import('../../js/core/ui/exercise-manager-ui.js');

const set = (weight, completed = true) => ({ reps: 5, weight, originalUnit: 'lbs', completed });

beforeEach(() => {
    store.clear();
    notify.mockClear();
    AppState.currentUser = { uid: 'u1' };
});

describe('exporting a workout', () => {
    let files;
    beforeEach(() => {
        files = [];
        URL.createObjectURL = (blob) => { files.push({ blob }); return 'blob:x'; };
        URL.revokeObjectURL = () => {};
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function click() { files.at(-1).name = this.download; });
        store.set('users/u1/workouts/old', { date: '2026-01-01', workoutType: 'Old', completedAt: 'x', exercises: { exercise_0: { name: 'Squat', sets: [set(300)] } } });
        AppState.savedData = {
            date: '2026-12-28', workoutType: 'Push A',
            exerciseNames: { exercise_0: 'Bench Press', exercise_1: 'Dips' },
            exercises: { exercise_0: { sets: [set(185), set(190, false)] }, exercise_1: { sets: [set(50, false)] } },
        };
    });
    afterEach(() => vi.restoreAllMocks());
    const text = (blob) => new Promise((done) => { const r = new FileReader(); r.onload = () => done(r.result); r.readAsText(blob); });

    it('has only this session, and only the sets that were ticked', async () => {
        exportSessionAsCSV();
        expect(files).toHaveLength(1);
        expect(files[0].name).toBe('bigsurf-push-a-2026-12-28.csv');
        const lines = (await text(files[0].blob)).split('\n');
        expect(lines).toHaveLength(2);
        expect(lines[1]).toContain('2026-12-28,Push A,Bench Press,,1,working,5,185,lbs');
        // The session on screen keeps its unticked sets.
        expect(AppState.savedData.exercises.exercise_0.sets).toHaveLength(2);
    });

    it('says so when nothing is ticked yet', () => {
        AppState.savedData.exercises.exercise_0.sets = [set(185, false)];
        exportSessionAsCSV();
        expect(files).toHaveLength(0);
        expect(notify).toHaveBeenCalledWith('Tick a set first', 'info');
    });

    it('names the exercises of a workout logged live, which keeps its names in a list of their own', () => {
        expect(generateCSV([AppState.savedData]).split('\n')[1]).toContain('Bench Press');
    });
});

describe('the lb | kg switch on a past workout', () => {
    const shown = () => [...document.querySelectorAll('.weh-unit__opt')].map(b => b.getAttribute('aria-pressed'));

    it('does nothing when the lit side is tapped', async () => {
        document.body.innerHTML = '<div id="workout-detail-title"></div><div id="workout-detail-content"></div>';
        store.set('users/u1/workouts/w', { date: '2026-12-01', workoutType: 'Push', completedAt: 'x', exerciseNames: { exercise_0: 'Bench Press' }, exercises: { exercise_0: { sets: [set(100)] } } });
        await history.enterHistoricalEditMode('w');
        expect(shown()).toEqual(['true', 'false']);
        const [lb, kg] = [...document.querySelectorAll('.weh-unit__opt')].map(b => b.getAttribute('onclick'));
        expect([lb, kg]).toEqual(["wehSetUnit('exercise_0', 'lbs')", "wehSetUnit('exercise_0', 'kg')"]);
        history.wehSetUnit('exercise_0', 'lbs');
        expect(shown()).toEqual(['true', 'false']);
        history.wehSetUnit('exercise_0', 'kg');
        history.wehSetUnit('exercise_0', 'kg');
        expect(shown()).toEqual(['false', 'true']);
    });
});

describe('saving an exercise', () => {
    it.each(['saveExerciseFromSection', 'saveExercise'])('%s: a second tap while it saves does nothing', async (fn) => {
        document.body.innerHTML = '<input id="edit-exercise-name" value="Sled Push"><input id="new-exercise-name" value="Sled Push">';
        AppState.exerciseDatabase = [];
        let finish;
        const save = vi.spyOn(FirebaseWorkoutManager.prototype, 'saveCustomExercise').mockImplementation(() => new Promise((r) => { finish = r; }));
        const event = { preventDefault: vi.fn() };
        const first = library[fn](event);
        const second = library[fn](event);
        await vi.waitFor(() => expect(finish).toBeTruthy());
        finish();
        await Promise.all([first, second]);
        expect(save).toHaveBeenCalledTimes(1);
        if (fn === 'saveExercise') expect(event.preventDefault).toHaveBeenCalledTimes(2); // or the form reloads the page
        save.mockRestore();
    });
});

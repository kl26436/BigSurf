// @vitest-environment jsdom
// + on a picture: pick the workout once, then every + puts that one in.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map(), saved: [], fail: false, live: [], started: false }));
vi.mock('../../js/core/data/firebase-config.js', async () => ({
    ...(await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store),
    arrayUnion: (...v) => ({ __arrayUnion: v }), arrayRemove: (...v) => ({ __arrayRemove: v }), deleteField: () => ({ __delete: true }),
}));
vi.mock('../../js/core/data/firebase-workout-manager.js', () => ({
    FirebaseWorkoutManager: class {
        async getUserWorkoutTemplates() { return structuredClone(AppState.workoutPlans); }
        async getUserEquipment() { return []; }
        async getUserLocations() { return []; }
        async saveWorkoutTemplate(t) { if (h.fail) throw new Error('offline'); h.saved.push(structuredClone(t)); return t; }
    },
}));
vi.mock('../../js/core/workout/active-workout-ui.js', () => ({
    addToLiveWorkout: (name) => h.live.push(name),
    takeOutOfLiveWorkout: (name) => { if (h.started) return false; h.live.splice(h.live.lastIndexOf(name), 1); return true; },
}));
const { AppState } = await import('../../js/core/utils/app-state.js');
const add = await import('../../js/core/ui/add-to-workout.js');

const LIB = ['Bench Press', 'Lat Pulldown', 'Leg Press'].map(name => ({ name, machine: name, bodyPart: 'Chest', sets: 4, reps: 8, weight: 100 }));
const names = () => AppState.workoutPlans.find(w => w.id === 'push').exercises.map(e => e.name);
const button = (name) => document.querySelector(`[data-add-exercise="${name}"]`);
const bar = () => document.getElementById('adding-bar').textContent.replace(/\s+/g, ' ').trim();
const pick = async (label) => {
    await vi.waitFor(() => expect(document.querySelector('[onclick^=pickWorkoutToAddTo]')).toBeTruthy());
    const i = [...document.querySelectorAll('[onclick^=pickWorkoutToAddTo]')].findIndex(r => r.textContent.includes(label));
    await add.pickWorkoutToAddTo(i);
};

beforeEach(() => {
    add.doneAdding();
    Object.assign(h, { saved: [], fail: false, live: [], started: false });
    document.body.innerHTML = `${LIB.map(e => add.addButtonHtml(e.name)).join('')}<div id="adding-bar" class="hidden"></div>`;
    Object.assign(AppState, {
        currentUser: { uid: 'u1' }, exerciseDatabase: LIB, workouts: [], currentWorkout: null, savedData: null, _weekPlan: null,
        getTodayDateString: () => '2026-12-28',
        workoutPlans: [{ id: 'push', name: 'Push', isCustom: true, exercises: [{ name: 'Bench Press', machine: 'Bench Press', sets: 5, reps: 5, weight: 185, equipment: 'Rack 2' }] }],
    });
});

describe('+ on a picture', () => {
    it('asks which workout once, then adds straight away', async () => {
        add.toggleInWorkout('Lat Pulldown');
        await pick('Push');
        expect(names()).toEqual(['Bench Press', 'Lat Pulldown']);
        expect(bar()).toContain('Adding to Push 1 exercise added');
        await add.toggleInWorkout('Leg Press');
        expect(names()).toEqual(['Bench Press', 'Lat Pulldown', 'Leg Press']);
        expect(h.saved.at(-1).exercises[2]).toMatchObject({ sets: 4, reps: 8, weight: 100 });
        expect(h.saved.at(-1).exercises[0]).toMatchObject({ sets: 5, equipment: 'Rack 2' });
    });
    it('keeps every one of several quick taps', async () => {
        add.toggleInWorkout('Lat Pulldown');
        await pick('Push');
        await Promise.all([add.toggleInWorkout('Leg Press'), add.toggleInWorkout('Lat Pulldown')]);
        expect(names()).toEqual(['Bench Press', 'Leg Press']);
    });
    it('a second tap takes back only what was added this way', async () => {
        add.toggleInWorkout('Lat Pulldown');
        await pick('Push');
        await add.toggleInWorkout('Bench Press');
        expect(names()).toContain('Bench Press');
        await add.toggleInWorkout('Lat Pulldown');
        expect(names()).toEqual(['Bench Press']);
        expect(button('Lat Pulldown').getAttribute('aria-pressed')).toBe('false');
    });
    it('goes back to + when it could not be saved', async () => {
        add.toggleInWorkout('Lat Pulldown');
        h.fail = true;
        await pick('Push');
        expect(names()).toEqual(['Bench Press']);
        expect(button('Lat Pulldown').classList.contains('is-in')).toBe(false);
        expect(bar()).toContain('Tap + on an exercise');
    });
    it('Done hides the bar, and the next + asks again', async () => {
        add.toggleInWorkout('Lat Pulldown');
        await pick('Push');
        add.doneAdding();
        expect(document.getElementById('adding-bar').classList.contains('hidden')).toBe(true);
        expect(button('Bench Press').classList.contains('is-in')).toBe(false);
    });
});

describe('while a workout is going on', () => {
    beforeEach(() => { AppState.currentWorkout = { exercises: [] }; AppState.savedData = { exercises: {} }; });
    it('offers it first, and keeps one with a logged set', async () => {
        add.toggleInWorkout('Lat Pulldown');
        await pick('doing now');
        expect(h.live).toEqual(['Lat Pulldown']);
        h.started = true;
        await add.toggleInWorkout('Lat Pulldown');
        expect(h.live).toEqual(['Lat Pulldown']);
        expect(button('Lat Pulldown').classList.contains('is-in')).toBe(true);
    });
    it('asks again once that workout is over', async () => {
        add.toggleInWorkout('Lat Pulldown');
        await pick('doing now');
        AppState.currentWorkout = null;
        add.toggleInWorkout('Leg Press');
        await vi.waitFor(() => expect(document.querySelector('[onclick^=pickWorkoutToAddTo]')).toBeTruthy());
        expect(h.live).toEqual(['Lat Pulldown']);
    });
});

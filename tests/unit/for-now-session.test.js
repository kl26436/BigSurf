// @vitest-environment jsdom
// Working out while workouts are changed for a while: lighter really is lighter
// in the rows, and afterwards their usual weights come back.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {}, openModal: () => {}, closeModal: () => {} }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));
vi.mock('../../js/core/ui/confirm-sheet.js', async (orig) => ({ ...(await orig()), confirmSheet: async () => true }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const session = await import('../../js/core/workout/workout-session.js');
const { keepForNow } = await import('../../js/core/features/for-now.js');
const { buildExerciseSessions } = await import('../../js/core/features/progression.js');
const { clearWorkoutCaches } = await import('../../js/core/data/data-manager.js').then(m => ({ clearWorkoutCaches: m.invalidateWorkoutCache || m.clearAllWorkoutsCache || (() => {}) }));

Element.prototype.scrollIntoView = () => {};
const row = (name, sets, reps) => ({ name, machine: name, sets, reps });
const PUSH = [row('Seated Chest Press', 3, 10), row('Triceps Pushdown', 3, 10)];
const push = { id: 'push', name: 'Push', exercises: PUSH };
const plan = { days: [{ key: 'day1', templateId: 'push' }] };
const today = () => AppState.getTodayDateString();
const ago = (n) => { const d = new Date(`${today()}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const did = (date, press, more = {}) => ({
    workoutType: 'Push', templateId: 'push', date, completedAt: `${date}T12:00:00Z`, startedAt: `${date}T11:00:00Z`, version: '3.0', exerciseNames: { exercise_0: 'Seated Chest Press', exercise_1: 'Triceps Pushdown' },
    exercises: { exercise_0: { name: 'Seated Chest Press', sets: [1, 2, 3].map(() => ({ weight: press, reps: 10, completed: true, originalUnit: 'lbs' })), ...more }, exercise_1: { name: 'Triceps Pushdown', sets: [1, 2, 3].map(() => ({ weight: 50, reps: 10, completed: true, originalUnit: 'lbs' })) } },
});
const sore = (until = today()) => keepForNow({}, { card: { why: 'sore', joint: 'shoulder', lighter: 15, until, askOn: until, days: [{ key: 'day1', rows: [{ name: 'Seated Chest Press', sets: 3, reps: 10, lighter: 15 }, { name: 'Triceps Pushdown', sets: 3, reps: 10 }], out: [] }] }, plan, templates: [push], today: today(), lines: [] });
const first = (i) => AppState.savedData.exercises[`exercise_${i}`].sets[0].weight;

beforeEach(() => {
    h.store.clear();
    clearWorkoutCaches();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.editingHistoricalWorkout = false;
    document.body.innerHTML = '<div id="active-workout"></div>';
    Object.assign(AppState, { currentUser: { uid: 'u1' }, settings: { seenTips: ['exercise-sets'] }, savedData: {}, currentWorkout: null, exerciseDatabase: [], _cachedEquipment: [], _activeProgram: null, globalUnit: 'lbs', workoutPlans: [structuredClone(push)] });
});

describe('lighter', () => {
    it('is in the rows of that exercise only, and marked in what’s logged', async () => {
        h.store.set('users/u1/workouts/a', did(ago(4), 140));
        AppState.settings.forNow = sore();
        await session.startWorkout('Push');
        expect(first(0)).toBeGreaterThan(100);
        expect(first(0)).toBeLessThanOrEqual(120);
        expect(first(1)).toBeGreaterThanOrEqual(50);
        expect(AppState.savedData.exercises.exercise_0.lighter).toBe(15);
        expect(AppState.savedData.exercises.exercise_1).not.toHaveProperty('lighter');
    });
    it('afterwards the usual weight is back, and isn’t made lighter twice', async () => {
        h.store.set('users/u1/workouts/a', did(ago(10), 140));
        h.store.set('users/u1/workouts/b', did(ago(3), 120, { lighter: 15 }));
        await session.startWorkout('Push');
        expect(first(0)).toBeGreaterThanOrEqual(140);
        AppState.currentWorkout = null; AppState.savedData = {}; AppState.settings.forNow = sore();
        await session.startWorkout('Push');
        expect(first(0)).toBeGreaterThan(110);
    });
    it('isn’t a step back in how they’re doing', () => {
        const all = [did(ago(10), 140), did(ago(3), 120, { lighter: 15 })];
        expect(buildExerciseSessions(all, 'Seated Chest Press', 'lbs').map(s => s.topWeight)).toEqual([140]);
        expect(buildExerciseSessions(all, 'Seated Chest Press', 'lbs', { excludeRecovery: false })).toHaveLength(2);
    });
});

it('a workout on a trip is marked as one, so other weights there don’t count against them', async () => {
    AppState.settings.forNow = keepForNow({}, { card: { why: 'trip', has: ['dumbbells'], until: today(), days: [{ key: 'day1', rows: [{ name: 'Dumbbell Floor Press', sets: 3, reps: 10, was: 'Seated Chest Press' }], out: ['Triceps Pushdown'] }] }, plan, templates: [push], today: today(), lines: [] });
    await session.startWorkout('Push');
    expect(AppState.currentWorkout.exercises.map(e => e.name)).toEqual(['Dumbbell Floor Press']);
    expect(AppState.savedData.sessionIntent.travel).toBeTruthy();
});

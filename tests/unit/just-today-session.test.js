// @vitest-environment jsdom
// Starting a workout that's different just for today: the session is today's
// version, and the saved workout never hears about it.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map(), asked: [] }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {}, openModal: () => {}, closeModal: () => {} }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));
vi.mock('../../js/core/ui/confirm-sheet.js', async (orig) => ({ ...(await orig()), confirmSheet: async (o) => { h.asked.push(o.title); return true; } }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const session = await import('../../js/core/workout/workout-session.js');
const { keepForToday } = await import('../../js/core/features/just-today.js');

Element.prototype.scrollIntoView = () => {};
const row = (name, sets, reps, more = {}) => ({ name, machine: name, sets, reps, ...more });
const LEGS = [row('Leg Press', 4, 8, { equipment: 'Linear Leg Press', equipmentId: 'e1' }), row('Machine Squat', 3, 10), row('Leg Extension', 3, 12), row('Calf Raise', 3, 15)];
const legs = { id: 'legs', name: 'Legs', exercises: LEGS };
const today = () => AppState.getTodayDateString();
const agreed = (rows, date = today()) => { AppState.settings.justToday = keepForToday({ date, template: legs, rows, lines: ['x'] }); };
const names = () => AppState.currentWorkout.exercises.map(r => r.name);

beforeEach(() => {
    h.store.clear();
    h.asked = [];
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.editingHistoricalWorkout = false;
    document.body.innerHTML = '<div id="active-workout"></div><dialog id="workout-completion-modal"><div id="workout-completion-content"></div></dialog>';
    AppState.currentUser = { uid: 'u1' };
    AppState.settings = { seenTips: ['exercise-sets'] };
    AppState.savedData = {};
    AppState.currentWorkout = null;
    AppState.exerciseDatabase = [];
    AppState._activeProgram = null;
    AppState.workoutPlans = [structuredClone(legs), { id: 'push', name: 'Push', exercises: [row('Bench Press', 3, 8)] }];
});

describe('starting it', () => {
    it('is today’s version, and the saved workout stays', async () => {
        agreed([{ ...LEGS[0], sets: 3 }, row('Lying Leg Curl', 3, 12), LEGS[2]]);
        await session.startWorkout('Legs');
        expect(names()).toEqual(['Leg Press', 'Lying Leg Curl', 'Leg Extension']);
        expect(AppState.currentWorkout.exercises[0].sets).toBe(3);
        expect(AppState.savedData.exercises.exercise_0.sets).toHaveLength(3);
        expect(AppState.savedData.justToday).toBe(true);
        expect(AppState.workoutPlans[0].exercises).toEqual(LEGS);
    });
    it('one exercise for another stands in for it, like a switch at the gym', async () => {
        agreed(LEGS.map((r, i) => (i ? r : row('Hack Squat', 4, 8))));
        await session.startWorkout('Legs');
        expect(AppState.currentWorkout.exercises[0]).toMatchObject({ name: 'Hack Squat', _inPlanAs: 'Leg Press', _switch: { planned: 'Leg Press', from: 'Linear Leg Press', fromId: 'e1' } });
        expect(AppState.currentWorkout.exercises[1]).not.toHaveProperty('_inPlanAs');
    });
    it('another workout, or another day, is as it always is', async () => {
        agreed(LEGS.slice(0, 2));
        await session.startWorkout('Push');
        expect(names()).toEqual(['Bench Press']);
        expect(AppState.savedData).not.toHaveProperty('justToday');
        AppState.currentWorkout = null; AppState.savedData = {}; h.store.clear();
        agreed(LEGS.slice(0, 2), '2020-01-01');
        await session.startWorkout('Legs');
        expect(names()).toEqual(LEGS.map(r => r.name));
    });
});

describe('at the end', () => {
    it.each([[true, 'is asked about'], [false, 'isn’t asked about']])('leaving one out on the way (as planned: %s) %s', async (asPlanned) => {
        if (!asPlanned) agreed(LEGS.slice(0, 2));
        await session.startWorkout('Legs');
        AppState.currentWorkout.exercises.pop();
        for (const ex of Object.values(AppState.savedData.exercises)) for (const s of ex.sets) Object.assign(s, { completed: true, weight: 100, reps: 8 });
        await session.completeWorkout();
        expect(document.body.textContent).toContain('Legs');
        expect(document.body.textContent.includes('Keep your changes')).toBe(asPlanned);
    });
    it('saving the workout from its menu makes a new one, never today’s version over the plan’s', async () => {
        window.saveWorkoutAsTemplate = vi.fn();
        agreed(LEGS.slice(0, 2));
        await session.startWorkout('Legs');
        await session.saveActiveWorkoutAsTemplate();
        expect(h.asked).toEqual([]);
        expect(window.saveWorkoutAsTemplate).toHaveBeenCalledOnce();
    });
});

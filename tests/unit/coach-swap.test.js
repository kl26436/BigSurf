// @vitest-environment jsdom
// "Machine's taken" to the coach: Do it has to change the exercise on the
// screen, not just what's saved. Runs the real panel, answer stream and lift
// screen against an in-memory Firestore.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sayYesToCoach } from '../fixtures/coach-yes.js';

const h = vi.hoisted(() => ({ store: new Map(), toasts: [] }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (msg, type, _d, action) => h.toasts.push({ msg, type, action }) }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {}, getCurrentView: () => 'active-workout' }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
await import('../../js/core/features/coach-live.js');
const panel = await import('../../js/core/ui/coach-panel.js');
const { clearAllWorkoutsCache } = await import('../../js/core/data/data-manager.js');
const { namesAsPlanned } = await import('../../js/core/features/session-swap.js');

const LIB = ['Leg Press', 'Leg Extension', 'Hack Squat Machine'].map(name => ({ name, bodyPart: 'Legs', equipmentType: 'Machine', pattern: 'squat' }));
const GEAR = [
    { id: 'far', name: 'Hack Squat', locations: ['Other Gym'] }, { id: 'here', name: 'Hack Squat', locations: ['Main Gym'] },
    { id: 'lp2', name: 'Leg Press 2', locations: ['Main Gym'] },
];
const row = (name, more = {}) => ({ name, machine: name, sets: 3, reps: 10, ...more });
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 0)); };
const session = () => AppState.currentWorkout.exercises;
const title = () => document.querySelector('.aw-hero__name')?.textContent.trim().split('\n')[0].trim();
const machineLine = () => document.querySelector('.aw-equip-line__name')?.textContent.trim();
const said = () => document.querySelector('#coach-panel .coach-panel__did')?.textContent.trim();
const card = () => document.querySelector('.live-proposal');

/** Ask, get this card back, tap Do it. */
async function apply(proposal, taps = 1) {
    globalThis.fetch = async () => new Response([{ type: 'proposal', proposal: { kind: 'swap', equipment: null, why: '', ...proposal } }, { type: 'done', fullText: 'Use that.' }]
        .map(e => `data: ${JSON.stringify(e)}\n\n`).join(''), { status: 200 });
    await panel.openCoach(); await panel.send('The machine is taken'); await flush();
    const button = card().querySelector('.live-proposal__apply').getAttribute('onclick');
    for (let i = 0; i < taps; i++) window.eval(button);
    await vi.waitFor(() => expect(h.toasts.length + (card() ? 0 : 1)).toBeGreaterThan(0)); await flush();
}

Element.prototype.scrollIntoView = () => {};
beforeEach(async () => {
    await panel.talkSaved(); panel.forgetTalk();
    h.store.clear(); h.toasts.length = 0; clearAllWorkoutsCache();
    document.body.innerHTML = '<div id="active-workout"></div>';
    const rows = () => [row('Leg Press', { equipment: 'Leg Press' }), row('Leg Extension')];
    Object.assign(AppState, {
        currentUser: { uid: 'u1', getIdToken: async () => 't' }, exerciseDatabase: LIB, globalUnit: 'lbs', settings: { showMachineAlways: true }, workouts: [], _cachedEquipment: GEAR, _cachedLocations: [],
        exerciseUnits: {}, workoutStartTime: new Date(), getTodayDateString: () => '2027-01-13', workoutPlans: [{ id: 'legs', name: 'Legs', exercises: rows() }],
        currentWorkout: { id: 'legs', name: 'Legs', exercises: rows() },
        savedData: { workoutType: 'Legs', templateId: 'legs', date: '2027-01-13', startedAt: `s${Math.random()}`, location: 'Main Gym', readiness: { score: 3 }, exercises: { exercise_0: { sets: [], equipment: 'Leg Press' }, exercise_1: { sets: [] } } },
    });
    aw.renderAll(); aw.awJumpTo(0);
    await sayYesToCoach(h.store);
});

describe('a swap the coach suggests', () => {
    it('shows the new exercise and its machine at this gym, today only', async () => {
        expect(title()).toBe('Leg Press');
        await apply({ fromExercise: 'Leg Press', toExercise: 'Hack Squat Machine', equipment: 'Hack Squat' });
        expect(title()).toBe('Hack Squat Machine');
        expect(machineLine()).toContain('Hack Squat');
        expect(session()[0]).toMatchObject({ name: 'Hack Squat Machine', machine: 'Hack Squat Machine', equipmentId: 'here', sets: 3, reps: 10 });
        expect(said()).toBe('Swapped to Hack Squat Machine.');
        expect(namesAsPlanned(session())).toEqual(['Leg Press', 'Leg Extension']); // the saved workout keeps it
    });
    it('with no machine named, the new exercise still shows', async () => {
        await apply({ fromExercise: 'Leg Press', toExercise: 'Split Squat' });
        expect(title()).toBe('Split Squat');
        expect(session()[0]).toMatchObject({ name: 'Split Squat', machine: 'Split Squat', equipment: null });
    });
    it('sets already done stay on the first one, and the new one comes next', async () => {
        AppState.savedData.exercises.exercise_0.sets = [{ reps: 8, weight: 200, originalUnit: 'lbs', completed: true }];
        await apply({ fromExercise: 'Leg Press', toExercise: 'Hack Squat Machine' });
        expect(session().map(e => e.name)).toEqual(['Leg Press', 'Hack Squat Machine', 'Leg Extension']);
        expect(AppState.savedData.exercises.exercise_0.sets).toHaveLength(1);
        expect(title()).toBe('Hack Squat Machine');
        expect(said()).toBe('Hack Squat Machine is in. The sets you did on Leg Press stay.');
    });
    it('the same exercise on another machine changes the machine', async () => {
        await apply({ fromExercise: 'Leg Press', toExercise: 'Leg Press', equipment: 'Leg Press 2' });
        expect(session()).toHaveLength(2);
        expect(session()[0]).toMatchObject({ name: 'Leg Press', equipment: 'Leg Press 2', equipmentId: 'lp2' });
        expect(machineLine()).toContain('Leg Press 2');
    });
    it('two quick taps swap once', async () => {
        AppState.savedData.exercises.exercise_0.sets = [{ reps: 8, weight: 200, originalUnit: 'lbs', completed: true }];
        await apply({ fromExercise: 'Leg Press', toExercise: 'Hack Squat Machine' }, 2);
        expect(session()).toHaveLength(3);
    });
    it('Undo puts it back', async () => {
        await apply({ fromExercise: 'Leg Press', toExercise: 'Hack Squat Machine' });
        await h.toasts.find(t => t.action).action.onClick(); await flush();
        expect(title()).toBe('Leg Press');
    });
    it('says so when the exercise isn’t in this workout', async () => {
        await apply({ fromExercise: 'Bench Press', toExercise: 'Push-Up' });
        expect(h.toasts.at(-1).msg).toMatch(/Couldn't change it/);
        expect(card()).not.toBeNull();
        expect(title()).toBe('Leg Press');
    });
});

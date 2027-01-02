// @vitest-environment jsdom
// A note, a full stack and a late Finish, on the real lift and finish screens.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { store, push } = vi.hoisted(() => ({
    store: new Map(),
    push: { scheduleRestNotification: vi.fn(async () => 'id'), cancelRestNotification: vi.fn(async () => {}), isFCMAvailable: () => false, initializeFCM: vi.fn(async () => false), unsubscribeThisDevice: async () => {} },
}));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/utils/push-notification-manager.js', () => push);
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: vi.fn() }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const session = await import('../../js/core/workout/workout-session.js');
const data = await import('../../js/core/data/data-manager.js');

const PRESS = { id: 'eq1', name: 'Harbor Shoulder Press', equipmentType: 'Selectorized', exerciseTypes: ['Shoulder Press Machine'] };
const day = (ago) => { const d = new Date(Date.now() - ago * 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const set = (weight, reps = 10, more = {}) => ({ reps, weight, originalUnit: 'lbs', completed: true, ...more });
const sets = () => AppState.savedData.exercises.exercise_0.sets;
const weights = () => sets().map(s => s.weight);
const card = () => document.querySelector('.aw-last')?.textContent.replace(/\s+/g, ' ') || '';
const machine = () => store.get('users/u1/equipment/eq1');

async function open(lastSets, { notes = '', eq = {} } = {}) {
    store.set('users/u1/equipment/eq1', { ...PRESS, ...eq });
    const at = `${day(3)}T17:00:00.000Z`;
    store.set('users/u1/workouts/old', { workoutId: 'old', workoutType: 'Push', date: day(3), startedAt: at, completedAt: at, version: '3.0', exercises: { exercise_0: { name: 'Shoulder Press Machine', equipment: PRESS.name, equipmentId: 'eq1', sets: lastSets, notes } }, exerciseNames: { exercise_0: 'Shoulder Press Machine' } });
    data.clearAllWorkoutsCache();
    data.clearLastSessionCache();
    AppState._cachedEquipment = [{ ...PRESS, ...structuredClone(eq) }];
    AppState.currentWorkout = { name: 'Push', exercises: [{ name: 'Shoulder Press Machine', machine: 'Shoulder Press Machine', equipment: PRESS.name, equipmentId: 'eq1', sets: 3, reps: 10 }] };
    AppState.savedData = { workoutId: 'now', workoutType: 'Push', date: day(0), startedAt: new Date().toISOString(), exercises: {} };
    AppState.workoutStartTime = new Date();
    aw.renderAll();
    await aw.loadAutofillForExercise(0, { reseed: true, trigger: 'start' });
}

beforeEach(() => {
    store.clear();
    document.body.innerHTML = '<div id="active-workout"></div><dialog id="workout-completion-modal"><div id="workout-completion-content"></div></dialog>';
    HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
    HTMLDialogElement.prototype.close ||= function () { this.open = false; };
    window.matchMedia = () => ({ matches: false });
    Element.prototype.scrollIntoView = () => {};
    Object.assign(AppState, { currentUser: { uid: 'u1' }, settings: {}, exerciseUnits: {}, globalUnit: 'lbs', exerciseDatabase: [{ name: 'Shoulder Press Machine', equipmentType: 'Machine' }], workoutPlans: [] });
});
afterEach(async () => { aw.stopRest(); AppState.reset(); await new Promise(r => setTimeout(r, 10)); });

describe('a note for next time', () => {
    it('shows, and starts the sets there', async () => {
        await open([set(80), set(80), set(80)], { notes: 'Next time start at 62' });
        expect(card()).toContain('You wrote: “Next time start at 62”');
        expect(weights()).toEqual([62, 62, 62]);
        expect(document.querySelector('.aw-last__nudge')).toBe(null);
    });
    it('any other note is shown and changes nothing', async () => {
        await open([set(80, 8), set(80, 8), set(80, 8)], { notes: 'Left shoulder <b>clicked</b>' });
        expect(card()).toContain('Left shoulder <b>clicked</b>');
        expect(weights()).toEqual([80, 80, 80]);
    });
    it('a number that can\'t be meant is only shown', async () => {
        await open([set(80, 8), set(80, 8), set(80, 8)], { notes: 'Start at 8' });
        expect(weights()).toEqual([80, 80, 80]);
    });
    it('the seat and the stack stay with the machine', async () => {
        await open([set(80, 8), set(80, 8), set(80, 8)]);
        aw.awSaveNotes(0, 'Seat 3. 210 is max for the machine');
        aw.renderAll();
        expect(document.querySelector('.aw-equip-line').textContent).toContain('Seat 3 · 210 lb stack');
        await vi.waitFor(() => { expect(machine().exerciseSettings).toEqual({ 'Shoulder Press Machine': [{ label: 'Seat', value: '3' }] }); expect(machine().stackMax).toEqual({ weight: 210, unit: 'lbs', from: 'you' }); });
        expect(AppState._cachedEquipment?.length).toBe(1);
    });
});

describe('the top of the stack', () => {
    const full = { eq: { stackMax: { weight: 250, unit: 'lbs', from: 'maker' } } };
    it('asks for reps or a plate instead of more weight, and pins one on', async () => {
        await open([set(250), set(250), set(250)], full);
        expect(card()).toContain('That’s the whole stack. Go for 12 reps, or pin a plate on');
        expect(weights()).toEqual([250, 250, 250]);
        aw.awPinPlate(0, 10);
        expect(weights()).toEqual([260, 260, 260]);
        expect(document.querySelector('.aw-pins .active').textContent).toBe('+10 lb');
        aw.awToggleSet(0, 0);
        expect(sets()[0]).toMatchObject({ weight: 260, completed: true });
        await vi.waitFor(() => expect(machine().stackMax.from).toBe('you'));
    });
    it('last time with a plate on reads "250 + 10" and goes up as usual', async () => {
        await open([set(260), set(260), set(260)], { eq: { stackMax: { weight: 250, unit: 'lbs', from: 'you' } } });
        expect(card()).toContain('10×250 + 10');
        expect(weights()).toEqual([265, 265, 265]);
        expect(document.querySelector('.aw-pins')).toBe(null);
    });
    it('a looked-up number they already passed is ignored', async () => {
        await open([set(300), set(300), set(300)], full);
        expect(weights()).toEqual([305, 305, 305]);
        expect(card()).not.toContain('stack');
    });
});

describe('Finish pressed long after the last set', () => {
    it('ends at the last set, and can be put back', async () => {
        await open([set(80, 8), set(80, 8), set(80, 8)]);
        const now = Date.now();
        AppState.workoutStartTime = new Date(now - 180 * 60000);
        AppState.savedData.startedAt = AppState.workoutStartTime.toISOString();
        aw.awToggleSet(0, 0);
        sets()[0].doneAt = new Date(now - 130 * 60000).toISOString();
        await session.completeWorkout();
        expect(document.getElementById('completion-duration').textContent).toMatch(/^52/);
        expect(document.getElementById('completion-ended').textContent).toContain('Ended at your last set');
        await vi.waitFor(() => expect(store.get('users/u1/workouts/now')?.totalDuration).toBe(52 * 60));
        document.getElementById('completion-ended-later').click();
        await vi.waitFor(() => expect(store.get('users/u1/workouts/now').totalDuration).toBeGreaterThanOrEqual(180 * 60));
        expect(document.getElementById('completion-ended')).toBe(null);
    });
});

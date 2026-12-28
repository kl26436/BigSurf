// @vitest-environment jsdom
// The note on a workout in the plan about gear nobody knows the gym has, and
// the same answer given in the middle of a workout. Runs the real plan writes
// against an in-memory Firestore.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({ store: new Map(), toasts: [] }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const mock = createFirestoreMock(h.store);
    return { ...mock, setDoc: async (ref, data, opts) => mock.setDoc(ref, opts?.merge ? { ...(h.store.get(ref.__path) || {}), ...data } : data) };
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (msg, type, _d, action) => h.toasts.push({ msg, type, action }) }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
await import('../../js/core/workout/active-workout-ui.js');
const lift = await import('../../js/core/workout/something-else-ui.js');
const { drawWorkoutGearNote } = await import('../../js/core/ui/gear-note.js');
const { clearWeekChanges } = await import('../../js/core/features/plan-changes.js');
const { clearPlanCache } = await import('../../js/core/features/plan.js');
const { clearPainNotes } = await import('../../js/core/features/pain-notes.js');
const { clearAllWorkoutsCache } = await import('../../js/core/data/data-manager.js');

const TODAY = '2027-01-13';
const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
const row = (name, more = {}) => ({ name, machine: name, sets: 3, reps: 10, ...more });
const CORE = [row('Leg Press', { role: 'primary' }), row('Cable Crunch'), row('Ab Wheel Rollout')];
const BACK = [row('Barbell Romanian Deadlift', { role: 'primary' }), row('Lat Pulldown'), row('Plank', { reps: 1, progression: 'hold' })];
const saved = (id) => h.store.get(`users/u1/workoutTemplates/${id}`).exercises;
const gym = () => h.store.get('users/u1/locations/g1');
const flush = async () => { for (let i = 0; i < 40; i++) await new Promise(r => setTimeout(r, 0)); };
const words = (el) => el.innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
const spot = () => document.getElementById('spot');
const press = async (label, root = spot()) => {
    const b = [...root.querySelectorAll('button')].find(x => x.textContent.trim() === label);
    if (!b) throw new Error(`no button "${label}" in: ${root.textContent}`);
    window.eval(b.getAttribute('onclick'));
    await flush();
};
let drawn = 0;
const draw = async (id) => { await drawWorkoutGearNote(spot(), id, () => { drawn += 1; }); await flush(); };

function setUp({ workouts = { core: CORE }, finds = null, usual = 'Main Street Gym' } = {}) {
    const templates = Object.entries(workouts).map(([id, exercises]) => ({ id, name: id, exercises }));
    for (const t of templates) h.store.set(`users/u1/workoutTemplates/${t.id}`, { name: t.name, exercises: t.exercises });
    const place = { id: 'g1', name: 'Main Street Gym', equipmentLevel: 'full', ...(finds ? { gearFinds: finds } : {}) };
    h.store.set('users/u1/locations/g1', { ...place });
    for (let d = 1; d <= 4; d += 1) h.store.set(`users/u1/workouts/w${d}`, { date: `2027-01-0${d}`, completedAt: `2027-01-0${d}T12:00:00Z`, workoutType: 'core', location: usual, exercises: { exercise_0: { name: 'Leg Press', sets: [{ reps: 8, weight: 100 }] } }, exerciseNames: { exercise_0: 'Leg Press' } });
    Object.assign(AppState, { workoutPlans: templates, _cachedLocations: [{ ...place }], _weekPlan: { days: Object.fromEntries(Object.keys(workouts).map((id, i) => [['mon', 'wed', 'fri'][i], id])) } });
}

Element.prototype.scrollIntoView = () => {};
beforeEach(() => {
    h.store.clear(); h.toasts.length = 0; drawn = 0;
    document.body.innerHTML = '<div id="active-workout"></div><div id="spot"></div>';
    Object.assign(AppState, { currentUser: { uid: 'u1' }, exerciseDatabase: library, globalUnit: 'lbs', settings: { profileExperience: 'advanced' }, _cachedEquipment: [], workoutStartTime: new Date(), getTodayDateString: () => TODAY });
    clearPlanCache(); clearWeekChanges(); clearAllWorkoutsCache(); clearPainNotes();
});

describe('on the workout’s own page', () => {
    it('asks about the ab wheel, with something to do instead', async () => {
        setUp();
        await draw('core');
        expect(words(spot())).toMatch(/^Is there an ab wheel at Main Street Gym\? .+ If it isn’t there, do .+ instead\. Not here Found it$/);
    });
    it('Not here: changed in the plan, remembered, and Undo takes back both', async () => {
        setUp();
        await draw('core');
        const other = words(spot()).match(/there, do (.+) instead/)[1];
        await press('Not here');
        expect(saved('core').map(r => r.name)).toEqual(['Leg Press', 'Cable Crunch', other]);
        expect(gym().gearFinds).toEqual({ 'ab wheel': 'no' });
        expect(h.toasts.at(-1).msg).toBe(`${other} is in for Ab Wheel Rollout`);
        expect(drawn).toBe(1);
        await h.toasts.at(-1).action.onClick();
        await flush();
        expect(saved('core').map(r => r.name)).toEqual(['Leg Press', 'Cable Crunch', 'Ab Wheel Rollout']);
        expect(gym().gearFinds).toEqual({});
    });
    it('Found it: remembered, and the plan stays as it is', async () => {
        setUp();
        await draw('core');
        await press('Found it');
        expect(gym().gearFinds).toEqual({ 'ab wheel': 'yes' });
        expect(saved('core')).toEqual(CORE);
    });
    it('one workout at a time says what’s worth looking for, and a find goes in with its own reps', async () => {
        setUp({ workouts: { back: BACK, more: [...BACK] } });
        await draw('more');
        expect(spot().innerHTML).toBe('');
        await draw('back');
        const [, name, was] = words(spot()).match(/^Worth looking for: .+ try (.+) in place of (.+)\. Not here Found it$/);
        expect([name, was]).toEqual(['Ab Wheel Rollout', 'Plank']);
        await press('Found it');
        const now = saved('back')[2];
        expect(now.name).toBe('Ab Wheel Rollout');
        expect(now.progression).toBeUndefined(); // a plank is held, this isn’t
        expect(now.reps).toBeGreaterThan(1);
    });
    it('says nothing on a workout that isn’t in the plan, or to someone new', async () => {
        setUp();
        AppState._weekPlan = { days: {} };
        await draw('core');
        expect(spot().innerHTML).toBe('');
        setUp({ workouts: { back: BACK } });
        AppState.settings = { profileExperience: 'beginner' };
        await draw('back');
        expect(spot().innerHTML).toBe('');
    });
});

describe('in the middle of a workout', () => {
    const start = (rows = CORE, location = 'Main Street Gym') => {
        const today = rows.map(r => ({ ...r }));
        AppState.currentWorkout = { id: 'core', name: 'core', exercises: today };
        AppState.savedData = { workoutType: 'core', templateId: 'core', date: TODAY, location, exercises: {}, initialTemplateSnapshot: { exercises: today.map(r => ({ name: r.name, machine: r.name })) } };
        AppState.exerciseUnits = {};
    };
    const sheet = () => document.querySelector('#aw-swap-sheet');
    const at = async (i) => { await lift.openSomethingElse(i); await flush(); };
    const pick = async (i = 0) => { window.eval(sheet().querySelectorAll('.aw-swap-pick')[i].getAttribute('onclick')); await flush(); };
    const picks = () => [...sheet().querySelectorAll('.aw-swap-pick .js-row__name')].map(x => x.textContent);

    it('“It’s not here” is only there for something a gym may not have', async () => {
        setUp(); start();
        await at(1);
        expect(sheet().textContent).not.toContain('It’s not here');
        await at(2);
        expect(sheet().textContent).toContain('It’s not here');
    });
    it('changes the plan too, and is remembered; Undo takes back both', async () => {
        setUp(); start();
        await at(2);
        await press('It’s not here', sheet());
        const [first] = picks();
        await pick();
        expect(AppState.currentWorkout.exercises[2].name).toBe(first);
        expect(saved('core')[2].name).toBe(first);
        expect(gym().gearFinds).toEqual({ 'ab wheel': 'no' });
        await h.toasts.at(-1).action.onClick();
        await flush();
        expect(saved('core')[2].name).toBe('Ab Wheel Rollout');
        expect(gym().gearFinds).toEqual({});
    });
    it('at another gym than usual, only today changes', async () => {
        setUp({ usual: 'Home Base' }); start();
        await at(2);
        await press('It’s not here', sheet());
        await pick();
        expect(saved('core')[2].name).toBe('Ab Wheel Rollout');
        expect(gym().gearFinds).toEqual({ 'ab wheel': 'no' });
    });
    it('a pick that needs something we’re not sure of says so', async () => {
        setUp({ workouts: { core: [row('Plank', { reps: 1, progression: 'hold' })] } });
        start([row('Plank', { reps: 1, progression: 'hold' })]);
        await at(0);
        const r = [...sheet().querySelectorAll('.aw-swap-pick')].find(x => x.textContent.includes('Ab Wheel'));
        if (r) expect(r.textContent).toContain('Needs an ab wheel, and we’re not sure there is one');
        expect(picks().length).toBeGreaterThan(0);
    });
});

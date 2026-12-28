// "From now on": a change someone agreed with their trainer goes into the saved
// workouts, all of it or nothing, and can be put back. The workouts may have
// been edited since the trainer looked at them, or since the change was made.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
    store: new Map(), commits: 0,
    AppState: { currentUser: { uid: 'u1' }, getTodayDateString: () => '2027-01-13', workoutPlans: [], _cachedLocations: [], exerciseDatabase: [{ name: 'Plank', tags: ['isometric'] }] },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const mock = (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store);
    const hasUndefined = (v) => v === undefined || (v && typeof v === 'object' && Object.values(v).some(hasUndefined));
    return {
        ...mock,
        writeBatch: () => {
            const b = mock.writeBatch();
            return { ...b, set: (ref, data, opts) => { if (hasUndefined(data)) throw new Error(`undefined in ${ref.__path}`); b.set(ref, data, opts); }, commit: async () => { h.commits += 1; await b.commit(); } };
        },
    };
});
vi.mock('../../js/core/features/plan.js', () => ({ savePlan: vi.fn(async () => true), clearPlanCache: vi.fn() }));

const { takeOffer, undoOffer, putDayBack } = await import('../../js/core/features/take-offer.js');
const { ownPlan, withOffer } = await import('../../js/core/features/own-plan.js');
const changes = await import('../../js/core/features/plan-changes.js');

const WEEK = '2027-01-11';
const W = `users/u1/planChanges/${WEEK}`;
const row = (name, sets, reps, more = {}) => ({ name, machine: name, sets, reps, ...more });
const LEGS = [
    row('Leg Press', 4, 8, { equipment: 'Linear Leg Press', equipmentId: 'e1', role: 'primary', weight: 300 }),
    row('Machine Squat', 3, 10, { equipment: 'Power Squat', equipmentId: 'e2', pattern: 'knee-dominant', repRange: [8, 12], weight: 180, notes: 'Feet high' }),
    row('Leg Extension', 3, 12, { weight: 90, keep: true }),
    row('Seated Calf Raise', 3, 15, { weight: 70 }),
];
const PUSH = [row('Bench Press', 4, 6, { role: 'primary', weight: 185 }), row('Plank', 3, 1, { progression: 'hold' })];
const curl = row('Lying Leg Curl', 3, 12, { equipment: 'Prone Curl', equipmentId: 'e9', bodyPart: 'Legs', equipmentType: 'Machine', pattern: 'knee-flexion' });

const saved = (id) => h.store.get(`users/u1/workoutTemplates/${id}`);
const names = (id) => saved(id).exercises.map(r => r.name);
const week = () => h.store.get(W);
const plan = () => ownPlan({ weekPlan: { mode: 'order', order: ['legs', 'push', 'rest'] }, templates: h.AppState.workoutPlans });
const rowsOf = (key) => plan().days.find(d => d.key === key).exercises;
/** Take what the trainer sends for these days. */
const take = (days, opts) => { const was = plan(); return takeOffer(was, withOffer(was, { days: Object.entries(days).map(([key, exercises]) => ({ key, exercises })) }), opts); };
const swapped = (rows, name, to) => rows.map(r => (r.name === name ? to : r));
const edit = (id, fn) => { const next = { ...saved(id), exercises: fn(saved(id).exercises) }; h.store.set(`users/u1/workoutTemplates/${id}`, next); };

beforeEach(() => {
    h.store.clear();
    h.commits = 0;
    changes.clearWeekChanges();
    h.AppState.workoutPlans = [{ id: 'legs', name: 'Legs', exercises: LEGS }, { id: 'push', name: 'Push', exercises: PUSH }];
    h.AppState._cachedLocations = [];
    for (const t of h.AppState.workoutPlans) h.store.set(`users/u1/workoutTemplates/${t.id}`, structuredClone(t));
});

describe('taking an offer from now on', () => {
    it('a trade goes in the saved workout, and what stays is left exactly as it was', async () => {
        const got = await take({ day1: swapped(rowsOf('day1'), 'Machine Squat', curl) });
        expect(got.ok).toBe(true);
        expect(names('legs')).toEqual(['Leg Press', 'Lying Leg Curl', 'Leg Extension', 'Seated Calf Raise']);
        expect(saved('legs').exercises[0]).toEqual(LEGS[0]);
        expect(saved('legs').exercises[2]).toEqual(LEGS[2]);
        expect(saved('legs').exercises[1]).toMatchObject({ sets: 3, reps: 12, equipment: 'Prone Curl', equipmentId: 'e9', pattern: 'knee-flexion', rotatedFrom: 'Machine Squat', rotatedAt: '2027-01-13' });
        // The old exercise's weight, range and note aren't about the new one.
        for (const k of ['weight', 'repRange', 'notes']) expect(saved('legs').exercises[1]).not.toHaveProperty(k);
        expect(h.AppState.workoutPlans[0].exercises.map(r => r.name)).toEqual(names('legs'));
    });
    it('shows with the week’s other changes', async () => {
        h.store.set(W, { week: WEEK, createdAt: 'x', changes: [{ from: 'A', to: 'B', state: 'done' }], before: [] });
        await take({ day1: swapped(rowsOf('day1'), 'Machine Squat', curl) });
        expect(week().changes).toHaveLength(2);
        expect(week().changes[1]).toMatchObject({ kind: 'swap', from: 'Machine Squat', to: 'Lying Leg Curl', templateId: 'legs', templateName: 'Legs', index: 1, state: 'done', why: 'you agreed with your trainer' });
        expect(week().days || []).toEqual([]);
    });
    it('anything more than trades is kept as one change to that day', async () => {
        await take({ day1: rowsOf('day1').slice(0, 3).map((r, i) => (i ? r : { ...r, sets: 5, reps: 5 })) });
        expect(names('legs')).toEqual(['Leg Press', 'Machine Squat', 'Leg Extension']);
        expect(saved('legs').exercises[0]).toEqual({ ...LEGS[0], sets: 5, reps: 5 });
        expect(week().changes).toEqual([]);
        expect(week().days).toMatchObject([{ templateId: 'legs', templateName: 'Legs', state: 'done', what: 'Seated Calf Raise is out. Leg Press is now 5 sets of 5', gone: ['Seated Calf Raise'] }]);
    });
    it('every day is saved at once', async () => {
        await take({ day1: swapped(rowsOf('day1'), 'Machine Squat', curl), day2: rowsOf('day2').slice(0, 1) });
        expect(names('legs')).toContain('Lying Leg Curl');
        expect(names('push')).toEqual(['Bench Press']);
        expect(h.commits).toBe(1);
    });
    it('a workout edited since the trainer looked stays as it is, and so does the rest', async () => {
        const days = { day1: swapped(rowsOf('day1'), 'Machine Squat', curl), day2: rowsOf('day2').slice(0, 1) };
        edit('push', rows => [...rows, row('Dip', 3, 10)]);
        expect(await take(days)).toEqual({ ok: false, reason: 'changed' });
        expect(names('legs')).toContain('Machine Squat');
        expect(week()).toBeUndefined();
    });
    it('a deleted workout, or no change at all, saves nothing', async () => {
        expect(await take({ day1: rowsOf('day1') })).toEqual({ ok: false, reason: 'nothing' });
        const days = { day1: rowsOf('day1').slice(1) };
        h.store.delete('users/u1/workoutTemplates/legs');
        expect(await take(days)).toEqual({ ok: false, reason: 'changed' });
        expect(h.commits).toBe(0);
    });
    it('an exercise that’s gone because this gym doesn’t have it stays at the other gyms', async () => {
        h.AppState._cachedLocations = [{ id: 'g2', name: 'Uptown' }];
        await take({ day1: swapped(rowsOf('day1'), 'Machine Squat', curl) }, { notHere: ['Machine Squat'], otherGyms: ['Uptown'] });
        expect(saved('legs').exercises[1].atGyms).toEqual([{ gym: 'Uptown', gymId: 'g2', inPlaceOf: 'Lying Leg Curl', name: 'Machine Squat', equipment: 'Power Squat', equipmentId: 'e2' }]);
    });
    it('the rules know what went out, so it isn’t suggested straight back', async () => {
        await take({ day1: rowsOf('day1').slice(0, 3) });
        expect(await changes.loadChangeLog()).toEqual([{ from: 'Seated Calf Raise', fromEquipment: null, date: WEEK }]);
    });
});

describe('undo', () => {
    it('puts every day back as it was, and takes it off the week’s list', async () => {
        const got = await take({ day1: swapped(rowsOf('day1'), 'Machine Squat', curl), day2: rowsOf('day2').slice(0, 1) });
        expect(await undoOffer(got.taken)).toEqual({ undone: 2, left: 0 });
        expect(saved('legs').exercises).toEqual(LEGS);
        expect(saved('push').exercises).toEqual(PUSH);
        expect([...week().changes, ...week().days].map(c => c.state)).toEqual(['undone', 'undone']);
        expect(await changes.loadChangeLog()).toEqual([]);
    });
    it('sets and reps go back too, and a weight logged since stays', async () => {
        const got = await take({ day1: rowsOf('day1').map((r, i) => (i ? r : { ...r, sets: 5, reps: 5 })) });
        edit('legs', rows => rows.map((r, i) => (i ? r : { ...r, weight: 320 })));
        await undoOffer(got.taken);
        expect(saved('legs').exercises[0]).toEqual({ ...LEGS[0], weight: 320 });
    });
    it('a workout edited since keeps the edit; the other day still goes back', async () => {
        const got = await take({ day1: swapped(rowsOf('day1'), 'Machine Squat', curl), day2: rowsOf('day2').slice(0, 1) });
        edit('push', rows => [...rows, row('Dip', 3, 10)]);
        expect(await undoOffer(got.taken)).toEqual({ undone: 1, left: 1 });
        expect(names('push')).toEqual(['Bench Press', 'Dip']);
        expect(saved('legs').exercises).toEqual(LEGS);
        expect(week().days[0].state).toBe('done');
    });
    it('a second change on top can be undone, then the first', async () => {
        const first = await take({ day1: swapped(rowsOf('day1'), 'Machine Squat', curl) });
        const second = await take({ day1: rowsOf('day1').slice(0, 3) });
        await undoOffer(second.taken);
        expect(names('legs')).toEqual(['Leg Press', 'Lying Leg Curl', 'Leg Extension', 'Seated Calf Raise']);
        await undoOffer(first.taken);
        expect(saved('legs').exercises).toEqual(LEGS);
    });
});

describe('putting it back from the Plan page', () => {
    it('a day’s change goes back, and what returns is left alone for a while', async () => {
        await take({ day1: rowsOf('day1').slice(0, 3) });
        expect(await putDayBack(WEEK, week().days[0])).toBe(true);
        expect(names('legs')).toEqual(LEGS.map(r => r.name));
        expect(saved('legs').exercises[3].holdUntil > '2027-01-13').toBe(true);
        expect(saved('legs').exercises[0]).toEqual(LEGS[0]);
        expect(week().days[0].state).toBe('undone');
        expect(await putDayBack(WEEK, week().days[0])).toBe(false);
    });
    it('a trade put back on the Plan page gets its own reps back', async () => {
        const rollout = row('Ab Wheel Rollout', 3, 10);
        await take({ day2: swapped(rowsOf('day2'), 'Plank', rollout) });
        await changes.undoWeekChange(WEEK, week().changes[0]);
        expect(saved('push').exercises[1]).toMatchObject({ name: 'Plank', reps: 1, progression: 'hold' });
    });
});

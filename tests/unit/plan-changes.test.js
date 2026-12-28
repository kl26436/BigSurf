// What someone does about a changed exercise, against saved workouts that may
// have been edited since: put it back, say yes to the ones waiting, keep one,
// or pick a different one now.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
    store: new Map(),
    AppState: { currentUser: { uid: 'u1' }, getTodayDateString: () => '2027-01-13', workoutPlans: [], exerciseDatabase: [{ name: 'Pec Deck', bodyPart: 'Chest', equipmentType: 'Machine' }] },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const mock = createFirestoreMock(h.store);
    const hasUndefined = (v) => v === undefined || (v && typeof v === 'object' && Object.values(v).some(hasUndefined));
    return {
        ...mock,
        // The real one merges when told to, and refuses undefined.
        setDoc: async (ref, data, opts) => {
            if (hasUndefined(data)) throw new Error(`undefined in ${ref.__path}`);
            return mock.setDoc(ref, opts?.merge ? { ...(h.store.get(ref.__path) || {}), ...data } : data);
        },
    };
});
vi.mock('../../js/core/features/plan.js', () => ({ savePlan: vi.fn(async () => true), clearPlanCache: vi.fn() }));

const m = await import('../../js/core/features/plan-changes.js');
const { savePlan } = await import('../../js/core/features/plan.js');
const { applyChange, HOLD_WEEKS } = await import('../../js/core/features/exercise-clock.js');
const { addDaysTo } = await import('../../js/core/features/plan-days.js');

const WEEK = '2027-01-11';
const T = 'users/u1/workoutTemplates/push';
const W = `users/u1/planChanges/${WEEK}`;
const bench = { name: 'Bench Press', machine: 'Bench Press', role: 'primary', sets: 4, reps: 6 };
const pec = { name: 'Pec Deck', machine: 'Pec Deck', equipment: 'Pec Deck Machine', sets: 3, reps: 12 };
const pushdown = { name: 'Triceps Pushdown', machine: 'Triceps Pushdown', sets: 3, reps: 12 };
const toFly = { kind: 'swap', templateId: 'push', templateName: 'Push', index: 1, from: 'Pec Deck', fromEquipment: 'Pec Deck Machine', to: 'Cable Fly', equipment: 'Cable Station', equipmentId: 'e2', bodyPart: 'Chest', equipmentType: 'Cable', code: 'time', why: 'you’ve done it for 9 weeks' };
const toRope = { kind: 'swap', templateId: 'push', templateName: 'Push', index: 2, from: 'Triceps Pushdown', fromEquipment: null, to: 'Skull Crusher', equipment: null, equipmentId: null, bodyPart: 'Arms', equipmentType: 'Barbell', code: 'time', why: 'you’ve done it for 9 weeks' };
const before = [bench, pec, pushdown];
const rows = () => h.store.get(T).exercises;
const names = () => rows().map(r => r.name);
const states = () => h.store.get(W).changes.map(c => c.state);

function made(changes = [toFly, toRope]) {
    const now = before.map((r, i) => { const c = changes.find(x => x.index === i); return c ? applyChange(r, c, { today: WEEK }) : r; });
    h.store.set(T, { name: 'Push', exercises: now });
    h.store.set(W, { week: WEEK, changes: changes.map(c => ({ ...c, state: 'done' })), before: [{ templateId: 'push', exercises: before }] });
}
function waiting(changes = [toFly, toRope]) {
    h.store.set(T, { name: 'Push', exercises: before });
    h.store.set(W, { week: WEEK, changes: changes.map(c => ({ ...c, state: 'waiting' })), before: [] });
}
const save = (fn) => h.store.set(T, { ...h.store.get(T), exercises: fn(rows()) });

beforeEach(() => {
    h.store.clear();
    m.clearWeekChanges();
    h.AppState.workoutPlans = [{ id: 'push', name: 'Push', exercises: [] }];
});

describe('putting changes back', () => {
    it('all of a week: every exercise is back and stays for a while', async () => {
        made();
        expect(names()).toEqual(['Bench Press', 'Cable Fly', 'Skull Crusher']);
        expect(await m.undoWeekChange(WEEK)).toEqual({ undone: 2, left: 0 });
        expect(names()).toEqual(['Bench Press', 'Pec Deck', 'Triceps Pushdown']);
        expect(rows()[1].equipment).toBe('Pec Deck Machine');
        expect(rows()[1].holdUntil).toBe(addDaysTo('2027-01-13', HOLD_WEEKS * 7));
        expect(rows()[1].rotatedFrom).toBeUndefined();
        expect(states()).toEqual(['undone', 'undone']);
        expect(h.AppState.workoutPlans[0].exercises).toEqual(rows());
    });

    it('one of them, after the workout was reordered and its sets changed', async () => {
        made();
        save(([a, b, c]) => [c, a, { ...b, sets: 5 }]);
        await m.undoWeekChange(WEEK, toFly);
        expect(names()).toEqual(['Skull Crusher', 'Bench Press', 'Pec Deck']);
        expect(rows()[2].sets).toBe(5);
        expect(states()).toEqual(['undone', 'done']);
    });

    it('an exercise someone changed again since is left alone', async () => {
        made([toFly]);
        save(([a, , c]) => [a, { name: 'Dumbbell Fly', machine: 'Dumbbell Fly', sets: 3, reps: 10 }, c]);
        expect(await m.undoWeekChange(WEEK, toFly)).toEqual({ undone: 0, left: 1 });
        expect(names()[1]).toBe('Dumbbell Fly');
        expect(states()).toEqual(['done']);
    });

    it('from the workout editor: this week’s, or a change from before there were records', async () => {
        made([toFly]);
        expect(await m.putBack('push', 'Cable Fly')).toBe(true);
        expect(names()[1]).toBe('Pec Deck');
        expect(states()).toEqual(['undone']);

        h.store.delete(W);
        m.clearWeekChanges();
        save(([a, , c]) => [a, { name: 'Cable Fly', machine: 'Cable Fly', sets: 4, reps: 15, rotatedFrom: 'Pec Deck', rotatedAt: '2026-12-06' }, c]);
        expect(await m.putBack('push', 'Cable Fly')).toBe(true);
        expect(rows()[1]).toMatchObject({ name: 'Pec Deck', machine: 'Pec Deck', sets: 4, reps: 15, bodyPart: 'Chest' });
        expect(rows()[1].rotatedFrom).toBeUndefined();
        expect(await m.putBack('push', 'Bench Press')).toBe(false);
    });
});

describe('waiting changes', () => {
    it('yes makes them, and they can still be put back', async () => {
        waiting();
        expect(await m.makeWaitingChanges(WEEK)).toEqual({ made: 2, missed: 0 });
        expect(names()).toEqual(['Bench Press', 'Cable Fly', 'Skull Crusher']);
        expect(rows()[1]).toMatchObject({ sets: 3, rotatedFrom: 'Pec Deck', equipment: 'Cable Station' });
        expect(states()).toEqual(['done', 'done']);
        m.clearWeekChanges();
        expect((await m.undoWeekChange(WEEK)).undone).toBe(2);
        expect(names()).toEqual(['Bench Press', 'Pec Deck', 'Triceps Pushdown']);
    });

    it('an exercise taken out of the workout since is missed, not forced back in', async () => {
        waiting();
        save(([a, , c]) => [a, c]);
        expect(await m.makeWaitingChanges(WEEK)).toEqual({ made: 1, missed: 1 });
        expect(names()).toEqual(['Bench Press', 'Skull Crusher']);
        expect(states()).toEqual(['missed', 'done']);
    });

    it('the report card says yes with its own short list', async () => {
        waiting();
        expect(await m.makeWaitingChanges(WEEK, [{ from: 'Pec Deck', to: 'Cable Fly', workout: 'Push' }])).toEqual({ made: 1, missed: 0 });
        expect(states()).toEqual(['done', 'waiting']);
    });

    it('a second yes does nothing', async () => {
        waiting();
        await m.makeWaitingChanges(WEEK);
        const once = JSON.stringify(rows());
        expect(await m.makeWaitingChanges(WEEK)).toEqual({ made: 0, missed: 0 });
        expect(JSON.stringify(rows())).toBe(once);
    });

    it('not this week leaves the workout alone', async () => {
        waiting();
        await m.skipWaitingChanges(WEEK);
        expect(states()).toEqual(['skipped', 'skipped']);
        expect(names()).toEqual(['Bench Press', 'Pec Deck', 'Triceps Pushdown']);
    });
});

describe('one exercise, by hand', () => {
    it('keep, change and clear find it by name wherever it is now', async () => {
        waiting();
        save(([a, b, c]) => [c, { ...b, holdUntil: '2027-02-01' }, a]);
        await m.markExercise('push', 'Triceps Pushdown', { keep: true });
        await m.markExercise('push', 'Pec Deck', { change: 'asked' });
        expect(rows()[0].keep).toBe(true);
        expect(rows()[1]).toMatchObject({ change: 'asked' });
        expect(rows()[1].holdUntil).toBeUndefined();
        await m.markExercise('push', 'Pec Deck', null);
        expect(rows()[1].change).toBeUndefined();
        expect(await m.markExercise('push', 'Not Here', { keep: true })).toBe(false);
    });

    it('a pick is made now, kept with the week’s record, and its Undo holds nothing', async () => {
        h.store.set(T, { name: 'Push', exercises: before });
        const done = await m.changeNow('push', 'Pec Deck', { name: 'Cable Fly', equipment: 'Cable Station', equipmentId: 'e2', bodyPart: 'Chest', equipmentType: 'Cable' });
        expect(names()[1]).toBe('Cable Fly');
        expect(rows()[1]).toMatchObject({ sets: 3, reps: 12, rotatedFrom: 'Pec Deck' });
        expect(states()).toEqual(['done']);
        await m.undoWeekChange(done.week, done.change, { hold: false });
        expect(rows()[1]).toEqual(pec);
    });

    it('taking turns keeps the exercise and adds the other', async () => {
        h.store.set(T, { name: 'Push', exercises: before });
        const done = await m.changeNow('push', 'Pec Deck', { name: 'Cable Fly' }, { kind: 'turns' });
        expect(names()[1]).toBe('Pec Deck');
        expect(rows()[1].alternates.map(a => a.name)).toEqual(['Cable Fly']);
        await m.undoWeekChange(done.week, done.change, { hold: false });
        expect(rows()[1].alternates).toBeUndefined();
    });

    it('on Sunday evening a pick joins next week’s record, the one the Plan page shows', async () => {
        waiting([toRope]);
        h.store.set('users/u1/planChanges/2027-01-18', { ...h.store.get(W), week: '2027-01-18' });
        const done = await m.changeNow('push', 'Pec Deck', { name: 'Cable Fly' });
        expect(done.week).toBe('2027-01-18');
        expect(h.store.get('users/u1/planChanges/2027-01-18').changes.map(c => c.state)).toEqual(['waiting', 'done']);
    });

    it('how much changes also says how often pairs take turns', async () => {
        await m.setVariety('lots');
        expect(savePlan).toHaveBeenLastCalledWith({ variety: 'lots', varietyCadence: 'weekly' });
        await m.setVariety('some');
        expect(savePlan).toHaveBeenLastCalledWith({ variety: 'some', varietyCadence: 'biweekly' });
    });
});

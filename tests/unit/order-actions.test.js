// Rest, skip, reorder, and switching between fixed days and an order: what is saved.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
    store: new Map(),
    log: [],
    AppState: { currentUser: { uid: 'u1' }, getTodayDateString: () => '2027-01-06', workoutPlans: [], settings: {} },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/data/data-manager.js', () => ({ loadAllWorkouts: async () => h.log }));

const { restToday, skipWorkout, undoSkip, makeNext, saveRows, followInOrder, sameDaysEveryWeek, dropFromOrder } = await import('../../js/core/features/order-actions.js');
const { currentWeekPlan, saveWeekPlan } = await import('../../js/core/features/week-plan.js');
const { startOrder, isOrderPlan, planTemplateIds, workoutsPerWeek } = await import('../../js/core/features/plan-days.js');
const { rowsOf } = await import('../../js/core/features/order-view.js');

const P = 'users/u1/preferences/weekPlan';
const RUN = 'users/u1/programs/p1';
const MON = '2027-01-04';
const EIGHT = ['push', 'pull', 'legs', 'rest', 'arms', 'rest'];
const did = (id, date) => ({ id: `${id}${date}`, templateId: id, workoutType: id, date, completedAt: `${date}T18:00:00.000Z` });
const saved = () => h.store.get(P);
const next = () => currentWeekPlan({ workouts: h.log }).ahead.next;

beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-06T15:00:00Z'), toFake: ['Date'] });
    h.store.clear();
    h.log = [did('push', MON), did('pull', '2027-01-05')];
    h.AppState.workoutPlans = ['push', 'pull', 'legs', 'arms'].map(id => ({ id, name: id, exercises: [] }));
    h.store.set(RUN, { id: 'p1', active: true, startDate: MON, weeks: 4, split: { mon: 'push' }, name: 'Mine' });
    h.store.set('users/u1/programs/old', { id: 'old', active: false, split: { mon: 'pull' } });
    const plan = startOrder(EIGHT, { today: MON, nowIso: `${MON}T05:00:00.000Z` });
    h.store.set(P, plan);
    h.AppState._weekPlan = plan;
});
afterEach(() => vi.useRealTimers());

describe('a plan that runs in order', () => {
    it('rest today, then take it back: the plan is as it was', async () => {
        const before = saved();
        expect(await restToday()).toBe(true);
        expect(next()).toMatchObject({ templateId: 'legs', date: '2027-01-07' });
        expect(await restToday(false)).toBe(true);
        expect(next()).toMatchObject({ templateId: 'legs', date: '2027-01-06' });
        expect({ ...saved(), updatedAt: 0 }).toEqual({ ...before, updatedAt: 0 });
    });
    it('skip, then undo', async () => {
        const skip = await skipWorkout('legs');
        expect(next().templateId).toBe('arms');
        expect(await undoSkip(skip)).toBe(true);
        expect(saved().skips).toEqual([]);
        expect(next()).toMatchObject({ templateId: 'legs', date: '2027-01-06' });
    });
    it('a rest or a skip never writes back an older order', async () => {
        h.store.set(P, { ...saved(), order: ['arms', 'rest'] }); // changed on another phone
        await restToday();
        expect(saved().order).toEqual(['arms', 'rest']);
        expect(saved().restedOn).toBe('2027-01-06');
    });
    it('make another one next', async () => {
        await makeNext(4);
        expect(next()).toMatchObject({ templateId: 'arms', date: '2027-01-06' });
        expect(h.store.get(RUN).split).toEqual({ mon: 'push' });
    });
    it('an edit saves the plan and the weeks running on it together', async () => {
        const rows = [...rowsOf(EIGHT), { v: 'push', from: null }];
        expect(await saveRows(rows)).toBe(true);
        expect(saved().order).toEqual([...EIGHT, 'push']);
        expect(h.store.get(RUN)).toMatchObject({ order: [...EIGHT, 'push'], split: {}, name: 'Mine' });
        expect(h.store.get('users/u1/programs/old').order).toBeUndefined();
        expect(next().templateId).toBe('legs');
    });
    it('won’t save an order with no workout, or one that isn’t there', async () => {
        const before = saved();
        expect(await saveRows([{ v: 'rest', from: 3 }])).toBe(false);
        expect(await saveRows([{ v: 'gone', from: null }])).toBe(false);
        expect(saved()).toBe(before);
    });
});

describe('deleting a saved workout', () => {
    it('comes out of the order, and the rest stays as it was', async () => {
        expect(await dropFromOrder('legs')).toBe(true);
        expect(saved().order).toEqual(['push', 'pull', 'rest', 'arms', 'rest']);
        expect(next().templateId).toBe('arms');
        expect(await dropFromOrder('legs')).toBe(false);
    });
    it('the only one left leaves no plan, not an order of rest days', async () => {
        h.AppState._weekPlan = startOrder(['legs', 'rest'], { today: MON, nowIso: `${MON}T05:00:00.000Z` });
        h.store.set(P, h.AppState._weekPlan);
        expect(await dropFromOrder('legs')).toBe(true);
        expect(saved()).toMatchObject({ mode: 'week', days: {} });
        expect(planTemplateIds(saved())).toEqual([]);
    });
    it('a weekday plan is left to do what it did before', async () => {
        h.AppState._weekPlan = { days: { mon: 'legs' }, restDays: [] };
        expect(await dropFromOrder('legs')).toBe(false);
    });
});

describe('switching', () => {
    const days = { mon: 'push', tue: 'pull', wed: 'legs', thu: null, fri: 'arms', sat: null, sun: null };
    it('weekdays to an order starts at what is due, and the running weeks follow', async () => {
        h.store.set(P, { days, restDays: [] });
        h.AppState._weekPlan = saved();
        expect(await followInOrder(days)).toBe(true);
        expect(saved()).toMatchObject({ mode: 'order', order: ['push', 'pull', 'legs', 'rest', 'arms', 'rest', 'rest'] });
        expect(next()).toMatchObject({ templateId: 'legs', date: '2027-01-06' });
        expect(h.store.get(RUN)).toMatchObject({ order: saved().order, split: {} });
    });
    it('back to weekdays marks the record, so the database lets it through', async () => {
        await saveRows(rowsOf(EIGHT));
        expect(await sameDaysEveryWeek(days, ['sun'])).toBe(true);
        expect(saved()).toMatchObject({ mode: 'week', days, restDays: ['sun'] });
        expect(saved().order).toBeUndefined();
        expect(h.store.get(RUN)).toMatchObject({ split: days, order: null });
        // It reads as a plan by weekday everywhere.
        expect(isOrderPlan(saved())).toBe(false);
        expect(currentWeekPlan({ workouts: h.log })).toBe(h.AppState._weekPlan);
        expect(workoutsPerWeek(saved())).toBe(4);
        expect(planTemplateIds(saved())).toEqual(['push', 'pull', 'legs', 'arms']);
        // And later weekday edits save as they always did.
        expect(await saveWeekPlan({ mon: 'arms' }, [])).toBe(true);
        expect(saved().days).toEqual({ mon: 'arms' });
    });
    it('without that choice, weekdays still never replace an order', async () => {
        expect(await saveWeekPlan(days, [])).toBe(false);
        expect(isOrderPlan(saved())).toBe(true);
    });
});

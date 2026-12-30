// A plan that runs in order is never overwritten by something that only knows
// Monday to Sunday, and a Monday to Sunday plan behaves exactly as before.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
    store: new Map(),
    AppState: { currentUser: { uid: 'u1' }, getTodayDateString: () => '2027-01-13', workouts: [], workoutPlans: [], settings: {} },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));

const { saveWeekPlan, saveOrder, currentWeekPlan, nextPlanned, todayCard } = await import('../../js/core/features/week-plan.js');
const { startOrder, isOrderPlan } = await import('../../js/core/features/plan-days.js');
const { buildWeeklyReviewRequest } = await import('../../functions/weekly-review.js');
const { fakeAdminDb } = await import('../fixtures/admin-db-mock.js');

const P = 'users/u1/preferences/weekPlan';
const WED = '2027-01-13';
const templates = ['push', 'pull', 'legs', 'arms'].map(id => ({ id, name: id[0].toUpperCase() + id.slice(1), exercises: [] }));
const eight = ['push', 'pull', 'rest', 'legs', 'arms', 'rest', 'push', 'rest'];
const order = () => startOrder(eight, { nextIndex: 0, today: WED, nowIso: `${WED}T12:00:00.000Z` });
const week = { days: { mon: 'push', wed: 'pull', fri: 'legs' }, restDays: ['sun'], updatedAt: 'x' };

beforeEach(() => { h.store.clear(); h.AppState._weekPlan = undefined; h.AppState.workoutPlans = templates; });

describe('saving', () => {
    it('Monday to Sunday saves as it always did', async () => {
        h.store.set(P, week);
        expect(await saveWeekPlan({ mon: 'legs' }, ['sun'])).toBe(true);
        expect(h.store.get(P)).toMatchObject({ days: { mon: 'legs' }, restDays: ['sun'] });
        expect(h.AppState._weekPlan.days.mon).toBe('legs');
    });

    it('refuses over an order made on another phone, and takes that order on', async () => {
        h.AppState._weekPlan = week; // this phone still thinks it is Monday to Sunday
        h.store.set(P, order());
        expect(await saveWeekPlan({ mon: 'legs' }, [])).toBe(false);
        expect(h.store.get(P)).toEqual(order());
        expect(isOrderPlan(h.AppState._weekPlan)).toBe(true);
    });

    it('stores an order without the week view’s own fields', async () => {
        h.AppState._weekPlan = order();
        const view = currentWeekPlan();
        expect(view.ahead).toBeTruthy();
        expect(await saveOrder(view)).toBe(true);
        expect(Object.keys(h.store.get(P)).sort()).toEqual(['mode', 'order', 'place', 'restedOn', 'skips', 'updatedAt']);
        expect(await saveOrder(week)).toBe(false);
    });
});

describe('reading', () => {
    it('hands a weekday plan back untouched, and none as none', () => {
        h.AppState._weekPlan = week;
        expect(currentWeekPlan()).toBe(week);
        h.AppState._weekPlan = null;
        expect(currentWeekPlan()).toBe(null);
    });

    it('after today: the next weekday, or the next in line', () => {
        const wed = new Date(`${WED}T12:00:00`);
        expect(nextPlanned(week, new Set(['mon']), { today: wed })).toMatchObject({ templateId: 'legs', label: 'Friday' });
        expect(nextPlanned(week, new Set(['mon']), { today: wed, known: new Set(['push']) })).toMatchObject({ templateId: 'push', label: 'Monday' });
        h.AppState._weekPlan = order();
        const plan = currentWeekPlan();
        expect(todayCard(plan, new Set(), wed)).toEqual({ kind: 'workout', templateId: 'push' });
        expect(nextPlanned(plan, new Set(), { today: wed, skipId: 'push' })).toMatchObject({ templateId: 'pull', label: 'Thursday' });
        expect(nextPlanned(plan, new Set(), { today: wed, skipId: 'push', known: new Set(['push', 'legs']) })).toMatchObject({ templateId: 'legs', label: 'Saturday' });
    });
});

describe('next up when this week has nothing left', () => {
    const sunday = new Date(2027, 0, 17, 21, 14); // evening: already Monday in UTC
    const all = new Set(['mon', 'wed', 'fri']);

    it('Sunday night names Monday’s workout, whatever was done this week', () => {
        expect(nextPlanned(week, all, { today: sunday })).toMatchObject({ templateId: 'push', label: 'Monday' });
        expect(nextPlanned(week, new Set(), { today: sunday })).toMatchObject({ templateId: 'push', label: 'Monday' });
    });

    it('Saturday too, once Saturday’s own workout is done', () => {
        const plan = { days: { mon: 'push', sat: 'arms' }, restDays: ['sun'] };
        expect(nextPlanned(plan, new Set(['mon', 'sat']), { today: new Date(2027, 0, 16, 12) })).toMatchObject({ templateId: 'push', label: 'Monday' });
    });

    it('passes over a deleted workout and the one on screen', () => {
        expect(nextPlanned(week, all, { today: sunday, known: new Set(['pull', 'legs']) })).toMatchObject({ templateId: 'pull', label: 'Wednesday' });
        expect(nextPlanned(week, all, { today: sunday, skipId: 'push' })).toMatchObject({ templateId: 'pull', label: 'Wednesday' });
    });

    it('says next week’s day when this week still has a day by that name', () => {
        const fridays = { days: { fri: 'legs' }, restDays: [] };
        expect(nextPlanned(fridays, new Set(['fri']), { today: new Date(2027, 0, 12, 12) })).toMatchObject({ templateId: 'legs', label: 'Next Friday' });
    });

    it('no plan, or an empty one, still offers nothing', () => {
        expect(nextPlanned(null, new Set(), { today: sunday })).toBe(null);
        expect(nextPlanned({ days: {}, restDays: ['sun'] }, new Set(), { today: sunday })).toBe(null);
    });
});

describe('the weekly review', () => {
    const review = async (weekPlan) => {
        const db = fakeAdminDb({
            'users/u1/preferences/settings': { weightUnit: 'lbs' }, 'users/u1/preferences/weekPlan': weekPlan,
            ...Object.fromEntries(templates.map(t => [`users/u1/workoutTemplates/${t.id}`, t])),
            'users/u1/workouts/w1': { date: '2027-01-12', completedAt: '2027-01-12T18:00:00Z', workoutType: 'Push', templateId: 'push', exercises: { exercise_0: { name: 'Leg Press', sets: [{ reps: 10, weight: 200, completed: true }] } } },
        });
        const built = await buildWeeklyReviewRequest(db.collection('users').doc('u1'), { db, force: true, now: new Date('2027-01-13T18:00:00Z') });
        return JSON.stringify(built.request?.messages || built);
    };
    it('never calls a day of an order missed', async () => {
        const text = await review(order());
        expect(text).toContain('nothing was missed');
        expect(text).not.toContain('planned days this week');
    });
    it('still counts planned days for a weekday plan', async () => {
        expect(await review(week)).toContain('trained 1 of 3 planned days this week');
    });
});

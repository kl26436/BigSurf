// A plan that runs in order, seen by the coach's older tools and the Sunday job.
import { describe, it, expect } from 'vitest';
import { loadPlanData } from '../../functions/plan-roll.js';
import { makeToolExecutors } from '../../functions/coach-tools.js';
import { weeklyPlanUpkeep } from '../../functions/plan-freshen.js';
import { SUN, day, user } from '../fixtures/plan-user.js';

describe('a plan in order', () => {
    it('on an order, the weekday tools say no and point the right way', async () => {
        const u = user();
        const saved = { mode: 'order', order: ['push', 'rest', 'push', 'rest'], place: { date: day(30), at: '9999', done: [], last: null }, skips: [], restedOn: null };
        await u.ref.collection('preferences').doc('weekPlan').set(saved);
        const tools = makeToolExecutors({ db: { collection: () => ({ doc: () => u.ref }) }, userId: 'u1', today: SUN });
        const wp = await tools.get_week_plan();
        expect(wp).toMatchObject({ workoutsPerWeek: 3.5, todayPlanned: 'Push' });
        expect(wp.comingUp).toHaveLength(8);
        const plan = await tools.get_plan();
        expect(plan.result.split).toBeUndefined();
        expect(plan.result.order).toContain('4 days, then repeat');
        expect((await tools.set_week_plan({ days: { mon: 'push' } })).error.code).toBe('order_plan');
        expect((await tools.update_plan({ split: { mon: 'push' } })).error).toBeDefined();
        const made = await tools.create_program({ name: 'Six weeks', goal: 'strength', weeks: 3, startDate: '2027-01-11', split: { mon: 'push' } });
        expect(made.error.code).toBe('order_plan');
        expect(u.get('preferences', 'weekPlan')).toEqual(saved);
    });

    it('the Sunday job moves an old starting point up to two weeks ago and changes nothing about today', async () => {
        const u = user();
        await u.ref.collection('preferences').doc('weekPlan').set({ mode: 'order', order: ['push', 'rest', 'rest'], place: { date: day(100), at: '9999', done: [], last: null }, skips: [], restedOn: null });
        const before = (await loadPlanData(u.ref, { today: SUN })).weekPlan.ahead;
        await weeklyPlanUpkeep(u.ref, { now: new Date('2027-01-11T01:30:00Z') });
        expect(u.get('preferences', 'weekPlan').place.date).toBe(day(14));
        expect((await loadPlanData(u.ref, { today: SUN })).weekPlan.ahead).toEqual(before);
        expect(u.size('planChanges')).toBe(1);
    });
});

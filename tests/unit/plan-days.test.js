import { describe, it, expect } from 'vitest';
import {
    planTemplateIds, workoutsPerWeek, normalizeOrder, planPlace, planAhead, weekViewOf, orderDaysBetween,
    startOrder, orderFromWeekdays, rebaseOrder, isOrderPlan, describeOrder, addDaysTo,
} from '../../js/core/features/plan-days.js';

const T = ['push', 'pull', 'front', 'cb', 'arms', 'back'].map(id => ({ id, name: `${id} day` }));
const ORDER = ['push', 'pull', 'front', 'rest', 'cb', 'arms', 'back', 'rest'];
const START = '2026-12-07'; // a Monday
const plan = (over = {}) => ({ ...startOrder(ORDER, { today: START, nowIso: `${START}T05:00:00.000Z` }), ...over });
const did = (id, date, at = '18:00') => ({ id: `${id}-${date}`, templateId: id, workoutType: `${id} day`, date, completedAt: `${date}T${at}:00.000Z` });
const ahead = (p, workouts, today, count = 9) => planAhead(p, { workouts, templates: T, today, count });
const short = (a) => a.days.map(d => d.templateId).join(' ');

describe('an order moves with the log, not the calendar', () => {
    it('starts at the first workout and lays the order out one entry a day', () => {
        const a = ahead(plan(), [], START);
        expect(a.today).toEqual({ kind: 'workout', index: 0, templateId: 'push' });
        expect(short(a)).toBe('push pull front rest cb arms back rest push');
    });

    it('done today: tomorrow is the next one', () => {
        const a = ahead(plan(), [did('push', START)], START);
        expect(a.today).toEqual({ kind: 'done', index: 0, templateId: 'push' });
        expect(a.next).toEqual({ index: 1, templateId: 'pull', date: '2026-12-08' });
    });

    it('three missed days lose nothing', () => {
        const a = ahead(plan(), [did('push', START)], '2026-12-11');
        expect(a.today.templateId).toBe('pull');
        expect(short(a)).toBe('pull front rest cb arms back rest push pull');
    });

    it('rests after the workout that has a rest after it, once', () => {
        const log = [did('push', '2026-12-07'), did('pull', '2026-12-08'), did('front', '2026-12-09')];
        expect(ahead(plan(), log, '2026-12-10').today.kind).toBe('rest');
        expect(ahead(plan(), log, '2026-12-11').today.templateId).toBe('cb');
        expect(ahead(plan(), log, '2026-12-14').today.templateId).toBe('cb');
    });

    it('a workout done early is ticked where it is; the one passed over is still next', () => {
        const log = [did('push', '2026-12-07'), did('front', '2026-12-08')];
        const a = ahead(plan(), log, '2026-12-10');
        expect(a.today.templateId).toBe('pull');
        expect(short(a)).toBe('pull cb arms back rest push pull front rest');
    });

    it('repeating one mid-round is an extra and moves nothing', () => {
        const log = [did('push', '2026-12-07'), did('pull', '2026-12-08'), did('push', '2026-12-09')];
        expect(ahead(plan(), log, '2026-12-10').today.templateId).toBe('front');
    });

    it('starting again with only passed-over ones left begins a new round and counts them missed', () => {
        const log = ['push', 'front', 'cb', 'arms', 'back', 'push'].map((id, i) => did(id, addDaysTo(START, i)));
        const p = planPlace(plan(), log, T);
        expect(p.missed).toEqual({ pull: 1 });
        expect([...p.done]).toEqual([0]);
        expect(ahead(plan(), log, '2026-12-14').today.templateId).toBe('pull');
    });

    it('a skip moves on and is remembered as missed', () => {
        const p = plan({ skips: [{ id: 'push', date: START, at: `${START}T12:00:00.000Z` }] });
        expect(ahead(p, [], START).today.templateId).toBe('pull');
        expect(planPlace(p, [], T).missed).toEqual({ push: 1 });
    });

    it('"Rest today" holds the place for one day', () => {
        const p = plan({ restedOn: START });
        expect(ahead(p, [], START).today.kind).toBe('rest');
        expect(ahead(p, [], START).next).toEqual({ index: 0, templateId: 'push', date: '2026-12-08' });
        expect(ahead(p, [], '2026-12-08').today.templateId).toBe('push');
    });

    it('two workouts in one day both count', () => {
        const log = [did('push', START, '10:00'), did('pull', START, '18:00')];
        expect(ahead(plan(), log, START).next.templateId).toBe('front');
    });

    it('a renamed-id workout still counts by name; cancelled, unfinished and older ones never do', () => {
        expect(ahead(plan(), [{ ...did('push', START), templateId: null }], START).today.kind).toBe('done');
        expect(ahead(plan(), [{ ...did('push', START), cancelledAt: 'x' }], START).today.kind).toBe('workout');
        expect(ahead(plan(), [{ ...did('push', START), completedAt: null }], START).today.kind).toBe('workout');
        expect(ahead(plan(), [did('push', '2026-12-01')], START).today.kind).toBe('workout');
    });

    it('a deleted workout puts the plan back by itself', () => {
        const log = [did('push', '2026-12-07'), did('pull', '2026-12-08')];
        expect(ahead(plan(), log, '2026-12-09').today.templateId).toBe('front');
        expect(ahead(plan(), log.slice(0, 1), '2026-12-09').today.templateId).toBe('pull');
    });

    it('the same workout twice in the order ticks one place at a time', () => {
        const p = startOrder(['a', 'rest', 'b', 'rest', 'a', 'rest'], { today: START, nowIso: `${START}T05:00:00Z` });
        const t = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }];
        const log = [did('a', '2026-12-07'), did('b', '2026-12-09'), did('a', '2026-12-11')];
        expect([...planPlace(p, log.slice(0, 2), t).done]).toEqual([0, 2]);
        expect(planPlace(p, log, t).rounds).toBe(1);
    });

    it('works with one workout, no rests, and an order that opens with rest', () => {
        const one = startOrder(['a'], { today: START, nowIso: START });
        expect(short(planAhead(one, { workouts: [], templates: [], today: START, count: 3 }))).toBe('a a a');
        const lead = startOrder(['rest', 'a', 'b'], { today: START, nowIso: START });
        expect(short(planAhead(lead, { workouts: [], templates: [], today: START, count: 5 }))).toBe('a b rest a b');
    });
});

describe('everything that thinks in weeks still can', () => {
    it('weekViewOf shows what was done, then what is due', () => {
        const log = [did('push', '2026-12-07'), did('pull', '2026-12-09')];
        const v = weekViewOf(plan(), { workouts: log, templates: T, today: '2026-12-10' });
        expect(v.days).toEqual({ mon: 'push', tue: null, wed: 'pull', thu: 'front', fri: null, sat: 'cb', sun: 'arms' });
        expect(v.restDays).toEqual(['fri']);
        expect(v.ahead.today.templateId).toBe('front');
    });
    it('leaves a weekday plan and no plan alone', () => {
        const wp = { days: { mon: 'push' }, restDays: ['sun'] };
        expect(weekViewOf(wp, { today: START })).toBe(wp);
        expect(weekViewOf(null, { today: START })).toBe(null);
    });
    it('orderDaysBetween joins the log to the plan', () => {
        const d = orderDaysBetween(plan(), { workouts: [did('push', '2026-12-07')], templates: T, today: '2026-12-08', from: '2026-12-07', to: '2026-12-13' });
        expect(d.map(x => `${x.date.slice(8)} ${x.templateId} ${x.status}`)).toEqual(['07 push done', '08 pull today', '09 front planned', '11 cb planned', '12 arms planned', '13 back planned']);
    });
    it('planTemplateIds reads a week, a program, a bare split and an order', () => {
        expect(planTemplateIds({ days: { mon: 'a', tue: 'rest', wed: 'b', thu: 'a' } })).toEqual(['a', 'b']);
        expect(planTemplateIds({ split: { mon: 'a' } })).toEqual(['a']);
        expect(planTemplateIds({ mon: 'a', sun: null })).toEqual(['a']);
        expect(planTemplateIds(plan())).toEqual(['push', 'pull', 'front', 'cb', 'arms', 'back']);
        expect(planTemplateIds(null)).toEqual([]);
    });
    it('workoutsPerWeek: six over eight days is 5.25', () => {
        expect(workoutsPerWeek(plan())).toBe(5.25);
        expect(workoutsPerWeek({ days: { mon: 'a', wed: 'b', fri: null } })).toBe(2);
    });
});

describe('starting, editing and moving over', () => {
    it('refuses an order that is empty, all rest, too long or names an unknown workout', () => {
        expect(normalizeOrder([]).ok).toBe(false);
        expect(normalizeOrder(['rest']).ok).toBe(false);
        expect(normalizeOrder(Array(22).fill('a')).ok).toBe(false);
        expect(normalizeOrder(['a', 'zz'], ['a']).ok).toBe(false);
        expect(normalizeOrder(['a', null, 'rest'], ['a'])).toEqual({ ok: true, order: ['a', 'rest', 'rest'] });
    });
    it('an edit keeps the chosen next workout', () => {
        const p = startOrder(ORDER, { nextIndex: 5, today: START, nowIso: `${START}T05:00:00Z` });
        expect(ahead(p, [], START).today.templateId).toBe('arms');
    });
    it('switching from weekdays starts at what is due this week', () => {
        const wp = { days: { mon: 'push', tue: 'front', wed: 'pull', thu: null, fri: 'back', sat: null, sun: null } };
        const p = orderFromWeekdays(wp, { satisfied: new Set(['mon', 'tue']), today: '2026-12-09', nowIso: '2026-12-09T12:00:00Z' });
        expect(p.order).toEqual(['push', 'front', 'pull', 'rest', 'back', 'rest', 'rest']);
        expect(ahead(p, [], '2026-12-09').today.templateId).toBe('pull');
        expect(isOrderPlan(p)).toBe(true);
    });
    it('rebasing changes nothing about today or what follows, and a late-synced workout still counts', () => {
        const log = ['push', 'front', 'cb', 'pull', 'arms'].map((id, i) => did(id, addDaysTo(START, i)));
        const p = plan({ skips: [{ id: 'back', date: '2026-12-13', at: '2026-12-13T09:00:00Z' }] });
        for (const upTo of ['2026-12-07', '2026-12-09', '2026-12-11']) {
            const r = rebaseOrder(p, { workouts: log, templates: T, upTo, nowIso: '2026-12-20T23:00:00Z' });
            for (const today of ['2026-12-12', '2026-12-13', '2026-12-16']) {
                expect(planAhead(r, { workouts: log, templates: T, today, count: 14 })).toEqual(planAhead(p, { workouts: log, templates: T, today, count: 14 }));
            }
        }
    });
    it('describes itself for the coach', () => {
        expect(describeOrder(startOrder(['push', 'rest'], { today: START, nowIso: START }), T)).toBe('2 days, then repeat: 1 push day · 2 rest');
    });
});

describe('the rest at the end of a round', () => {
    it('comes round again next time, whether or not the last one was taken', () => {
        const round = [did('push', '2026-12-07'), did('pull', '2026-12-08'), did('front', '2026-12-09'), did('cb', '2026-12-11'), did('arms', '2026-12-12'), did('back', '2026-12-13')];
        const seq = (today, n) => ahead(plan(), round, today, n).days.map(d => d.templateId);
        expect(seq('2026-12-14', 10)).toEqual(['rest', 'push', 'pull', 'front', 'rest', 'cb', 'arms', 'back', 'rest', 'push']);
        expect(seq('2026-12-15', 9)).toEqual(['push', 'pull', 'front', 'rest', 'cb', 'arms', 'back', 'rest', 'push']);
    });
    it('a rest at the start of the list is spent once', () => {
        const p = { ...startOrder(['rest', 'push', 'pull'], { today: START, nowIso: `${START}T05:00:00.000Z` }) };
        const w = [did('push', '2026-12-07'), did('pull', '2026-12-08')];
        const seq = (today) => planAhead(p, { workouts: w, templates: T, today, count: 4 }).days.map(d => d.templateId);
        expect(seq('2026-12-09')).toEqual(['rest', 'push', 'pull', 'rest']);
        expect(seq('2026-12-10')).toEqual(['push', 'pull', 'rest', 'push']);
    });
});

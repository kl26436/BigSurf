// Moving a few days for once: what the coming days hold, what an offer makes of
// them, and what's kept beside the plan. The plan itself is never changed.
import { describe, it, expect } from 'vitest';
import { daysAhead, keepMoved, realChanges } from '../../js/core/features/move-days.js';
import { arrange, cardRows, changeLine, leftOut, movedWeek, movedWords, onlyThisWeek, thisWeekOf, withMoved, workoutOn } from '../../js/core/features/moved-days.js';
import { planAhead, weekViewOf } from '../../js/core/features/plan-days.js';
import { buildPlanTimeline } from '../../js/core/features/plan-timeline.js';
import { draftNextWave } from '../../js/core/features/plan-roller.js';

const TODAY = '2026-12-30'; // a Wednesday, and a rest day
const T = ['ua', 'la', 'ub', 'lb', 'sa'].map((id, i) => ({ id, name: ['Upper A', 'Lower A', 'Upper B', 'Lower B', 'Shoulders & Arms'][i], exercises: [{ name: 'Row', sets: 3, reps: 10 }] }));
const WEEK = { days: { mon: 'ua', tue: 'la', thu: 'ub', fri: 'lb', sat: 'sa' }, restDays: ['wed', 'sun'] };
const did = (templateId, date) => ({ id: `${templateId}-${date}`, templateId, workoutType: T.find(t => t.id === templateId).name, date, completedAt: `${date}T18:00:00.000Z`, exercises: {} });
const DONE = [did('ua', '2026-12-28'), did('la', '2026-12-29')];
const NOW = `${TODAY}T15:00:00.000Z`;
const nameOf = (id) => T.find(t => t.id === id).name;

/** What the app does with an offer, from what's saved to what's saved after. */
function take(changes, { saved = WEEK, settings = {}, workouts = DONE, today = TODAY, nowIso = NOW, ...more } = {}) {
    const ahead = daysAhead({ saved, settings, workouts, templates: T, today, ...more });
    const real = realChanges(ahead.days, changes);
    const next = arrange(withMoved(saved, settings, today), ahead.days, real, { workouts, templates: T, today, nowIso });
    const movedDays = JSON.parse(JSON.stringify(keepMoved({ saved, settings, ahead, next, changes: real, today, nowIso, ...more })));
    return { ahead, next, real, settings: { ...settings, movedDays } };
}
const ids = (days) => days.map(d => d.id).join(' ');
/** The coming days as every page reads them. */
const after = (r, { saved = WEEK, workouts = DONE, today = TODAY } = {}) => ids(daysAhead({ saved, settings: r.settings, workouts, templates: T, today }).days);
const to = (...pairs) => pairs.map(([date, id]) => ({ date: `2026-12-${date}`, id }));
const FLYING = to(['30', 'ub'], ['31', 'lb']).concat({ date: '2027-01-01', id: 'rest' });

describe('flying on Friday', () => {
    const r = take(FLYING);
    it('starts from the days as they are', () => expect(ids(r.ahead.days)).toBe('rest ub lb sa rest ua la'));
    it('says each day, old and new, up to the next one that stays', () => {
        expect(cardRows(r.next).map(d => [d.was, d.id])).toEqual([['rest', 'ub'], ['ub', 'lb'], ['lb', 'rest'], ['sa', 'sa']]);
        expect(changeLine(r.next, nameOf, TODAY)).toBe('Today: Upper B. Tomorrow: Lower B. Friday: rest.');
        expect(leftOut(WEEK, r.next)).toEqual([]);
        expect(onlyThisWeek(r.next, TODAY)).toBe(true);
    });
    it('is how the coming days read after, and next week is as usual', () => {
        expect(after(r)).toBe('ub lb rest sa rest ua la');
        const plan = withMoved(WEEK, r.settings, TODAY);
        expect(workoutOn(plan, '2027-01-07')).toBe('ub');
        expect(movedWords(plan, T, TODAY)).toMatch(/^Wed Upper B · Thu Lower B · Fri rest/);
    });
    it('the plan stays as saved, and Monday nothing is left of it', () => {
        expect(withMoved(WEEK, r.settings, TODAY).days).toBe(WEEK.days);
        expect(withMoved(WEEK, r.settings, '2027-01-04')).toBe(WEEK);
    });
    it('this week has them on their new days, with the usual ones beside it', () => {
        const week = thisWeekOf(withMoved(WEEK, r.settings, TODAY), TODAY);
        expect(week.days).toMatchObject({ mon: 'ua', tue: 'la', wed: 'ub', thu: 'lb', fri: null, sat: 'sa' });
        expect(week.restDays).toEqual(['fri', 'sun']);
        expect(week.usual.days).toEqual(WEEK.days);
    });
    it('the Plan page says where each one came from', () => {
        const weekPlan = thisWeekOf(withMoved(WEEK, r.settings, TODAY), TODAY);
        const tl = buildPlanTimeline({ plan: { name: 'x', createdAt: '2026-12-01' }, programs: [], weekPlan, templates: T, workouts: DONE, today: TODAY, goals: [], events: [], measurements: [], dexa: [] });
        const [now, then] = [tl.weeks.find(w => w.weekStart <= TODAY && TODAY <= w.weekEnd), tl.weeks.find(w => w.weekStart > TODAY)];
        const cells = now.days.filter(c => c.date >= TODAY).map(c => [c.day, c.templateId, c.movedFrom || '']);
        expect(cells).toEqual([['wed', 'ub', 'thu'], ['thu', 'lb', 'fri'], ['sat', 'sa', '']]);
        expect(then.days.map(c => c.day)).toEqual(['mon', 'tue', 'thu', 'fri', 'sat']);
    });
    it('the weeks after that are planned from the usual days', () => {
        const weekPlan = thisWeekOf(withMoved(WEEK, r.settings, TODAY), TODAY);
        const wave = (plan) => draftNextWave({ plan: { name: 'x' }, programs: [], weekPlan: plan, templates: T, workouts: DONE, today: TODAY, startDate: '2027-01-04' });
        expect(JSON.stringify(wave(weekPlan)?.split ?? wave(weekPlan))).toBe(JSON.stringify(wave(WEEK)?.split ?? wave(WEEK)));
    });
    it('goes on when today’s is done, and the day after', () => {
        const workouts = [...DONE, did('ub', TODAY)];
        const days = daysAhead({ saved: WEEK, settings: r.settings, workouts, templates: T, today: TODAY }).days;
        expect(days[0]).toEqual({ date: TODAY, id: 'ub', fixed: 'done' });
        expect(after(r, { workouts, today: '2026-12-31' })).toBe('lb rest sa rest ua la rest');
    });
    it('counts no more once the plan has other days', () => expect(withMoved({ ...WEEK, days: { ...WEEK.days, wed: 'sa' } }, r.settings, TODAY).moved).toBeUndefined());
});

describe('what can happen to a day', () => {
    it('one is left out: said, and not brought back by itself', () => {
        const r = take(to(['31', 'lb']).concat({ date: '2027-01-01', id: 'rest' }));
        expect(leftOut(WEEK, r.next)).toEqual(['ub']);
        expect(after(r)).toBe('rest lb rest sa rest ua la');
        expect(after(r, { today: '2026-12-31' })).toBe('lb rest sa rest ua la rest');
    });
    it('a missed one gets a day', () => {
        const workouts = [DONE[0]]; // Tuesday's wasn't done
        const before = daysAhead({ saved: WEEK, settings: {}, workouts, templates: T, today: TODAY });
        expect(before.missed.map(m => m.id)).toEqual(['la']);
        const r = take([{ date: '2027-01-03', id: 'la' }, ...(before.missed[0].to && before.missed[0].to !== '2027-01-03' ? [{ date: before.missed[0].to, id: 'rest' }] : [])], { workouts });
        expect(ids(r.next.slice(0, 5))).toBe('rest ub lb sa la');
        expect(after(r, { workouts })).toBe('rest ub lb sa la ua la');
    });
    it('a missed one is let go', () => {
        const workouts = [DONE[0]];
        const saved = { ...WEEK, restDays: ['sun'] }; // Wednesday is open, so it lands there by itself
        const { missed } = daysAhead({ saved, settings: {}, workouts, templates: T, today: TODAY });
        expect(missed[0].to).toBe(TODAY);
        const r = take([{ date: TODAY, id: 'rest' }], { workouts, saved });
        expect(after(r, { workouts, saved })).toBe('rest ub lb sa rest ua la');
    });
    it('today is done or running: it stays', () => {
        const workouts = [...DONE, did('ub', TODAY)];
        const done = daysAhead({ saved: WEEK, settings: {}, workouts, templates: T, today: TODAY });
        expect(done.days[0].fixed).toBe('done');
        expect(realChanges(done.days, [{ date: TODAY, id: 'lb' }])).toEqual([]);
        expect(done.early).toEqual([{ date: '2026-12-31', id: 'ub', done: TODAY }]);
        expect(daysAhead({ saved: WEEK, settings: {}, workouts: DONE, templates: T, today: TODAY, running: true }).days[0].fixed).toBe('running');
    });
    it('moved again: from the days as they are by then', () => {
        const first = take(FLYING);
        const again = take([{ date: '2027-01-02', id: 'rest' }, { date: '2027-01-03', id: 'sa' }], { settings: first.settings });
        expect(after(again)).toBe('ub lb rest rest sa ua la');
    });
    it('into next week: only the days named change there', () => {
        const r = take([{ date: '2027-01-02', id: 'rest' }, { date: '2027-01-04', id: 'sa' }, { date: '2027-01-05', id: 'ua' }]);
        expect(onlyThisWeek(r.next, TODAY)).toBe(false);
        expect(after(r)).toBe('rest ub lb rest rest sa ua');
        expect(workoutOn(withMoved(WEEK, r.settings, '2027-01-06'), '2027-01-07')).toBe('ub');
    });
    it('nothing different is no offer', () => expect(take(to(['31', 'ub'])).real).toEqual([]));
});

describe('a week of planned days', () => {
    it('is untouched without moves', () => { const planned = [{ date: TODAY, templateId: 'ub' }]; expect(movedWeek(planned, null, { from: '2026-12-28', to: '2027-01-03' })).toBe(planned); });
});

describe('a plan that runs in order', () => {
    const ORDER = { mode: 'order', order: ['ua', 'la', 'rest', 'ub', 'lb', 'sa', 'rest'], skips: [], restedOn: null, place: { date: '2026-12-28', at: '2026-12-28T06:00:00.000Z', done: [], last: null } };
    const opts = { saved: ORDER };
    const r = take(FLYING, opts);
    it('goes around the days that were settled, and nothing is lost', () => {
        expect(ids(daysAhead({ saved: ORDER, settings: {}, workouts: DONE, templates: T, today: TODAY }).days)).toBe('rest ub lb sa rest ua la');
        expect(after(r, opts)).toBe(ids(r.next));
        expect(ids(r.next)).toMatch(/^ub lb rest sa/);
        expect(leftOut(ORDER, r.next)).toEqual([]);
    });
    it('a workout done after that isn’t planned a second time', () => {
        const workouts = [...DONE, did('ub', TODAY)];
        const days = daysAhead({ saved: ORDER, settings: r.settings, workouts, templates: T, today: TODAY }).days;
        expect(ids(days)).toMatch(/^ub lb rest sa/);
        expect(days[0].fixed).toBe('done');
    });
    it('one missed waits', () => {
        const plan = withMoved(ORDER, r.settings, '2026-12-31');
        expect(planAhead(plan, { workouts: DONE, templates: T, today: '2026-12-31' }).days[0].templateId).toBe('lb');
        expect(planAhead(plan, { workouts: DONE, templates: T, today: '2026-12-31' }).days.map(d => d.templateId)).toContain('ub');
    });
    it('the week view has them too', () => expect(weekViewOf(withMoved(ORDER, r.settings, TODAY), { workouts: DONE, templates: T, today: TODAY }).days).toMatchObject({ wed: 'ub', thu: 'lb', fri: null, sat: 'sa' }));
    it('starting the order from another place ends it', () => expect(withMoved({ ...ORDER, place: { ...ORDER.place, at: `${TODAY}T20:00:00.000Z` } }, r.settings, TODAY).pins).toBeUndefined());
});

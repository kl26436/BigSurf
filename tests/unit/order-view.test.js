// A plan that runs in order: what the screens say, and what changing it does.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: {} }));
const { startOrder, planAhead, planPlace, orderFromWeekdays, orderDaysBetween, weekViewOf, rebaseOrder } = await import('../../js/core/features/plan-days.js');
const { orderView, editOrder, nextFrom, rowsOf, afterSkip, countLine, orderProblem, whenLabel, weekdaysFromOrder, lastDoneInWeek } = await import('../../js/core/features/order-view.js');
const { satisfiedDays } = await import('../../js/core/features/week-plan.js');

const T = ['push', 'pull', 'front', 'cb', 'arms', 'back'].map(id => ({ id, name: `${id} day`, category: 'push', exercises: [] }));
const EIGHT = ['push', 'pull', 'front', 'rest', 'cb', 'arms', 'back', 'rest'];
const MON = '2027-01-04';
const at = (date, h = 12) => `${date}T${String(h).padStart(2, '0')}:00:00.000Z`;
const did = (id, date) => ({ id: `${id}${date}`, templateId: id, workoutType: `${id} day`, date, completedAt: at(date, 18) });
const plan = (over = {}) => ({ ...startOrder(EIGHT, { today: MON, nowIso: at(MON, 5) }), ...over });
const view = (p, workouts, today) => orderView(p, { workouts, templates: T, today });
const nextId = (p, workouts, today) => planAhead(p, { workouts, templates: T, today }).next;

describe('what Home and the Plan page say', () => {
    it('a workout day: which day of how many, and the three after it', () => {
        const v = view(plan(), [did('push', MON), did('pull', '2027-01-05')], '2027-01-06');
        expect(v).toMatchObject({ kind: 'workout', here: 2, count: 8, rested: false });
        expect(v.next).toMatchObject({ when: 'Today', index: 2 });
        expect(v.coming.map(d => [d.rest ? 'rest' : d.template.id, d.when])).toEqual([['rest', 'Tomorrow'], ['cb', 'Friday'], ['arms', 'Saturday']]);
        expect(v.days).toHaveLength(8);
        expect(v.strip.map(s => (s.here ? 'X' : s.rest ? '-' : 'o')).join('')).toBe('ooX-ooo-');
    });
    it('done today, and a rest day', () => {
        const log = [did('push', MON), did('pull', '2027-01-05'), did('front', '2027-01-06')];
        const done = view(plan(), log, '2027-01-06');
        expect(done).toMatchObject({ kind: 'done', here: 2 });
        expect(done.done.id).toBe('front');
        expect(done.next).toMatchObject({ when: 'Friday' });
        expect(done.coming.map(d => d.when)).toEqual(['Tomorrow', 'Friday', 'Saturday']);
        const rest = view(plan(), log, '2027-01-07');
        expect(rest).toMatchObject({ kind: 'rest', rested: false });
        expect(rest.next).toMatchObject({ when: 'Tomorrow', index: 4 });
        expect(rest.coming[0].template.id).toBe('cb');
    });
    it('says when a workout in the order no longer exists', () => {
        const v = orderView(plan(), { workouts: [], templates: T.filter(t => t.id !== 'push'), today: MON });
        expect(v.next.template).toBe(null);
        expect(orderView(plan(), { workouts: [], templates: T.map(t => ({ ...t, archived: t.id === 'push' })), today: MON }).next.template).toBe(null);
    });
    it('leaves a weekday plan alone', () => {
        expect(orderView({ mode: 'week', days: { mon: 'push' } }, { templates: T, today: MON })).toBe(null);
        expect(orderView(null, { today: MON })).toBe(null);
    });
    it('names days the way people do', () => {
        expect(['2027-01-04', '2027-01-05', '2027-01-10', '2027-01-11'].map(d => whenLabel(d, MON))).toEqual(['Today', 'Tomorrow', 'Sunday', 'Mon, Jan 11']);
    });
    it('counts', () => {
        expect(countLine(EIGHT)).toBe('8 days, then repeat. 6 workouts, 2 rest days.');
        expect(countLine(['push'])).toBe('1 day, then repeat. 1 workout.');
        expect(orderProblem(['rest', 'rest'])).toBe('Add at least one workout');
        expect(orderProblem(Array(15).fill('push'))).toMatch(/15 days/);
        expect(orderProblem(EIGHT)).toBe(null);
    });
});

describe('resting and skipping', () => {
    it('resting twice moves the plan two days', () => {
        const before = planAhead(plan(), { templates: T, today: MON }).days.map(d => d.templateId);
        const a = view(plan({ restedOn: MON }), [], MON);
        expect(a).toMatchObject({ kind: 'rest', rested: true });
        expect(a.next).toMatchObject({ when: 'Tomorrow', index: 0 });
        const b = planAhead(plan({ restedOn: '2027-01-05' }), { templates: T, today: '2027-01-05' });
        expect(b.next.date).toBe('2027-01-06');
        const c = planAhead(plan({ restedOn: '2027-01-05' }), { templates: T, today: '2027-01-06' }).days.map(d => d.templateId);
        expect(c).toEqual(before);
    });
    it('a skip says who is next and when it is back; taking it off changes nothing', () => {
        const p = plan();
        const skip = { id: 'push', date: MON, at: at(MON, 9) };
        expect(afterSkip(p, skip, { templates: T, today: MON })).toEqual({ nextId: 'pull', backIn: 7 });
        const skipped = { ...p, skips: [skip] };
        expect(nextId(skipped, [], MON)).toMatchObject({ templateId: 'pull', date: MON });
        expect(planAhead({ ...skipped, skips: [] }, { templates: T, today: MON })).toEqual(planAhead(p, { templates: T, today: MON }));
    });
});

describe('changing the order keeps your place', () => {
    const log = [did('push', MON), did('pull', '2027-01-05')];
    const WED = '2027-01-06';
    const edit = (rows, p = plan(), workouts = log, today = WED) => editOrder(p, rows, { workouts, templates: T, today, nowIso: at(today, 10) });
    const move = (rows, from, to) => { const r = [...rows]; r.splice(to, 0, ...r.splice(from, 1)); return r; };

    it('nothing changed: the same days come up', () => {
        const same = edit(rowsOf(EIGHT));
        expect(planAhead(same, { workouts: log, templates: T, today: WED })).toEqual(planAhead(plan(), { workouts: log, templates: T, today: WED }));
    });
    it('what was next stays next when it moves, and when others move past it', () => {
        expect(nextId(edit(move(rowsOf(EIGHT), 2, 6)), log, WED).templateId).toBe('front');
        const p = edit(move(rowsOf(EIGHT), 6, 0)); // back day to the front
        expect(p.order[0]).toBe('back');
        expect(nextId(p, log, WED).templateId).toBe('front');
        // It waits for the next time round.
        expect(planAhead(p, { workouts: log, templates: T, today: WED, count: 7 }).days.map(d => d.templateId)).toEqual(['front', 'rest', 'cb', 'arms', 'rest', 'back', 'push']);
    });
    it('taking out what was next moves on to the one after', () => {
        expect(nextId(edit(rowsOf(EIGHT).filter(r => r.from !== 2)), log, WED).templateId).toBe('cb');
    });
    it('a workout added in front of what is next waits its turn; one added after it doesn’t', () => {
        const early = [{ v: 'arms', from: null }, ...rowsOf(EIGHT)];
        expect(nextId(edit(early), log, WED).templateId).toBe('front');
        const late = [...rowsOf(EIGHT).slice(0, 3), { v: 'arms', from: null }, ...rowsOf(EIGHT).slice(3)];
        expect(planAhead(edit(late), { workouts: log, templates: T, today: WED, count: 2 }).days.map(d => d.templateId)).toEqual(['front', 'arms']);
    });
    it('one done early stays done', () => {
        const early = [...log, did('arms', WED)];
        const p = edit(rowsOf(EIGHT), plan(), early, '2027-01-07');
        expect(planAhead(p, { workouts: early, templates: T, today: '2027-01-07', count: 5 }).days.map(d => d.templateId)).toEqual(['front', 'cb', 'back', 'rest', 'push']);
    });
    it('done today stays done today, even if that workout is taken out', () => {
        const today = [...log, did('front', WED)];
        const p = editOrder(plan(), rowsOf(EIGHT).filter(r => r.from !== 2), { workouts: today, templates: T, today: WED, nowIso: at(WED, 20) });
        const a = planAhead(p, { workouts: today, templates: T, today: WED });
        expect(a.today.kind).toBe('done');
        expect(a.next).toMatchObject({ templateId: 'cb', date: '2027-01-08' });
    });
    it('resting today survives an edit', () => {
        expect(edit(rowsOf(EIGHT), plan({ restedOn: WED })).restedOn).toBe(WED);
        expect(edit(rowsOf(EIGHT), plan({ restedOn: MON })).restedOn).toBe(null);
    });
    it('making another day next carries on from there, and a rest that is due is still taken', () => {
        const p = nextFrom(plan(), 5, { workouts: log, templates: T, today: WED, nowIso: at(WED, 10) });
        expect(planAhead(p, { workouts: log, templates: T, today: WED, count: 4 }).days.map(d => d.templateId)).toEqual(['arms', 'back', 'rest', 'push']);
        const thursday = [...log, did('front', WED)];
        const q = nextFrom(plan(), 0, { workouts: thursday, templates: T, today: '2027-01-07', nowIso: at('2027-01-07', 10) });
        expect(nextId(q, thursday, '2027-01-07')).toMatchObject({ templateId: 'push', date: '2027-01-08' });
    });
});

describe('between weekdays and an order', () => {
    const days = { mon: 'push', tue: 'pull', wed: 'front', thu: null, fri: 'cb', sat: 'arms', sun: null };
    const WED = '2027-01-06';
    const convert = (log, today) => orderFromWeekdays({ days }, { satisfied: satisfiedDays({ days }, log, T), today, nowIso: at(today, 20), last: lastDoneInWeek(days, log, T) });

    it('on a Wednesday with Monday and Tuesday done, Wednesday’s is next', () => {
        const log = [did('push', MON), did('pull', '2027-01-05')];
        expect(nextId(convert(log, WED), log, WED)).toMatchObject({ templateId: 'front', date: WED });
    });
    it('after Wednesday’s workout, today is done and the rest day comes first', () => {
        const log = [did('push', MON), did('pull', '2027-01-05'), did('front', WED)];
        const a = planAhead(convert(log, WED), { workouts: log, templates: T, today: WED });
        expect(a.today.kind).toBe('done');
        expect(a.next).toMatchObject({ templateId: 'cb', date: '2027-01-08' });
    });
    it('a missed Monday is what’s next', () => {
        const log = [did('pull', '2027-01-05')];
        expect(nextId(convert(log, WED), log, WED)).toMatchObject({ templateId: 'push', date: WED });
    });
    it('back to weekdays: the first seven days, and what didn’t fit', () => {
        expect(weekdaysFromOrder(['push', 'pull', 'rest', 'front', 'cb', 'rest', 'arms', 'back', 'rest'])).toEqual({
            days: { mon: 'push', tue: 'pull', wed: null, thu: 'front', fri: 'cb', sat: null, sun: 'arms' }, restDays: ['wed', 'sat'], left: ['back'],
        });
        expect(weekdaysFromOrder(['push', 'rest', 'pull'])).toMatchObject({ days: { mon: 'push', wed: 'pull', thu: null }, restDays: ['tue'], left: [] });
    });
});

describe('what was done stays on the page', () => {
    const log = [did('push', MON), did('pull', '2027-01-05'), did('front', '2027-01-06'), did('cb', '2027-01-08')];
    it('after an edit, a switch or a Sunday, earlier workouts still show as done', () => {
        const SAT = '2027-01-09';
        const edited = editOrder(plan(), rowsOf(EIGHT), { workouts: log, templates: T, today: SAT, nowIso: at(SAT, 8) });
        const range = { workouts: log, templates: T, today: SAT, from: MON, to: '2027-01-10' };
        const done = (p) => orderDaysBetween(p, range).filter(d => d.status === 'done').map(d => d.templateId);
        expect(done(edited)).toEqual(['push', 'pull', 'front', 'cb']);
        expect(done(rebaseOrder(plan(), { workouts: log, templates: T, upTo: '2027-01-08', nowIso: at(SAT) }))).toEqual(['push', 'pull', 'front', 'cb']);
        expect(weekViewOf(edited, { workouts: log, templates: T, today: SAT }).days).toMatchObject({ mon: 'push', tue: 'pull', wed: 'front', thu: null, fri: 'cb', sat: 'arms' });
        expect(planPlace(edited, log, T).log).toEqual([]);
    });
});

// The Plan page's week: bars, words, seven days, and the days of a plan in order.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../js/core/features/exercise-guides.js', () => ({ workoutTypePicture: (t) => `/pic/${t}.webp` }));

const { weekBars, weekSays, weekDays, templateType } = await import('../../js/core/features/plan-week.js');
const { orderView } = await import('../../js/core/features/order-view.js');

const week = (weekStart, weekEnd, kind, state = 'planned', over = {}) => ({ weekStart, weekEnd, kind, state, label: { build: 'Build week', push: 'Push week', lighter: 'Lighter week' }[kind], programId: 'p', days: [], ...over });
const weeks = [
    week('2026-12-21', '2026-12-27', 'build', 'past'), week('2026-12-28', '2027-01-03', 'build', 'current'),
    week('2027-01-04', '2027-01-10', 'push'), week('2027-01-11', '2027-01-17', 'lighter'), week('2027-01-18', '2027-01-24', 'build', 'projected', { projected: true }),
];

describe('one week at a time', () => {
    it('harder weeks are taller, a lighter one is the shortest', () => {
        const [a, b, c, d, e] = weekBars(weeks).map(x => x.height);
        expect(a).toBeLessThan(b);
        expect(b).toBeLessThan(c);
        expect(d).toBeLessThan(Math.min(a, b, c, e));
        expect(weekBars(weeks).map(x => x.label)).toEqual(['Dec 21', 'Now', 'Jan 4', 'Jan 11', 'Jan 18']);
        expect(weekBars(weeks)[3].says).toBe('Week of Jan 11, lighter week');
    });

    it('says what kind of week it is', () => {
        expect(weekSays(weeks, 1)).toEqual({ title: 'This week', line: 'Dec 28 to Jan 3. Build week. A little more than the week before.' });
        expect(weekSays(weeks, 3).title).toBe('Lighter week');
        expect(weekSays(weeks, 4).line).toBe('Jan 18 to Jan 24. Weights are set closer to it.');
    });

    it('has every day of the week; a day left open in their own week isn’t a rest day', () => {
        const w = week('2026-12-28', '2027-01-03', 'build', 'current', { days: [{ date: '2026-12-28', name: 'Push' }] });
        const days = weekDays(w, { byHand: true, days: { mon: 'push' }, restDays: ['wed'] }, '2026-12-28');
        expect(days.map(d => d.label)).toEqual(['Today', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
        expect(days.map(d => d.open)).toEqual([true, true, false, true, true, true, true]);
        expect(days.map(d => d.cells.length)).toEqual([1, 0, 0, 0, 0, 0, 0]);
        expect(weekDays(w, { days: { mon: 'push' } }, '2026-12-28').some(d => d.open)).toBe(false);
    });

    it('a workout’s picture comes from its name, else from its exercises', () => {
        expect(templateType({ name: 'Leg Day', exercises: [] })).toBe('legs');
        expect(templateType({ name: 'Monday', exercises: [{ machine: 'Lat Pulldown', bodyPart: 'Back' }, { machine: 'Cable Rows', bodyPart: 'Back' }] })).toBe('back');
        expect(templateType(null, 'Push A')).toBe('push');
    });
});

describe('a plan in order', () => {
    const t = (id) => ({ id, name: id.toUpperCase(), exercises: [{ name: 'Leg Press' }] });
    const plan = { mode: 'order', order: ['a', 'b', 'rest', 'c'], skips: [{ id: 'b', date: '2026-12-27', at: '2026-12-27T18:00:00Z' }], restedOn: null, place: { date: '2026-12-20', at: '2026-12-20T00:00:00Z', done: [], last: null } };
    const did = (id, date) => ({ id: `w-${id}`, templateId: id, workoutType: id.toUpperCase(), date, completedAt: `${date}T18:00:00Z` });

    it('lists the whole round from day 1, with what’s done and what was skipped', () => {
        const v = orderView(plan, { workouts: [did('a', '2026-12-26')], templates: ['a', 'b', 'c'].map(t), today: '2026-12-28' });
        expect(v.round.map(d => [d.rest, d.done, d.skipped])).toEqual([[false, true, false], [false, true, true], [true, false, false], [false, false, false]]);
        expect(v.round[0].doneOn).toBe('2026-12-26');
        expect(v.days[v.round[3].at].template.id).toBe('c');
    });

    it('the last workout of a round stays ticked for the rest of the day', () => {
        const v = orderView({ ...plan, skips: [], place: { ...plan.place, done: [0, 1] } }, { workouts: [did('c', '2026-12-28')], templates: ['a', 'b', 'c'].map(t), today: '2026-12-28' });
        expect(v.kind).toBe('done');
        expect(v.round[3].done).toBe(true);
        expect(v.round[0].done).toBe(false);
    });
});

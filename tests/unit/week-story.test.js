// The report card's week: workouts done, what went up, what's next.
import { describe, it, expect } from 'vitest';
import { weekStory, weeksTrained, plannedFor, daysAfter } from '../../js/core/features/week-story.js';

const week = { from: '2027-01-04', to: '2027-01-10' };
let n = 0;
const workout = (date, lifts, extra = {}) => {
    const exercises = {};
    const exerciseNames = {};
    Object.entries(lifts).forEach(([name, v], i) => {
        const [weight, reps, equipment = null] = v;
        exercises[`exercise_${i}`] = { name, equipment, sets: [1, 2, 3].map(() => ({ weight, reps, originalUnit: 'lbs', type: 'working', completed: true })), completed: true };
        exerciseNames[`exercise_${i}`] = name;
    });
    return { id: `w${n++}`, date, workoutType: 'Push', completedAt: `${date}T18:00:00.000Z`, exercises, exerciseNames, ...extra };
};
const story = (workouts, opts = {}) => weekStory({ workouts, week, today: '2027-01-11', ...opts });
const rows = (s) => s.up.rows.map(r => [r.name, r.kind, r.moreWeight, r.moreReps]);

describe('workouts done', () => {
    const old = [workout('2026-10-05', { Squat: [100, 8] })];
    const before = (k) => Array.from({ length: k }, (_, i) => workout(`2026-12-${28 + i}`, { Squat: [100, 8] }));
    const inWeek = (k) => Array.from({ length: k }, (_, i) => workout(`2027-01-0${4 + i}`, { Squat: [100, 8] }));
    it.each([
        ['the plan met', 5, 3, 5, 'Everything you planned'],
        ['more than the plan', 5, 3, 4, 'One more than planned'],
        ['more than the week before', 4, 2, 5, 'Two more than the week before'],
        ['the same', 3, 3, 5, 'Same as the week before'],
        ['fewer', 1, 4, 5, 'A quieter week'],
        ['back after a gap', 1, 0, 5, 'Good to have you back'],
        ['none at all', 0, 3, 5, 'A week off'],
    ])('%s', (_, did, last, planned, line) => {
        const s = story([...old, ...before(last), ...inWeek(did)], { planned });
        expect(s.did).toBe(did);
        expect(s.line).toBe(line);
    });

    it('the first week ever, however short, is a good start', () => {
        expect(story(inWeek(2), { planned: 5 }).line).toBe('Off to a good start');
    });

    it('a week still running is never called quiet', () => {
        expect(story([...old, ...before(3), ...inWeek(1)], { planned: 5, today: '2027-01-05' }).line).toBe('So far this week');
        expect(story([...old, ...before(3), ...inWeek(1)], { planned: 5, today: '2027-01-10', running: true }).line).toBe('So far this week');
    });

    it('two workouts in a day are one day, and cancelled or unfinished ones don’t count', () => {
        const s = story([
            workout('2027-01-04', { Squat: [100, 8] }), workout('2027-01-04', { Curl: [30, 8] }),
            workout('2027-01-05', { Squat: [100, 8] }, { cancelledAt: 'x' }), workout('2027-01-06', { Squat: [100, 8] }, { completedAt: null }),
        ]);
        expect(s.did).toBe(1);
        expect(s.days[0].exercises).toEqual(['Squat', 'Curl']);
        expect(s.days[1].name).toBeNull();
    });
});

describe('what went up', () => {
    it('more weight than ever, or more reps at the best weight, is a best', () => {
        const s = story([
            workout('2026-11-02', { Squat: [200, 5], Bench: [150, 6] }), workout('2027-01-05', { Squat: [205, 5], Bench: [150, 8] }),
        ]);
        expect(s.up.title).toBe('Your best yet');
        expect(rows(s)).toEqual(expect.arrayContaining([['Squat', 'best', 5, 0], ['Bench', 'best', 0, 2]]));
    });

    it('someone in their first two weeks reads “Already going up”', () => {
        const s = story([workout('2027-01-04', { 'Leg Press': [140, 10] }), workout('2027-01-08', { 'Leg Press': [160, 10] })]);
        expect(s.up).toMatchObject({ title: 'Already going up', rows: [{ name: 'Leg Press', moreWeight: 20 }] });
    });

    it('better than last time but not the best ever is “Going up”', () => {
        const s = story([workout('2026-10-01', { Squat: [225, 5] }), workout('2026-12-29', { Squat: [185, 5] }), workout('2027-01-05', { Squat: [195, 5] })]);
        expect(s.up.title).toBe('Going up');
        expect(rows(s)).toEqual([['Squat', 'up', 10, 0]]);
    });

    it('a best next to one that only beat last time: both show, under words true of both', () => {
        const s = story([
            workout('2026-10-01', { Squat: [225, 5], Row: [90, 8] }), workout('2026-12-29', { Squat: [185, 5], Row: [90, 8] }),
            workout('2027-01-05', { Squat: [195, 5], Row: [95, 8] }),
        ]);
        expect(s.up).toMatchObject({ title: 'Going up', more: 0 });
        expect(rows(s).map(r => r[0])).toEqual(['Row', 'Squat']);
    });

    it('nothing up: the same, then new, then what was done, with no claim about going down', () => {
        const base = [workout('2026-10-01', { Squat: [225, 5], Bench: [150, 6] })];
        expect(story([...base, workout('2027-01-05', { Squat: [225, 5], Row: [90, 10] })]).up).toMatchObject({ title: 'You kept these up', rows: [{ name: 'Squat' }] });
        expect(story([...base, workout('2027-01-05', { Row: [90, 10] })]).up.title).toBe('New this week');
        const less = story([...base, workout('2027-01-05', { Squat: [185, 5] })]);
        expect(less.up).toMatchObject({ title: 'What you did', rows: [{ moreWeight: 0, moreReps: 0 }] });
        expect(story([...base, workout('2027-01-05', { Squat: [185, 5] })], { lighter: true }).up.title).toBe('A lighter week');
    });

    it('two machines are compared each with itself', () => {
        const s = story([
            workout('2026-12-01', { Row: [180, 10, 'Hammer Row'] }), workout('2026-12-29', { Row: [90, 10, 'Cable Row'] }),
            workout('2027-01-05', { Row: [100, 10, 'Cable Row'] }),
        ]);
        expect(rows(s)).toEqual([['Row', 'best', 10, 0]]);
    });

    it('exercises without weight go by reps', () => {
        const s = story([workout('2026-12-29', { 'Pull-Up': [0, 6] }), workout('2027-01-05', { 'Pull-Up': [0, 8] })]);
        expect(rows(s)).toEqual([['Pull-Up', 'best', 0, 2]]);
    });

    it('shows three and counts every other one that went up', () => {
        const lifts = (w) => ({ A: [w, 5], B: [w, 5], C: [w, 5], D: [w, 5], E: [w, 5] });
        const s = story([workout('2026-12-01', lifts(100)), workout('2027-01-05', lifts(110))]);
        expect(s.up.rows).toHaveLength(3);
        expect(s.up.more).toBe(2);
    });

    it('a later week changes nothing about an earlier one', () => {
        const list = [workout('2026-12-01', { Squat: [100, 5] }), workout('2027-01-05', { Squat: [110, 5] })];
        expect(story([...list, workout('2027-01-12', { Squat: [150, 5] })])).toEqual(story(list));
    });

    it('kilos stay kilos', () => {
        const kg = (d, w) => { const x = workout(d, { Squat: [w, 5] }); x.exercises.exercise_0.sets.forEach(s => { s.originalUnit = 'kg'; }); return x; };
        expect(story([kg('2026-12-01', 100), kg('2027-01-05', 102.5)], { unit: 'kg' }).up.rows[0]).toMatchObject({ weight: 102.5, moreWeight: 2.5 });
    });
});

describe('how many were planned', () => {
    const plan = { days: { mon: 'a', wed: 'b', fri: 'c', sun: 'rest' }, updatedAt: '2026-12-01T00:00:00Z' };
    it('the plan, else the weekly goal', () => {
        expect(plannedFor(week, { weekPlan: plan, today: '2027-01-11' })).toBe(3);
        expect(plannedFor(week, { settings: { weeklyGoal: 4 }, today: '2027-01-11' })).toBe(4);
    });
    it('unknown for a plan made after the week, and for weeks long gone', () => {
        expect(plannedFor(week, { weekPlan: { ...plan, updatedAt: '2027-01-11T09:00:00Z' }, today: '2027-01-11' })).toBeNull();
        expect(plannedFor(week, { weekPlan: plan, program: { startDate: '2027-01-11' }, today: '2027-01-11' })).toBeNull();
        expect(plannedFor(week, { weekPlan: plan, today: '2027-01-25' })).toBeNull();
    });
});

describe('what’s next', () => {
    const templates = [{ id: 'a', name: 'Push' }, { id: 'b', name: 'Pull' }];
    const weekPlan = { days: { mon: 'a', tue: null, wed: 'b', thu: 'gone', fri: 'rest' } };
    it('the planned days of the week after, by name', () => {
        expect(daysAfter(week, { weekPlan, templates, today: '2027-01-10' }).map(d => [d.day, d.name])).toEqual([['Monday', 'Push'], ['Wednesday', 'Pull']]);
    });
    it('once that week has begun, only what’s left of it', () => {
        expect(daysAfter(week, { weekPlan, templates, today: '2027-01-11' })[0].day).toBe('today');
        expect(daysAfter(week, { weekPlan, templates, today: '2027-01-11', workouts: [workout('2027-01-11', { A: [1, 1] })] }).map(d => d.name)).toEqual(['Pull']);
    });
    it('a plan that runs in order', () => {
        const order = { mode: 'order', order: ['a', 'b', 'rest'], startedAt: '2027-01-01T00:00:00Z' };
        const out = daysAfter(week, { weekPlan: order, templates, today: '2027-01-10' });
        expect(out.every(d => d.date > '2027-01-10' && d.date <= '2027-01-17')).toBe(true);
        expect(out.length).toBeGreaterThan(3);
    });
    it('no plan, nothing', () => expect(daysAfter(week, { templates, today: '2027-01-10' })).toEqual([]));
});

it('weeks to step through: only ones with a workout, oldest first', () => {
    expect(weeksTrained([workout('2027-01-10', { A: [1, 1] }), workout('2026-12-15', { A: [1, 1] }), workout('2026-12-14', { A: [1, 1] })])).toEqual(['2026-12-14', '2027-01-04']);
});

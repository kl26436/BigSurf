// The plan someone is already on, as the talk with the trainer sees it: its days,
// which one is today, and what an offered change would look like in it. Pure.
import { describe, it, expect } from 'vitest';
import { ownPlan, whereNow, withOffer, marked, carryInto, ownScreen, onlySwaps, ownTurns } from '../../js/core/features/own-plan.js';
import { whatChanged } from '../../js/core/features/plan-diff.js';

const row = (name, sets = 3, more = {}) => ({ name, machine: name, sets, reps: 10, repRange: [8, 12], ...more });
const LEGS = { id: 'tpl-legs-with-a-long-id-000001', name: 'Legs', exercises: [row('Leg Press', 4, { equipment: 'Hammer Strength Leg Press', role: 'primary', weight: 200, atGyms: [{ gym: 'Other', name: 'Hack Squat', inPlaceOf: 'Leg Press' }] }), row('Machine Squat'), row('Standing Calf Raise')] };
const PUSH = { id: 'tpl-push', name: 'Push', exercises: [{ machine: 'Flat Barbell Bench Press', sets: 3, defaultReps: 8 }] };
const templates = [LEGS, PUSH, { id: 'old', name: 'Old', archived: true, exercises: [row('Squat')] }];
const inOrder = { mode: 'order', order: [PUSH.id, LEGS.id, 'rest', PUSH.id] };
const byWeekday = { days: { mon: PUSH.id, thu: LEGS.id }, restDays: ['sun'] };
const names = (rows) => rows.map(r => r.name);

describe('the plan they’re on', () => {
    it('one that runs in order: short keys, days off, and a workout that comes round twice', () => {
        const plan = ownPlan({ weekPlan: inOrder, templates, name: 'Push and legs' });
        expect(plan.name).toBe('Push and legs');
        expect(plan.order).toEqual(['day1', 'day2', 'rest', 'day1']);
        expect(plan.days.map(d => [d.key, d.templateId, d.name])).toEqual([['day1', PUSH.id, 'Push'], ['day2', LEGS.id, 'Legs']]);
        expect(plan.days[0].exercises[0]).toMatchObject({ name: 'Flat Barbell Bench Press', sets: 3, reps: 8 });
        expect(plan.days[1].exercises[0]).toMatchObject({ weight: 200, role: 'primary' });
    });
    it('one by weekday goes by the names of the days', () => {
        const plan = ownPlan({ weekPlan: byWeekday, templates });
        expect(plan.order).toEqual(['day1', 'rest', 'rest', 'day4', 'rest', 'rest', 'rest']);
        const next = withOffer(plan, { days: [{ key: 'day4', exercises: LEGS.exercises.slice(0, 2) }] });
        expect(whatChanged(plan, next)).toEqual(['Thursday, Legs: Standing Calf Raise is out. About 20 minutes.']);
    });
    it('a deleted workout is no day, and nothing at all is no plan', () => {
        expect(ownPlan({ weekPlan: { mode: 'order', order: ['gone', LEGS.id, 'old'] }, templates }).order).toEqual(['rest', 'day2', 'rest']);
        expect(ownPlan({ weekPlan: { days: {} }, templates })).toBeNull();
        expect(ownPlan({ weekPlan: null, templates })).toBeNull();
        expect(ownPlan({ weekPlan: { mode: 'order', order: ['old'] }, templates })).toBeNull();
    });
});

describe('where they are in it', () => {
    const plan = ownPlan({ weekPlan: inOrder, templates });
    it('today’s workout, not started, in the middle, or done', () => {
        const day = { kind: 'workout', template: LEGS };
        expect(whereNow(plan, { day })).toEqual({ today: 'day2', state: 'todo' });
        expect(whereNow(plan, { day, running: { templateId: LEGS.id } })).toEqual({ today: 'day2', state: 'running' });
        expect(whereNow(plan, { day: { kind: 'done', template: null, did: { templateId: LEGS.id, workoutType: 'Legs' } } })).toEqual({ today: 'day2', state: 'done' });
        expect(whereNow(plan, { day: { kind: 'done', template: null, did: { workoutType: 'legs' } } })).toEqual({ today: 'day2', state: 'done' });
        expect(whereNow(plan, { day: { kind: 'rest', template: null } })).toEqual({ today: null, state: 'rest' });
    });
    it('a workout that isn’t in the plan isn’t a day of it, but one that’s running still counts', () => {
        expect(whereNow(plan, { day: { kind: 'workout', template: { id: 'other' } } })).toEqual({ today: null, state: 'rest' });
        expect(whereNow(plan, { day: { kind: 'workout', template: LEGS }, running: { templateId: PUSH.id } })).toEqual({ today: 'day1', state: 'running' });
        expect(whereNow(plan, { day: { kind: 'workout', template: LEGS }, running: { templateId: null } })).toEqual({ today: null, state: 'running' });
    });
});

describe('an offer, shown in the plan', () => {
    const plan = ownPlan({ weekPlan: inOrder, templates });
    const swap = { days: [{ key: 'day2', exercises: [{ name: 'Leg Press', machine: 'Leg Press', equipment: 'Hammer Strength Leg Press', sets: 4, reps: 12, repRange: [8, 12], role: 'primary' }, row('Bulgarian Split Squat'), row('Standing Calf Raise', 2)] }] };
    it('what stays keeps everything the app knows about it', () => {
        const next = withOffer(plan, swap);
        expect(next.days[1].exercises[0]).toMatchObject({ weight: 200, atGyms: LEGS.exercises[0].atGyms, sets: 4 });
        expect(plan.days[1].exercises.map(r => r.name)).toContain('Machine Squat'); // the plan itself is as it was
    });
    it('is null when it isn’t about this plan', () => {
        expect(withOffer(plan, { days: [{ key: 'day9', exercises: [row('Leg Press')] }] })).toBeNull();
        expect(withOffer(plan, { days: [{ key: 'day2', exercises: [] }] })).toBeNull();
        expect(withOffer(plan, {})).toBeNull();
    });
    it('marks what would go where it was, what would come in, and what would be different', () => {
        const next = withOffer(plan, swap);
        expect(marked(plan.days[1].exercises, next.days[1].exercises).map(m => [m.row.name, m.tag])).toEqual([
            ['Leg Press', ''], ['Machine Squat', 'out'], ['Bulgarian Split Squat', 'in'], ['Standing Calf Raise', 'changed']]);
    });
    it('one that would go from the top stays at the top, and a new order is marked on what moves', () => {
        const [a, b, c] = LEGS.exercises;
        expect(marked([a, b, c], [b, c]).map(m => [m.row.name, m.tag])).toEqual([['Leg Press', 'out'], ['Machine Squat', ''], ['Standing Calf Raise', '']]);
        expect(marked([a, b, c], [b, c, a]).map(m => [m.row.name, m.tag])).toEqual([['Machine Squat', ''], ['Standing Calf Raise', ''], ['Leg Press', 'moved']]);
        expect(marked([a, b, c], [c, a, b]).map(m => [m.row.name, m.tag])).toEqual([['Standing Calf Raise', 'moved'], ['Leg Press', ''], ['Machine Squat', '']]);
    });
});

describe('only trades, one for one', () => {
    const [a, b, c] = LEGS.exercises;
    it('says which exercise took which place', () => {
        const x = row('Bulgarian Split Squat');
        expect(onlySwaps([a, b, c], [a, x, c])).toEqual([{ index: 1, from: b, to: x }]);
    });
    it('is null when anything else is different too', () => {
        const x = row('Bulgarian Split Squat');
        expect(onlySwaps([a, b, c], [a, x])).toBeNull();
        expect(onlySwaps([a, b, c], [b, a, c])).toBeNull();
        expect(onlySwaps([a, b, c], [a, x, { ...c, sets: 5 }])).toBeNull();
        expect(onlySwaps([a, b, c], [a, { ...x, sets: 5 }, c])).toBeNull();
        expect(onlySwaps([a, b, c], [a, b, c])).toBeNull();
    });
});

describe('from now on, while today was already different', () => {
    const [a, b, c] = LEGS.exercises;
    const x = row('Bulgarian Split Squat');
    it('today gets the change too, and keeps what was only for today', () => {
        const today = [b, a]; // squat first, no calves: just for today
        expect(names(carryInto(today, [a, b, c], [a, x, c]))).toEqual(['Bulgarian Split Squat', 'Leg Press']);
        expect(names(carryInto(today, [a, b, c], [a, b]))).toEqual(['Machine Squat', 'Leg Press']);
        expect(names(carryInto(today, [a, b, c], [a, b, c, x]))).toEqual(['Machine Squat', 'Leg Press', 'Bulgarian Split Squat']);
        expect(carryInto(today, [a, b, c], [{ ...a, sets: 5 }, b, c])[1].sets).toBe(5);
    });
});

describe('what goes along with a message', () => {
    const plan = ownPlan({ weekPlan: inOrder, templates });
    it('the plan, where they are in it, today’s own version, and an offer that’s still open', () => {
        const screen = ownScreen({
            plan, answers: { days: 4 }, openDay: 'day2', picked: { day: 'day2', name: 'Leg Press' }, where: { today: 'day2', state: 'todo' },
            just: LEGS.exercises.slice(1), offer: { today: true, days: [{ key: 'day2', exercises: LEGS.exercises.slice(0, 1) }] },
        });
        expect(screen.fromCards).toBe(false);
        expect(screen.plan.days[1].exercises[0]).toEqual({ name: 'Leg Press', equipment: 'Hammer Strength Leg Press', sets: 4, reps: 10, repRange: [8, 12], main: true });
        expect(screen.running).toMatchObject({ today: 'day2', state: 'todo', ids: { day1: PUSH.id, day2: LEGS.id } });
        expect(names(screen.running.just)).toEqual(['Machine Squat', 'Standing Calf Raise']);
        expect(screen.running.offer).toMatchObject({ today: true, days: [{ key: 'day2', exercises: [{ name: 'Leg Press' }] }] });
        expect(JSON.stringify(screen)).not.toContain('atGyms');
    });
    it('the days have names when the plan goes by weekday', () => {
        const screen = ownScreen({ plan: ownPlan({ weekPlan: byWeekday, templates }), answers: {}, where: { today: null, state: 'rest' } });
        expect(screen.plan.dayNames[3]).toBe('Thursday');
        expect(screen.running).toMatchObject({ just: null, offer: null });
    });
    it('what became of each offer, so the trainer knows what they took', () => {
        const talk = [{ who: 'me', text: 'Leg press is taken' }, { who: 'it', text: 'Start with squats.', offer: { lines: ['Day 2, Legs: x.'] }, end: 'today' },
            { who: 'me', text: 'calves are boring' }, { who: 'it', text: 'I’d try the seated one.', offer: { lines: ['Day 2, Legs: y.'] }, end: 'no' }];
        const turns = ownTurns(talk, 'ok');
        expect(turns[1]).toEqual({ role: 'assistant', content: 'Start with squats.\n(You offered: Day 2, Legs: x. They took it, just for today.)' });
        expect(turns[3].content).toMatch(/\(You offered: Day 2, Legs: y\. They said no\.\)$/);
        expect(turns.at(-1)).toEqual({ role: 'user', content: 'ok' });
        const end = (more) => ownTurns([talk[0], { ...talk[1], ...more }], 'ok')[1].content;
        expect(end({ end: 'always' })).toMatch(/They took it, from now on\.\)$/);
        expect(end({ end: 'always', undone: true })).toMatch(/They took it, and then undid it\.\)$/);
        expect(end({ end: 'over' })).toMatch(/You offered something else after\.\)$/);
        expect(end({ end: undefined })).toMatch(/They haven’t answered yet\.\)$/);
    });
});

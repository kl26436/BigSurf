// What Home says about today: which workout, what to do, what was done.
import { describe, it, expect } from 'vitest';
import { dayAhead, planRows, progressLine, resultRows, setsIn, sizeLine } from '../../js/core/features/home-day.js';
import { orderView } from '../../js/core/features/order-view.js';
import { startOrder } from '../../js/core/features/plan-days.js';

const TODAY = '2026-12-28'; // a Monday
const now = new Date(`${TODAY}T12:00:00`);
const set = (weight, reps, over = {}) => ({ weight, reps, completed: true, originalUnit: 'lbs', ...over });
const did = (date, type, lifts, over = {}) => ({
    id: `${type}${date}`, workoutType: type, date, completedAt: `${date}T18:00:00Z`, totalDuration: 3300,
    exerciseNames: Object.fromEntries(Object.keys(lifts).map((n, i) => [`exercise_${i}`, n])),
    exercises: Object.fromEntries(Object.entries(lifts).map(([n, sets], i) => [`exercise_${i}`, { name: n, sets }])), ...over,
});
const T = [
    { id: 'push', name: 'Push', exercises: [{ name: 'Bench', sets: 3, reps: 8 }, { name: 'Fly', sets: 3, reps: 12 }] },
    { id: 'pull', name: 'Pull', exercises: [{ name: 'Row', sets: 4, reps: 10 }] },
];
const week = (days) => ({ days, restDays: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].filter(d => !days[d]) });
const day = (over) => dayAhead({ workouts: [], templates: T, weekPlan: null, inOrder: null, today: TODAY, now, ...over });

describe('what today is', () => {
    it('the plan decides, and says what comes after', () => {
        const d = day({ weekPlan: week({ mon: 'push', thu: 'pull' }) });
        expect([d.kind, d.template.id, d.planned, d.next.template.id, d.next.when]).toEqual(['workout', 'push', true, 'pull', 'Thursday']);
    });
    it('a rest day in the plan', () => {
        const d = day({ weekPlan: week({ thu: 'pull' }) });
        expect([d.kind, d.template, d.next.template.id]).toEqual(['rest', null, 'pull']);
    });
    it('an order: today, a rest, and a deleted workout', () => {
        const plan = startOrder(['push', 'rest', 'pull'], { today: TODAY, nowIso: `${TODAY}T05:00:00.000Z` });
        const at = (p, templates = T) => day({ templates, inOrder: orderView(p, { workouts: [], templates, today: TODAY }) });
        expect(at(plan)).toMatchObject({ kind: 'workout', template: { id: 'push' }, next: { template: { id: 'pull' } } });
        expect(at({ ...plan, restedOn: TODAY })).toMatchObject({ kind: 'rest', next: { template: { id: 'push' }, when: 'Tomorrow' } });
        expect(at(plan, [T[1]]).kind).toBe('pick');
    });
    it('no plan: done once something was finished today, open with nothing to go on', () => {
        const d = day({ workouts: [did(TODAY, 'Push', { Bench: [set(100, 8)] })] });
        expect([d.kind, d.did.workoutType]).toEqual(['done', 'Push']);
        expect(day({ templates: [] }).kind).toBe('open');
    });
    it('no plan: a workout that isn’t finished doesn’t count as done', () => {
        expect(day({ workouts: [did(TODAY, 'Push', { Bench: [set(100, 8)] }, { completedAt: null })] }).kind).not.toBe('done');
    });
});

describe('before the gym', () => {
    const workouts = [did('2026-12-21', 'Push', { Bench: [set(185, 8), set(175, 8)] })];
    it('says the sets and last time, and what’s new', () => {
        expect(planRows(T[0], { workouts })).toEqual([
            { name: 'Bench', line: '3 × 8, last 185 lb', tone: '' }, { name: 'Fly', line: '3 × 12, new', tone: '' }]);
    });
    it('nothing is "new" to someone who has logged nothing', () => {
        expect(planRows(T[0])[0].line).toBe('3 × 8');
    });
    it('uses this week’s sets and reps, and the unit they use', () => {
        expect(planRows(T[0], { workouts, unit: 'kg', target: { setDelta: -1, repRange: [8, 12] } })[0].line).toBe('2 × 8–12, last 83.9 kg');
    });
    it('close to a record says so instead', () => {
        expect(planRows(T[0], { workouts, close: { exercise: 'bench', gap: 5 } })[0]).toEqual({ name: 'Bench', line: '5 lb off your best', tone: 'best' });
    });
    it('how long: last time, else a guess', () => {
        expect(sizeLine(T[0], workouts)).toBe('2 exercises, about 55 min');
        expect(sizeLine(T[1])).toBe('1 exercise, about 10 min');
    });
    it('changed just for today: last time says nothing, how long their sets take does', () => {
        const six = Array.from({ length: 6 }, () => set(100, 8));
        const slow = ['21', '23', '26'].map(d => did(`2026-12-${d}`, 'Push', { Bench: six, Fly: six }, { totalDuration: 12 * 4 * 60 }));
        const today = { ...T[0], exercises: [{ name: 'Bench', sets: 5 }] };
        expect(sizeLine(today, slow)).toBe('1 exercise, about 48 min');
        expect(sizeLine(today, slow, { asUsual: false })).toBe('1 exercise, about 20 min');
    });
});

describe('after', () => {
    const before = did('2026-12-21', 'Push', { Bench: [set(185, 8)], Fly: [set(50, 10)], Dip: [set(0, 10)], Press: [set(90, 8)] });
    const today = did(TODAY, 'Push', { Bench: [set(95, 10, { type: 'warmup' }), set(190, 8)], Fly: [set(50, 12)], Dip: [set(0, 10)], Press: [set(80, 8)], Curl: [set(30, 10)] });
    it('compares each with last time', () => {
        expect(resultRows(today, { workouts: [today, before] }).map(r => [r.name, r.line, r.tone])).toEqual([
            ['Bench', '190 lb, up 5', 'up'], ['Fly', '50 lb, 2 more reps', 'up'], ['Dip', '10 reps, same', ''],
            ['Press', '80 lb, down 10', ''], ['Curl', '30 lb, first time', '']]);
        expect(resultRows(today, { workouts: [before], records: new Set(['bench']) })[0]).toMatchObject({ line: '190 lb, new best', tone: 'best' });
        expect(setsIn(today)).toBe(5);
    });
    it('doesn’t compare two machines', () => {
        const on = (w, id) => ({ ...w, exercises: { exercise_0: { ...w.exercises.exercise_0, equipmentId: id } } });
        expect(resultRows(on(today, 'a'), { workouts: [on(before, 'b')] })[0].line).toBe('190 lb');
    });
});

describe('the progress line', () => {
    it('counts, and names what they usually train', () => {
        const sets = new Map([['glutes', [0, 3, 3, 3, 0, 3, 3, 0]], ['abs', [0, 0, 0, 0, 0, 0, 3, 0]], ['chest', [9, 9, 9, 9, 9, 9, 9, 9]]]);
        expect(progressLine([{ kind: 'up' }, { kind: 'up' }, { kind: 'stuck' }], sets)).toEqual({ title: '2 going up, 1 stuck', line: 'No glutes in 7 days' });
        expect(progressLine([], new Map())).toBeNull();
    });
});

// What changed between two versions of a plan, in the words the person reads.
import { describe, it, expect } from 'vitest';
import { whatChanged, minutesOf, minutesPerSet, dayLabel, paceOf } from '../../js/core/features/plan-diff.js';

const ex = (name, sets = 3, more = {}) => ({ name, sets, reps: 12, repRange: [8, 12], ...more });
const plan = () => ({
    order: ['push', 'pull', 'rest', 'push', 'legs', 'rest'],
    days: [{ key: 'push', name: 'Push', exercises: [ex('Bench'), ex('Fly')] }, { key: 'pull', name: 'Pull', exercises: [ex('Row'), ex('Curl')] }, { key: 'legs', name: 'Legs', exercises: [ex('Leg Press', 4), ex('Machine Squat'), ex('Calf Raise')] }],
});
const withDay = (key, change) => ({ ...plan(), days: plan().days.map(d => (d.key === key ? { ...d, ...change(d) } : d)) });

describe('what changed', () => {
    it('nothing', () => { expect(whatChanged(plan(), plan())).toEqual([]); });
    it('a swap, with how long the day is now', () => {
        expect(whatChanged(plan(), withDay('legs', d => ({ exercises: d.exercises.map(e => (e.name === 'Machine Squat' ? ex('Hip Thrust') : e)) })))).toEqual(['Day 5, Legs: Machine Squat is out, Hip Thrust is in. About 25 minutes.']);
    });
    it('several at once', () => {
        expect(whatChanged(plan(), withDay('legs', () => ({ exercises: [ex('Hip Thrust')] })))[0]).toBe('Day 5, Legs: Leg Press, Machine Squat and Calf Raise are out, Hip Thrust is in. About 10 minutes.');
        expect(whatChanged(plan(), withDay('pull', d => ({ exercises: [...d.exercises, ex('Shrug')] })))[0]).toBe('Day 2, Pull: Shrug is in. About 25 minutes.');
    });
    it('a day that comes round twice', () => {
        expect(whatChanged(plan(), withDay('push', d => ({ exercises: d.exercises.slice(0, 1) })))[0]).toMatch(/^Days 1 and 4, Push: Fly is out\./);
    });
    it('sets and reps, one by one or counted', () => {
        expect(whatChanged(plan(), withDay('legs', d => ({ exercises: d.exercises.map((e, i) => (i ? e : ex('Leg Press', 2))) })))[0]).toBe('Day 5, Legs: Leg Press is now 2 sets of 8 to 12. About 20 minutes.');
        expect(whatChanged(plan(), withDay('legs', d => ({ exercises: d.exercises.map(e => ({ ...e, sets: 2 })) })))[0]).toBe('Day 5, Legs: 3 exercises have different sets or reps. About 15 minutes.');
    });
    it('another machine, and another order', () => {
        expect(whatChanged(plan(), withDay('legs', d => ({ exercises: d.exercises.map((e, i) => (i ? e : { ...e, equipment: 'Big Sled' })) })))[0]).toMatch(/Leg Press is now on Big Sled\./);
        expect(whatChanged(plan(), withDay('legs', d => ({ exercises: [...d.exercises.slice(1), d.exercises[0]] })))[0]).toMatch(/^Day 5, Legs: Leg Press now comes last\./);
        expect(whatChanged(plan(), withDay('legs', d => ({ exercises: [d.exercises[1], d.exercises[0], d.exercises[2]] })))[0]).toMatch(/^Day 5, Legs: Machine Squat now comes first\./);
    });
    it('days renamed, moved, taken out and added', () => {
        expect(whatChanged(plan(), withDay('legs', () => ({ name: 'Lower' })))).toEqual(['Day 5, Legs, is now called Lower.']);
        expect(whatChanged(plan(), { ...plan(), order: ['push', 'rest', 'pull', 'push', 'legs', 'rest'] })).toEqual(['The order is now Push, day off, Pull, Push, Legs, day off.']);
        const without = { order: ['push', 'pull', 'rest', 'push', 'rest'], days: plan().days.slice(0, 2) };
        expect(whatChanged(plan(), without)).toEqual(['Legs is out. It’s now 3 workouts and 2 days off before it repeats.']);
        const more = { order: [...plan().order, 'abs'], days: [...plan().days, { key: 'abs', name: 'Abs', exercises: [ex('Plank'), ex('Crunch')] }] };
        expect(whatChanged(plan(), more)).toEqual(['Day 7, Abs, is new: Plank and Crunch. About 15 minutes.', 'It’s now 5 workouts and 2 days off before it repeats.']);
    });
    it('minutes go by what they train for, as on the day itself', () => {
        expect(minutesPerSet('strength')).toBe(3);
        expect(minutesOf([ex('A', 4), ex('B', 4)], minutesPerSet('strength'))).toBe(25);
        expect(whatChanged(plan(), withDay('pull', d => ({ exercises: [...d.exercises, ex('Shrug')] })), { perSet: 3 })[0]).toMatch(/About 25 minutes/);
        expect(dayLabel(plan(), 'push')).toBe('Days 1 and 4, Push');
    });
});

describe('how long their sets take', () => {
    const did = (date, minutes, sets = 10, more = {}) => ({ date, completedAt: `${date}T18:00:00Z`, totalDuration: minutes * 60, exercises: { exercise_0: { sets: [{ reps: 12, weight: 45, type: 'warmup' }, ...Array.from({ length: sets }, () => ({ reps: 8, weight: 100 }))] } }, ...more });
    it('goes by their last workouts, and one with the clock left running doesn’t count for much', () => {
        expect(paceOf([did('2026-12-01', 35), did('2026-12-03', 40), did('2026-12-05', 35), did('2026-12-07', 170)])).toBe(3.75);
        expect(paceOf([did('2026-12-01', 35), did('2026-12-03', 35), did('2026-12-05', 35)])).toBe(3.5);
    });
    it('only the last ten', () => {
        expect(paceOf([...Array.from({ length: 10 }, (_, i) => did(`2026-12-${10 + i}`, 30)), ...Array.from({ length: 15 }, (_, i) => did(`2026-11-${10 + i}`, 45))])).toBe(3);
    });
    it('a guess until there are three to go by', () => {
        expect(paceOf([])).toBe(2.5);
        expect(paceOf(undefined)).toBe(2.5);
        expect(paceOf([did('2026-12-01', 45), did('2026-12-03', 45)])).toBe(2.5);
        expect(paceOf([did('2026-12-01', 45), did('2026-12-03', 45), did('2026-12-05', 45, 2), did('2026-12-06', 45, 10, { completedAt: null }), did('2026-12-07', 45, 10, { cancelledAt: 'x' })])).toBe(2.5);
    });
    it('never something nobody trains at', () => {
        expect(paceOf([did('2026-12-01', 11), did('2026-12-03', 11), did('2026-12-05', 11)])).toBe(1.5);
        expect(paceOf([did('2026-12-01', 90), did('2026-12-03', 90), did('2026-12-05', 90)])).toBe(5);
    });
});

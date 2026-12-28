// What changed between two versions of a plan, in the words the person reads.
import { describe, it, expect } from 'vitest';
import { whatChanged, minutesOf, minutesPerSet, dayLabel } from '../../js/core/features/plan-diff.js';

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

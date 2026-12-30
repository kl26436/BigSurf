// "For now": workouts done differently for a while, kept beside the plan. They
// count while their dates run and are simply gone after.
import { describe, it, expect } from 'vitest';
import { askNow, dropForNow, forNowOn, forNowTag, keepForNow, rowsWith, stillSore } from '../../js/core/features/for-now.js';
import { keepForToday, todaysVersion } from '../../js/core/features/just-today.js';

const row = (name, sets = 3, reps = 10, more = {}) => ({ name, machine: name, sets, reps, ...more });
const PUSH = [row('Seated Chest Press', 4, 8, { equipment: 'Panatta Chest Press', equipmentId: 'e1', weight: 140, video: 'mine' }), row('Triceps Pushdown', 3, 12, { equipment: 'My Cable', equipmentId: 'e2' }), row('Dumbbell Bicep Curls')];
const LEGS = [row('Leg Press'), row('Calf Raise')];
const push = { id: 'push', name: 'Push', exercises: PUSH };
const legs = { id: 'legs', name: 'Legs', exercises: LEGS };
const plan = { days: [{ key: 'day1', templateId: 'push', name: 'Push', exercises: PUSH }, { key: 'day3', templateId: 'legs', name: 'Legs', exercises: LEGS }] };
const templates = [push, legs];
const names = (v) => v.rows.map(r => r.name);
const FLOOR = { name: 'Dumbbell Floor Press', sets: 4, reps: 10, was: 'Seated Chest Press' };

const TRIP = { why: 'trip', until: '2027-01-12', has: ['dumbbells'], days: [{ key: 'day1', name: 'Push', rows: [FLOOR, { name: 'Dumbbell Tricep Extensions', sets: 3, reps: 12, was: 'Triceps Pushdown' }, { name: 'Dumbbell Bicep Curls', sets: 3, reps: 10 }], out: [] }] };
const SORE = { why: 'sore', joint: 'shoulder', until: '2027-01-10', askOn: '2027-01-11', days: [{ key: 'day1', name: 'Push', rows: [FLOOR, { name: 'Triceps Pushdown', sets: 3, reps: 12, equipment: 'My Cable' }, { name: 'Dumbbell Bicep Curls', sets: 3, reps: 10 }], out: [] }] };
const keep = (card, today = '2027-01-06', settings = {}) => ({ ...settings, forNow: keepForNow(settings, { card, plan, templates, today, lines: ['x'] }) });

describe('one exercise at a time', () => {
    it('one that stays keeps what’s known about it, and one that’s in for another starts clean', () => {
        const [press, , curls] = rowsWith(PUSH, TRIP.days[0].rows);
        expect(press).toEqual({ name: 'Dumbbell Floor Press', machine: 'Dumbbell Floor Press', sets: 4, reps: 10 });
        expect(curls).toEqual(PUSH[2]);
    });
    it('the same exercise on that gym’s machine isn’t on theirs any more', () => {
        const rows = rowsWith(PUSH, [{ name: 'Seated Chest Press', sets: 4, reps: 8, equipment: 'Hammer Chest Press', on: true, wasOn: 'Panatta Chest Press' }, { name: 'Triceps Pushdown', sets: 3, reps: 12, wasOn: 'My Cable' }]);
        expect(rows[0]).toMatchObject({ equipment: 'Hammer Chest Press', video: 'mine' });
        for (const r of rows) for (const k of ['equipmentId', 'weight', 'on', 'wasOn']) expect(r).not.toHaveProperty(k);
        expect(rows[1]).not.toHaveProperty('equipment');
    });
    it('lighter goes with it', () => {
        expect(rowsWith(PUSH, [{ name: 'Seated Chest Press', sets: 4, reps: 8, equipment: 'Panatta Chest Press', lighter: 15 }])[0]).toEqual({ ...PUSH[0], lighter: 15 });
    });
});

describe('a trip', () => {
    it('is every workout until they’re back, and then the plan by itself', () => {
        const s = keep(TRIP);
        for (const d of ['2027-01-06', '2027-01-12']) expect(names(todaysVersion(push, s, d)), d).toEqual(['Dumbbell Floor Press', 'Dumbbell Tricep Extensions', 'Dumbbell Bicep Curls']);
        for (const d of ['2027-01-05', '2027-01-13']) expect(todaysVersion(push, s, d), d).toBeNull();
        expect(todaysVersion(legs, s, '2027-01-07')).toBeNull();
        expect(todaysVersion(push, s, '2027-01-07').note).toBe('dumbbells only');
        expect(JSON.stringify(s.forNow)).not.toContain('undefined');
    });
    it('a change to the plan in the meantime is in it too', () => {
        const now = { ...push, exercises: [...PUSH, row('Cable Crunch')] };
        expect(names(todaysVersion(now, keep(TRIP), '2027-01-07'))).toEqual(['Dumbbell Floor Press', 'Dumbbell Tricep Extensions', 'Dumbbell Bicep Curls', 'Cable Crunch']);
    });
    it.each([[['dumbbells'], 'Dumbbells only'], [['dumbbells', 'bench'], 'Dumbbells and a bench only'], [['dumbbells', 'bench', 'cables'], 'With what’s there']])('%s reads as "%s"', (has, tag) => {
        expect(forNowTag({ why: 'trip', has })).toBe(tag);
    });
});

describe('something sore', () => {
    it('lighter still counts when nothing else about it is different', () => {
        const card = { ...SORE, lighter: 15, days: [{ key: 'day1', name: 'Push', rows: [{ ...PUSH[0], lighter: 15 }, PUSH[1], PUSH[2]], out: [] }] };
        const v = todaysVersion(push, keep(card), '2027-01-07');
        expect(v.rows[0]).toMatchObject({ name: 'Seated Chest Press', lighter: 15 });
        expect(v.note).toBe('easier on your shoulder');
    });
    it('is asked about once it’s over, for a week, until they answer', () => {
        const s = keep(SORE);
        expect(askNow(s, '2027-01-10')).toBeNull();
        for (const d of ['2027-01-11', '2027-01-17']) expect(askNow(s, d)).toMatchObject({ joint: 'shoulder' });
        expect(askNow(s, '2027-01-18')).toBeNull();
        expect(askNow({ forNow: dropForNow(s.forNow, 'sore', '2027-01-11') }, '2027-01-11')).toBeNull();
    });
    it('still sore: the same again through Sunday, and it counts the weeks', () => {
        const s = { forNow: stillSore(keep(SORE).forNow, '2027-01-12') };
        expect(names(todaysVersion(push, s, '2027-01-12'))[0]).toBe('Dumbbell Floor Press');
        expect(s.forNow).toMatchObject({ from: '2027-01-12', until: '2027-01-17', askOn: '2027-01-18', weeks: 2 });
    });
});

describe('two at once', () => {
    it('a sore week inside a longer trip: after it, the trip is still on', () => {
        const s = keep({ ...SORE, has: ['dumbbells'], until: '2027-01-08', askOn: '2027-01-09' }, '2027-01-06', keep(TRIP));
        expect(forNowOn(s, '2027-01-08').why).toBe('sore');
        expect(forNowOn(s, '2027-01-09').why).toBe('trip');
        expect(dropForNow(s.forNow, 'sore', '2027-01-07')).toMatchObject({ why: 'trip' });
    });
    it('a trip taken in a sore week still asks how it is', () => {
        const s = keep(TRIP, '2027-01-06', keep(SORE));
        expect(forNowOn(s, '2027-01-07').why).toBe('trip');
        expect(askNow(s, '2027-01-11')).toMatchObject({ joint: 'shoulder' });
    });
    it('a second trip replaces the first, and what’s long over goes', () => {
        const two = keep({ ...TRIP, until: '2027-01-08' }, '2027-01-06', keep(TRIP));
        expect(forNowOn(two, '2027-01-09')).toBeNull();
        expect(keep(TRIP, '2027-03-01', keep(SORE)).forNow).not.toHaveProperty('under');
    });
    it('what they agreed for today goes first', () => {
        const s = { ...keep(TRIP), justToday: keepForToday({ date: '2027-01-07', template: push, rows: [PUSH[0]], lines: ['y'], gym: 'Harbor Fitness' }) };
        expect(todaysVersion(push, s, '2027-01-07')).toMatchObject({ rows: [{ name: 'Seated Chest Press' }], note: 'at Harbor Fitness, just today' });
    });
});

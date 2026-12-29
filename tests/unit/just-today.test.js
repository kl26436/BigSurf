// "Just today": today's version of a workout. It's kept beside the plan, used
// when that workout starts today, and never gets into the saved workout.
import { describe, it, expect } from 'vitest';
import { keepForLater, keepForToday, nextTime, todaysVersion, sessionMarks } from '../../js/core/features/just-today.js';

const row = (name, sets, reps, more = {}) => ({ name, machine: name, sets, reps, ...more });
const LEGS = [row('Leg Press', 4, 8, { equipment: 'Linear Leg Press', equipmentId: 'e1', weight: 300 }), row('Machine Squat', 3, 10), row('Leg Extension', 3, 12, { equipment: 'LF Extension', equipmentId: 'e3' }), row('Calf Raise', 3, 15)];
const legs = { id: 'legs', name: 'Legs', exercises: LEGS };
const D = '2027-01-13';
const names = (rows) => rows.map(r => r.name);
const kept = (rows, more = {}) => ({ justToday: keepForToday({ date: D, template: legs, rows, lines: ['Friday, Legs: Calf Raise is out. About 30 minutes.'], ...more }) });

describe('today’s version', () => {
    it('is there today, for that workout only', () => {
        const s = kept(LEGS.slice(0, 3));
        expect(names(todaysVersion(legs, s, D).rows)).toEqual(['Leg Press', 'Machine Squat', 'Leg Extension']);
        expect(todaysVersion(legs, s, D).lines).toEqual(['Friday, Legs: Calf Raise is out. About 30 minutes.']);
        expect(todaysVersion(legs, s, '2027-01-14')).toBeNull();
        expect(todaysVersion({ ...legs, id: 'push' }, s, D)).toBeNull();
        for (const none of [undefined, {}, { justToday: null }, { justToday: { date: D, templateId: 'legs' } }]) expect(todaysVersion(legs, none, D)).toBeNull();
    });
    it('can be saved: nothing undefined in it', () => {
        expect(JSON.stringify(kept([{ ...LEGS[0], equipment: undefined }]).justToday)).not.toContain('undefined');
        expect(Object.hasOwn(kept([{ ...LEGS[0], equipment: undefined }]).justToday.rows[0], 'equipment')).toBe(false);
    });
    it('an exercise that’s as the plan has it is always the plan’s own row', () => {
        const s = kept(LEGS.slice(0, 3));
        const now = { ...legs, exercises: LEGS.map((r, i) => (i ? r : { ...r, weight: 320 })) };
        expect(todaysVersion(now, s, D).rows[0]).toEqual({ ...LEGS[0], weight: 320 });
    });
    it('a change to the plan made after it is in today’s workout too', () => {
        const s = kept(LEGS.slice(0, 3));
        const curl = row('Lying Leg Curl', 3, 12);
        const now = { ...legs, exercises: LEGS.map(r => (r.name === 'Machine Squat' ? curl : r)) };
        expect(names(todaysVersion(now, s, D).rows)).toEqual(['Leg Press', 'Lying Leg Curl', 'Leg Extension']);
    });
    it('back to the plan as it is means nothing is different today', () => {
        expect(todaysVersion(legs, kept(LEGS), D)).toBeNull();
    });
});

describe('what the session’s rows are, seen from the plan', () => {
    it('one exercise for another stands in for it today', () => {
        const curl = row('Lying Leg Curl', 3, 12);
        expect(sessionMarks(LEGS, LEGS.map((r, i) => (i === 2 ? curl : r)))).toEqual([null, null, { _inPlanAs: 'Leg Extension', _switch: { planned: 'Leg Extension', from: 'LF Extension', fromId: 'e3' } }, null]);
    });
    it('an exercise nobody makes room for is extra today', () => {
        const curl = row('Lying Leg Curl', 3, 12);
        expect(sessionMarks(LEGS, [curl, ...LEGS])).toEqual([{ _inPlanAs: false }, null, null, null, null]);
    });
    it('left out or in another order needs no mark', () => {
        expect(sessionMarks(LEGS, [LEGS[2], LEGS[0]])).toEqual([null, null]);
    });
});

describe('just this Thursday', () => {
    const plan = { order: ['rest', 'a', 'rest', 'b', 'rest', 'c', 'c'], dayNames: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] };
    it('is the next one, never today', () => {
        expect(nextTime(plan, 'b', '2026-12-29')).toEqual({ date: '2026-12-31', name: 'Thursday' });
        expect(nextTime(plan, 'a', '2026-12-29')).toEqual({ date: '2027-01-05', name: 'Tuesday' });
        expect(nextTime(plan, 'c', '2026-12-29')).toBeNull(); // on two days
        expect(nextTime({ order: ['b'] }, 'b', '2026-12-29')).toBeNull(); // days in order have no weekday
    });

    const later = (settings, rows, more = {}) => ({ ...settings, justLater: keepForLater(settings, { date: '2026-12-31', today: '2026-12-29', template: legs, rows, lines: ['x'], ...more }) });
    it('goes with that week’s workout, a day early or late', () => {
        const s = later({}, LEGS.slice(0, 2));
        for (const d of ['2026-12-30', '2026-12-31', '2027-01-06']) expect(names(todaysVersion(legs, s, d).rows), d).toEqual(names(LEGS.slice(0, 2)));
        for (const d of ['2026-12-28', '2027-01-07']) expect(todaysVersion(legs, s, d), d).toBeNull();
    });
    it('a second change adds to the first, and old ones go', () => {
        const one = later({}, LEGS.filter((_, i) => i !== 1));
        const two = later(one, LEGS.map((r, i) => (i ? r : { ...r, sets: 9 })));
        expect(two.justLater).toHaveLength(1);
        const { rows } = todaysVersion(legs, two, '2026-12-31');
        expect(names(rows)).toEqual(names(LEGS.filter((_, i) => i !== 1)));
        expect(rows[0].sets).toBe(9);
        expect(later(two, LEGS.slice(0, 2), { date: '2027-02-04', today: '2027-02-02' }).justLater).toHaveLength(1);
    });
    it('what they agreed today for today goes first', () => {
        const s = { ...later({}, LEGS.slice(0, 2)), ...kept(LEGS.slice(0, 1), { date: '2026-12-31' }) };
        expect(todaysVersion(legs, s, '2026-12-31').rows).toHaveLength(1);
    });
});

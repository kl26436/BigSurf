import { describe, expect, it } from 'vitest';
import { cardioLines, cardioMinutes, numbersOf } from '../../js/core/features/cardio.js';
import { healthFixes, healthTimes } from '../../js/core/features/health.js';

const at = (h, m = 0, d = 5) => new Date(2027, 0, d, h, m).getTime();
const iso = (...a) => new Date(at(...a)).toISOString();
let n = 0;
const did = (kind, from, to, over = {}) => ({ id: `c${++n}`, kind, startsAt: from, endsAt: to, minutes: (to - from) / 60000, watch: true, from: 'Watch', ...over });
const lift = (over = {}) => ({ workoutId: 'w', workoutType: 'Pull', date: '2027-01-05', startedAt: iso(9), completedAt: iso(10), exercises: { exercise_0: { name: 'Cable Row', sets: [{ completed: true, doneAt: iso(9, 50) }] } }, ...over });
const names = (c, w = []) => cardioLines(c, w).map((l) => l.name);

describe('a day of cardio', () => {
    it('puts two walks on one line, with their time and distance', () => {
        const [line, ...rest] = cardioLines([did('outdoorWalk', at(7), at(7, 41), { meters: 3700 }), did('outdoorWalk', at(17), at(17, 33), { meters: 2900 })], [lift()]);
        expect(rest).toEqual([]);
        expect(line).toMatchObject({ name: '2 outdoor walks', minutes: 74, distance: '4.1 mi', date: '2027-01-05' });
    });
    it('joins core and stairs done back to back, not hours apart', () => {
        expect(names([did('core', at(9), at(9, 20)), did('stairs', at(9, 25), at(9, 45))])).toEqual(['Core and stair stepper']);
        expect(names([did('core', at(9), at(9, 20)), did('stairs', at(15), at(15, 20))])).toEqual(['Core', 'Stair stepper']);
    });
    it('knows stairs right after a lift', () => {
        expect(cardioLines([did('stairs', at(9, 55), at(10, 15))], [lift()])[0].after.workoutType).toBe('Pull');
        expect(cardioLines([did('stairs', at(11), at(11, 20))], [lift()])[0].after).toBeNull();
    });
});

describe('nothing is there twice', () => {
    it('hides the watch’s copy of a lift and of core that is in the log', () => {
        expect(names([did('strength', at(9, 5), at(10)), did('core', at(9, 40), at(9, 55))], [lift()])).toEqual([]);
        expect(names([did('core', at(15), at(15, 20))], [lift()])).toEqual(['Core']);
        expect(names([did('core', at(15), at(15, 20))], [lift({ isManual: true })])).toEqual([]);
    });
    it('hides stairs that are logged as an exercise', () => {
        const c = [did('stairs', at(9, 30), at(9, 50))];
        expect(names(c, [lift({ exercises: { exercise_0: { name: 'Stair Climber', sets: [{ completed: true }] } } })])).toEqual([]);
        expect(names(c, [lift()])).toEqual(['Stair stepper']);
    });
    it('keeps the watch’s copy when two apps saved one walk', () => {
        const [line] = cardioLines([did('walk', at(7), at(7, 30), { watch: false, from: 'Strava' }), did('outdoorWalk', at(7, 1), at(7, 30))], []);
        expect(line.parts.map((p) => p.watch)).toEqual([true]);
    });
    it('ends our workout in Health where the stairs began, and leaves it there', () => {
        const stairs = did('stairs', at(9, 53), at(10, 10));
        expect(healthTimes(lift(), [stairs]).endsAt).toBe(at(9, 53));
        expect(healthTimes(lift(), [did('stairs', at(9, 20), at(9, 40)), did('strength', at(9, 52), at(10))]).endsAt).toBe(at(10));
        const saved = { id: 'w', version: 2, startsAt: at(9), endsAt: at(9, 53) };
        expect(healthFixes([saved], [lift({ health: 'saved' })], { now: at(12), others: [stairs] }).replace).toEqual([]);
    });
});

it('lifting on the watch is not cardio time', () => {
    expect(cardioMinutes(cardioLines([did('strength', at(15), at(16)), did('stairs', at(18), at(18, 20))], []))).toBe(20);
});

it('shows only what was measured', () => {
    expect(numbersOf(did('stairs', at(9), at(9, 20), { calories: 90 }), 'lbs')).toEqual([['20 min', 'Time']]);
    expect(numbersOf(did('outdoorWalk', at(7), at(7, 41), { meters: 3700, average: 104, calories: 186 }), 'kg')).toEqual([['41 min', 'Time'], ['3.7', 'Kilometers'], ['104', 'Avg heart'], ['186', 'Calories']]);
});

// Sets per muscle, and up / stuck / down / not done lately.
import { describe, it, expect } from 'vitest';
import { exerciseTrends, setsByMuscle } from '../../js/core/features/exercise-trends.js';
import { shiftDay } from '../../js/core/features/training-rules.js';

const today = '2026-12-28';
const LIBRARY = [
    { name: 'Bench Press', bodyPart: 'Chest' }, { name: 'Lat Pulldown', bodyPart: 'Back' }, { name: 'Cable Crunch', bodyPart: 'Core' },
    { name: 'Leg Press', bodyPart: 'Legs' }, { name: 'Pull-Up', bodyPart: 'Back' }, { name: 'Treadmill', bodyPart: 'Cardio' },
];
const set = (weight, reps = 8, more = {}) => ({ weight, reps, originalUnit: 'lbs', completed: true, ...more });
const day = (ago, name, sets, more = {}) => ({
    date: shiftDay(today, -ago), completedAt: 'x', exerciseNames: { exercise_0: name }, exercises: { exercise_0: { sets } }, ...more,
});
const trend = (workouts, name) => exerciseTrends({ workouts, library: LIBRARY, today }).find(t => t.name === name);

describe('sets per muscle', () => {
    it('counts done working sets in 7-day stretches, today’s last', () => {
        const by = setsByMuscle({ library: LIBRARY, today, workouts: [
            day(0, 'Lat Pulldown', [set(100), set(100), set(50, 10, { type: 'warmup' }), set(100, 8, { completed: false })]),
            day(6, 'Lat Pulldown', [set(100)]),
            day(7, 'Lat Pulldown', [set(100)]),
            day(1, 'Lat Pulldown', [set(100)], { completedAt: null }),
            day(1, 'Lat Pulldown', [set(100)], { cancelledAt: 'x' }),
            day(1, 'Treadmill', [set(0, 1)]),
            day(60, 'Lat Pulldown', [set(100)]),
        ] });
        expect([...by.keys()]).toEqual(['lats']);
        expect(by.get('lats')).toEqual([0, 0, 0, 0, 0, 0, 1, 3]);
    });
    it('a core exercise goes with abs, and one nobody named goes by its body part', () => {
        const by = setsByMuscle({ library: [{ name: 'Zercher Thing', bodyPart: 'Back' }, { name: 'Vacuum', bodyPart: 'Core' }], today,
            workouts: [day(1, 'Zercher Thing', [set(10)]), day(1, 'Vacuum', [set(10)])] });
        expect([...by.keys()].sort()).toEqual(['abs', 'back']);
    });
});

describe('how an exercise is going', () => {
    it('up and down over 4 weeks', () => {
        expect(trend([day(40, 'Bench Press', [set(150)]), day(3, 'Bench Press', [set(180)])], 'Bench Press')).toMatchObject({ kind: 'up', delta: 38 });
        expect(trend([day(40, 'Bench Press', [set(180)]), day(3, 'Bench Press', [set(150)])], 'Bench Press')).toMatchObject({ kind: 'down', delta: -38 });
    });
    it('stuck after three workouts at one weight', () => {
        expect(trend([12, 8, 3].map(d => day(d, 'Leg Press', [set(300)])), 'Leg Press')).toMatchObject({ kind: 'stuck', run: 3 });
    });
    it('compares one machine with itself', () => {
        const on = (ago, weight, equipment) => { const w = day(ago, 'Leg Press', [set(weight)]); w.exercises.exercise_0.equipment = equipment; return w; };
        expect(trend([on(40, 500, 'Sled'), on(3, 200, 'Seated')], 'Leg Press').kind).toBeNull();
    });
    it('not done lately needs a few times, and not from long ago', () => {
        expect(trend([50, 45, 40].map(d => day(d, 'Lat Pulldown', [set(100)])), 'Lat Pulldown').kind).toBe('away');
        expect(trend([day(40, 'Lat Pulldown', [set(100)])], 'Lat Pulldown').kind).toBeNull();
        expect(trend([250, 245, 240].map(d => day(d, 'Lat Pulldown', [set(100)])), 'Lat Pulldown').kind).toBeNull();
    });
    it('bodyweight work with no numbers says nothing', () => {
        expect(trend([5, 3, 1].map(d => day(d, 'Pull-Up', [set(0)])), 'Pull-Up')).toMatchObject({ kind: null, points: [], times: 3 });
    });
});

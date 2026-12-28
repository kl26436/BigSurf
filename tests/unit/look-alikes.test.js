// Exercises that feel the same don't share a workout. A real case: a legs day
// with a leg press, a hip press, a machine squat and a pendulum squat.
import { describe, it, expect } from 'vitest';
import library from '../../data/exercises.json';
import { kindOf, moveOf, tooAlike, feelsTheSame, likelyJoints } from '../../js/core/features/look-alikes.js';

const ex = (name) => library.find(e => e.name === name) || { name };
const same = (a, b) => kindOf(ex(a)) === kindOf(ex(b));

describe('which exercises feel the same', () => {
    it.each([
        ['Machine Squat', 'Pendulum Squat'], ['Hack Squat Machine', 'Pendulum Squat Machine'], ['Belt Squat Machine', 'Smith Machine Squat'],
        ['Leg Press', 'Hip Press'], ['Leg Press', 'Horizontal Leg Press'], ['Leg Press', 'Single-Leg Leg Press'],
        ['Walking Lunge', 'Bulgarian Split Squat'], ['Barbell Back Squat', 'Goblet Squats'],
        ['Flat Barbell Bench Press', 'Dumbbell Bench Press'], ['Seated Chest Press', 'Smith Machine Bench Press'], ['Pec Deck', 'Cable Chest Fly'],
        ['Cable Rows', 'Seated Row Machine'], ['Lat Pulldown', 'Close-Grip Lat Pulldown'], ['Pull-Up', 'Chin-Up'],
        ['Barbell Romanian Deadlift', 'Dumbbell Romanian Deadlift'], ['Hip Thrust Machine', 'Barbell Hip Thrust'],
        ['Barbell Curl', 'Dumbbell Bicep Curls'], ['Triceps Pushdown', 'Straight Bar Triceps Pushdown'], ['Cable Crunch', 'Machine Crunch'],
        ['Dumbbell Lateral Raise', 'Seated Dumbbell Lateral Raise'], ['Calf Raise Machine', 'Leg Press Calf Raise'],
    ])('%s and %s do', (a, b) => expect(same(a, b)).toBe(true));

    it.each([
        ['Leg Press', 'Hack Squat Machine'], ['Barbell Back Squat', 'Hack Squat Machine'], ['Leg Press', 'Walking Lunge'], ['Leg Press', 'Leg Extension'],
        ['Flat Barbell Bench Press', 'Incline Dumbbell Press'], ['Flat Barbell Bench Press', 'Seated Chest Press'], ['Seated Chest Press', 'Pec Deck'],
        ['Dumbbell Rows', 'Cable Rows'], ['Lat Pulldown', 'Pull-Up'], ['Lat Pulldown', 'Cable Rows'],
        ['Barbell Romanian Deadlift', 'Barbell Deadlift'], ['Barbell Romanian Deadlift', 'Hip Thrust Machine'],
        ['Dumbbell Hammer Curl', 'Dumbbell Bicep Curls'], ['Incline Dumbbell Curl', 'Barbell Curl'], ['Triceps Pushdown', 'Cable Overhead Triceps Extension'],
        ['Cable Lateral Raise', 'Lateral Raise Machine'], ['Rope Face Pulls', 'Reverse Pec Deck'], ['Cable Crunch', 'Hanging Leg Raise'], ['Plank', 'Ab Wheel Rollout'],
        ['Seated Leg Curl Machine', 'Lying Leg Curl Machine'], ['45 Degree Linear Row', 'Seated Row Machine'], ['Calf Raise Machine', 'Seated Calf Raise Machine'],
    ])('%s and %s don’t', (a, b) => expect(same(a, b)).toBe(false));

    it('an exercise added by hand counts the same as the built-in one', () => {
        for (const [mine, theirs] of [['Pendulum Squat', 'Pendulum Squat Machine'], ['Hack Squat', 'Hack Squat Machine'], ['Chest Press', 'Seated Chest Press'], ['Bicep Curls', 'Barbell Curl']]) {
            expect(kindOf({ name: mine, equipment: 'Some Maker Something' }), mine).toBe(kindOf(ex(theirs)));
        }
    });
    it('every built-in exercise that isn’t cardio has a kind', () => {
        expect(library.filter(e => e.pattern !== 'cardio' && !kindOf(e)).map(e => e.name)).toEqual([]);
    });
});

describe('what may join a workout', () => {
    it('says which one it’s too much like', () => {
        expect(tooAlike(ex('Pendulum Squat'), [ex('Leg Press'), ex('Machine Squat')])).toBe('Machine Squat');
        expect(tooAlike(ex('Hack Squat Machine'), [ex('Leg Press'), ex('Seated Leg Curl Machine')])).toBeNull();
    });
    it('two of leg press and squat are plenty, however different', () => {
        expect(tooAlike(ex('Barbell Back Squat'), [ex('Leg Press'), ex('Hack Squat Machine')])).toBeTruthy();
        expect(tooAlike(ex('Walking Lunge'), [ex('Leg Press'), ex('Hack Squat Machine')])).toBeNull();
    });
    // Someone's first talk with the trainer: "Isn't incline machine and barbell incline press the same thing?"
    it.each([
        ['Barbell Incline Bench Press', 'Incline Chest Press (Machine)'], ['Flat Barbell Bench Press', 'Seated Chest Press'], ['Dumbbell Rows', 'Cable Rows'],
        ['Pull-Up', 'Lat Pulldown'], ['Dumbbell Shoulder Press', 'Shoulder Press Machine'], ['Cable Lateral Raise', 'Lateral Raise Machine'],
        ['Barbell Curl', 'Cable Bicep Curl'], ['Barbell Back Squat', 'Hack Squat Machine'], ['Dumbbell Rear Delt Fly', 'Reverse Pec Deck'],
    ])('the same movement on other equipment is still the same movement: %s and %s', (a, b) => {
        expect(moveOf(ex(a))).toBe(moveOf(ex(b)));
        expect(tooAlike(ex(a), [ex(b)])).toBe(b);
        expect(tooAlike(ex(b), [ex(a)])).toBe(a);
    });
    it('another angle is another movement', () => {
        for (const [a, b] of [['Barbell Incline Bench Press', 'Flat Barbell Bench Press'], ['Decline Dumbbell Press', 'Seated Chest Press'], ['Lat Pulldown', 'Cable Rows'], ['Barbell Curl', 'Dumbbell Hammer Curl'], ['Pec Deck', 'Seated Chest Press']]) {
            expect(tooAlike(ex(a), [ex(b)]), `${a} and ${b}`).toBeNull();
        }
    });
    it('where nothing else fits, other equipment is still better than the same feel twice', () => {
        expect(feelsTheSame(ex('Barbell Incline Bench Press'), [ex('Incline Chest Press (Machine)')])).toBeNull();
        expect(feelsTheSame(ex('Barbell Incline Bench Press'), [ex('Incline Dumbbell Press')])).toBe('Incline Dumbbell Press');
    });
    it('knows an exercise by either of the names a row can have', () => {
        expect(tooAlike({ machine: 'Pendulum Squat' }, [{ machine: 'Machine Squat' }])).toBe('Machine Squat');
    });
});

describe('what an exercise added by hand loads', () => {
    it('takes it from the built-in one of the same name', () => {
        expect(likelyJoints({ name: 'Pendulum Squat' }, library)).toEqual(['knee']);
        expect(likelyJoints({ name: 'Hack Squat' }, library)).toEqual(['knee']);
    });
    it('or from the built-in ones of its kind', () => {
        expect(likelyJoints({ name: 'Machine Squat' }, library)).toEqual(['knee']);
        expect(likelyJoints({ name: 'Super Duty Power Squat' }, library)).toEqual(['knee']);
        expect(likelyJoints({ name: 'Iso Chest Press', equipment: 'Iso Chest Press' }, library)).toEqual(['shoulder']);
    });
    it('its own entry in someone’s list says nothing, so that one doesn’t count', () => {
        const mine = [{ name: 'Pendulum Squat', isCustom: true }, { name: 'Machine Squat', isCustom: true }, ...library];
        expect(likelyJoints({ name: 'Pendulum Squat' }, mine)).toEqual(['knee']);
        expect(likelyJoints({ name: 'Machine Squat' }, mine)).toEqual(['knee']);
    });
    it('and nothing where those don’t agree', () => {
        expect(likelyJoints({ name: 'Mystery Machine' }, library)).toEqual([]);
    });
});

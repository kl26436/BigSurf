// The muscle a small picture shows and the word under the exercise's name.
import { describe, expect, it } from 'vitest';
import exercises from '../../data/exercises.json';
import { guideMuscles, muscleFor, muscleName, muscleNameMatches } from '../../js/core/features/muscle-map.js';

const label = (name, part) => muscleFor(name, part)?.label ?? null;

describe('muscleFor', () => {
    it.each([
        ['Leg Curl Machine', 'Legs', 'Hamstrings'],
        ['Barbell Curl', 'Arms', 'Biceps, both heads'],
        ['Cable Rear Delt Fly', 'Shoulders', 'Rear delts'],
        ['Reverse Pec Deck', 'Shoulders', 'Rear delts'],
        ['Cable Chest Fly', 'Chest', 'Chest'],
        ['Shoulder Press Machine', 'Shoulders', 'Front delts'],
        ['Dumbbell Front Raise', 'Shoulders', 'Front delts'],
        ['Cable Lateral Raise', 'Shoulders', 'Side delts'],
        ['Side Delt Machine', 'Shoulders', 'Side delts'],
        ['Bent-Over Lateral Raise', 'Shoulders', 'Rear delts'],
        ['Cable External Rotation', 'Shoulders', 'Rotator cuff'],
        ['Cuban Press', 'Shoulders', 'Rotator cuff'],
        ['Kev special', 'Shoulders', 'Shoulders'],
        ['EZ Bar Reverse Preacher Curl', 'Arms', 'Forearms'],
        ['Reverse Nordic Curl', 'Legs', 'Quads'],
        ['Barbell Bent-Over Row', 'Back', 'Upper back'],
        ['Bent-Over Dumbbell Row', 'Back', 'Upper back'],
        ['DB Lat Raise', undefined, 'Side delts'],
        ['Lat Pulldown', 'Back', 'Lats'],
        ['Glute Ham Raise', undefined, 'Hamstrings'],
        ['Cable Internal Rotation', undefined, 'Rotator cuff'],
        ['Torso Rotation Machine', 'Core', 'Obliques'],
        ['Rear Fly', undefined, 'Rear delts'],
        ['Outer Thigh Machine', 'Legs', 'Outer glutes'],
        ['Shoulder Shocker', undefined, 'Shoulders'],
        ['Machine Hip Abduction', 'Legs', 'Outer glutes'],
        ['Machine Hip Adduction', 'Legs', 'Inner thighs'],
        ['Leg Press', 'Legs', 'Quads'],
        ['Calf Raise Machine', 'Legs', 'Calves'],
        ['Barbell Shrug', 'Back', 'Traps'],
        ['Dumbbell Kickback', 'Arms', 'Triceps, all three heads'],
        ['Dumbbell Kickback', 'Glutes', 'Glutes'],
        ['Decline Barbell Press', 'Chest', 'Lower chest'],
        ['Seated Dip Machine', 'Arms', 'Triceps, all three heads'],
        ['Dips Press Machine', undefined, 'Triceps, all three heads'],
        ['Assisted Dip Machine', 'Chest', 'Chest'],
        ['Chest Dip', 'Chest', 'Lower chest'],
        ['Incline Dumbbell Press', 'Chest', 'Upper chest'],
        ['Low-to-High Cable Fly', 'Chest', 'Upper chest'],
        ['Decline Push-Up', 'Chest', 'Upper chest'],
        ['Incline Push-Up', 'Chest', 'Lower chest'],
        ['Flat Barbell Bench Press', 'Chest', 'Chest'],
    ])('%s (%s) is %s', (name, part, want) => expect(label(name, part)).toBe(want));

    it('uses the body part for a made-up name, but not one too broad to light a muscle', () => {
        expect(label('Kev special', 'Chest')).toBe('Chest');
        expect(label('Kev special', 'Legs')).toBeNull();
        expect(label('', undefined)).toBeNull();
    });

    it('says nothing for cardio', () => {
        expect(label('Rowing Machine', 'Cardio')).toBeNull();
        expect(label('Treadmill')).toBeNull();
    });

    it('covers every built-in exercise that is not cardio', () => {
        const missing = exercises.filter(e => e.bodyPart !== 'Cardio').map(e => [e.name || e.machine, e.bodyPart])
            .filter(([n, p]) => !muscleFor(n, p)).map(([n]) => n);
        expect(missing).toEqual([]);
    });
});

describe('the parts of the shoulder', () => {
    const found = (q) => exercises.filter(e => muscleNameMatches(e, q)).map(e => e.name);

    it('go by one name each, on a picture and under an exercise', () => {
        expect(['shoulders', 'side-shoulders', 'rear-shoulders'].map(muscleName)).toEqual(['Front delts', 'Side delts', 'Rear delts']);
    });

    it('are found by name, though most exercises for them do not say so', () => {
        expect(found('front delts')).toEqual(expect.arrayContaining(['Arnold Press', 'Dumbbell Front Raise', 'Shoulder Press Machine']));
        expect(found('side delt')).toEqual(expect.arrayContaining(['Cable Lateral Raise', 'Upright Row (EZ Bar)']));
        expect(found('Rear deltoids')).toEqual(expect.arrayContaining(['Reverse Pec Deck', 'Rope Face Pulls']));
        expect(found('rotator cuff').sort()).toEqual(['Band External Rotation', 'Cable External Rotation', 'Cuban Press']);
        expect(found('delts')).toHaveLength(found('front delts').length + found('side delts').length + found('rear delts').length);
        expect(found('lateral delts')).toEqual(found('side shoulders'));
    });

    it('leave every other search alone', () => {
        for (const q of ['', 'shoulders', 'chest', 'back', 'core', 'calf raise', 'leg', 'shoulder press', 'front', 'side', 'rear', 'front raise', 'delta', 'front squat']) expect(found(q)).toEqual([]);
        expect(muscleNameMatches('Bench Press', 'front delts')).toBe(false);
    });
});

describe('every other muscle', () => {
    const found = (q) => exercises.filter(e => muscleNameMatches(e, q)).map(e => e.name);

    it('is found by its name too, and by the other word for it', () => {
        expect(found('quads')).toContain('Leg Press');
        expect(found('outer glutes')).toContain('Hip Abduction Machine');
        expect(found('upper back')).toContain('Pendlay Row');
        expect(found('upper chest')).toContain('Incline Dumbbell Press');
        expect(found('lower chest')).not.toContain('Incline Dumbbell Press');
        expect(found('glutes')).toEqual(expect.arrayContaining(['Barbell Hip Thrust', 'Hip Abduction Machine']));
        for (const [a, b] of [['adductors', 'inner thighs'], ['abductors', 'outer glutes'], ['calf', 'calves'], ['tricep', 'triceps']]) {
            expect(found(a).length).toBeGreaterThan(0);
            expect(found(a)).toEqual(found(b));
        }
    });

    it('goes by the same name in an exercise\'s guide', () => {
        expect(guideMuscles(['Shoulders', 'Traps'], 'Upright Row (EZ Bar)')).toEqual(['Side delts', 'Traps']);
        expect(guideMuscles(['Back', 'Traps'], 'Pendlay Row')).toEqual(['Upper back', 'Traps']);
        expect(guideMuscles(['Glutes'], 'Hip Abduction Machine')).toEqual(['Outer glutes']);
        expect(guideMuscles(['Adductors'], 'Hip Adduction Machine')).toEqual(['Inner thighs']);
        expect(guideMuscles(['Shoulders', 'Lower Back'])).toEqual(['Shoulders', 'Lower back']);
    });
});

describe('the heads of the biceps and triceps', () => {
    const found = (q) => exercises.filter(e => muscleNameMatches(e, q)).map(e => e.name);

    it.each([
        ['Cable Overhead Triceps Extension', 'Triceps, long head'],
        ['Dumbbell Tricep Extensions', 'Triceps, long head'],
        ['EZ Bar Skull Crusher', 'Triceps, long head'],
        ['Triceps Pushdown', 'Triceps, all three heads'],
        ['Close-Grip Bench Press', 'Triceps, all three heads'],
        ['Incline Dumbbell Curl', 'Biceps, long head'],
        ['Preacher Curl (EZ Bar)', 'Biceps, short head'],
        ['Incline Hammer Curl', 'Brachialis, under the biceps'],
        ['Barbell Reverse Curl', 'Forearms'],
        ['Kev tricep thing', 'Triceps'],
    ])('%s is %s', (name, want) => expect(label(name, 'Arms')).toBe(want));

    it('name every built-in arm exercise', () => {
        const plain = exercises.map(e => muscleFor(e.name, e.bodyPart)?.label).filter(l => l === 'Biceps' || l === 'Triceps');
        expect(plain).toEqual([]);
    });

    it('are found by name, and the whole muscle still finds them all', () => {
        expect(found('triceps long head')).toContain('EZ Bar Skull Crusher');
        expect(found('long head')).toEqual(expect.arrayContaining(['EZ Bar Skull Crusher', 'Incline Dumbbell Curl']));
        expect(found('bicep short head')).toContain('Concentration Curl');
        expect(found('biceps')).toEqual(expect.arrayContaining(['Barbell Curl', 'Rope Hammer Curl', 'Spider Curl']));
        expect(found('triceps')).toEqual(expect.arrayContaining(['Triceps Pushdown', 'Bench Dip', 'EZ Bar Skull Crusher']));
    });

    it('are what an exercise\'s guide says it works', () => {
        expect(guideMuscles(['Triceps'], 'EZ Bar Skull Crusher')).toEqual(['Triceps, long head']);
        expect(guideMuscles(['Biceps'], 'Lat Pulldown')).toEqual(['Biceps']);
    });
});

// The muscle a small picture shows and the word under the exercise's name.
import { describe, expect, it } from 'vitest';
import exercises from '../../data/exercises.json';
import { muscleFor, muscleName, shoulderPartMatches } from '../../js/core/features/muscle-map.js';

const label = (name, part) => muscleFor(name, part)?.label ?? null;

describe('muscleFor', () => {
    it.each([
        ['Leg Curl Machine', 'Legs', 'Hamstrings'],
        ['Barbell Curl', 'Arms', 'Biceps'],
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
        ['Shoulder Shocker', undefined, 'Shoulders'],
        ['Machine Hip Abduction', 'Legs', 'Outer glutes'],
        ['Machine Hip Adduction', 'Legs', 'Inner thighs'],
        ['Leg Press', 'Legs', 'Quads'],
        ['Calf Raise Machine', 'Legs', 'Calves'],
        ['Barbell Shrug', 'Back', 'Traps'],
        ['Dumbbell Kickback', 'Arms', 'Triceps'],
        ['Dumbbell Kickback', 'Glutes', 'Glutes'],
        ['Decline Barbell Press', 'Chest', 'Chest'],
        ['Seated Dip Machine', 'Arms', 'Triceps'],
        ['Dips Press Machine', undefined, 'Triceps'],
        ['Assisted Dip Machine', 'Chest', 'Chest'],
        ['Chest Dip', 'Chest', 'Chest'],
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
    const found = (q) => exercises.filter(e => shoulderPartMatches(e, q)).map(e => e.name);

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
        for (const q of ['', 'shoulders', 'shoulder press', 'front', 'side', 'rear', 'front raise', 'delta', 'front squat']) expect(found(q)).toEqual([]);
        expect(shoulderPartMatches('Bench Press', 'front delts')).toBe(false);
    });
});

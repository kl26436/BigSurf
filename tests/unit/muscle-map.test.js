// The muscle a small picture shows and the word under the exercise's name.
import { describe, expect, it } from 'vitest';
import exercises from '../../data/exercises.json';
import { MUSCLE_FIGURES, muscleFor } from '../../js/core/features/muscle-map.js';

const label = (name, part) => muscleFor(name, part)?.label ?? null;

describe('muscleFor', () => {
    it.each([
        ['Leg Curl Machine', 'Legs', 'Hamstrings'],
        ['Barbell Curl', 'Arms', 'Biceps'],
        ['Cable Rear Delt Fly', 'Shoulders', 'Rear shoulders'],
        ['Reverse Pec Deck', 'Shoulders', 'Rear shoulders'],
        ['Cable Chest Fly', 'Chest', 'Chest'],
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

    it('shares figures between muscles that look the same', () => {
        expect(muscleFor('Lateral Raise').figure).toBe('shoulders');
        expect(MUSCLE_FIGURES).toHaveLength(19);
    });
});

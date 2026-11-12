// Tests for template management helpers (Phase 9)
import { describe, it, expect } from 'vitest';
import {
    reorderTemplateExercise,
    normalizeExercisesToArray,
    normalizeWorkoutToTemplate,
    validateTemplate,
    templateSetCount,
    stripSessionFields,
    lastWorkingSet,
} from '../../js/core/utils/template-helpers.js';

describe('reorderTemplateExercise', () => {
    const A = { name: 'Bench Press' };
    const B = { name: 'Incline Press' };
    const C = { name: 'Flyes' };

    it('moves an exercise down', () => {
        const result = reorderTemplateExercise([A, B, C], 0, 'down');
        expect(result).toEqual([B, A, C]);
    });

    it('moves an exercise up', () => {
        const result = reorderTemplateExercise([A, B, C], 2, 'up');
        expect(result).toEqual([A, C, B]);
    });

    it('moving first item up returns same array', () => {
        const exercises = [A, B, C];
        const result = reorderTemplateExercise(exercises, 0, 'up');
        expect(result).toEqual([A, B, C]);
    });

    it('moving last item down returns same array', () => {
        const exercises = [A, B, C];
        const result = reorderTemplateExercise(exercises, 2, 'down');
        expect(result).toEqual([A, B, C]);
    });

    it('does not mutate the original array', () => {
        const exercises = [A, B, C];
        reorderTemplateExercise(exercises, 0, 'down');
        expect(exercises).toEqual([A, B, C]);
    });

    it('handles single-element array', () => {
        const result = reorderTemplateExercise([A], 0, 'down');
        expect(result).toEqual([A]);
    });

    it('handles empty array', () => {
        const result = reorderTemplateExercise([], 0, 'down');
        expect(result).toEqual([]);
    });

    it('handles out-of-bounds index', () => {
        const result = reorderTemplateExercise([A, B], 5, 'down');
        expect(result).toEqual([A, B]);
    });

    it('handles negative index', () => {
        const result = reorderTemplateExercise([A, B], -1, 'up');
        expect(result).toEqual([A, B]);
    });

    it('swaps middle elements correctly', () => {
        const D = { name: 'Dips' };
        const result = reorderTemplateExercise([A, B, C, D], 1, 'down');
        expect(result).toEqual([A, C, B, D]);
    });
});

describe('normalizeExercisesToArray', () => {
    it('returns array as-is', () => {
        const exercises = [{ name: 'Bench' }, { name: 'Squat' }];
        expect(normalizeExercisesToArray(exercises)).toEqual(exercises);
    });

    it('converts object format to array', () => {
        const exercises = {
            exercise_0: { name: 'Bench Press', sets: 3 },
            exercise_1: { name: 'Squat', sets: 4 },
        };
        const result = normalizeExercisesToArray(exercises);
        expect(result).toHaveLength(2);
        expect(result[0].name).toBe('Bench Press');
        expect(result[1].name).toBe('Squat');
    });

    it('sorts object keys to maintain order', () => {
        const exercises = {
            exercise_2: { name: 'C' },
            exercise_0: { name: 'A' },
            exercise_1: { name: 'B' },
        };
        const result = normalizeExercisesToArray(exercises);
        expect(result[0].name).toBe('A');
        expect(result[1].name).toBe('B');
        expect(result[2].name).toBe('C');
    });

    it('filters out null entries', () => {
        const exercises = {
            exercise_0: { name: 'Bench' },
            exercise_1: null,
            exercise_2: { name: 'Squat' },
        };
        const result = normalizeExercisesToArray(exercises);
        expect(result).toHaveLength(2);
    });

    it('merges exerciseNames map', () => {
        const exercises = {
            exercise_0: { sets: [{ reps: 10, weight: 135 }] },
        };
        const exerciseNames = { exercise_0: 'Bench Press' };
        const result = normalizeExercisesToArray(exercises, exerciseNames);
        expect(result[0].name).toBe('Bench Press');
    });

    it('does not override existing name with exerciseNames', () => {
        const exercises = {
            exercise_0: { name: 'Custom Name', sets: [] },
        };
        const exerciseNames = { exercise_0: 'Bench Press' };
        const result = normalizeExercisesToArray(exercises, exerciseNames);
        expect(result[0].name).toBe('Custom Name');
    });

    it('returns empty array for null', () => {
        expect(normalizeExercisesToArray(null)).toEqual([]);
    });

    it('returns empty array for undefined', () => {
        expect(normalizeExercisesToArray(undefined)).toEqual([]);
    });
});

describe('normalizeWorkoutToTemplate', () => {
    it('converts workout with originalWorkout to template format', () => {
        const workoutData = {
            workoutType: 'Chest – Push',
            exerciseNames: { exercise_0: 'Bench Press', exercise_1: 'Incline Press' },
            exercises: {
                exercise_0: {
                    sets: [
                        { reps: 10, weight: 135 },
                        { reps: 8, weight: 155 },
                    ],
                    equipment: 'Hammer Strength Flat',
                },
                exercise_1: {
                    sets: [{ reps: 12, weight: 95 }],
                    equipment: null,
                },
            },
            originalWorkout: {
                exercises: [
                    { name: 'Bench Press', machine: 'Bench Press', bodyPart: 'Chest', equipmentType: 'Barbell', sets: 3, reps: 10, weight: 135 },
                    { name: 'Incline Press', machine: 'Incline Press', bodyPart: 'Chest', equipmentType: 'Dumbbell', sets: 3, reps: 12, weight: 90 },
                ],
            },
        };

        const result = normalizeWorkoutToTemplate(workoutData);

        expect(result.category).toBe('push');
        expect(result.exercises).toHaveLength(2);

        // Sets come from the plan the session carried (templateSetCount), not
        // the rows logged — counting rows grew the workout a set at a time
        // (11/11). Reps / weight come from the last working set.
        expect(result.exercises[0].name).toBe('Bench Press');
        expect(result.exercises[0].sets).toBe(3);
        expect(result.exercises[0].reps).toBe(8); // last set reps
        expect(result.exercises[0].weight).toBe(155); // last set weight
        expect(result.exercises[0].equipment).toBe('Hammer Strength Flat');
        expect(result.exercises[0].bodyPart).toBe('Chest');

        // Second exercise
        expect(result.exercises[1].name).toBe('Incline Press');
        expect(result.exercises[1].sets).toBe(3);
        expect(result.exercises[1].reps).toBe(12);
    });

    it('a live session saved as a workout keeps the plan: no prefills, no warmups, no week change, no session fields', () => {
        const result = normalizeWorkoutToTemplate({
            workoutType: 'Push',
            exercises: {
                exercise_0: { sets: [
                    { reps: 10, weight: 95, type: 'warmup', completed: true },
                    { reps: 8, weight: 185, completed: true },
                    { reps: 8, weight: 185, completed: true },
                    { reps: 8, weight: 185, completed: false },
                    { reps: 8, weight: 185, completed: false },
                    { reps: 8, weight: 185, completed: false },
                ] },
            },
            originalWorkout: { exercises: [
                { name: 'Smith Machine Bench', sets: 5, _weekSetDelta: 1, _addedLive: false, _rpeTarget: 8, reps: 8, weight: 185 },
            ] },
        });
        expect(result.exercises[0].sets).toBe(4);
        expect(result.exercises[0].weight).toBe(185);
        expect(Object.keys(result.exercises[0]).some(k => k.startsWith('_'))).toBe(false);
    });

    it('fallback without a plan counts working sets logged, not warmups', () => {
        const result = normalizeWorkoutToTemplate({
            exerciseNames: { exercise_0: 'Squat' },
            exercises: { exercise_0: { sets: [
                { reps: 5, weight: 135, type: 'warmup' },
                { reps: 5, weight: 225 },
                { reps: 5, weight: 225 },
            ] } },
        });
        expect(result.exercises[0].sets).toBe(2);
        expect(result.exercises[0].weight).toBe(225);
    });
});

describe('templateSetCount / stripSessionFields / lastWorkingSet — what a session writes back', () => {
    it('the planned count minus the week change, floored at one', () => {
        expect(templateSetCount({ sets: 4 })).toBe(4);
        expect(templateSetCount({ sets: 5, _weekSetDelta: 1 })).toBe(4);
        expect(templateSetCount({ sets: 2, _weekSetDelta: -2 })).toBe(4);
        expect(templateSetCount({ sets: 1, _weekSetDelta: 3 })).toBe(1);
        expect(templateSetCount({})).toBe(3);
    });

    it('an add-set tap is a deliberate change and stays', () => {
        // Plan 4, +1 week → 5, user added one → 6: the workout becomes 5.
        expect(templateSetCount({ sets: 6, _weekSetDelta: 1 })).toBe(5);
    });

    it('an exercise added mid-workout has no plan — the working sets you logged', () => {
        const saved = { sets: [
            { reps: 12, weight: 50, type: 'warmup', completed: true },
            { reps: 10, weight: 70, completed: true },
            { reps: 10, weight: 70, completed: true },
            { reps: 10, weight: 70, completed: false },
        ] };
        expect(templateSetCount({ sets: 3, _addedLive: true }, saved)).toBe(2);
        expect(templateSetCount({ sets: 3, _addedLive: true }, { sets: [] })).toBe(3);
    });

    it('strips every session field and nothing else', () => {
        expect(stripSessionFields({ name: 'Leg Press', sets: 4, role: 'main', alternates: ['Hack Squat'], _addedLive: true, _weekSetDelta: 1, _lastSessionSets: [] }))
            .toEqual({ name: 'Leg Press', sets: 4, role: 'main', alternates: ['Hack Squat'] });
        expect(stripSessionFields(null)).toBeNull();
    });

    it('the last working set you logged — never a warmup or an untouched prefill', () => {
        expect(lastWorkingSet([
            { reps: 8, weight: 185, completed: true },
            { reps: 8, weight: 195, completed: false },
            { reps: 15, weight: 95, type: 'warmup', completed: true },
        ])).toEqual({ reps: 8, weight: 185, completed: true });
        expect(lastWorkingSet([])).toBeNull();
    });

    it('converts workout without originalWorkout (fallback)', () => {
        const workoutData = {
            workoutType: 'Pull Day',
            exerciseNames: { exercise_0: 'Deadlift' },
            exercises: {
                exercise_0: {
                    sets: [
                        { reps: 5, weight: 225 },
                        { reps: 5, weight: 245 },
                        { reps: 3, weight: 275 },
                    ],
                    equipment: 'Olympic Bar',
                },
            },
        };

        const result = normalizeWorkoutToTemplate(workoutData);

        expect(result.category).toBe('pull');
        expect(result.exercises).toHaveLength(1);
        expect(result.exercises[0].name).toBe('Deadlift');
        expect(result.exercises[0].sets).toBe(3);
        expect(result.exercises[0].reps).toBe(3); // last set
        expect(result.exercises[0].weight).toBe(275); // last set
        expect(result.exercises[0].equipment).toBe('Olympic Bar');
    });

    it('returns null for null input', () => {
        expect(normalizeWorkoutToTemplate(null)).toBeNull();
    });

    it('handles workout with no exercises', () => {
        const result = normalizeWorkoutToTemplate({ workoutType: 'Empty' });
        expect(result.exercises).toEqual([]);
    });

    it('handles exercises with empty sets array', () => {
        const workoutData = {
            exerciseNames: { exercise_0: 'Curl' },
            exercises: { exercise_0: { sets: [] } },
        };
        const result = normalizeWorkoutToTemplate(workoutData);
        expect(result.exercises[0].sets).toBe(3); // falls back to default
        expect(result.exercises[0].reps).toBe(10);
    });
});

describe('validateTemplate', () => {
    it('accepts valid template', () => {
        const template = { name: 'Push Day', exercises: [{ name: 'Bench' }] };
        expect(validateTemplate(template)).toEqual({ valid: true, error: null });
    });

    it('rejects null template', () => {
        expect(validateTemplate(null).valid).toBe(false);
    });

    it('rejects empty name', () => {
        expect(validateTemplate({ name: '', exercises: [{ name: 'Bench' }] }).valid).toBe(false);
    });

    it('rejects whitespace-only name', () => {
        expect(validateTemplate({ name: '   ', exercises: [{ name: 'Bench' }] }).valid).toBe(false);
    });

    it('rejects template with zero exercises', () => {
        expect(validateTemplate({ name: 'Push Day', exercises: [] }).valid).toBe(false);
    });

    it('rejects template with no exercises array', () => {
        expect(validateTemplate({ name: 'Push Day' }).valid).toBe(false);
    });

    // CP-1 — prescription fields are optional but must be sane when present,
    // with the same rules the server normalizer applies.
    it('accepts valid prescription fields and templates without them', () => {
        expect(validateTemplate({ name: 'Push', exercises: [{ name: 'Bench' }] }).valid).toBe(true);
        expect(validateTemplate({
            name: 'Push',
            exercises: [{ name: 'Bench', repRange: [8, 12], rpeTarget: 8, role: 'primary', pattern: 'horizontal-push', progression: 'double' }],
        }).valid).toBe(true);
    });

    it('rejects an inverted rep range, out-of-scale RPE, and unknown enums', () => {
        expect(validateTemplate({ name: 'P', exercises: [{ name: 'Bench', repRange: [12, 8] }] }).valid).toBe(false);
        expect(validateTemplate({ name: 'P', exercises: [{ name: 'Bench', rpeTarget: 4 }] }).valid).toBe(false);
        expect(validateTemplate({ name: 'P', exercises: [{ name: 'Bench', role: 'boss' }] }).valid).toBe(false);
        expect(validateTemplate({ name: 'P', exercises: [{ name: 'Bench', pattern: 'fly' }] }).valid).toBe(false);
        expect(validateTemplate({ name: 'P', exercises: [{ name: 'Bench', progression: 'yolo' }] }).valid).toBe(false);
    });
});

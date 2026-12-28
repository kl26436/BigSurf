// Run sheet step 4: "Save as new" (mid-workout, or a past workout from
// History) built the new workout's rows without the machine's id, so with two
// machines sharing a name — "Leg Press" at two gyms — the saved workout could
// end up on the other one. It keeps the id that was logged now.

import { describe, it, expect } from 'vitest';
import { normalizeWorkoutToTemplate } from '../../js/core/utils/template-helpers.js';
import { reconcileRowEquipment } from '../../js/core/data/equipment-row.js';

const docs = [
    { id: 'lp-home', name: 'Leg Press' },
    { id: 'lp-away', name: 'Leg Press' },
    { id: 'hack', name: 'Hack Squat' },
];
const set = { reps: 10, weight: 200, completed: true, type: 'working' };

describe('Save as new keeps the machine that was logged', () => {
    it('from a workout with a plan: the logged machine and its id', () => {
        const t = normalizeWorkoutToTemplate({
            workoutType: 'Legs',
            originalWorkout: { exercises: [{ name: 'Leg Press', equipment: 'Hack Squat', equipmentId: 'hack' }] },
            exerciseNames: { exercise_0: 'Leg Press' },
            exercises: { exercise_0: { equipment: 'Leg Press', equipmentId: 'lp-away', sets: [set] } },
        });
        expect(t.exercises[0]).toMatchObject({ equipment: 'Leg Press', equipmentId: 'lp-away' });
    });

    it("from a workout with a plan: the plan's id when nothing else was logged", () => {
        const t = normalizeWorkoutToTemplate({
            originalWorkout: { exercises: [{ name: 'Leg Press', equipment: 'Leg Press', equipmentId: 'lp-away' }] },
            exercises: { exercise_0: { sets: [set] } },
        });
        expect(t.exercises[0]).toMatchObject({ equipment: 'Leg Press', equipmentId: 'lp-away' });
    });

    it('never puts the plan machine\'s id on a different logged machine', () => {
        const t = normalizeWorkoutToTemplate({
            originalWorkout: { exercises: [{ name: 'Leg Press', equipment: 'Hack Squat', equipmentId: 'hack' }] },
            exercises: { exercise_0: { equipment: 'Leg Press', sets: [set] } },
        });
        expect(t.exercises[0].equipment).toBe('Leg Press');
        expect(t.exercises[0].equipmentId).toBeUndefined();
    });

    it('from a past workout with no plan copy: the logged id', () => {
        const t = normalizeWorkoutToTemplate({
            exerciseNames: { exercise_0: 'Leg Press' },
            exercises: { exercise_0: { equipment: 'Leg Press', equipmentId: 'lp-away', sets: [set] } },
        });
        expect(t.exercises[0]).toMatchObject({ equipment: 'Leg Press', equipmentId: 'lp-away' });
    });

    it('and saving keeps it, though two machines share the name', () => {
        const t = normalizeWorkoutToTemplate({
            exerciseNames: { exercise_0: 'Leg Press' },
            exercises: { exercise_0: { equipment: 'Leg Press', equipmentId: 'lp-away', sets: [set] } },
        });
        expect(reconcileRowEquipment(t.exercises[0], docs).equipmentId).toBe('lp-away');
    });
});

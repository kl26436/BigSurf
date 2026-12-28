// The machine that was logged as an exercise. Made-up workouts.
import { describe, it, expect } from 'vitest';
import { planStandingRaise, planRenameUndo, FROM, TO, GENERIC } from '../../scripts/lib/standing-raise-plan.mjs';
import { applyTo } from '../../scripts/lib/merge-equipment-plan.mjs';
import { fitProblem } from '../../js/core/features/equipment-fit.js';
import library from '../../data/exercises.json';

const sets = [{ reps: 10, weight: 66, originalUnit: 'lbs' }];
const w = (id, rows) => ({
    id, data: {
        date: id, completedAt: 'x',
        exerciseNames: Object.fromEntries(rows.map(([n], i) => [`exercise_${i}`, n])),
        exercises: Object.fromEntries(rows.map(([, m, mid], i) => [`exercise_${i}`, { equipment: m, equipmentId: mid, sets }])),
        originalWorkout: { name: 'Push', exercises: rows.map(([n]) => ({ machine: n, name: n, equipment: 'Whatever' })) },
        initialTemplateSnapshot: { exercises: rows.map(([n]) => ({ machine: n, name: n })) },
    },
});
const data = () => ({
    workouts: [
        w('2026-01-01', [['Leg Press', 'Press', 'p'], [FROM, FROM, 'max']]),
        w('2026-01-02', [[GENERIC, 'Maker — Standing Lateral Raise', 'stand']]),
        w('2026-01-03', [[GENERIC, 'Maker — Seated Raise', 'seat']]),
        w('2026-01-04', [[FROM, 'Cable machine', 'cable']]),
        w('2026-01-05', [[GENERIC, FROM]]),
    ],
    workoutTemplates: [{ id: 't', data: { exercises: [{ name: FROM, machine: FROM, equipment: FROM, equipmentId: 'max', rotatedFrom: GENERIC }, { name: GENERIC, equipmentId: 'stand', equipment: 'Maker — Standing Lateral Raise' }, { name: 'Leg Press', alternates: [{ name: FROM }] }] } }],
    equipment: [
        { id: 'max', data: { name: FROM, exerciseTypes: [GENERIC, FROM, 'Pec Deck'], exerciseSettings: { [GENERIC]: [{ label: 'Height', value: '6' }] }, uses: [{ exercise: GENERIC, pattern: 'lateral-delt' }] } },
        { id: 'stand', data: { name: 'Maker — Standing Lateral Raise', exerciseTypes: [GENERIC], exerciseVideos: { [GENERIC]: 'v' } } },
        { id: 'seat', data: { name: 'Maker — Seated Raise', exerciseTypes: [GENERIC] } },
        { id: 'cable', data: { name: 'Cable machine', exerciseTypes: [FROM] } },
    ],
    planChanges: [{ id: '2026-01-05', data: { week: '2026-01-05', changes: [{ from: GENERIC, fromEquipment: 'Maker — Seated Raise', to: FROM, equipment: FROM, old: { name: GENERIC, equipmentId: 'seat' } }], before: [{ templateId: 't', exercises: [{ name: FROM }] }] } }],
    programs: [{ id: 'p', data: { priorTemplates: [{ templateId: 't', exercises: [{ name: FROM, machine: FROM }] }], active: true } }],
});
const names = (d) => d.workouts.map((x) => Object.values(x.data.exerciseNames).at(-1));

describe('standing lateral raise', () => {
    const before = data();
    const after = applyTo(before, planStandingRaise(before).changes);
    it('moves the machine name, and the same lift on a standing machine', () => {
        expect(names(after)).toEqual([TO, TO, GENERIC, TO, TO]);
        expect(after.workouts[0].data.exerciseNames.exercise_0).toBe('Leg Press');
        expect(after.workouts[0].data.originalWorkout).toEqual({ name: 'Push', exercises: [{ machine: 'Leg Press', name: 'Leg Press', equipment: 'Whatever' }, { machine: TO, name: TO, equipment: 'Whatever' }] });
        expect(after.workouts[0].data.initialTemplateSnapshot.exercises[1]).toEqual({ machine: TO, name: TO });
        expect(after.workoutTemplates[0].data.exercises).toMatchObject([{ name: TO, machine: TO, equipment: FROM, equipmentId: 'max', rotatedFrom: GENERIC }, { name: TO, equipmentId: 'stand' }, { alternates: [{ name: TO }] }]);
    });
    it('the plan a workout started from follows what was logged', () => {
        expect(after.workouts[1].data.originalWorkout.exercises[0]).toEqual({ machine: TO, name: TO, equipment: 'Whatever' });
    });
    it('a seated machine and its workouts stay as they are', () => {
        expect(after.workouts[2].data).toEqual(before.workouts[2].data);
        expect(after.equipment[2].data).toEqual(before.equipment[2].data);
        expect(planStandingRaise(before).stay).toEqual([{ date: '2026-01-03', finished: true, was: GENERIC, machine: 'Maker — Seated Raise', sets: 1 }]);
    });
    it('machines keep their names, and what is saved on them follows', () => {
        expect(after.equipment.map((e) => e.data.exerciseTypes)).toEqual([[TO, 'Pec Deck'], [TO], [GENERIC], [TO]]);
        expect(after.equipment[0].data).toMatchObject({ name: FROM, exerciseSettings: { [TO]: [{ value: '6' }] }, uses: [{ exercise: TO, pattern: 'lateral-delt' }] });
        expect(after.equipment[1].data.exerciseVideos).toEqual({ [TO]: 'v' });
    });
    it('records of earlier plan changes follow, so putting one back works', () => {
        expect(after.planChanges[0].data).toMatchObject({ changes: [{ from: GENERIC, to: TO, equipment: FROM, old: { name: GENERIC } }], before: [{ exercises: [{ name: TO }] }] });
        expect(after.programs[0].data).toEqual({ priorTemplates: [{ templateId: 't', exercises: [{ name: TO, machine: TO }] }], active: true });
    });
    it('keeps every set and machine, runs once, and undo is exact', () => {
        const { changes } = planStandingRaise(before);
        const logged = (d) => d.workouts.map((x) => x.data.exercises);
        expect(logged(after)).toEqual(logged(before));
        expect(planStandingRaise(after).changes).toEqual([]);
        const undo = planRenameUndo(changes, after);
        expect(applyTo(after, undo.changes)).toEqual(before);
        expect(undo.changedSince).toEqual([]);
    });
    it('undo leaves an edit made since', () => {
        const { changes } = planStandingRaise(before);
        const edited = applyTo(before, changes);
        edited.workoutTemplates[0].data.exercises.push({ name: 'Leg Curl' });
        const undo = planRenameUndo(changes, edited);
        expect(undo.changedSince).toHaveLength(1);
        expect(undo.changes).toHaveLength(changes.length - 1);
    });
    it('the new exercise is in the library and fits a lateral raise machine', () => {
        expect(library.filter((e) => e.name === TO)).toHaveLength(1);
        const doc = { id: 'm', name: 'Maker — Raise', equipmentType: 'Machine', uses: [{ exercise: GENERIC, pattern: 'lateral-delt' }] };
        expect(fitProblem({ exercise: TO, doc, library })).toBeNull();
    });
});

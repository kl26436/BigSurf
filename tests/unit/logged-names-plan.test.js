// Lifts that were logged under the wrong exercise. Made-up workouts.
import { describe, it, expect } from 'vitest';
import { planLoggedNames, planRenameUndo, FROM, TO, GENERIC, CALF, PRESS_CALF } from '../../scripts/lib/logged-names-plan.mjs';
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
    const after = applyTo(before, planLoggedNames(before).changes);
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
        expect(planLoggedNames(before).stay).toEqual([{ date: '2026-01-03', finished: true, was: GENERIC, to: null, machine: 'Maker — Seated Raise', sets: 1, top: 66 }]);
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
    it('what a planned change took out follows too, by the machine it was on', () => {
        const was = (rotatedFrom, rotatedFromEquipment) => ({ name: 'Leg Curl', rotatedFrom, rotatedFromEquipment });
        const d = { ...data(), workoutTemplates: [{ id: 't', data: { exercises: [was(FROM, FROM), was(GENERIC, 'Maker — Standing Lateral Raise'), was(GENERIC, 'Maker — Seated Raise')] } }] };
        expect(applyTo(d, planLoggedNames(d).changes).workoutTemplates[0].data.exercises.map((r) => r.rotatedFrom)).toEqual([TO, TO, GENERIC]);
    });
    it('keeps every set and machine, runs once, and undo is exact', () => {
        const { changes } = planLoggedNames(before);
        const logged = (d) => d.workouts.map((x) => x.data.exercises);
        expect(logged(after)).toEqual(logged(before));
        expect(planLoggedNames(after).changes).toEqual([]);
        const undo = planRenameUndo(changes, after);
        expect(applyTo(after, undo.changes)).toEqual(before);
        expect(undo.changedSince).toEqual([]);
    });
    it('undo leaves an edit made since', () => {
        const { changes } = planLoggedNames(before);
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

describe('calf raises on a leg press', () => {
    const PRESS = 'Maker — Linear Leg Press';
    const day = (id, machine, mid, weight, originalUnit = 'lbs') => {
        const x = w(id, [['Leg Press', PRESS, 'press'], [CALF, machine, mid]]);
        x.data.exercises.exercise_1.sets = [{ reps: 20, weight, originalUnit }];
        return x;
    };
    const before = {
        workouts: [
            day('2026-02-01', PRESS, 'press', 180),
            day('2026-02-02', 'Maker — Calf Machine', 'calf', 300),
            day('2026-02-03', null, null, 450),
            day('2026-02-04', null, null, 120),
            day('2026-02-05', null, null, 120, 'kg'),
            day('2026-02-06', 'Maker — Leg Press / Calf Press', 'both', 270),
            day('2026-02-07', 'Maker — Hack Squat', 'hack', 300),
        ],
        workoutTemplates: [{ id: 't', data: { name: 'Legs', exercises: [{ name: CALF, machine: CALF, equipment: PRESS, equipmentId: 'press', weight: 90 }, { name: CALF, equipment: '', weight: 50 }, { name: CALF, equipment: '', weight: 450 }] } }],
        equipment: [
            { id: 'press', data: { name: PRESS, exerciseTypes: ['Leg Press', CALF], uses: [{ exercise: 'Leg Press', pattern: 'knee-dominant' }, { exercise: CALF, pattern: 'calf' }] } },
            { id: 'calf', data: { name: 'Maker — Calf Machine', exerciseTypes: [CALF], uses: [{ exercise: CALF, pattern: 'calf' }] } },
            { id: 'both', data: { name: 'Maker — Leg Press / Calf Press', uses: [{ exercise: CALF, pattern: 'calf' }, { exercise: PRESS_CALF, pattern: 'calf' }] } },
            { id: 'hack', data: { name: 'Maker — Hack Squat', exerciseTypes: ['Leg Press', CALF] } },
        ],
    };
    const plan = planLoggedNames(before);
    const after = applyTo(before, plan.changes);
    it('move when done on a leg press, or with no machine at a weight only a leg press takes', () => {
        expect(names(after)).toEqual([PRESS_CALF, CALF, PRESS_CALF, CALF, PRESS_CALF, PRESS_CALF, CALF]);
        expect(after.workouts.map((x) => x.data.exerciseNames.exercise_0)).toEqual(Array(7).fill('Leg Press'));
        expect(after.workouts.map((x) => x.data.originalWorkout.exercises[1].name)).toEqual(names(after));
    });
    it('saved workouts follow the same rule, and are listed', () => {
        expect(after.workoutTemplates[0].data.exercises.map((r) => r.name)).toEqual([PRESS_CALF, CALF, PRESS_CALF]);
        expect(plan.saved.map((r) => r.to)).toEqual([PRESS_CALF, null, PRESS_CALF]);
    });
    it('the leg press knows the new exercise once, and the calf machine is untouched', () => {
        expect(after.equipment[0].data).toMatchObject({ exerciseTypes: ['Leg Press', PRESS_CALF], uses: [{ exercise: 'Leg Press' }, { exercise: PRESS_CALF, pattern: 'calf' }] });
        expect(after.equipment[1]).toEqual(before.equipment[1]);
        expect(after.equipment[2].data.uses).toEqual([{ exercise: PRESS_CALF, pattern: 'calf' }]);
        expect(fitProblem({ exercise: PRESS_CALF, doc: after.equipment[0].data, library })).toBeNull();
    });
    it('keeps every set and machine, runs once, and undo is exact', () => {
        expect(after.workouts.map((x) => x.data.exercises)).toEqual(before.workouts.map((x) => x.data.exercises));
        expect(planLoggedNames(after).changes).toEqual([]);
        expect(applyTo(after, planRenameUndo(plan.changes, after).changes)).toEqual(before);
    });
    it('both exercises are in the library', () => {
        expect(library.filter((e) => [TO, PRESS_CALF].includes(e.name))).toHaveLength(2);
    });
});

describe('a calf raise with the wrong machine, or none', () => {
    const HERE = 'Maker — Linear Leg Press';
    const AWAY = 'Other — Linear Leg Press';
    const set = (plates, base) => ({ reps: 20, weight: plates + base, originalUnit: 'lbs', _plateWeight: plates, _equipBaseWeight: base });
    const day = (id, location, row, sets) => ({
        id, data: {
            date: id, location, completedAt: 'x', exerciseNames: { a: 'Leg Press', b: CALF },
            exercises: { a: { equipment: HERE, equipmentId: 'here', sets: [set(450, 118)] }, b: { equipment: null, ...row, sets } },
        },
    });
    const away = { equipment: AWAY, equipmentId: 'away' };
    const before = {
        workouts: [
            day('2026-03-01', 'Gym B', away, [set(450, 110)]),
            day('2026-03-02', 'Gym B', {}, [{ reps: 20, weight: 458, originalUnit: 'lbs' }]),
            day('2026-03-03', 'Gym A', away, [set(450, 110)]),
            day('2026-03-04', undefined, away, [set(450, 110)]),
        ],
        equipment: [
            { id: 'here', data: { name: HERE, locations: ['Gym B'], baseWeight: 118, baseWeightUnit: 'lbs', exerciseTypes: ['Leg Press'] } },
            { id: 'away', data: { name: AWAY, locations: ['Gym A'], baseWeight: 110, baseWeightUnit: 'lbs', exerciseTypes: ['Leg Press', CALF] } },
        ],
    };
    const plan = planLoggedNames(before);
    const after = applyTo(before, plan.changes);
    const calf = (i) => after.workouts[i].data.exercises.b;
    it('takes the leg press of that workout, with the same plates', () => {
        expect(calf(0)).toEqual({ equipment: HERE, equipmentId: 'here', sets: [set(450, 118)] });
        expect(calf(1)).toEqual({ equipment: HERE, equipmentId: 'here', sets: before.workouts[1].data.exercises.b.sets });
        expect(plan.moved.map((m) => m.from)).toEqual([AWAY, 'no machine saved', undefined, undefined]);
        expect(after.equipment[0].data.exerciseTypes).toEqual(['Leg Press', PRESS_CALF]);
    });
    it('leaves a machine that is at that gym, or a workout with no gym saved', () => {
        expect([calf(2), calf(3)]).toEqual([before.workouts[2].data.exercises.b, before.workouts[3].data.exercises.b]);
    });
    it('runs once, and undo is exact', () => {
        expect(planLoggedNames(after).changes).toEqual([]);
        expect(applyTo(after, planRenameUndo(plan.changes, after).changes)).toEqual(before);
    });
});

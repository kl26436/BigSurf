// One Barbell, one Dumbbells, one entry per machine. Made-up gear.
import { describe, it, expect } from 'vitest';
import { planMerge, planUndo, applyTo, fieldsOf, undoText, unpack } from '../../scripts/lib/merge-equipment-plan.mjs';

const eq = (id, name, equipmentType, baseWeight = 0, extra = {}) => ({ id, data: { id, name, equipmentType, baseWeight, baseWeightUnit: 'lbs', ...extra } });
const w = (id, rows, extra = {}) => ({
    id, data: {
        date: '2026-01-01', completedAt: 'x', exerciseNames: {},
        exercises: Object.fromEntries(rows.map((r, i) => [`exercise_${i}`, { sets: [{ weight: 80, reps: 8, _equipBaseWeight: 30, _plateWeight: 50 }], ...r }])),
        originalWorkout: { exercises: rows.map((r) => ({ machine: 'Curl', equipment: r.equipment, equipmentId: r.equipmentId ?? null })) }, ...extra,
    },
});
const data = () => ({
    equipment: [
        eq('b1', 'Barbell', 'Barbell', 45, { locations: ['A'] }), eq('b2', 'Barbell', 'Barbell'),
        eq('ez', 'Maker — EZ Curl Bar', 'Barbell', 30, { locations: ['B'], exerciseTypes: ['Barbell Curl'] }),
        eq('kg', 'Maker Bar', 'Barbell', 20, { baseWeightUnit: 'kg' }),
        eq('d1', 'Dumbell', 'Other'),
        eq('s1', 'Rack — Smith Machine', 'Plate-Loaded', 45), eq('s2', 'Rack — Smith Machine', 'Plate-Loaded'),
        eq('m', 'Leg Press', 'Plate-Loaded', 90),
    ],
    workouts: [
        w('w1', [{ equipment: 'Maker — EZ Curl Bar', equipmentId: 'ez' }, { equipment: 'Leg Press', equipmentId: 'm' }]),
        w('w2', [{ equipment: 'Maker — EZ Curl Bar' }, { equipment: 'Barbell', equipmentId: 'b1' }, { equipment: 'Dumbell', equipmentId: 'd1' }]),
        w('w3', [{ equipment: 'Rack — Smith Machine' }, { equipment: 'Maker Bar', equipmentId: 'kg' }]),
    ],
    workoutTemplates: [{ id: 't', data: { exercises: [{ name: 'Curl', equipment: 'Maker — EZ Curl Bar', equipmentId: 'ez', alternates: [{ name: 'x', equipment: 'Dumbell', equipmentId: 'd1' }] }] } }],
    customExercises: [{ id: 'c', data: { name: 'My Curl', equipment: 'Maker — EZ Curl Bar' } }],
});
const row = (d, id, i) => d.workouts.find((x) => x.id === id).data.exercises[`exercise_${i}`];

describe('merge equipment', () => {
    const before = data();
    const plan = planMerge(before);
    const after = applyTo(before, plan.changes);

    it('leaves one of each', () => {
        expect(after.equipment.map((e) => [e.id, e.data.name])).toEqual([['b1', 'Barbell'], ['d1', 'Dumbbells'], ['s1', 'Rack — Smith Machine'], ['m', 'Leg Press']]);
        const barbell = after.equipment[0].data;
        expect(barbell).toMatchObject({ kind: 'Barbell', baseWeight: 45, locations: ['A', 'B'], exerciseTypes: ['Barbell Curl'], aliases: ['Maker — EZ Curl Bar', 'Maker Bar'], bars: [{ name: 'EZ bar', weight: 30, unit: 'lbs' }] });
    });
    it('every row moves and says its bar, by id or by name', () => {
        const bar = { name: 'EZ bar', weight: 30, unit: 'lbs' };
        expect(row(after, 'w1', 0)).toMatchObject({ equipment: 'Barbell', equipmentId: 'b1', bar });
        expect(row(after, 'w2', 0)).toMatchObject({ equipment: 'Barbell', equipmentId: 'b1', bar });
        expect(row(after, 'w2', 1).bar).toMatchObject({ name: 'Olympic bar', weight: 45 });
        expect(row(after, 'w3', 1).bar).toEqual({ name: 'Olympic bar (kg)', weight: 20, unit: 'kg' });
        expect(row(after, 'w3', 0)).toMatchObject({ equipmentId: 's1' });
        expect(row(after, 'w1', 1)).toEqual(row(before, 'w1', 1));
        expect(after.workouts[0].data.originalWorkout.exercises[0]).toMatchObject({ equipment: 'Barbell', equipmentId: 'b1' });
        expect(after.workoutTemplates[0].data.exercises[0]).toMatchObject({ equipment: 'Barbell', equipmentId: 'b1', alternates: [{ equipment: 'Dumbbells', equipmentId: 'd1' }] });
        expect(after.customExercises[0].data.equipment).toBe('Barbell');
    });
    it('no logged set changes', () => {
        const sets = (d) => d.workouts.map((x) => Object.values(x.data.exercises).map((r) => r.sets));
        expect(sets(after)).toEqual(sets(before));
    });
    it('a second run finds nothing, and undo is exact', () => {
        expect(planMerge(after).changes).toEqual([]);
        const undo = planUndo(JSON.parse(JSON.stringify(plan.changes)), after);
        const back = applyTo(after, undo.changes);
        back.equipment.sort((a, b) => before.equipment.findIndex((e) => e.id === a.id) - before.equipment.findIndex((e) => e.id === b.id));
        expect(back).toEqual(before);
        expect(undo.changedSince).toEqual([]);
    });
    it('undo leaves a row you have changed since', () => {
        const edited = structuredClone(after);
        row(edited, 'w1', 0).equipmentId = 'm';
        const undo = planUndo(plan.changes, edited);
        expect(undo.changedSince).toHaveLength(1);
        expect(row(applyTo(edited, undo.changes), 'w1', 0).equipmentId).toBe('m');
    });
    it('copies of a machine that would change how sets read are left alone', () => {
        const other = data();
        other.equipment.find((e) => e.id === 's2').data.baseWeight = 30;
        expect(planMerge(other).skipped).toEqual([{ name: 'Rack — Smith Machine', why: expect.stringContaining('different starting weights') }]);
        const bare = data();
        bare.workouts.push(w('w4', [{ equipment: 'Rack — Smith Machine', equipmentId: 's2', sets: [{ weight: 90, reps: 8 }] }]));
        expect(planMerge(bare).skipped).toHaveLength(1);
    });
    it('--keep leaves an entry out', () => {
        const p = planMerge(data(), { keep: ['kg'] });
        expect(applyTo(data(), p.changes).equipment.map((e) => e.id)).toContain('kg');
    });
});

describe('the undo file', () => {
    class Timestamp {
        constructor(seconds, nanoseconds) { Object.assign(this, { seconds, nanoseconds }); }
        toDate() { return new Date(this.seconds * 1000); }
    }
    it('gives Firestore dates back as dates', () => {
        const saved = { changes: [{ before: { made: new Timestamp(5, 7), list: [{ at: new Timestamp(1, 0) }], n: null } }] };
        expect(unpack(JSON.parse(undoText(saved, Timestamp)), Timestamp)).toStrictEqual(saved);
    });
    it('stops when something would come back different', () => {
        expect(() => undoText({ before: { n: NaN } }, Timestamp)).toThrow(/nothing was changed/);
        expect(() => undoText({ before: new Map([['a', 1]]) }, Timestamp)).toThrow();
    });
    it('a whole entry becomes a list of fields, with the ones that go away', () => {
        expect(fieldsOf({ a: 1, brand: 'x' }, { a: 2, kind: 'Barbell' })).toEqual([['a', 2], ['kind', 'Barbell'], ['brand', undefined]]);
    });
});

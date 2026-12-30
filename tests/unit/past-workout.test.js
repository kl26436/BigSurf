// The rules for changing a logged workout (features/past-workout.js): the list
// of exercises, what typing does to a set, moving sets, the day, a new one.

import { describe, it, expect } from 'vitest';
import {
    boxesOf, detailsPatch, lastLogged, moveSets, moveSetsToMachine, newRow, pastWorkout, patchFor, rebaseEditedSet, rowsChanged, rowsOf, typedSet, unitForSets, wayBack,
} from '../../js/core/features/past-workout.js';

const set = (reps, weight, more = {}) => ({ reps, weight, originalUnit: 'lbs', type: 'working', completed: true, ...more });
const workout = (more = {}) => ({
    docId: 'w1', workoutType: 'Pull', date: '2026-12-26', startedAt: '2026-12-26T17:00:00.000Z', completedAt: '2026-12-26T18:00:00.000Z', totalDuration: 3600,
    exerciseUnits: { 2: 'kg' }, totalExercises: 3,
    // The second one was planned and skipped: a row in the plan, nothing logged.
    exerciseNames: { exercise_0: 'Row', exercise_2: 'Curl' },
    exercises: { exercise_0: { name: 'Row', group: 'A', equipment: 'Low Row', equipmentId: 'lr', sets: [set(10, 130, { rpe: 8 }), set(9, 130), set(8, 130)] }, exercise_2: { name: 'Curl', sets: [set(12, 20)] } },
    originalWorkout: { day: 'Pull', exercises: [{ machine: 'Row', sets: 3, reps: 10, bodyPart: 'Back' }, { machine: 'Face Pull', sets: 4, reps: 12 }, { machine: 'Curl', sets: 1, reps: 12 }] },
    ...more,
});
const names = (rows) => rows.map((r) => `${r.name} ${r.ex ? r.ex.sets.length : '-'}`);

describe('the list of exercises', () => {
    it('keeps a skipped one in its place, and every key as it was', () => {
        const rows = rowsOf(workout());
        expect(names(rows)).toEqual(['Row 3', 'Face Pull -', 'Curl 1']);
        const patch = patchFor(workout(), rows);
        expect(Object.keys(patch.exercises)).toEqual(['exercise_0', 'exercise_2']);
        expect(patch.exerciseNames).toEqual({ exercise_0: 'Row', exercise_2: 'Curl' });
        expect(patch.exerciseUnits).toEqual({ 2: 'kg' });
        expect(patch.originalWorkout.exercises[1]).toEqual({ machine: 'Face Pull', sets: 4, reps: 12 });
        expect(patch.exercises.exercise_0).toMatchObject({ group: 'A', sets: [{ rpe: 8 }, {}, {}] });
    });
    it('taking one out moves names, units and plan together', () => {
        const rows = rowsOf(workout());
        rows.splice(0, 1);
        const patch = patchFor(workout(), rows);
        expect(patch.exerciseNames).toEqual({ exercise_1: 'Curl' });
        expect(patch.exerciseUnits).toEqual({ 1: 'kg' });
        expect(patch.originalWorkout.exercises.map((e) => e.machine)).toEqual(['Face Pull', 'Curl']);
        expect(patch.totalExercises).toBe(2);
    });
    it('looking is not a change, also for an old workout with fields missing', () => {
        const old = { docId: 'o', date: '2025-01-02', exercises: { exercise_0: { sets: [{ reps: 5, weight: 100 }] } }, originalWorkout: { exercises: [{ name: 'Squat' }] } };
        expect(rowsChanged(old, rowsOf(old))).toBe(false);
        expect(rowsOf(old)[0].name).toBe('Squat');
        const rows = rowsOf(old);
        rows[0].ex.notes = 'heavy';
        expect(rowsChanged(old, rows)).toBe(true);
    });
    it('the plan lends its machine only to the exercise it was for', () => {
        const w = workout({ exercises: { exercise_0: { sets: [set(5, 50)] } }, exerciseNames: { exercise_0: 'Shoulder Press' }, originalWorkout: { exercises: [{ machine: 'Standing Arm', equipment: 'Arm machine' }] } });
        expect(rowsOf(w)[0].ex.equipment).toBeUndefined();
        w.exerciseNames.exercise_0 = 'Standing Arm';
        expect(rowsOf(w)[0].ex.equipment).toBe('Arm machine');
    });
    it('the bar and "it\'s right" stay', () => {
        const bar = { name: 'EZ bar', weight: 30, unit: 'lbs' };
        const w = workout({ exercises: { exercise_0: { name: 'Row', equipment: 'Barbell', equipmentId: 'b', bar, sets: [set(10, 70, { weightOk: true })] } } });
        expect(patchFor(w, rowsOf(w)).exercises.exercise_0).toMatchObject({ bar, sets: [{ weightOk: true }] });
    });
    it('the way back is what was there', () => {
        const w = workout();
        const rows = rowsOf(w);
        rows.splice(1, 2);
        expect({ ...w, ...patchFor(w, rows), ...wayBack(w, patchFor(w, rows)) }).toEqual(w);
    });
});

describe('typing in a set', () => {
    it('changes that number and nothing else', () => {
        const before = set(10, 130, { rpe: 8, _userEdited: true });
        expect(typedSet(before, { reps: '11', weight: '130' }, 'lbs')).toEqual({ ...before, reps: 11 });
        expect(before.reps).toBe(10);
    });
    it('a set looked at in the other unit is never rounded', () => {
        const kg = set(8, 61.25, { originalUnit: 'kg' });
        expect(typedSet(kg, boxesOf(kg, 'lbs'), 'lbs')).toEqual(kg);
        expect(typedSet(kg, { ...boxesOf(kg, 'lbs'), weight: '140' }, 'lbs')).toMatchObject({ weight: 140, originalUnit: 'lbs' });
    });
    it('"it\'s right" goes when the weight does; a cleared or silly number is empty', () => {
        expect(typedSet(set(5, 700, { weightOk: true }), { reps: '5', weight: '70' }, 'lbs')).not.toHaveProperty('weightOk');
        expect(typedSet(set(5, 700, { weightOk: true }), { reps: '6', weight: '700' }, 'lbs').weightOk).toBe(true);
        expect(typedSet(set(5, 70), { reps: '-2', weight: '' }, 'kg')).toMatchObject({ reps: null, weight: null, originalUnit: 'lbs' });
    });
    it.each([['200', 20, 200], ['25', 25, 205], ['180', 0, 180], ['', 0, 180]])('a pull-up total changed to "%s" is %i added', (weight, addedWeight, total) => {
        const pull = set(8, 190, { isBodyweight: true, bodyWeight: 180, bodyWeightUnit: 'lbs', addedWeight: 10, rpe: 8 });
        expect(typedSet(pull, { reps: '8', weight }, 'lbs')).toMatchObject({ bodyWeight: 180, addedWeight, weight: total, rpe: 8 });
    });
    it('opens in the unit most sets are in', () => {
        expect(unitForSets([set(1, 1, { originalUnit: 'kg' }), set(1, 1, { originalUnit: 'kg' }), set(1, 1)])).toBe('kg');
        expect(unitForSets([], 'kg')).toBe('kg');
    });
});

describe('a machine with a starting weight', () => {
    const before = set(10, 200, { _plateWeight: 90, _equipBaseWeight: 110 });
    it('a new total changes the plates', () => {
        expect(typedSet(before, { reps: '10', weight: '220' }, 'lbs')).toMatchObject({ weight: 220, _plateWeight: 110, _equipBaseWeight: 110 });
    });
    it('a unit switch converts the starting weight too', () => {
        const kg = rebaseEditedSet({ ...before, weight: 100, originalUnit: 'kg' }, before);
        expect(kg).toMatchObject({ _equipBaseWeight: 49.9, _plateWeight: 50.1 });
    });
    it('a cleared weight drops both, and less than the start is 0 plates', () => {
        expect(rebaseEditedSet({ ...before, weight: null }, before)).not.toHaveProperty('_plateWeight');
        expect(rebaseEditedSet({ ...before, weight: 100 }, before)._plateWeight).toBe(0);
    });
    it('a set with no plates recorded is left alone', () => {
        expect(rebaseEditedSet({ weight: 250, originalUnit: 'lbs' }, { weight: 300, originalUnit: 'lbs' })).toEqual({ weight: 250, originalUnit: 'lbs' });
    });
    it('changing the machine skips bodyweight sets', () => {
        expect(moveSetsToMachine([{ isBodyweight: true, weight: 200, _plateWeight: 20, _equipBaseWeight: 180 }], () => 45)[0].weight).toBe(200);
    });
});

describe('sets that belong to another exercise', () => {
    it('all of them: it becomes that exercise, on the same machine, with the plan it had', () => {
        const rows = rowsOf(workout());
        rows[0].ex.notes = 'slow';
        expect(moveSets(rows, 0, [...rows[0].ex.sets], 'Pulldown')).toBe(0);
        expect(names(rows)).toEqual(['Pulldown 3', 'Face Pull -', 'Curl 1']);
        const patch = patchFor(workout(), rows);
        expect(patch.exercises.exercise_0).toMatchObject({ name: 'Pulldown', equipment: 'Low Row', equipmentId: 'lr', notes: 'slow', sets: [{ rpe: 8 }, {}, {}] });
        expect(patch.originalWorkout.exercises[0]).toMatchObject({ machine: 'Pulldown', sets: 3, reps: 10 });
        expect(patch.originalWorkout.exercises[0]).not.toHaveProperty('bodyPart');
    });
    it('some of them: a row of its own right after, the rest stay', () => {
        const rows = rowsOf(workout());
        const [, b, c] = rows[0].ex.sets;
        expect(moveSets(rows, 0, [b, c], 'Pulldown')).toBe(1);
        expect(names(rows)).toEqual(['Row 1', 'Pulldown 2', 'Face Pull -', 'Curl 1']);
        expect(patchFor(workout(), rows).exerciseUnits).toEqual({ 3: 'kg' });
    });
    it('to one already in the workout: they join it; to a skipped one: it is done now', () => {
        const rows = rowsOf(workout());
        moveSets(rows, 2, [...rows[2].ex.sets], 'row');
        expect(names(rows)).toEqual(['Row 4', 'Face Pull -']);
        moveSets(rows, 0, rows[0].ex.sets.slice(0, 1), 'Face Pull');
        expect(names(rows)).toEqual(['Row 3', 'Face Pull 1']);
    });
    it('the same exercise on another machine stays apart: two machines\' numbers don\'t compare', () => {
        const w = workout();
        w.exercises.exercise_2 = { name: 'Curl', equipment: 'Cable', equipmentId: 'c', sets: [set(12, 20)] };
        const rows = rowsOf(w);
        moveSets(rows, 2, [...rows[2].ex.sets], 'Row');
        expect(names(rows)).toEqual(['Row 3', 'Face Pull -', 'Row 1']);
    });
});

describe('name, day, time, gym and note', () => {
    const was = { name: 'Pull', date: '2026-12-26', minutes: 60, gym: 'Downtown', note: '' };
    it('nothing changed saves nothing', () => expect(detailsPatch(workout(), was, { ...was })).toEqual({}));
    it('another day keeps the time of day', () => {
        expect(detailsPatch(workout(), was, { ...was, date: '2026-12-24' })).toEqual({ date: '2026-12-24', startedAt: '2026-12-24T17:00:00.000Z', completedAt: '2026-12-24T18:00:00.000Z' });
    });
    it('another length moves the end; an unfinished one stays unfinished', () => {
        expect(detailsPatch(workout(), was, { ...was, minutes: 75 })).toEqual({ totalDuration: 4500, completedAt: '2026-12-26T18:15:00.000Z' });
        expect(detailsPatch(workout({ completedAt: null }), was, { ...was, minutes: 75, date: '2026-12-25' })).not.toHaveProperty('completedAt');
    });
    it('a name is shown as typed, an empty one is ignored', () => {
        expect(detailsPatch(workout(), was, { ...was, name: ' Back day ' })).toEqual({ workoutType: 'Back day', renamed: true });
        expect(detailsPatch(workout(), was, { ...was, name: '  ' })).toEqual({});
    });
    it('a note takes the place of an older kind of note', () => {
        expect(detailsPatch(workout({ manualNotes: 'old' }), { ...was, note: 'old' }, { ...was, note: 'new' })).toEqual({ workoutNotes: 'new', manualNotes: '' });
        expect(detailsPatch(workout(), was, { ...was, gym: '' })).toEqual({ location: null });
    });
});

describe('one that was never logged', () => {
    const plates = set(10, 200, { _plateWeight: 90, _equipBaseWeight: 110, rpe: 9 });
    const log = [
        workout({ docId: 'a', date: '2026-12-01', exercises: { exercise_0: { equipment: 'Leg Press', equipmentId: 'lp', sets: [plates, set(4, 50, { completed: false })] } }, exerciseNames: { exercise_0: 'Leg Press' } }),
        workout({ docId: 'b', date: '2026-12-10', exercises: { exercise_0: { equipment: 'Other', equipmentId: 'x', sets: [set(5, 60, { originalUnit: 'kg' })] } }, exerciseNames: { exercise_0: 'Leg Press' } }),
    ];
    it('last time comes whole: unit, plates and machine, not how hard it felt', () => {
        expect(lastLogged('leg press', log)).toMatchObject({ equipment: 'Other', sets: [{ weight: 60, originalUnit: 'kg' }] });
        const mine = lastLogged('Leg Press', log, { on: { equipment: 'Leg Press', equipmentId: 'lp' } });
        expect(mine.sets).toEqual([{ ...set(10, 200), _plateWeight: 90, _equipBaseWeight: 110 }]);
        expect(lastLogged('Leg Press', log, { until: '2026-12-05' }).equipment).toBe('Leg Press');
        expect(lastLogged('Squat', log)).toBeNull();
    });
    it('one never done starts from the plan, or with one empty set', () => {
        expect(newRow('Squat', { plan: { sets: 2, reps: '8-10', weight: 95 } }).ex.sets).toEqual([set(8, 95), set(8, 95)]);
        expect(newRow('Squat').ex.sets).toEqual([set(null, null)]);
    });
    it('is a finished workout on that day, saved like the rest', () => {
        const w = pastWorkout({ id: 'n1', date: '2026-12-12', template: { id: 't1', name: 'Legs', exercises: [{ machine: 'Leg Press', sets: 3, reps: 10 }, { name: 'Squat', sets: 1, reps: 5 }] }, last: { totalDuration: 2700, location: { name: 'Downtown' } }, workouts: log });
        expect(w).toMatchObject({ workoutId: 'n1', date: '2026-12-12', workoutType: 'Legs', templateId: 't1', totalDuration: 2700, location: 'Downtown', totalExercises: 2, exerciseNames: { exercise_0: 'Leg Press', exercise_1: 'Squat' } });
        expect(new Date(w.completedAt) - new Date(w.startedAt)).toBe(2700000);
        expect(w.exercises.exercise_0.equipment).toBe('Other');
        expect(JSON.stringify(w)).toBe(JSON.stringify(JSON.parse(JSON.stringify(w))));
    });
});

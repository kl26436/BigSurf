// Dec 2026 new-user re-check: Home said "Nothing planned" the day after a
// first workout, saved or not, and a workout left open could never be finished.

import { describe, it, expect } from 'vitest';
import { nextWorkout, unfinishedWorkout, finishedVersion } from '../../js/core/features/next-workout.js';

const own = (id, name = id) => ({ id, name });
const starter = (id, set, order) => ({ id, name: id, isDefault: true, starterSet: set, starterOrder: order });
const did = (workoutType, date, extra = {}) => ({ workoutType, date, completedAt: `${date}T18:00:00Z`, ...extra });

describe('nextWorkout', () => {
    const three = [own('Push'), own('Pull'), own('Legs')];

    it('offers the one you have not done for longest', () => {
        expect(nextWorkout({ templates: three, workouts: [did('Legs', '2026-12-05'), did('Pull', '2026-12-03'), did('Push', '2026-12-01')] }).template.id).toBe('Push');
    });
    it('a new workout you have not tried comes first', () => {
        expect(nextWorkout({ templates: three, workouts: [did('Push', '2026-12-01'), did('Legs', '2026-12-02')] }).template.id).toBe('Pull');
    });
    it('follows a rename through the id, and ignores cancelled ones', () => {
        const templates = [own('t1', 'Upper'), own('t2', 'Lower')];
        const workouts = [did('Old name', '2026-12-04', { templateId: 't1' }), did('Lower', '2026-12-05', { cancelledAt: 'x' }), did('Lower', '2026-12-02')];
        expect(nextWorkout({ templates, workouts }).template.id).toBe('t2');
    });
    it('starters: the next in the set, back to the first after the last', () => {
        const templates = [starter('B', 'full', 2), starter('A', 'full', 1), starter('Push', 'split', 1)];
        expect(nextWorkout({ templates, workouts: [did('A', '2026-12-01')] }).template.id).toBe('B');
        expect(nextWorkout({ templates, workouts: [did('B', '2026-12-03'), did('A', '2026-12-01')] }).template.id).toBe('A');
    });
    it('offers nothing to someone who only adds as they go', () => {
        expect(nextWorkout({ templates: [starter('A', 'full', 1)], workouts: [did('Freestyle', '2026-12-01')] })).toBeNull();
        expect(nextWorkout()).toBeNull();
    });
});

describe('a workout that was never finished', () => {
    const open = (date, completed = true) => ({ id: date, date, exercises: { exercise_0: { sets: [{ reps: 5, weight: 100, completed }, { reps: 5, weight: 100, completed: false }] }, exercise_1: { sets: [{ completed: false }] } } });

    it('offers the newest from an earlier day with something logged', () => {
        expect(unfinishedWorkout([open('2026-12-01'), open('2026-12-03')], '2026-12-04').id).toBe('2026-12-03');
        expect(unfinishedWorkout([open('2026-12-04')], '2026-12-04')).toBeNull();   // still today's
        expect(unfinishedWorkout([open('2026-12-03', false)], '2026-12-04')).toBeNull();
        expect(unfinishedWorkout([open('2026-10-01')], '2026-12-04')).toBeNull();
    });
    it('keeps only ticked sets and a believable length', () => {
        const w = { ...open('2026-12-03'), startedAt: '2026-12-03T18:00:00.000Z' };
        const out = finishedVersion({ ...w, lastUpdated: '2026-12-03T18:40:00.000Z' });
        expect(Object.keys(out.exercises)).toEqual(['exercise_0']);
        expect(out.exercises.exercise_0.sets).toHaveLength(1);
        expect(out).toMatchObject({ totalDuration: 2400, completedAt: '2026-12-03T18:40:00.000Z' });
        expect(finishedVersion({ ...w, lastUpdated: '2026-12-04T09:00:00.000Z' }).totalDuration).toBe(7200);
    });
});

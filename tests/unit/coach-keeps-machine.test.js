// First-four-fixes PR 6 (run sheet step 10): the coach's write paths keep a
// machine's name and id together, and don't carry one exercise's machine onto
// another. Also: the weekly review said "goal: both" for Muscle and strength.

import { describe, it, expect } from 'vitest';
import { replaceTemplateExercises } from '../../functions/coach-tools.js';
import { resolveSwaps } from '../../js/core/features/exercise-rotation.js';
import { coachGoalWords } from '../../js/core/features/plain-language.js';
import { buildWeeklyReviewRequest } from '../../functions/weekly-review.js';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';

describe('replaceTemplateExercises: a new machine drops the old id', () => {
    const template = {
        name: 'Pull day', category: 'Pull',
        exercises: [
            { machine: 'Lat Pulldown', sets: 4, reps: 10, equipment: 'Hammer Pulldown', equipmentId: 'eq_1', notes: 'wide grip' },
            { machine: 'Seated Row', sets: 3, reps: 12, equipment: 'Cable Row', equipmentId: 'eq_2' },
        ],
    };
    const row = (r, name) => r.updated.exercises.find((e) => e.machine === name);

    it('a different machine for the same exercise loses the old machine\'s id', () => {
        const r = replaceTemplateExercises(template, {
            exercises: [
                { name: 'Lat Pulldown', sets: 4, reps: 10, equipment: 'Cable Tower' },
                { name: 'Seated Row', sets: 3, reps: 12 },
            ],
        });
        expect(r.ok).toBe(true);
        expect(row(r, 'Lat Pulldown').equipment).toBe('Cable Tower');
        expect(row(r, 'Lat Pulldown').equipmentId).toBeUndefined();
        expect(row(r, 'Lat Pulldown').notes).toBe('wide grip');
    });

    it('keeps the id when the machine is the same, or not mentioned', () => {
        const r = replaceTemplateExercises(template, {
            exercises: [
                { name: 'Lat Pulldown', sets: 5, reps: 8, equipment: 'hammer pulldown ' },
                { name: 'Seated Row', sets: 4, reps: 12 },
            ],
        });
        expect(row(r, 'Lat Pulldown').equipmentId).toBe('eq_1');
        expect(row(r, 'Seated Row').equipment).toBe('Cable Row');
        expect(row(r, 'Seated Row').equipmentId).toBe('eq_2');
    });
});

describe("resolveSwaps: a swap doesn't keep the old exercise's machine", () => {
    const templates = [{
        id: 't1', name: 'Legs',
        exercises: [
            { name: 'Squat', sets: 4, reps: 6, role: 'primary' },
            { name: 'Romanian Deadlift', sets: 3, reps: 8, role: 'secondary' },
            { name: 'Leg Extension', sets: 3, reps: 12, role: 'accessory', equipment: 'Panatta Leg Extension' },
        ],
    }];
    const lookup = (n) => ({ 'Leg Extension': { bodyPart: 'Legs' }, 'Leg Press': { bodyPart: 'Legs' } }[n] || null);
    const swapFor = (r) => r.rotations[0]?.swaps[0];

    it('drops a carried-over machine that isn\'t linked to the new exercise', () => {
        const r = resolveSwaps({
            templates, lookup,
            swaps: [{ workout: 'Legs', from: 'Leg Extension', to: 'Leg Press', equipment: 'Panatta Leg Extension' }],
            equipment: [{ name: 'Panatta Leg Extension', exerciseTypes: ['Leg Extension'] }],
        });
        expect(swapFor(r)).toMatchObject({ from: 'Leg Extension', to: 'Leg Press', equipment: null });
    });

    it('keeps it when that machine is linked to the new exercise too', () => {
        const r = resolveSwaps({
            templates, lookup,
            swaps: [{ workout: 'Legs', from: 'Leg Extension', to: 'Leg Press', equipment: 'Panatta Leg Extension' }],
            equipment: [{ name: 'Panatta Leg Extension', exerciseTypes: ['Leg Extension', 'Leg Press'] }],
        });
        expect(swapFor(r).equipment).toBe('Panatta Leg Extension');
    });

    it('keeps a machine named for the new exercise', () => {
        const r = resolveSwaps({
            templates, lookup,
            swaps: [{ workout: 'Legs', from: 'Leg Extension', to: 'Leg Press', equipment: 'Hammer Leg Press' }],
            equipment: [{ name: 'Hammer Leg Press', exerciseTypes: ['Leg Press'] }],
        });
        expect(swapFor(r).equipment).toBe('Hammer Leg Press');
    });
});

describe('the weekly review says the goal in words', () => {
    it('coachGoalWords words every saved goal, and nothing for none', () => {
        expect(coachGoalWords('both')).toBe('muscle and strength together');
        expect(coachGoalWords('cut')).toBe('cut (lose fat, keep muscle)');
        expect(coachGoalWords(null)).toBe('');
        expect(coachGoalWords('made-up')).toBe('');
    });

    it('sends "muscle and strength together", not "both"', async () => {
        const db = fakeAdminDb({
            'users/u1/preferences/settings': { coachGoal: 'both', weightUnit: 'lbs' },
            'users/u1/workouts/w1': {
                date: '2026-12-26', completedAt: '2026-12-26T18:00:00Z', workoutType: 'Legs',
                exercises: { exercise_0: { name: 'Leg Press', sets: [{ reps: 10, weight: 200, completed: true }] } },
            },
        });
        const built = await buildWeeklyReviewRequest(db.collection('users').doc('u1'), {
            db, force: true, now: new Date('2026-12-28T18:00:00Z'),
        });
        const text = JSON.stringify(built.request?.messages || built);
        expect(text).toContain('goal: muscle and strength together');
        expect(text).not.toContain('goal: both');
    });
});

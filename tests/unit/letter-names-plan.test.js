// "Upper A" in a plan that's already running gets the name the app gives that day now.
import { describe, it, expect } from 'vitest';
import { planLetterNames } from '../../scripts/lib/letter-names-plan.mjs';
import { planRenameUndo } from '../../scripts/lib/logged-names-plan.mjs';

const t = (id, name, exercises, more = {}) => ({ id, data: { name, exercises: exercises.map(n => ({ name: n })), ...more } });
const LEGS = ['Leg Press', 'Seated Leg Curl Machine', 'Hip Thrust Machine'];
const data = () => ({
    workoutTemplates: [
        t('plan_old_legs1', 'Legs A', LEGS),
        t('plan_old_push1', 'Push A', ['Flat Barbell Bench Press', 'Triceps Pushdown'], { category: 'Push' }),
        t('plan_new_u1', 'Upper A', ['Incline Chest Press (Machine)', 'Cable Rows', 'Smith Machine Shoulder Press']),
        t('plan_new_l1', 'Lower A', LEGS),
        t('plan_new_sa', 'Shoulders and arms', ['Barbell Overhead Press']),
        t('mine', 'Push A', ['Flat Barbell Bench Press', 'Triceps Pushdown']),
        t('plan_tried_l1', 'Quads and hamstrings', LEGS, { archived: true }),
        t('plan_old_x', 'Legs A, my way', LEGS),
    ],
    preferences: [{ id: 'weekPlan', data: { mode: 'order', order: ['plan_new_u1', 'plan_new_l1', 'rest', 'plan_new_sa'] } }],
});

describe('names with a letter, already saved', () => {
    const plan = planLetterNames(data());
    it('the running plan gets the plain names, and an older one never takes them', () => {
        expect(plan.renamed).toEqual([
            { id: 'plan_new_u1', was: 'Upper A', now: 'Chest, back and shoulders', running: true },
            { id: 'plan_new_l1', was: 'Lower A', now: 'Quads and hamstrings', running: true },
            { id: 'plan_old_legs1', was: 'Legs A', now: 'Quads and hamstrings with Leg Press', running: false },
            { id: 'plan_old_push1', was: 'Push A', now: 'Chest and triceps', running: false },
        ]);
    });
    it('only a name and a missing category change, never a workout somebody named', () => {
        expect(new Set(plan.changes.map(c => c.path.join()))).toEqual(new Set(['name', 'category']));
        expect(plan.changes.filter(c => ['mine', 'plan_old_x', 'plan_new_sa'].includes(c.id))).toEqual([]);
        expect(plan.changes.filter(c => c.id === 'plan_old_push1').map(c => c.path[0])).toEqual(['name']);
    });
    it('a second run finds nothing, and undo puts it all back', () => {
        const after = data();
        for (const c of plan.changes) after.workoutTemplates.find(x => x.id === c.id).data[c.path[0]] = c.after;
        expect(planLetterNames(after).changes).toEqual([]);
        for (const c of planRenameUndo(plan.changes, after).changes) {
            const d = after.workoutTemplates.find(x => x.id === c.id).data;
            if (c.after === null) delete d[c.path[0]]; else d[c.path[0]] = c.after;
        }
        expect(after).toEqual(data());
    });
});

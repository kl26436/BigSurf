// What gets written when someone uses a plan, and when they go back.
import { describe, it, expect } from 'vitest';
import { planWrites, goBackWrites } from '../../js/core/features/plan-apply.js';
import { buildPool } from '../../js/core/features/exercise-pool.js';
import { buildProgram } from '../../js/core/features/program-catalog.js';
import { planAhead, isOrderPlan } from '../../js/core/features/plan-days.js';
import seed from '../../data/exercises.json';

describe('using a plan, and going back', () => {
    const draft = { id: 'd', source: 'questions', ...buildProgram('body-parts', { days: 5, minutes: 60, goal: 'muscle', experience: 'years', pool: buildPool({ library: seed, level: 'standard' }) }), answers: { days: 5, minutes: 60, goal: 'muscle', experience: 'years' } };
    const now = { weekPlan: { days: { mon: 'push' }, restDays: ['sun'] }, plan: { name: 'Old', cadence: { buildWeeks: 3, lighterWeek: true }, rotationPolicy: 'auto' }, program: { id: 'program_old' } };
    it('gives the plan its own workouts and starts today', () => {
        const w = planWrites({ draft, now, today: '2027-01-13', nowIso: '2027-01-13T12:00:00Z', stamp: '1' });
        expect(w.templates).toHaveLength(6);
        expect(w.templates.every(t => t.data.planOwned && t.id !== 'push')).toBe(true);
        expect(isOrderPlan(w.weekPlan)).toBe(true);
        const templates = w.templates.map(t => t.data);
        expect(planAhead(w.weekPlan, { workouts: [], templates, today: '2027-01-13' }).today).toMatchObject({ kind: 'workout', templateId: 'plan_1_push' });
        expect(w.program.data).toMatchObject({ startDate: '2027-01-11', weeks: 4, active: true });
        expect(w.program.data.weekTargets.map(t => t.label)).toEqual(['Build', 'Build', 'Push', 'Lighter week']);
        expect(w.retire).toBe('program_old');
    });
    it('someone new builds five weeks first and keeps the same exercises for eight', () => {
        const w = planWrites({ draft: { ...draft, answers: { ...draft.answers, experience: 'new' } }, now: {}, today: '2027-01-13', nowIso: 'x', stamp: '1' });
        expect(w.plan).toMatchObject({ cadence: { buildWeeks: 5, lighterWeek: true }, noChangesBefore: '2027-03-10' });
    });
    it('going back restores the old days and settings and archives the new workouts', () => {
        const w = planWrites({ draft, now, today: '2027-01-13', nowIso: 'x', stamp: '1' });
        const b = goBackWrites(w.before.data, { nowIso: 'y' });
        expect(b.weekPlan).toMatchObject({ days: { mon: 'push' }, restDays: ['sun'] });
        expect(b.plan).toMatchObject({ name: 'Old', cadence: { buildWeeks: 3, lighterWeek: true } });
        expect(b).toMatchObject({ activate: 'program_old', retire: 'program_1' });
        expect(b.archive).toHaveLength(6);
    });
    it('going back marks fixed days as chosen, or the database takes them for an old copy of the app', () => {
        const w = planWrites({ draft, now, today: '2027-01-13', nowIso: 'x', stamp: '1' });
        expect(goBackWrites(w.before.data, { nowIso: 'y' }).weekPlan.mode).toBe('week');
        const never = planWrites({ draft, now: {}, today: '2027-01-13', nowIso: 'x', stamp: '1' });
        expect(goBackWrites(never.before.data, { nowIso: 'y' }).weekPlan).toEqual({ mode: 'week', days: {}, restDays: [], updatedAt: 'y' });
    });
    it('going back to another plan the app made keeps its order and brings its workouts back', () => {
        const first = planWrites({ draft, now, today: '2027-01-13', nowIso: 'x', stamp: '1' });
        const second = planWrites({ draft, now: { weekPlan: first.weekPlan, plan: first.plan, program: first.program }, today: '2027-02-13', nowIso: 'y', stamp: '2' });
        const b = goBackWrites(second.before.data, { nowIso: 'z' });
        expect(b.weekPlan).toMatchObject({ mode: 'order', order: first.weekPlan.order });
        expect(b.unarchive.sort()).toEqual(first.templates.map(t => t.id).sort());
        expect(b.archive.every(id => id.startsWith('plan_2_'))).toBe(true);
        expect(second.plan.beforeId).toBe('before_2');
        expect(b.plan.beforeId).toBe('before_1'); // and from there, back to the one before that
    });
    it('a suggestion and a focus were about the plan before; going back settles the one and returns the other', () => {
        const focus = { muscles: ['shoulders'], from: '2027-01-01', until: '2027-02-12' };
        const w = planWrites({ draft, now: { ...now, plan: { ...now.plan, focus, suggestion: { date: '2027-01-10', answer: null, code: 'fewer' } } }, today: '2027-01-13', nowIso: 'x', stamp: '1' });
        expect(w.plan).toMatchObject({ focus: null, suggestion: null });
        const b = goBackWrites(w.before.data, { nowIso: '2027-01-20T12:00:00Z' });
        expect(b.plan).toMatchObject({ focus, suggestion: { date: '2027-01-20', answer: 'kept' } });
        const plain = planWrites({ draft, now, today: '2027-01-13', nowIso: 'x', stamp: '1' });
        expect(goBackWrites(plain.before.data, { nowIso: '2027-01-20T12:00:00Z' }).plan.focus).toBeNull(); // one added since goes
    });
    it('going back never forgets what hurts', () => {
        const w = planWrites({ draft, now: { ...now, plan: { ...now.plan, avoid: { names: ['Dip'] } } }, today: '2027-01-13', nowIso: 'x', stamp: '1' });
        expect(goBackWrites(w.before.data, { nowIso: 'y' }).plan).not.toHaveProperty('avoid');
    });
});

// The coach's plan preview and tools, run through the real server modules.
import { describe, it, expect } from 'vitest';
import { loadPlanData } from '../../functions/plan-roll.js';
import { makeToolExecutors } from '../../functions/coach-tools.js';
import { designPlan } from '../../functions/plan-design.js';
import { soreJoints, buildPool } from '../../js/core/features/exercise-pool.js';
import { buildProgram, answersFrom } from '../../js/core/features/program-catalog.js';
import seed from '../../data/exercises.json';
import { SUN, NOW, NAMES, user, names, logs } from '../fixtures/plan-user.js';

describe('the coach’s plan', () => {
    const answers = { days: 5, minutes: 60, goal: 'muscle', experience: 'years' };
    const good = () => { const p = buildProgram('body-parts', { ...answers, pool: buildPool({ library: seed, level: 'standard' }) }); return { name: 'Eight days', why: 'Arms get their own day.', order: p.order, days: p.days, answers }; };
    const design = async (u, input) => designPlan(u.ref, input, await loadPlanData(u.ref, { today: SUN }), { today: SUN, nowIso: NOW });
    it('a good plan is saved as a preview and changes nothing', async () => {
        const u = user();
        const out = await design(u, good());
        expect(out.error).toBeUndefined();
        expect(out.actionCard).toMatchObject({ kind: 'plan_draft', summary: '8 days, then repeat' });
        expect(u.get('planDrafts', out.result.draftId).days).toHaveLength(6);
        expect(u.get('preferences', 'weekPlan')).toEqual({ days: { mon: 'push' }, restDays: [] });
        expect(names(u)).toEqual(NAMES);
    });
    it('a bad one goes back with every problem, and nothing is saved', async () => {
        const u = user();
        const p = good(); p.days[0].exercises[0].name = 'Quantum Press'; p.order = p.order.filter(k => k !== 'rest');
        const out = await design(u, p);
        expect(out.error.code).toBe('plan_failed_check');
        expect(out.error.problems.join(' ')).toMatch(/Quantum Press.*rest day/s);
        expect(u.size('planDrafts')).toBe(0);
    });
    it('sloppy input never throws', async () => {
        for (const bad of [{}, { name: 'x' }, { name: 'x', order: 'a b', days: {} }, { name: 'x', order: ['a'], days: [{ key: 'a', name: 'A', exercises: [null].filter(Boolean) }] }]) {
            expect((await design(user(), bad)).error).toBeTruthy();
        }
    });
    it('plans around a sore knee from the injuries note', async () => {
        const out = await design(user({ settings: { coachInjuries: 'Left knee acts up on deep squats' } }), good());
        expect(out.error.problems.join(' ')).toMatch(/hard on the knee/);
        expect(soreJoints('Left knee, some low back pain')).toEqual(['knee', 'lower back']);
        expect(soreJoints('back to training after a break')).toEqual([]);
    });
});

describe('what the settings already say', () => {
    it('reads the profile’s own words, and an answer in a plan wins for goal, days and minutes', () => {
        expect(answersFrom({ profileExperience: 'beginner', coachGoal: 'bulk' })).toMatchObject({ days: null, minutes: null, goal: 'muscle', experience: 'new' });
        expect(answersFrom({ profileExperience: 'advanced', coachGoal: 'cut' }, { sessionMinutes: 60, answers: { goal: 'strength', days: 4, experience: 'new' } })).toMatchObject({ days: 4, minutes: 60, goal: 'strength', experience: 'years' });
        expect(answersFrom(undefined, null).experience).toBe('some');
    });
    it('a beginner’s coach plan with a barbell squat goes back as too hard', async () => {
        const u = user({ settings: { profileExperience: 'beginner' } });
        const out = await designPlan(u.ref, { name: 'x', why: 'y', order: ['a', 'rest'], days: [{ key: 'a', name: 'A', exercises: [{ name: 'Barbell Back Squat', sets: 3, repRange: [5, 8] }] }] }, await loadPlanData(u.ref, { today: SUN }), { today: SUN, nowIso: NOW });
        expect(out.error.problems.join(' ')).toMatch(/They’re new, so pick something simpler\. These fit: /);
    });
});

describe('through the coach’s own tools', () => {
    it('get_plan_options has the person, the checks and only what they can do here', async () => {
        const u = user({ settings: { profileExperience: 'beginner', coachInjuries: 'bad knee' } });
        const { result: r } = await makeToolExecutors({ db: u.db, userId: 'u1', today: SUN }).get_plan_options();
        expect(r).toMatchObject({ told: { experience: 'new' }, sore: ['knee'], mainLifts: [NAMES[0]], checks: { atLeast: 4 } });
        expect(r.now.setsPerWeek.chest).toBeGreaterThan(0);
        expect(r.exercises['horizontal-push'][NAMES[0]]).toMatchObject({ kind: 'big', timesDone: 14 });
        expect(Object.keys(r.exercises['knee-dominant'] || {})).not.toContain('Barbell Back Squat');
        expect(JSON.stringify(r).length).toBeLessThan(16000);
    });

    it('design, say yes, train, all on an eight-day order', async () => {
        const u = user();
        const tools = makeToolExecutors({ db: u.db, userId: 'u1', unit: 'lbs' });
        const p = buildProgram('body-parts', { days: 5, minutes: 60, goal: 'muscle', experience: 'years', pool: buildPool({ library: seed, level: 'standard' }) });
        const input = { name: 'Eight days', why: 'Arms get a day.', order: p.order, days: p.days.map(d => ({ key: d.key, name: d.name, exercises: d.exercises.map(e => ({ name: e.name, sets: e.sets, ...(e.repRange ? { repRange: e.repRange } : { reps: 1 }) })) })), answers: { days: 5, minutes: 60, goal: 'muscle', experience: 'years' } };
        const out = await tools.design_plan(input);
        expect(out.error).toBeUndefined();
        const used = await tools.use_plan_draft({ draftId: out.result.draftId });
        expect(used.actionCard).toMatchObject({ kind: 'plan_used', summary: 'Starts today with Push', settings: { weeklyGoal: 5, profileExperience: 'advanced' } });
        const wp = u.get('preferences', 'weekPlan');
        expect(wp).toMatchObject({ mode: 'order' });
        expect(wp.order).toHaveLength(8);
        expect(u.get('workoutTemplates', 'push').name).toBe('Push');         // theirs, untouched
        expect(u.get('planBefore', used.actionCard.undo.beforeId).weekPlan.days).toEqual({ mon: 'push' });
        expect((await tools.use_plan_draft({ draftId: out.result.draftId })).error.code).toBe('already_used');
        expect((await tools.use_plan_draft({})).error.code).toBe('already_used');
    });

    it('remembers how often to change things and what to leave out', async () => {
        const u = user();
        const tools = makeToolExecutors({ db: u.db, userId: 'u1', today: SUN });
        expect((await tools.update_plan({ variety: 'often' })).error.code).toBe('invalid_input');
        expect((await tools.update_plan({ avoid: { joints: ['ankle'], names: 'x' } })).error).toBeUndefined();
        await tools.update_plan({ variety: 'steady', avoid: { joints: ['knee'] } });
        await tools.update_plan({ avoid: { names: ['Leg Press'] } });
        expect(u.get('plan', 'current')).toMatchObject({ variety: 'steady', avoid: { joints: ['knee'] } });
        expect(u.get('plan', 'notes').avoid.names).toEqual(['Leg Press']);
    });
});

describe('a preview, one turn later', () => {
    // The app keeps only the words of a chat, so the coach has no draftId by now.
    const at = { today: SUN };
    const eight = (over = {}) => {
        const p = buildProgram('body-parts', { days: 5, minutes: 60, goal: 'muscle', experience: 'years', pool: buildPool({ library: seed, level: 'standard' }) });
        return { name: 'Eight days', why: 'Arms get a day.', order: p.order, days: p.days, answers: { days: 5, minutes: 60, goal: 'muscle', experience: 'years', ...over } };
    };
    const toolsFor = (u) => makeToolExecutors({ db: u.db, userId: 'u1', unit: 'lbs', ...at });
    const save = async (u, input, nowIso = NOW) => (await designPlan(u.ref, input, await loadPlanData(u.ref, at), { ...at, nowIso })).result.draftId;

    it('is found again, so it can be changed or used', async () => {
        const u = user();
        await save(u, { ...eight(), name: 'First go' }, `${SUN}T20:00:00.000Z`);
        const id = await save(u, eight());
        const { result } = await toolsFor(u).get_plan_options({});
        expect(result.preview).toMatchObject({ draftId: id, name: 'Eight days', inUse: false });
        expect(result.preview.days[0].exercises[0]).toMatchObject({ name: expect.any(String), sets: expect.any(Number) });
        expect((await toolsFor(u).use_plan_draft({})).result).toMatchObject({ name: 'Eight days', draftId: id });
        expect((await toolsFor(u).get_plan_options({})).result.preview.inUse).toBe(true);
    });
    it('but not after a week, and with none there it says so', async () => {
        const u = user();
        expect((await toolsFor(u).use_plan_draft({})).error.code).toBe('not_found');
        await save(u, eight(), '2027-01-01T10:00:00.000Z');
        expect((await toolsFor(u).use_plan_draft({})).error.code).toBe('not_found');
        expect((await toolsFor(u).get_plan_options({})).result.preview).toBeUndefined();
    });
    it('waits while a workout is going, and changes nothing', async () => {
        const u = user({ workouts: { ...logs(), now: { date: SUN, startedAt: `${SUN}T18:00:00Z`, exercises: {} } } });
        await save(u, eight());
        expect((await toolsFor(u).use_plan_draft({})).error.code).toBe('workout_running');
        expect(u.get('preferences', 'weekPlan')).toEqual({ days: { mon: 'push' }, restDays: [] });
        expect(u.size('planBefore')).toBe(0);
    });
    it('replaces the old answers whole, and keeps what the app needs to go back', async () => {
        const u = user({ plan: { name: 'Mine', answers: { days: 3, date: '2026-12-01' }, avoid: { joints: ['wrist'], names: ['Dip'] } }, settings: { weeklyGoal: 3 }, programs: { old: { active: true, state: 'active' } } });
        await save(u, eight({ joints: [] }));
        const { result } = await toolsFor(u).use_plan_draft({});
        expect(u.get('plan', 'current').answers.days).toBe(5);
        expect(u.get('plan', 'current').answers.goal).toBe('muscle');
        expect(u.get('plan', 'current').avoid).toEqual({ joints: [], names: ['Dip'] });
        expect(u.get('preferences', 'settings').weeklyGoal).toBe(5);
        expect(u.get('planBefore', result.beforeId)).toMatchObject({ name: 'Mine', weeklyGoal: 3, draftId: result.draftId });
        expect(u.get('programs', 'old')).toMatchObject({ active: false, state: 'superseded', endedOn: SUN });
        expect(u.get('planDrafts', result.draftId).usedAt).toBeTruthy();
    });
    it('a hold stays a hold', async () => {
        const u = user();
        const p = eight();
        const day = p.days.find(d => !d.exercises.some(e => e.name === 'Plank'));
        day.exercises = [...day.exercises.slice(0, -1), { name: 'Plank', sets: 3, reps: 10 }];
        const out = await designPlan(u.ref, p, await loadPlanData(u.ref, at), { ...at, nowIso: NOW });
        const saved = out.error ? null : u.get('planDrafts', out.result.draftId).days.flatMap(d => d.exercises).find(e => e.name === 'Plank');
        expect(out.error?.problems).toBeUndefined();
        expect(saved).toMatchObject({ reps: 1, progression: 'hold' });
    });
    it('"it’s fine again" clears an exercise left out on the lift screen', async () => {
        const u = user({ plan: { avoid: { names: ['Leg Press'] } } });
        await u.ref.collection('plan').doc('notes').set({ avoid: { names: ['Leg Press', 'Dip'] }, hurts: [{ name: 'Dip', date: SUN, score: 6 }] });
        expect((await toolsFor(u).get_plan_options({})).result.neverPick).toEqual(expect.arrayContaining(['Leg Press', 'Dip']));
        await toolsFor(u).update_plan({ avoid: { names: ['Dip'] } });
        expect((await toolsFor(u).get_plan_options({})).result.neverPick).toEqual(['Dip']);
        expect(u.get('plan', 'notes').hurts).toHaveLength(1);
    });
});

describe('the less common exercises, when the coach writes a plan', () => {
    const options = async (o) => (await makeToolExecutors({ db: user(o).db, userId: 'u1', unit: 'lbs', today: SUN }).get_plan_options({})).result;
    it('come as names only, apart from the usual ones, and not at all for someone new', async () => {
        const out = await options({ settings: { profileExperience: 'intermediate' } });
        expect(out.lessCommon['lateral-delt']).toContain('Side-Lying Lateral Raise');
        expect(Object.values(out.exercises).flatMap(Object.keys)).not.toContain('Side-Lying Lateral Raise');
        expect(JSON.stringify(out.lessCommon).length).toBeLessThan(3000);
        expect((await options({ settings: { profileExperience: 'beginner' } })).lessCommon).toBeUndefined();
    });
    it('bands they have just mentioned count straight away', async () => {
        const plan = (gear) => ({ name: 'Home', why: 'x', order: ['a', 'rest'], days: [{ key: 'a', name: 'A', exercises: [{ name: 'Band Row', sets: 3, reps: 15 }] }], answers: { days: 3, ...(gear ? { gear } : {}) } });
        const u = user({ plan: { answers: { gymLevel: 'home' } }, workouts: {} });
        const problems = async (gear) => { const r = await designPlan(u.ref, plan(gear), await loadPlanData(u.ref, { today: SUN }), { today: SUN, nowIso: NOW }); return (r.error?.problems || []).join(' '); };
        expect(await problems()).toMatch(/Band Row/);
        expect(await problems(['band'])).not.toMatch(/Band Row/);
    });
});

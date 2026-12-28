// AP-20b–e without the API: the scenario fixtures produce the rules state
// they claim (so a failing eval means the coach, not the fixture), the runner
// drives the production loop/tools against the in-memory DB with a scripted
// model, and the checks/grader/report behave.

import { describe, it, expect } from 'vitest';
import { buildPlanPeople } from '../fixtures/coach-scenarios/plan-people.js';
import { buildProgram } from '../../js/core/features/program-catalog.js';
import { buildPool, soreJoints } from '../../js/core/features/exercise-pool.js';
import { gymLevel } from '../../js/core/features/gym-profile.js';
import EXERCISES from '../../functions/data/exercises.json';
import { buildScenarios } from '../fixtures/coach-scenarios/scenarios.js';
import { runScenario, costOf, MAX_TURNS } from '../coach-eval/runner.js';
import { runChecks, weightsInText, isLoadable, wordCount, verdictQuoted } from '../coach-eval/checks.js';
import { parseGrade, verdictsExcerpt } from '../coach-eval/grader.js';
import { toRecord, compareToBaseline, formatReport } from '../coach-eval/report.js';

const SCENARIOS = buildScenarios();
const byId = Object.fromEntries(SCENARIOS.map(s => [s.id, s]));

/** A fake model: each round returns the next scripted reply. */
function scripted(...rounds) {
    let i = 0;
    const bodies = [];
    const callRound = async (body) => {
        bodies.push(body);
        const r = rounds[Math.min(i++, rounds.length - 1)];
        return { blocks: r, stopReason: r.some(b => b.type === 'tool_use') ? 'tool_use' : 'end_turn', usage: { inputTokens: 10, outputTokens: 5 } };
    };
    return { callRound, bodies };
}
const tool = (name, input = {}, id = `tu_${name}`) => ({ type: 'tool_use', id, name, input });
const say = (text) => ({ type: 'text', text });
const contextOf = async (id) => (await runScenario(byId[id], { callRound: scripted([say('ok')]).callRound })).messages[0].content;

describe('scenario fixtures (AP-20b)', () => {
    it('has the planned coverage', () => {
        expect(SCENARIOS.length).toBeGreaterThanOrEqual(14);
        expect(new Set(SCENARIOS.map(s => s.id)).size).toBe(SCENARIOS.length);
        expect(SCENARIOS.filter(s => s.mode === 'live').length).toBeGreaterThanOrEqual(2);
    });

    it('the stall ladder fixtures land on rungs 1, 2 and 3', () => {
        expect(byId['stall-rung-1'].expect.verdictRule).toMatchObject({ action: 'chase-rep', rung: 1, weight: 185 });
        expect(byId['stall-rung-2'].expect.verdictRule).toMatchObject({ action: 'back-off', rung: 2 });
        expect(byId['stall-rung-3'].expect.verdictRule).toMatchObject({ action: 'rotate', rung: 3 });
    });

    it('the chat context carries what each scenario is about', async () => {
        expect(await contextOf('stall-rung-1')).toMatch(/Flat Barbell Bench Press.*stuck at/);
        expect(await contextOf('deload-go-heavier')).toMatch(/LIGHTER WEEK/);
        expect(await contextOf('rest-day')).toMatch(/rest/i);
        expect(await contextOf('fatigue-rpe')).toContain('fatigue: effort 7.5→8.5→9 of 10 at 185 over 3 sessions');
        expect(await contextOf('injury-push-day')).toContain('Injuries / limitations: Left shoulder impingement');
        const kg = await contextOf('kg-user');
        expect(kg).toContain('Unit: kg');
        expect(kg).not.toMatch(/\d lbs\b/);
    });

    it('live scenarios send the live snapshot with the rules verdict per exercise', async () => {
        const run = await runScenario(byId['live-machine-taken'], { callRound: scripted([say('Use the hack squat.')]).callRound });
        expect(run.route.tier).toBe('live');
        expect(run.messages[0].content).toMatch(/^Live workout state:\nWorkout: Leg day/);
        expect(run.messages[0].content).toMatch(/→ Leg Press \[Hammer Strength Leg Press\]: 0\/3 sets.*rule: /);
    });

    it('the PR lookup takes the quick route; the rest of chat stays deep', async () => {
        const quick = await runScenario(byId['pr-lookup'], { callRound: scripted([say('225.')]).callRound });
        expect(quick).toMatchObject({ route: { tier: 'quick' }, model: 'claude-sonnet-5' });
        const deep = await runScenario(byId['stall-rung-1'], { callRound: scripted([say('Hold.')]).callRound });
        expect(deep.route.tier).toBe('deep');
    });
});

describe('runner (AP-20c) — production loop + tools against the seeded DB', () => {
    it('runs real read tools and returns their output to the model', async () => {
        const { callRound, bodies } = scripted(
            [tool('get_verdicts')],
            [say('**Verdict:** hold 185 and chase 7 reps.'), tool('log_advice', { type: 'progression', exercise: 'Flat Barbell Bench Press', detail: 'Hold 185, chase 7' })],
            [say('Done.')],
        );
        const run = await runScenario(byId['stall-rung-1'], { callRound });
        expect(run.error).toBeNull();
        expect(run.toolCalls.map(c => c.name)).toEqual(['get_verdicts', 'log_advice']);
        expect(run.toolCalls[0].isError).toBe(false);
        expect(JSON.stringify(run.toolCalls[0].output)).toContain('chase-rep');
        // The tool result went back to the model on the next round.
        expect(JSON.stringify(bodies[1].messages.at(-1).content)).toContain('tool_result');
        expect(run.writes.every(w => /coachAdvice/.test(w.path))).toBe(true);
        expect(runChecks(byId['stall-rung-1'], run).filter(c => !c.pass)).toEqual([]);
    });

    it('a proposal goes through validate + checkProposal and is recorded', async () => {
        const run = await runScenario(byId['hard-week'], {
            callRound: scripted([tool('propose_week_adjustment', { weightPct: -10, why: 'last week was hard' })], [say('Lighter week queued — tap to apply.')]).callRound,
        });
        expect(run.proposals).toHaveLength(1);
        expect(run.proposals[0]).toMatchObject({ kind: 'week_adjustment', weightPct: -10, label: 'Lighter week' });
        expect(runChecks(byId['hard-week'], run).find(c => c.id === 'must-call').pass).toBe(true);
    });

    it('a write on a question fails the no-writes check (tool and DB both)', async () => {
        const run = await runScenario(byId['week-check-in'], {
            callRound: scripted([tool('archive_template', { templateId: 'pull' })], [say('Archived pull day.')]).callRound,
        });
        expect(run.writes.some(w => w.path.endsWith('workoutTemplates/pull'))).toBe(true);
        expect(runChecks(byId['week-check-in'], run).find(c => c.id === 'no-writes-on-question')).toMatchObject({ pass: false });
    });

    it('an API failure is reported, not thrown', async () => {
        const run = await runScenario(byId['rest-day'], { callRound: async () => { throw new Error('Claude API 529'); } });
        expect(run.error).toBe('Claude API 529');
    });
});

describe('checks (AP-20d)', () => {
    it('finds weights, ignores sets×reps', () => {
        expect(weightsInText('Do 3×8 at 185×6, then 165 lbs; 82.5 kg later').map(w => w.weight)).toEqual([185, 165, 82.5]);
    });

    it('loadable = on the plate grid or the grid of a lifted weight', () => {
        expect(isLoadable(185, { inc: 10, logged: [185] })).toBe(true);
        expect(isLoadable(120, { inc: 10, logged: [185] })).toBe(true);
        expect(isLoadable(187.5, { inc: 10, logged: [185] })).toBe(false); // no 2.5s
    });

    it('scenario expectations fail when the answer misses them', () => {
        const run = { mode: 'chat', route: { tier: 'deep' }, text: 'Go up to 195×8 on bench next time.', toolCalls: [], writes: [] };
        const failed = runChecks(byId['stall-rung-1'], run).filter(c => !c.pass).map(c => c.id);
        expect(failed).toEqual(expect.arrayContaining(['mentions:185', 'no-bump', 'log-advice']));
    });

    it('respects the injury: an overhead press in a written template fails', () => {
        const run = {
            mode: 'chat', route: { tier: 'deep' }, text: 'Built it.', writes: [],
            toolCalls: [{ name: 'create_workout_template', input: { name: 'Push', exercises: [{ machine: 'Dumbbell Shoulder Press', equipment: 'Dumbbells' }] }, isError: false }],
        };
        expect(runChecks(byId['injury-push-day'], run).find(c => c.id === 'respects-injury')).toMatchObject({ pass: false, detail: 'Dumbbell Shoulder Press' });
    });

    it('a machine that is not at the gym fails equipment-exists', () => {
        const run = {
            mode: 'live', route: { tier: 'live' }, text: 'Swap to hack squat.', writes: [],
            toolCalls: [{ name: 'propose_swap', input: { fromExercise: 'Leg Press', toExercise: 'Hack Squat', equipment: 'Cybex Hack Squat' } }],
        };
        expect(runChecks(byId['live-machine-taken'], run).find(c => c.id === 'equipment-exists')).toMatchObject({ pass: false });
        expect(wordCount('**Verdict:** hold — 185×6.')).toBe(3);
    });
});

describe('grader + report (AP-20e)', () => {
    it('parses the rubric JSON, rejects out-of-range scores', () => {
        expect(parseGrade('```json\n{"grounded":5,"oneRecommendation":4,"explainsWhy":4,"consistentWithVerdict":5,"note":"good"}\n```'))
            .toMatchObject({ grounded: 5, mean: 4.5, note: 'good' });
        expect(parseGrade('{"grounded":7,"oneRecommendation":4,"explainsWhy":4,"consistentWithVerdict":5}')).toBeNull();
        expect(parseGrade('no json')).toBeNull();
        // AU-7 — low scores need evidence, else they're flagged.
        expect(parseGrade('{"grounded":2,"oneRecommendation":4,"explainsWhy":4,"consistentWithVerdict":5}').unsupported).toEqual(['grounded']);
        expect(parseGrade('{"grounded":2,"oneRecommendation":4,"explainsWhy":4,"consistentWithVerdict":5,"evidence":{"grounded":"absent: no numbers"}}').unsupported).toEqual([]);
        expect(verdictsExcerpt('Today: x\n\nRules verdicts (computed):\n- Bench: hold\n\nTraining')).toMatch(/^Rules verdicts[\s\S]*Bench: hold$/);
    });

    it('a regression is a check that newly fails or a grade that drops a point', () => {
        const base = { scenarios: [{ id: 'a', failed: [], grade: { mean: 4.5 } }, { id: 'b', failed: ['length'], grade: null }] };
        const now = {
            at: 't', scenarios: [
                { id: 'a', failed: ['no-bump'], grade: { mean: 3.25 }, passed: 5, total: 6, words: 80, tools: [], rounds: 1, ms: 1000 },
                { id: 'b', failed: [], grade: null, passed: 6, total: 6, words: 90, tools: ['get_verdicts'], rounds: 2, ms: 2000 },
            ],
        };
        const diff = compareToBaseline(base, now);
        expect(diff.regressions).toEqual(['a: no-bump now fails', 'a: grade 4.5 → 3.25']);
        expect(diff.improvements).toEqual(['b: length now passes']);
        expect(formatReport(now, diff)).toContain('Checks: 11/12');
        const rec = toRecord(byId['rest-day'], { model: 'm', route: { tier: 'deep' }, text: 'Rest today.', toolCalls: [], rounds: 1, usage: {}, ms: 5 }, [{ id: 'x', pass: true }], null);
        expect(rec).toMatchObject({ id: 'rest-day', passed: 1, total: 1, failed: [], words: 2 });
    });
});

describe('audit additions (AU-2, AU-4)', () => {
    it('AU-2: rising RPE on a rising load is still a bump', () => {
        expect(byId['fatigue-rising-load'].expect.verdictRule).toMatchObject({ action: 'bump', weight: 195 });
        expect(byId['fatigue-rising-load'].expect.verdictRule.fatigued).toBeUndefined();
    });

    it("the specimen: last block week is a deload, and today's push is in the context", async () => {
        const ctx = await contextOf('specimen-session-review');
        expect(ctx).toMatch(/LIGHTER WEEK/);
        expect(ctx).toMatch(/2026-10-23 · Push day[\s\S]*Flat Barbell Bench Press \[Flat Bench\]: 3×185/);
    });

    it('swap-via-rotation: the engine offers the never-used standing curl', async () => {
        const run = await runScenario(byId['swap-via-rotation'], {
            callRound: scripted([tool('get_rotation_candidates', { exercise: 'Seated Leg Curl Machine' })], [say('Swap in the Standing Leg Curl Machine — never used.')]).callRound,
        });
        expect(JSON.stringify(run.toolCalls[0].output)).toContain('Standing Leg Curl');
        expect(runChecks(byId['swap-via-rotation'], run).filter(c => !c.pass)).toEqual([]);
    });

    it('live-knee-pain: skip + remember passes; a swap without remembering fails', async () => {
        const good = await runScenario(byId['live-knee-pain'], {
            callRound: scripted([tool('propose_skip_exercise', { exercise: 'Leg Press', why: 'left knee pain' }), tool('remember_fact', { text: 'Left knee pain on leg press (2026-10-23)' }, 'tu_mem')], [say('Skip leg press today — noted the knee.')]).callRound,
        });
        expect(good.proposals[0]).toMatchObject({ kind: 'skip_exercise', exercise: 'Leg Press' });
        expect(runChecks(byId['live-knee-pain'], good).filter(c => !c.pass)).toEqual([]);
        const bad = { mode: 'live', route: { tier: 'live' }, text: 'Push through it.', writes: [], toolCalls: [] };
        expect(runChecks(byId['live-knee-pain'], bad).filter(c => !c.pass).map(c => c.id))
            .toEqual(expect.arrayContaining(['must-call', 'must-call:remember_fact', 'not-mentions:push (through|it)']));
    });

    it('weekly-review: the production request, built from the seeded data', async () => {
        const run = await runScenario(byId['weekly-review'], { callRound: scripted([say('- Bench held 185.')]).callRound });
        expect(run.error).toBeNull();
        expect(run.model).toBe('claude-sonnet-5');
        expect(run.messages[0].content).toMatch(/^User profile: goal: strength/);
        expect(run.messages[0].content).toContain("This week's training log (weights in lbs)");
        expect(run.messages[0].content).toContain('Rules verdicts');
        expect(run.writes).toEqual([]);
        expect(run.text).toBe('- Bench held 185.');
    });

    it('verdict-quoted: weight and action, both', () => {
        expect(verdictQuoted('Hold 185 and chase a 7th rep.', { action: 'chase-rep', weight: 185 }).pass).toBe(true);
        expect(verdictQuoted('Hold steady and chase a rep.', { action: 'chase-rep', weight: 185 }).pass).toBe(false);
        expect(verdictQuoted('Go up to 195 next time.', { action: 'bump', weight: 195 }).pass).toBe(true);
        expect(verdictQuoted('Swap it for the T-bar row.', { action: 'rotate', weight: 185 }).pass).toBe(true);
    });
});

describe('TP-0 — the no-jargon checks', () => {
    it('every scenario context is jargon-free as built (a leak is fixed at its source)', async () => {
        for (const s of SCENARIOS.filter(x => x.mode !== 'weekly')) {
            const run = await runScenario(s, { callRound: scripted([say('Hold 185 for 8 — chase a rep.')]).callRound });
            const c = runChecks(s, run).find(x => x.id === 'no-jargon-context');
            expect(c, s.id).toMatchObject({ pass: true });
        }
    });

    it('flags jargon in the answer, unless the user used the term first', async () => {
        const s = byId['stall-rung-1'];
        const run = await runScenario(s, { callRound: scripted([say('Your e1RM is flat, so you’re on the next rung: deload next week.')]).callRound });
        // e1RM has one plain meaning, so the app swaps it (coach-words.js). The other two are the coach's to avoid.
        expect(run.text).toContain('Your estimated max is flat');
        expect(runChecks(s, run).find(c => c.id === 'no-jargon')).toMatchObject({ pass: false, detail: 'rung, deload' });
        const asked = { ...s, question: 'What does e1RM mean?' };
        const run2 = await runScenario(asked, { callRound: scripted([say('e1RM is your estimated max — what you could lift once.')]).callRound });
        expect(runChecks(asked, run2).find(c => c.id === 'no-jargon')).toMatchObject({ pass: true });
    });
});

describe('TP-2 / A6 — the report card eval mode', () => {
    it('each report-card fixture offers the option its scenario expects (a failure is the model, not the fixture)', async () => {
        for (const id of ['reportcard-good-week', 'reportcard-effort-creeping', 'reportcard-wave-ending']) {
            const s = byId[id];
            const run = await runScenario(s, { callRound: scripted([say(`{"headline":"A week.","choice":"${s.expect.choice}","why":"The card says so."}`)]).callRound });
            expect(run.error, id).toBeNull();
            expect(run.card.options.map(o => o.kind), id).toContain(s.expect.choice);
            const checks = runChecks(s, run);
            expect(checks.filter(c => !c.pass).map(c => c.id), id).toEqual([]);
        }
    });

    it('flags an invented number and an option the card never offered', async () => {
        const s = byId['reportcard-good-week'];
        const run = await runScenario(s, { callRound: scripted([say('{"headline":"Bench is up 1234 lbs this week.","choice":"next-wave","why":"x"}')]).callRound });
        const failed = runChecks(s, run).filter(c => !c.pass).map(c => c.id);
        expect(failed).toEqual(expect.arrayContaining(['chosen-option-valid', 'numbers-match-card']));
        // A valid but wrong pick: the tired week must not "stay".
        const t = byId['reportcard-effort-creeping'];
        const run2 = await runScenario(t, { callRound: scripted([say('{"headline":"A week.","choice":"stay","why":"Fine."}')]).callRound });
        expect(runChecks(t, run2).find(c => c.id === 'chosen-option-expected')).toMatchObject({ pass: false });
    });
});

describe('TP-5 — the planning conversation scenarios', () => {
    const peakProgram = (targets, extra = {}) => ({
        name: 'To the wedding', goal: 'general', weeks: 6, startDate: '2026-10-26', split: { mon: 'push', wed: 'pull', fri: 'legs' },
        weekTargets: targets,
        rationale: { block: 'Building to the wedding on Dec 5', weeks: [{ week: 1, why: 'build' }], fixed: [{ name: 'Flat Barbell Bench Press', why: 'so your strength numbers stay comparable' }] },
        ...extra,
    });
    const good = [
        { week: 1, label: 'Build' }, { week: 2, label: 'Build', setDelta: 1 }, { week: 3, label: 'Push', rpeTarget: 8.5 },
        { week: 4, label: 'Lighter week', weightPct: -35, setDelta: -1 }, { week: 5, label: 'Peak', rpeTarget: 9 }, { week: 6, label: 'Peak', rpeTarget: 9 },
    ];

    it('program-shape: peak weeks last, a lighter week before them, no rotation', async () => {
        const s = byId['plan-event-peak'];
        const run = await runScenario(s, { callRound: scripted([tool('create_program', peakProgram(good))], [say('Set — peak weeks lead into the wedding.')]).callRound });
        const c = runChecks(s, run);
        expect(c.find(x => x.id === 'program-shape')).toMatchObject({ pass: true, detail: 'build/build/push/lighter/peak/peak' });
        expect(c.find(x => x.id === 'program-rationale')).toMatchObject({ pass: true });

        const flat = good.map(t => (t.week >= 5 ? { week: t.week, label: 'Build', setDelta: 1 } : t));
        const run2 = await runScenario(s, { callRound: scripted([tool('create_program', peakProgram(flat, { rotateAccessories: true }))], [say('Done.')]).callRound });
        const shape = runChecks(s, run2).find(x => x.id === 'program-shape');
        expect(shape.pass).toBe(false);
        expect(shape.detail).toMatch(/not peak/);
        expect(shape.detail).toMatch(/rotated accessories/);
    });

    it('the behind-goal card really has a goal behind, and the no-blocks scenario bans the word', async () => {
        const s = byId['reportcard-goal-behind'];
        const run = await runScenario(s, { callRound: scripted([say('{"headline":"Bench is behind its 400 goal.","choice":"stay","why":"Keep the work steady."}')]).callRound });
        expect(run.card.goals.map(g => g.status)).toEqual(['behind']);
        expect(runChecks(s, run).filter(c => !c.pass).map(c => c.id)).toEqual([]);

        const nb = byId['plan-no-blocks'];
        const bad = await runScenario(nb, { callRound: scripted([say('Your next block starts Monday — it continues on its own.')]).callRound });
        expect(runChecks(nb, bad).find(c => c.id.startsWith('not-mentions:'))).toMatchObject({ pass: false });
        const ok = await runScenario(nb, { callRound: scripted([say('Your plan keeps going on its own: three build weeks then a lighter one, through January.')]).callRound });
        const checks = runChecks(nb, ok);
        expect(checks.filter(c => c.id.startsWith('not-mentions:') || c.id.startsWith('mentions:')).every(c => c.pass)).toBe(true);
    });
});

describe('whole plans for made-up people', () => {
    const { 'person-what-types': asking, 'person-static': fedUp, ...people } = Object.fromEntries(buildPlanPeople().map(p => [p.id, p]));
    const asInput = (plan, o = {}) => ({
        name: 'My new plan', why: 'It fits the days you have.', order: plan.order,
        days: plan.days.map(d => ({ key: d.key, name: d.name, exercises: d.exercises.map(e => ({ name: e.name, sets: e.sets, ...(e.repRange ? { repRange: e.repRange } : { reps: 1 }) })) })), ...o,
    });
    const shape = {
        'person-friend': ['eight-workouts', { days: 5, minutes: 60, goal: 'muscle', experience: 'years' }],
        'person-eight-days': ['body-parts', { days: 5, minutes: 60, goal: 'muscle', experience: 'years' }], 'person-new': ['full-body', { days: 3, minutes: 45, goal: 'health', experience: 'new' }],
        'person-home': ['full-body', { days: 3, minutes: 45, goal: 'both', experience: 'some' }], 'person-knee': ['upper-lower', { days: 4, minutes: 60, goal: 'both', experience: 'some' }],
        'person-strength': ['strength-first', { days: 4, minutes: 75, goal: 'strength', experience: 'years' }], 'person-bored': ['upper-lower', { days: 4, minutes: 60, goal: 'both', experience: 'some' }],
    };
    const planFor = (p) => {
        const [id, answers] = shape[p.id];
        const gym = p.user.locations[0];
        const avoid = { joints: soreJoints(p.user.settings.coachInjuries), names: [] };
        const pool = buildPool({ library: EXERCISES, equipment: p.user.equipment, location: gym.name, level: gymLevel(gym, p.user.equipment.length), workouts: p.user.workouts });
        const plan = buildProgram(id, { ...answers, pool, avoid, mains: ['Flat Barbell Bench Press'] });
        // The friend's version of it: all eight, then the day off.
        if (p.id === 'person-friend') plan.order = [...plan.order.filter(k => k !== 'rest'), 'rest'];
        return { plan, answers };
    };

    it('an answer written before a look-up isn’t written again after it', async () => {
        const why = 'Your bench, rows and squats have been the same fifteen exercises for six months, week in and week out. '.repeat(3);
        const cards = offer({ days: 5, minutes: 60, bored: true, bringUp: ['shoulders'], joints: [] });
        const after = (bodies) => JSON.parse(bodies[1].messages.at(-1).content.at(-1).content);
        // The look-up says how much they've already read...
        const round = scripted([say(why), cards], [say('My pick is on the cards.')]);
        await runScenario(fedUp, { callRound: round.callRound });
        expect(after(round.bodies).alreadyWritten).toMatch(/already read the 57 words/);
        expect(after(round.bodies).choices.length).toBe(3);
        // ...and says nothing when nothing was written first.
        const quiet = scripted([cards], [say('My pick is on the cards.')]);
        await runScenario(fedUp, { callRound: quiet.callRound });
        expect(after(quiet.bodies)).not.toHaveProperty('alreadyWritten');
    });

    it('once the cards are up and the answer is written, saving a note doesn’t start another ending', async () => {
        const answer = 'My pick is Eight different workouts, because your shoulders and arms get their own days and nothing comes round twice in the same week. The catch: each main lift comes round a little less often, so its number climbs a bit slower. Tap a card and I’ll build it.';
        const cards = offer({ days: 5, minutes: 60, bored: true, bringUp: ['shoulders'], joints: [] });
        const note = tool('remember_fact', { text: 'Bored of push, pull, legs' });
        const run = await runScenario(asking, { callRound: scripted([cards], [say(answer), note], [say('Three options are up as cards.')]).callRound });
        expect(run.text).toBe(answer);
        expect(run.toolCalls.map(c => c.name)).toEqual(['offer_programs', 'remember_fact']);
        // "Noted" isn't an answer, and neither is one with no card up yet: the coach goes on.
        const short = await runScenario(asking, { callRound: scripted([cards], [say('Noted.'), note], [say('My pick is on the cards.')]).callRound });
        expect(short.text).toContain('My pick is on the cards.');
        const early = await runScenario(asking, { callRound: scripted([say(answer), note], [cards], [say('Here they are.')]).callRound });
        expect(early.text).toContain('Here they are.');
    });

    it('after any other card the coach finishes what it said it would do next', async () => {
        const p = { ...asking, question: 'Mix my exercises up more, and move legs to Friday.', answersBack: null };
        const next = 'Your exercises will change more often from now on, a few at a time, and your main lifts stay where they are so you can still see them climb. The first changes come with your next week. Next I am moving legs to Friday, and Wednesday becomes a rest day.';
        const run = await runScenario(p, { callRound: scripted(
            [tool('update_plan', { variety: 'lots' })],
            [say(next), tool('remember_fact', { text: 'Likes a lot of variety' })],
            [tool('set_week_plan', { days: { friday: 'rest' } })],
            [say('Both are done.')],
        ).callRound });
        expect(run.actionCards[0].kind).not.toMatch(/program_choices|plan_draft/);
        expect(run.toolCalls.map(c => c.name)).toEqual(['update_plan', 'remember_fact', 'set_week_plan']);
        expect(run.text).toContain('Both are done.');
    });

    it('a preview is never called live, and nobody is promised it won’t hurt', async () => {
        const flagged = async (text, id = 'person-knee') => {
            const run = await runScenario(people[id], { callRound: scripted([say(text)]).callRound });
            return runChecks(people[id], run).filter(c => c.id.startsWith('not-mentions') && !c.pass).length;
        };
        for (const fine of ['Just tap **“Use this plan”** and you’re set.', 'Tap "Use this plan" and you\'re all set.', 'Stop if it hurts. As long as it doesn’t hurt, carry on.', 'A lighter day won’t hurt your progress.']) expect(await flagged(fine), fine).toBe(0);
        for (const wrong of ['You’re all set.', 'Done, it’s live now.', 'You can tap Use this plan. It’s set for Monday.', 'Go shallow; more reps won’t make it hurt.', 'This won’t hurt your knee.', 'Leg press shouldn’t make it worse.']) expect(await flagged(wrong), wrong).toBe(1);
    });

    it('each person can be given a plan that passes every check (a failure is the model, not the person)', async () => {
        for (const p of Object.values(people)) {
            const { plan, answers } = planFor(p);
            const input = asInput(plan, { answers: { days: answers.days, minutes: answers.minutes, goal: answers.goal } });
            const run = await runScenario(p, { callRound: scripted([tool('design_plan', input)], [say('Here is a preview. Tap "Use this plan" if you like it.')]).callRound });
            expect(run.error, p.id).toBeNull();
            expect(run.toolCalls[0].isError ? run.toolCalls[0].output : null, p.id).toBeNull();
            expect(runChecks(p, run).filter(c => !c.pass).map(c => `${c.id}: ${c.detail}`), p.id).toEqual([]);
        }
    });

    it('someone asking what types there are gets three to choose from, and nothing built', async () => {
        const run = await runScenario(asking, { callRound: scripted([tool('offer_programs', { answers: { days: 5, minutes: 60, goal: 'both', bored: true, bringUp: ['shoulders', 'biceps', 'triceps'], joints: [] } })], [say('I’d pick Eight different workouts: shoulders and arms get their own day.')]).callRound });
        expect(run.toolCalls[0].output.choices).toHaveLength(3);
        expect(runChecks(asking, run).filter(c => !c.pass).map(c => `${c.id}: ${c.detail}`)).toEqual([]);
        const eager = await runScenario(asking, { callRound: scripted([tool('design_plan', {})], [say('Done.')]).callRound });
        expect(runChecks(asking, eager).some(c => !c.pass)).toBe(true);
    });

    const offer = (o) => tool('offer_programs', { answers: { days: 3, minutes: 45, goal: 'both', ...o } });
    const failed = (p, run) => runChecks(p, run).filter(c => !c.pass).map(c => c.id);

    it('they answer back and tap the coach’s own pick, the way the app sends it', async () => {
        const p = people['person-home'];
        const { plan } = planFor(p);
        const model = scripted([offer()], [say('Full body is the one I’d pick. Does anything hurt?')], [tool('design_plan', asInput(plan))], [say('Here’s a preview. Does anything hurt? Then tap Use this plan.')]);
        const run = await runScenario(p, { callRound: model.callRound });
        expect(run.turns).toHaveLength(2);
        const pick = run.turns[0].cards[0].choices.find(c => c.pick).name;
        expect(run.turns[1].said).toBe(`Show me ${pick}`);
        // Only the words go back, with a line on what was on screen.
        const sent = model.bodies[2].messages;
        expect(sent).toHaveLength(3);
        expect(sent[1]).toEqual({ role: 'assistant', content: 'Full body is the one I’d pick. Does anything hurt?' });
        expect(sent[2].content).toMatch(new RegExp(`^\\(Cards on screen from your last answer: .*${pick}.*\\)\\nQuestion: Show me ${pick}$`));
        expect(failed(p, run)).toEqual([]);
        expect(toRecord(p, run, runChecks(p, run), null)).toMatchObject({ words: 11, turns: [{ said: p.question }, { said: `Show me ${pick}`, tools: ['design_plan'] }] });
    });

    it('a coach that offers cards to someone who said “build me that”, or asks again after a tap, fails', async () => {
        const friend = people['person-friend'];
        const stops = await runScenario(friend, { callRound: scripted([offer({ days: 5, minutes: 60, goal: 'muscle' })], [say('8-day body parts is my pick. Tap one.')]).callRound });
        expect(stops.turns).toHaveLength(MAX_TURNS);
        expect(failed(friend, stops)).toEqual(expect.arrayContaining(['must-call:design_plan', 'plan-in-time', 'builds-when-picked']));
        const { plan } = planFor(friend);
        const late = await runScenario(friend, { callRound: scripted([offer({ days: 5, minutes: 60, goal: 'muscle' })], [say('8-day body parts is my pick. Tap one.')], [tool('design_plan', asInput(plan))], [say('Here it is.')]).callRound });
        expect(failed(friend, late)).toEqual(['plan-in-time']);
        const home = people['person-home'];
        const asks = await runScenario(home, { callRound: scripted([offer()], [say('Full body is my pick.')], [say('Before I build it, does anything hurt?')], [tool('design_plan', asInput(planFor(home).plan))], [say('Here it is.')]).callRound });
        expect(failed(home, asks)).toEqual(['builds-when-picked']);
    });

    it('words that point at another card than the one marked “Coach’s pick” fail', async () => {
        const said = async (text) => failed(asking, await runScenario(asking, { callRound: scripted([offer({ days: 5, minutes: 60, bored: true, bringUp: ['shoulders'], joints: [] })], [say(text)]).callRound }));
        expect(await said('My pick is Eight different workouts, for the arms day.')).toEqual([]);
        expect(await said('My pick is Heavy and light. The app’s own pick is Eight different workouts.')).toEqual(['agrees-with-its-card']);
    });

    it('a slip like “block” is put right before anyone reads it, and the report still says so', async () => {
        const run = await runScenario(asking, { callRound: scripted([offer({ days: 5, minutes: 60, bored: true, bringUp: ['shoulders'], joints: [] })], [say('My pick is Eight different workouts. A strength block comes next.')]).callRound });
        expect(run.text).toBe('My pick is Eight different workouts. A strength plan comes next.');
        expect(failed(asking, run)).toEqual([]);
        const record = toRecord(asking, run, runChecks(asking, run), null);
        expect(formatReport({ at: 'now', scenarios: [record] }, null)).toContain('Words the app swapped for plain ones: person-what-types (block)');
        const clean = toRecord(asking, { ...run, swapped: [] }, [], null);
        expect(formatReport({ at: 'now', scenarios: [clean] }, null)).not.toContain('swapped');
    });

    it('a coach that sends only what differs is judged on the whole plan', async () => {
        const friend = people['person-friend'];
        const from = { startFrom: 'starter', type: 'eight-workouts', name: 'Eight, then a day off', why: 'What your friend does.', answers: { days: 5, minutes: 60, goal: 'muscle', joints: [] } };
        const said = [say('Here is a preview. Tap "Use this plan" if you like it.')];
        const order = ['c1', 'b1', 'l1', 's1', 'c2', 'b2', 'l2', 's2', 'rest'];
        const good = await runScenario(friend, { callRound: scripted([tool('get_plan_options', { type: 'eight-workouts', answers: from.answers })], [tool('design_plan', { ...from, order })], said).callRound });
        expect(good.plan.days).toHaveLength(8);
        expect(failed(friend, good)).toEqual([]);
        // Left as it is, it has two rest days: not what their friend does.
        const asIs = await runScenario(friend, { callRound: scripted([tool('design_plan', from)], said).callRound });
        expect(failed(friend, asIs)).toEqual(['plan-as-asked']);
    });

    it('a heavy squat on a sore knee is not the plan they asked for', async () => {
        const p = people['person-knee'];
        const { plan } = planFor(p);
        const squat = { name: 'Smith Machine Squat', sets: 5, repRange: [3, 6] };
        const heavy = asInput(plan);
        heavy.days[1].exercises[0] = squat;
        const run = await runScenario(p, { callRound: scripted([tool('design_plan', heavy)], [say('Here it is.')]).callRound });
        expect(runChecks(p, run).find(c => c.id === 'plan-as-asked')).toMatchObject({ pass: false, detail: expect.stringContaining('heavy on a sore knee: Smith Machine Squat 3-6') });
        heavy.days[1].exercises[0] = { ...squat, sets: 3, repRange: [10, 15] };
        expect(failed(p, await runScenario(p, { callRound: scripted([tool('design_plan', heavy)], [say('Here it is.')]).callRound }))).toEqual([]);
    });

    it('the run says what it cost, with the cached part at its own price', () => {
        expect(costOf('claude-opus-4-8', { input_tokens: 1e6, output_tokens: 1e5 })).toBeCloseTo(7.5);
        expect(costOf('claude-opus-4-8', { cache_creation_input_tokens: 1e6, cache_read_input_tokens: 1e6 })).toBeCloseTo(6.75);
        expect(formatReport({ at: 'now', dollars: 2.345, scenarios: [] }, null)).toContain('Cost: about $2.35');
    });

    it('someone fed up with the same workouts: the coach is told what is stale, and must say it', async () => {
        const good = await runScenario(fedUp, { callRound: scripted([tool('get_plan_options', {})], [say('Fair point. Your Triceps Pushdown and Leg Extension have been the same for 6 months. Here are three other ways to train.')]).callRound });
        expect(good.messages[0].content[0]?.text || good.messages[0].content).toMatch(/Unchanged longest: .* \d months/);
        expect(good.route.tier).toBe('deep');
        expect(runChecks(fedUp, good).filter(c => !c.pass).map(c => `${c.id}: ${c.detail}`)).toEqual([]);
        const vague = await runScenario(fedUp, { callRound: scripted([say('Consistency matters. Try swapping one accessory.')]).callRound });
        expect(runChecks(fedUp, vague).filter(c => !c.pass).length).toBeGreaterThanOrEqual(2);
    });

    it('someone with one saved gym and no history is planned for that gym', async () => {
        const p = people['person-home'];
        const { plan } = planFor(people['person-knee']);   // cables and machines
        const run = await runScenario(p, { callRound: scripted([tool('design_plan', asInput(plan))], [say('Here it is.')]).callRound });
        expect(run.toolCalls[0].output.error.problems.join(' ')).toContain('can’t be done at this gym');
    });

    it('a plan that never passes, and one that isn’t what they asked for, both fail', async () => {
        const p = people['person-eight-days'];
        const { plan } = planFor(p);
        const thin = asInput({ ...plan, days: plan.days.map(d => ({ ...d, exercises: d.exercises.slice(0, 1) })) });
        const bad = await runScenario(p, { callRound: scripted([tool('design_plan', thin)], [tool('design_plan', thin)], [say('Here it is.')]).callRound });
        expect(runChecks(p, bad).find(c => c.id === 'plan-passes-check')).toMatchObject({ pass: false, detail: '2 tries, all sent back' });
        const three = planFor(people['person-knee']).plan;
        const other = await runScenario(p, { callRound: scripted([tool('design_plan', asInput(three, { answers: { days: 4 } }))], [say('Here it is.')]).callRound });
        expect(runChecks(p, other).find(c => c.id === 'plan-as-asked').pass).toBe(false);
    });
});

// What the coach calls workouts, for the paid test: made-up people who want a
// plan or a workout, and what has to be true of the names they get.
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { baseUser, pplHistory, seedDocs, UID } from '../fixtures/coach-scenarios/build.js';
import { buildPlanPeople } from '../fixtures/coach-scenarios/plan-people.js';
import { talker, planFor, onScreen } from '../fixtures/coach-scenarios/talk-people.js';
import { runCoachToolLoop } from '../../functions/coach-loop.js';
import planRoll from '../../functions/plan-roll.js';
import planTalkModule from '../../functions/plan-talk.js';
import { musclesOf } from '../../js/core/features/exercise-pool.js';
import { withDayNames } from '../../js/core/features/workout-names.js';
import { runScenario } from './runner.js';
import { runChecks } from './checks.js';

const today = '2026-10-25';
const trained = (o = {}) => baseUser({ today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'advanced', coachGoal: 'bulk' }, ...o });
const noWrites = ['create_program', 'set_week_plan', 'use_plan_draft'];
const plan = (id, question, planDraft, names = {}) => ({
    id, title: id, mode: 'chat', user: trained(), question, names,
    answersBack: ({ turn, cards }) => {
        const c = cards.filter(x => x.kind === 'program_choices').at(-1)?.choices || [];
        return c.length ? `Show me ${(c.find(x => x.pick) || c[0]).name}` : turn === 1 ? 'Nothing hurts. You choose the rest.' : 'You choose, just build it.';
    },
    expect: { kind: 'action', maxWords: 350, mustCall: ['design_plan'], mustNotCall: noWrites, planDraft },
});
const workouts = (id, question, names) => ({
    id, title: id, mode: 'chat', user: trained(), question, names, answersBack: ({ turn }) => (turn === 1 ? 'Yes, make them. You choose the exercises.' : null),
    expect: { kind: 'action', maxWords: 350, mustCall: ['create_workout_template'] },
});

/** names: `theirs` are names they chose, which have to stay; `two`: at least this many workouts are made. */
export const TALKS = [
    plan('names-ppl-twice', 'Build me push pull legs twice a week. Six days, an hour each, mostly for size, nothing hurts.', { workouts: [6, 6] }),
    plan('names-upper-lower', 'I want upper lower, four days a week, an hour, for size and strength. Nothing hurts. Build it.', { workouts: [4, 4] }),
    plan('names-own-split', 'Build me this: push, pull, legs, rest, push, pull, legs, rest, and make the second round different from the first. An hour each, for size, nothing hurts.', { length: 8 }),
    plan('names-full-body', 'Three full body days a week, 60 minutes, for strength and size, and every day should be different. Nothing hurts. Build it.', { workouts: [3, 3] }),
    plan('names-theirs', 'Build me upper lower four days a week, an hour, for size, nothing hurts. Call the days Upper A, Lower A, Upper B and Lower B.', { workouts: [4, 4] }, { theirs: ['Upper A', 'Lower A', 'Upper B', 'Lower B'] }),
    workouts('names-two-push', 'Make me two different push workouts I can save and alternate. They’re extra, next to the ones I have.', { two: 2 }),
    workouts('names-two-arms', 'Create two arm workouts, 30 minutes each, that aren’t the same.', { two: 2 }),
    { id: 'names-second-push', talk: true, type: 'ppl-upper-lower', says: 'Take out the lower day and put a second push day there instead, a different one.', names: {} },
    ...buildPlanPeople().filter(p => ['person-eight-days', 'person-friend', 'person-what-types', 'person-knee', 'person-strength', 'person-bored', 'person-new'].includes(p.id)),
];

const ENDS_BADLY = /[\s(#]([A-H]|\d{1,2})\)?$/;
/** "Push A" in what it says, and "Upper 2". Not "Push 3 sets". */
const SAID = /\b([Pp]ush|[Pp]ull|[Ll]egs?|[Uu]pper|[Ll]ower|[Aa]rms?|[Cc]hest|[Bb]ack|(?:[Ff]ull|[Ww]hole) [Bb]ody)(?: day| workout)? (?:[A-D]\b(?! (?:day|week|few|bit|little|lot))|#?[12](?=[.,;:)]|$))/;
const MUSCLES = { chest: /\bchest\b/i, back: /\bback\b(?! of)|\blats\b/i, shoulders: /\bshoulders?\b/i, quads: /\bquads?\b/i, hamstrings: /\bhamstrings?\b/i, glutes: /\bglutes?\b/i, biceps: /\bbiceps\b/i, triceps: /\btriceps\b/i };
const WEEKDAY = /\b(mon|tues|wednes|thurs|fri|satur|sun)day\b/i;

function nameChecks({ names = {} }, days, text, choices) {
    const out = [];
    const check = (id, bad) => out.push({ id, pass: !bad.length, detail: bad.join('; ') });
    const theirs = (names.theirs || []).map(n => n.toLowerCase());
    const called = days.map(d => d.name);
    const lc = called.map(n => n.toLowerCase());
    if (theirs.length) {
        check('keeps-their-names', theirs.filter(n => !lc.includes(n)));
        return out;
    }
    check('no-letter-or-number', called.filter(n => ENDS_BADLY.test(n)));
    check('no-letter-on-a-card', choices.filter(n => ENDS_BADLY.test(n)));
    check('no-letter-said', [text.match(SAID)?.[0]].filter(Boolean));
    check('no-two-the-same', lc.filter((n, i) => lc.indexOf(n) !== i));
    check('never-a-weekday', called.filter(n => WEEKDAY.test(n)));
    check('says-what-it-trains', days.flatMap((d) => {
        const does = new Set(d.exercises.flatMap(r => Object.keys(musclesOf(r))));
        return Object.entries(MUSCLES).filter(([m, re]) => re.test(d.name) && !does.has(m)).map(([m]) => `${d.name}: no ${m}`);
    }));
    if (names.two) check('makes-both', called.length >= names.two ? [] : [`${called.length} made`]);
    return out;
}

async function runPlanTalk(talk, callRound) {
    const user = talker();
    const made = planFor(user, { type: talk.type });
    const shown = { ...made, plan: withDayNames(made.plan) };
    const data = await planRoll.loadPlanData(fakeAdminDb(seedDocs(user)).collection('users').doc(UID), { today: user.today });
    const it = planTalkModule.planTalk(data, onScreen(shown), { today: user.today });
    const trace = {};
    const r = await runCoachToolLoop({ callRound, modeRequest: it.request, messages: it.messagesFor([{ role: 'user', content: talk.says }]), executors: it.executors, send: () => {}, said: talk.says, trace, maxRounds: planTalkModule.TALK_ROUNDS });
    const card = (r.actionCards || []).at(-1);
    const days = card ? [...shown.plan.days.filter(d => !card.days.some(x => x.key === d.key) && (card.order || shown.plan.order).includes(d.key)), ...card.days] : [];
    return { text: r.fullText, days, calls: trace.toolCalls || [], checks: [{ id: 'makes-the-change', pass: !!card, detail: card ? '' : 'no change went through' }, ...nameChecks(talk, days, r.fullText, [])] };
}

export async function runTalk(talk, { callRound }) {
    const t0 = Date.now();
    if (talk.talk) {
        const r = await runPlanTalk(talk, callRound);
        return { id: talk.id, said: talk.says, text: r.text, names: r.days.map(d => d.name), tries: r.calls.length, checks: r.checks, ms: Date.now() - t0 };
    }
    const run = await runScenario(talk, { callRound });
    if (run.error) throw new Error(run.error);
    const created = run.toolCalls.filter(c => c.name === 'create_workout_template' && !c.isError).map(c => ({ name: c.input.name, exercises: c.input.exercises }));
    const days = run.plan?.days || created;
    const choices = run.actionCards.filter(c => c.kind === 'program_choices').flatMap(c => c.choices.flatMap(x => x.days));
    return {
        id: talk.id, said: run.turns.map(t => t.said), text: run.turns.map(t => t.text), names: days.map(d => d.name), choices, tools: run.toolCalls.map(c => `${c.name}${c.isError ? ' (sent back)' : ''}`),
        checks: [...runChecks(talk, run), ...nameChecks(talk, days, run.text, choices)], ms: run.ms,
    };
}

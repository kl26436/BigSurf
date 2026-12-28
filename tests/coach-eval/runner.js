// Coach eval runner (AP-20c): one scenario through the PRODUCTION coach —
// same prompts and model per tier (functions/coach-prompts.js), same tool
// loop (functions/coach-loop.js), same executors (functions/coach-tools.js) —
// against the in-memory Firestore stand-in seeded from the scenario. Only
// the transport differs: buffered Messages API calls instead of SSE.

import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { seedDocs, chatMessages, liveMessages, UID } from '../fixtures/coach-scenarios/build.js';
import { makeToolExecutors } from '../../functions/coach-tools.js';
import { buildModeRequest, memoryBlockFor } from '../../functions/coach-prompts.js';
import { runCoachToolLoop, withPromptCaching } from '../../functions/coach-loop.js';
import { cardsLine } from '../../js/core/features/coach-context.js';
import { routeCoachTurn } from '../../functions/coach-routing.js';
import { buildGraderRequest, parseGrade } from './grader.js';
import { buildWeeklyReviewRequest } from '../../functions/weekly-review.js';
import planFreshen from '../../functions/plan-freshen.js';
import reportCardRequest from '../../functions/report-card-request.js';
import { parseReportCardReply } from '../../functions/report-card.js';
import planRoll from '../../functions/plan-roll.js';

const API = 'https://api.anthropic.com/v1/messages';

/** The longest a made-up person keeps talking: questions, a choice, a plan. */
export const MAX_TURNS = 3;

/** Dollars per million tokens, in and out. Writing the cache costs a quarter more than plain input, reading it a tenth. */
const PRICES = [[/opus/, 5, 25], [/sonnet/, 2, 10], [/haiku/, 1, 5]];
export function costOf(model, u = {}) {
    const [, dollarsIn, dollarsOut] = PRICES.find(([re]) => re.test(model)) || PRICES[0];
    const input = (u.input_tokens || 0) + 1.25 * (u.cache_creation_input_tokens || 0) + 0.1 * (u.cache_read_input_tokens || 0);
    return (input * dollarsIn + (u.output_tokens || 0) * dollarsOut) / 1e6;
}

/** A buffered Messages API round in the shape the loop expects. `spent.dollars` adds up what the run cost, roughly. */
export function anthropicRound(apiKey, spent = {}) {
    return async (body) => {
        const r = await fetch(API, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
            body: JSON.stringify(body),
        });
        if (!r.ok) throw new Error(`Claude API ${r.status}: ${(await r.text().catch(() => '')).slice(0, 300)}`);
        const j = await r.json();
        spent.dollars = (spent.dollars || 0) + costOf(body.model, j.usage);
        return {
            blocks: j.content || [],
            stopReason: j.stop_reason,
            usage: { inputTokens: j.usage?.input_tokens || 0, outputTokens: j.usage?.output_tokens || 0 },
        };
    };
}

/**
 * One question and its answer, or a conversation: with `scenario.answersBack`
 * the made-up person replies until there's a plan to look at, the way the app
 * sends it. Only the words go back, plus which cards were on screen.
 * @param {object} scenario - from buildScenarios(). `answersBack({ turn, cards })` returns what they say next, or null
 * @param {object} opts
 * @param {Function} opts.callRound - (body) => {blocks, stopReason, usage}; anthropicRound(key) or a fake
 * @param {string} [opts.model] - override the tier's model (cheap runs)
 */
export async function runScenario(scenario, { callRound, model = null } = {}) {
    if (scenario.mode === 'weekly') return runWeeklyReview(scenario, { callRound, model });
    if (scenario.mode === 'reportcard') return runReportCard(scenario, { callRound, model });
    const { user, mode, question } = scenario;
    const isLive = mode === 'live';
    const db = fakeAdminDb(seedDocs(user, { live: scenario.live }));
    const messages = isLive ? liveMessages(user, scenario.live, question) : chatMessages(user, question);
    const events = [];
    const turns = [];
    let said = question;
    let sent = messages;
    let error = null;
    do {
        // Each message is a request of its own, as in coachChatStream: fresh tools, what's remembered by now, its own route.
        const executors = makeToolExecutors({ db, userId: UID, source: isLive ? 'live' : 'chat', unit: user.unit, today: user.today });
        const remembered = (await db.doc(`users/${UID}/preferences/coachMemory`).get()).data()?.facts || [];
        const route = routeCoachTurn({ question: said, isLive });
        const modeRequest = buildModeRequest({ isLive, route, memoryBlock: memoryBlockFor(remembered) });
        if (model) modeRequest.model = model;
        const trace = {};
        const t0 = Date.now();
        let result = { fullText: '', usage: {}, actionCards: [], proposals: [] };
        try {
            result = await runCoachToolLoop({
                callRound, modeRequest, messages: withPromptCaching(sent), executors,
                send: (ev) => events.push(ev), said, trace,
            });
        } catch (e) {
            error = e.message || String(e);
        }
        const turn = {
            said, text: result.fullText, swapped: result.swapped || [], route, model: modeRequest.model, toolCalls: trace.toolCalls || [], cards: result.actionCards || [],
            proposals: result.proposals || [], rounds: trace.rounds || 0, stopReason: trace.stopReason || null, usage: result.usage || {}, ms: Date.now() - t0,
        };
        turns.push(turn);
        const planned = turn.toolCalls.some(c => c.name === 'design_plan' && !c.isError);
        const over = error || planned || turns.length === MAX_TURNS;
        said = over ? null : scenario.answersBack?.({ turn: turns.length, cards: turn.cards }) || null;
        if (said) {
            const onScreen = cardsLine(turn.cards);
            sent = [...sent, { role: 'assistant', content: turn.text }, { role: 'user', content: onScreen ? `${onScreen}\nQuestion: ${said}` : said }]
                .filter(m => m.content);
        }
    } while (said);
    const all = (key) => turns.flatMap(t => t[key]);
    // The plan as saved, since the coach may send only what it changed.
    const made = all('toolCalls').filter(c => c.name === 'design_plan' && !c.isError).at(-1);
    const plan = made ? (await db.doc(`users/${UID}/planDrafts/${made.output.draftId}`).get()).data() || null : null;
    const sum = (pick) => turns.reduce((n, t) => n + (pick(t) || 0), 0);
    return {
        id: scenario.id, mode, route: turns[0].route, model: turns[0].model,
        messages, contextChars: messages[0].content.length, turns,
        text: turns.map(t => t.text).filter(Boolean).join('\n\n'), toolCalls: all('toolCalls'), proposals: all('proposals'),
        actionCards: all('cards'), writes: db.writes, events, plan, swapped: all('swapped'),
        rounds: sum(t => t.rounds), stopReason: turns.at(-1).stopReason,
        usage: { inputTokens: sum(t => t.usage.inputTokens), outputTokens: sum(t => t.usage.outputTokens) }, ms: sum(t => t.ms), error,
    };
}

/** Grade one run with the rubric model; null when the grader's reply won't parse. */
export async function gradeRun(scenario, run, { apiKey, model }) {
    const body = buildGraderRequest(scenario, run, { model });
    const round = await anthropicRound(apiKey)(body);
    return parseGrade(round.blocks.filter(b => b.type === 'text').map(b => b.text).join(''));
}

/**
 * TP-2 / A6 — the Sunday report card: the production request builder over the
 * seeded data (clock = the scenario's Sunday 19:30 Chicago), one API round,
 * the reply parsed the way the job parses it. `text` is the narrative + why
 * (what the user reads from the model); `card` / `chosen` feed the checks.
 */
async function runReportCard(scenario, { callRound, model = null }) {
    const { user } = scenario;
    const db = fakeAdminDb(seedDocs(user));
    const t0 = Date.now();
    const now = new Date(`${user.today}T19:30:00-05:00`);
    // TP-3 — the Sunday job rolls the plan before it builds the card.
    await planRoll.rollPlanForUser(db.collection('users').doc(UID), { now });
    await planFreshen.weeklyPlanUpkeep(db.collection('users').doc(UID), { now });
    const built = await reportCardRequest.buildReportCardRequest(db.collection('users').doc(UID), { force: true, now });
    // The roll is the job's write, not the model's: count only what follows.
    const writesBefore = db.writes.length;
    const base = { id: scenario.id, mode: 'reportcard', route: { tier: 'reportcard', reason: 'Sunday report card' }, toolCalls: [], proposals: [], actionCards: [], events: [], rounds: 0 };
    if (built.status) return { ...base, model: null, messages: [{ role: 'user', content: '' }], contextChars: 0, text: '', writes: db.writes, usage: {}, ms: 0, error: `card skipped: ${built.status}` };
    const request = model ? { ...built.request, model } : built.request;
    let raw = '';
    let usage = {};
    let error = null;
    try {
        const round = await callRound(request);
        raw = (round.blocks || []).filter(b => b.type === 'text').map(b => b.text).join('');
        usage = round.usage;
    } catch (e) {
        error = e.message || String(e);
    }
    const reply = parseReportCardReply(raw, built.card);
    return {
        ...base, model: request.model, messages: request.messages, contextChars: request.messages[0].content.length,
        text: [reply.narrative, reply.why].filter(Boolean).join(' '), raw, card: built.card, chosen: reply.chosen, fallback: reply.fallback,
        writes: db.writes.slice(writesBefore), rounds: 1, stopReason: null, usage, ms: Date.now() - t0, error,
    };
}

/**
 * AU-4 — the weekly review: built by functions/weekly-review.js from the
 * seeded data (clock pinned to the scenario's today), one API round, no tools.
 */
async function runWeeklyReview(scenario, { callRound, model = null }) {
    const { user } = scenario;
    const db = fakeAdminDb(seedDocs(user));
    const t0 = Date.now();
    const built = await buildWeeklyReviewRequest(db.collection('users').doc(UID), {
        db, force: true, now: new Date(`${user.today}T18:00:00Z`),
    });
    const base = { id: scenario.id, mode: 'weekly', route: { tier: 'weekly', reason: 'weekly review' }, toolCalls: [], proposals: [], actionCards: [], events: [], rounds: 0 };
    if (built.status) return { ...base, model: null, messages: [{ role: 'user', content: '' }], contextChars: 0, text: '', writes: db.writes, usage: {}, ms: 0, error: `review skipped: ${built.status}` };
    const request = model ? { ...built.request, model } : built.request;
    let text = '';
    let usage = {};
    let error = null;
    try {
        const round = await callRound(request);
        text = (round.blocks || []).filter(b => b.type === 'text').map(b => b.text).join('');
        usage = round.usage;
    } catch (e) {
        error = e.message || String(e);
    }
    return {
        ...base, model: request.model, messages: request.messages, contextChars: request.messages[0].content.length,
        text, writes: db.writes, rounds: 1, stopReason: null, usage, ms: Date.now() - t0, error,
    };
}

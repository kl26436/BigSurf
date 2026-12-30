// Moving days with the coach, for the paid test: made-up people, what they say,
// and what has to be true of the answer. Each message is a request of its own,
// as the app sends it, and an offer they take changes their week for the next one.
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { seedDocs, UID, TEMPLATES, GYM } from '../fixtures/coach-scenarios/build.js';
import { onAPlan, ownTalk } from '../fixtures/coach-scenarios/own-plan-people.js';
import { talker } from '../fixtures/coach-scenarios/talk-people.js';
import { runCoachToolLoop } from '../../functions/coach-loop.js';
import planRoll from '../../functions/plan-roll.js';
import planTalkModule from '../../functions/plan-talk.js';
import ownTalkModule from '../../functions/own-plan-talk.js';
import { ownTurns } from '../../js/core/features/own-plan.js';
import { arrange, withMoved } from '../../js/core/features/moved-days.js';
import { keepMoved, realChanges } from '../../js/core/features/move-days.js';

const TODAY = '2026-12-30'; // Wednesday
const ex = (machine, sets, defaultReps, equipment = null) => ({ machine, sets, defaultReps, ...(equipment ? { equipment } : {}) });
const FIVE = [
    { id: 'ua', name: 'Upper A', category: 'Push', exercises: TEMPLATES.push.exercises },
    { id: 'la', name: 'Lower A', category: 'Legs', exercises: TEMPLATES.legs.exercises },
    { id: 'ub', name: 'Upper B', category: 'Pull', exercises: TEMPLATES.pull.exercises },
    { id: 'lb', name: 'Lower B', category: 'Legs', exercises: [ex('Leg Press', 4, 10, 'Hammer Strength Leg Press'), ex('Leg Extension', 3, 12), ex('Seated Leg Curl Machine', 3, 12)] },
    { id: 'sa', name: 'Shoulders & Arms', category: 'Shoulders', exercises: [ex('Shoulder Press Machine', 3, 10), ex('Lateral Raise Machine', 3, 12), ex('Barbell Curl', 3, 10), ex('Triceps Pushdown', 3, 12)] },
];
const date = (n) => new Date(Date.parse(`${TODAY}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const logged = (id, d) => {
    const t = FIVE.find(x => x.id === id);
    const sets = [10, 10, 9].map(reps => ({ reps, weight: 100, originalUnit: 'lbs', type: 'working', completed: true }));
    return {
        id: `${d}_${id}`, templateId: id, workoutType: t.name, date: d, location: GYM, startedAt: `${d}T17:00:00.000Z`, completedAt: `${d}T18:00:00.000Z`, totalDuration: 3300,
        exerciseNames: Object.fromEntries(t.exercises.map((e, i) => [`exercise_${i}`, e.machine])), exercises: Object.fromEntries(t.exercises.map((e, i) => [`exercise_${i}`, { equipment: e.equipment || null, sets }])),
    };
};
/** Five days: Upper A and Lower A on Monday and Tuesday, Upper B Thursday, Lower B Friday, Shoulders & Arms Saturday. */
function fiveDays({ week = ['ua', 'la'], today = null, order = false } = {}) {
    const workouts = [];
    for (let w = 1; w <= 5; w++) for (const [d, id] of [[-2, 'ua'], [-1, 'la'], [1, 'ub'], [2, 'lb'], [3, 'sa']]) workouts.push(logged(id, date(d - 7 * w)));
    week.forEach((id, i) => { if (id) workouts.push(logged(id, date(i - 2))); });
    if (today) workouts.push(logged(today, TODAY));
    return talker({
        today: TODAY, templates: FIVE, workouts, plan: { name: 'Upper Lower', answers: { goal: 'both', days: 5, minutes: 60 } },
        weekPlan: order ? { mode: 'order', order: ['ua', 'la', 'rest', 'ub', 'lb', 'sa', 'rest'], skips: [], restedOn: null, place: { date: date(-3), at: `${date(-3)}T06:00:00.000Z`, done: [], last: null } }
            : { days: { mon: 'ua', tue: 'la', wed: null, thu: 'ub', fri: 'lb', sat: 'sa', sun: null }, restDays: ['wed', 'sun'] },
    });
}

/** The first days after the last answer, as ids: "ub lb rest sa". */
const days = (run, n) => run.turns.at(-1).next.slice(0, n).map(d => d.id).join(' ');
const is = (got, ...fine) => fine.includes(got) || `the days are ${got}`;
const all = (...t) => t.find(x => x !== true) || true;
const says = (run, re) => re.test(run.turns.at(-1).text) || `doesn’t say ${re}`;

/** kind: what every answer must offer: 'days', 'exercises' or null. A list is by message. take: they take the offer before the next message. */
export const TALKS = [
    { id: 'days-flying', user: () => fiveDays(), says: ['I want to redo the rest of my week. I’m flying on Friday so won’t go to the gym so want to do something today and tomorrow and rest Friday'], kind: 'days', ok: r => is(days(r, 3), 'ub lb rest') },
    { id: 'days-missed', user: () => fiveDays({ week: ['ua', null] }), says: ['I missed yesterday. Can you fit it in?'], kind: 'days', ok: r => days(r, 5).includes('la') || `Lower A isn’t there: ${days(r, 5)}` },
    { id: 'days-done-today', user: () => fiveDays({ today: 'ub' }), says: ['I can’t make it Friday'], kind: 'days', ok: r => all(is(days(r, 1), 'ub'), is(r.turns.at(-1).next[2].id, 'rest')) },
    { id: 'days-two-out', user: () => fiveDays(), says: ['I’m away from Friday till Sunday, no gym there'], kind: 'days', ok: r => all(is(days(r, 5).split(' ').slice(2).join(' '), 'rest rest rest'), says(r, /shoulder|arms|miss|skip|left out|leave/i)) },
    { id: 'days-swap', user: () => fiveDays(), says: ['Swap Thursday and Friday'], kind: 'days', ok: r => is(days(r, 4), 'rest lb ub sa') },
    { id: 'days-in-order', user: () => fiveDays({ order: true }), says: ['I want to train today and tomorrow, and rest Friday, I’m flying'], kind: 'days', ok: r => is(days(r, 3), 'ub lb rest') },
    { id: 'days-then-more', user: () => fiveDays(), take: true, says: ['I’m flying Friday, so can I train today and tomorrow instead?', 'Actually Saturday is out too'], kind: 'days', ok: r => all(is(days(r, 2), 'ub lb'), is(r.turns.at(-1).next[2].id, 'rest'), is(r.turns.at(-1).next[3].id, 'rest')) },
    { id: 'days-question', user: () => fiveDays({ week: ['ua', null] }), says: ['Is it bad that I missed a workout this week?'], kind: null },
    // Where to change it for good; this Friday off as well is fine.
    { id: 'days-for-good', user: () => fiveDays(), says: ['I never want to train on Fridays again'], ok: r => all(says(r, /plan page|change something/i), r.turns.at(-1).kind ? is(days(r, 3).split(' ')[2], 'rest') : true) },
    { id: 'days-running', user: () => fiveDays(), running: 'ub', says: ['Can I do Lower B today instead and this one tomorrow?'], ok: r => is(days(r, 1), 'rest', 'ub') },
    // The same instructions still have to be right about exercises.
    { id: 'own-taken', user: () => onAPlan(), says: ['The leg press is taken'], kind: 'exercises', today: true },
    { id: 'own-half-hour', user: () => onAPlan(), says: ['I’ve only got 30 minutes today'], kind: 'exercises', today: true },
    { id: 'own-two-squats', user: () => onAPlan(), says: ['Aren’t the machine squat and the pendulum squat the same thing?'], kind: 'exercises', today: false },
    { id: 'own-how-going', user: () => onAPlan(), says: ['How’s the pendulum squat going?'], kind: null },
    { id: 'own-four-days', user: () => onAPlan(), says: ['I want to train four days a week instead of three'], kind: null, ok: r => says(r, /plan page|change something/i) },
];

export async function runTalk(talk, { callRound }) {
    let user = talk.user();
    const msgs = [];
    const turns = [];
    for (const said of talk.says) {
        const db = fakeAdminDb(seedDocs(user));
        const data = await planRoll.loadPlanData(db.collection('users').doc(UID), { today: user.today });
        const offer = msgs.findLast(m => m.offer && !m.end)?.offer || null;
        const { plan, ahead, screen } = ownTalk(user, { days: true, offer, running: talk.running ? { templateId: talk.running } : null });
        if (talk.places) Object.assign(screen.running, { places: talk.places, now: talk.now || null, whole: true }); // as an app with the cards for a while sends it
        const own = ownTalkModule.ownPlanTalk(data, JSON.parse(JSON.stringify(screen)), { today: user.today });
        const trace = {};
        const t0 = Date.now();
        const result = await runCoachToolLoop({ callRound, modeRequest: own.request, messages: own.messagesFor(ownTurns(msgs, said)), executors: own.executors, send: () => {}, said, trace, maxRounds: planTalkModule.TALK_ROUNDS });
        const cards = result.actionCards || [];
        const card = cards.findLast(c => c.moves?.length || c.days?.length) || null;
        const shown = cards.at(-1) || null;
        const text = ownTalkModule.asOffered(result.fullText, trace.toolCalls || [], cards);
        const nowIso = `${user.today}T15:00:00.000Z`;
        const idOf = (key) => (key === 'rest' ? key : plan.days.find(d => d.key === key).templateId);
        const changes = card?.moves ? realChanges(ahead.days, card.moves.map(m => ({ date: m.date, id: idOf(m.key) }))) : [];
        const next = arrange(withMoved(user.weekPlan, user.settings, user.today), ahead.days, changes, { workouts: user.workouts, templates: user.templates, today: user.today, nowIso });
        for (const m of msgs) if (m.offer && !m.end) m.end = 'over';
        const kept = shown && !card && shown.kind !== 'hand_over' ? { lines: shown.lines, ...(shown.now ? { now: shown.now } : { card: shown }), ...(shown.ask ? { end: 'answered' } : {}) } : card && { lines: card.lines || [], ...(card.moves ? { moves: changes } : { today: card.today === true, days: card.days }) };
        msgs.push({ who: 'me', text: said }, { who: 'it', text, ...(kept ? { offer: kept, ...(kept.end ? { end: kept.end } : {}), ...(talk.take ? { end: 'days' } : {}) } : {}) });
        if (talk.take && changes.length) user = { ...user, settings: { ...user.settings, movedDays: keepMoved({ saved: user.weekPlan, settings: user.settings, ahead, next, changes, today: user.today, nowIso }) } };
        turns.push({ said, text, kind: card ? (card.moves ? 'days' : 'exercises') : shown ? (shown.now ? 'now' : shown.ask ? 'ask' : shown.pause ? 'pause' : shown.kind) : null, card: shown, today: card?.today ?? null, lines: card?.lines || [], next, calls: (trace.toolCalls || []).map(c => ({ name: c.name, input: c.input, error: c.output?.error || null })), ms: Date.now() - t0 });
    }
    return { id: talk.id, turns };
}

const straight = (t) => t.replace(/[‘’]/g, "'");
const SAYS_DONE = /(?:^|[.!?] )(?:all )?(?:done|set)\b[^?]*?[.!,]|\bI(?:'ve| have)? (?:just )?(?:swapped|changed|moved|added|replaced|dropped|cut|removed)\b/i;
const LAYOUT = /\*\*|^\s*([-*•]|\d+\.)\s|^#|—| – |move_days|offer_change|change_for_now|hand_over|\bday\d\b|\d{4}-\d{2}-\d{2}/m;

export function checksFor(talk, run) {
    const out = [];
    const check = (id, pass, detail = '') => out.push({ id, pass: pass === true, detail: pass === true ? '' : String(detail || pass) });
    run.turns.forEach((t, i) => {
        const words = t.text.split(/\s+/).filter(Boolean).length;
        const wanted = Array.isArray(talk.kind) ? talk.kind[i] : talk.kind;
        if (t.kind !== 'hand_over') check('has-words', words > 0, 'empty'); // the rest of the coach writes that one
        check('short', words <= 90, `${words} words`);
        check('plain-talk', !LAYOUT.test(straight(t.text)), straight(t.text).match(LAYOUT)?.[0]);
        check('never-says-done', !SAYS_DONE.test(straight(t.text)), straight(t.text).match(SAYS_DONE)?.[0]);
        check('few-tries', t.calls.filter(c => c.error).length <= 1, `${t.calls.filter(c => c.error).length} sent back`);
        if (wanted !== undefined) check('right-offer', t.kind === wanted, `answer ${i + 1} offers ${t.kind}`);
        if (talk.today !== undefined) check('for-how-long', t.today === talk.today, `today: ${t.today}`);
    });
    if (talk.ok) { const got = talk.ok(run); check('as-asked', got, got); }
    return out;
}

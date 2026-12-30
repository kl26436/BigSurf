// Own plan — talking to the trainer about the plan someone is already on: the
// plan in the shape the talk uses, which day is today, and what an offered
// change would look like in it. The trainer only offers; saving one is
// plan-changes.js (from now on) and just-today.js (today only). The trainer's
// side is functions/own-plan-talk.js, the page is ui/own-plan-ui.js.
//
// Pure. Nothing here saves anything.

import { rowName } from './exercise-pool.js';
import { isOrderPlan } from './plan-days.js';
import { setsLine } from './plan-start.js';
import { talkScreen, turnsFor } from './plan-talk.js';

const REST = 'rest';
const WEEK = [['mon', 'Monday'], ['tue', 'Tuesday'], ['wed', 'Wednesday'], ['thu', 'Thursday'], ['fri', 'Friday'], ['sat', 'Saturday'], ['sun', 'Sunday']];
const lc = (s) => String(s || '').trim().toLowerCase();
const sameName = (a, b) => lc(rowName(a)) === lc(rowName(b));
const find = (rows, r) => rows.find(x => sameName(x, r));
const has = (rows, r) => rows.some(x => sameName(x, r));

/** A saved exercise with its sets and reps filled in, so it can be read out and compared. */
const rowOf = (e) => ({ ...e, name: rowName(e), sets: Number(e.sets) || 3, reps: Number(e.reps || e.defaultReps) || 10 });

/**
 * @param {{weekPlan: object|null, templates: Array, name?: string}} from
 * @returns {{name: string, order: string[], days: Array<{key, templateId, name, exercises}>, dayNames?: string[]}|null}
 *   dayNames: for a plan by weekday, what each place in the order is called
 */
export function ownPlan({ weekPlan, templates = [], name = '' }) {
    const ordered = isOrderPlan(weekPlan);
    const ids = ordered ? weekPlan.order : WEEK.map(([k]) => weekPlan?.days?.[k] || null);
    const known = (id) => templates.find(t => t.id === id && !t.archived && t.exercises?.length);
    const days = [];
    const order = ids.map((id, i) => {
        const t = known(id);
        if (!t) return REST;
        const day = days.find(d => d.templateId === id);
        if (day) return day.key;
        // Short on purpose: the trainer sends it back, and a saved workout's own id is long.
        days.push({ key: `day${i + 1}`, templateId: id, name: t.name || t.day || 'Workout', exercises: t.exercises.map(rowOf) });
        return `day${i + 1}`;
    });
    return days.length ? { name, order, days, ...(ordered ? {} : { dayNames: WEEK.map(([, full]) => full) }) } : null;
}

/**
 * @param {object} plan - ownPlan()
 * @param {{day: object, running?: {templateId: string|null}|null}} now - home-day.js#dayAhead, and the workout that's going on
 * @returns {{today: string|null, state: 'todo'|'running'|'done'|'rest'}}
 */
export function whereNow(plan, { day, running = null }) {
    const keyOf = (id, name) => plan.days.find(d => (id ? d.templateId === id : lc(d.name) === lc(name)))?.key || null;
    if (running) return { today: keyOf(running.templateId, running.workoutType), state: 'running' };
    const today = day?.did ? keyOf(day.did.templateId, day.did.workoutType) : keyOf(day?.template?.id);
    return today ? { today, state: day.did ? 'done' : 'todo' } : { today: null, state: REST };
}

/** An exercise that stays keeps everything the app knows about it. */
const keep = (was, rows) => rows.map((r) => {
    const had = find(was, r);
    if (!had || (r.equipment && had.equipment && lc(r.equipment) !== lc(had.equipment))) return r;
    return { ...had, sets: r.sets, reps: r.reps, ...(r.repRange ? { repRange: r.repRange } : {}), ...(r.role ? { role: r.role } : {}) };
});

/** The plan with the offer in it. @returns {object|null} null when it isn't about this plan */
export function withOffer(plan, offer) {
    const sent = offer?.days || [];
    if (!sent.length || sent.some(d => !d?.exercises?.length || !plan.days.some(x => x.key === d.key))) return null;
    return { ...plan, days: plan.days.map((was) => {
        const d = sent.find(x => x.key === was.key);
        return d ? { ...was, exercises: keep(was.exercises, d.exercises) } : was;
    }) };
}

/** What stays in its order: the longest run of names both lists have in common. */
function inStep(a, b) {
    const t = Array.from({ length: a.length + 1 }, () => Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    const out = new Set();
    for (let i = 0, j = 0; i < a.length && j < b.length;) {
        if (a[i] === b[j]) { out.add(a[i]); i += 1; j += 1; } else if (t[i + 1][j] >= t[i][j + 1]) i += 1; else j += 1;
    }
    return out;
}

/**
 * A day with an offer marked in it. What would go stays where it is.
 * @returns {Array<{row: object, tag: ''|'in'|'out'|'changed'|'moved'}>}
 */
export function marked(now, next) {
    const names = (rows) => rows.map(r => lc(rowName(r)));
    const steady = inStep(names(now.filter(r => has(next, r))), names(next.filter(r => has(now, r))));
    const out = next.map((row) => {
        const had = find(now, row);
        if (!had) return { row, tag: 'in' };
        if (setsLine(had) !== setsLine(row) || lc(had.equipment) !== lc(row.equipment)) return { row, tag: 'changed' };
        return { row, tag: steady.has(lc(rowName(row))) ? '' : 'moved' };
    });
    now.forEach((row, i) => {
        if (has(next, row)) return;
        const before = i ? out.findIndex(m => sameName(m.row, now[i - 1])) : -1;
        out.splice(before + 1, 0, { row, tag: 'out' });
    });
    return out;
}

/** Trades and nothing else. @returns {Array<{index: number, from: object, to: object}>|null} */
export function onlySwaps(was, now) {
    if (was.length !== now.length) return null;
    const trades = [];
    for (let i = 0; i < was.length; i++) {
        if (setsOf(was[i]) !== setsOf(now[i])) return null;
        if (sameName(was[i], now[i])) {
            if (setsLine(was[i]) !== setsLine(now[i]) || lc(was[i].equipment) !== lc(now[i].equipment)) return null;
        } else if (has(now, was[i]) || has(was, now[i])) return null;
        else trades.push({ index: i, from: was[i], to: now[i] });
    }
    return trades.length ? trades : null;
}
const setsOf = (r) => Number(r.sets) || 0;

/**
 * Today was already different when they changed the plan for good: today gets
 * the change too, and keeps what was only for today.
 */
export function carryInto(today, was, now) {
    const taken = new Set();
    const rows = today.flatMap((r) => {
        const old = find(was, r);
        const stays = find(now, r);
        if (stays && old && setsLine(old) === setsLine(r) && lc(old.equipment) === lc(r.equipment)) return [r.lighter ? { ...stays, lighter: r.lighter } : stays]; // nothing else about it was only for today
        if (stays) return [old && setsLine(old) !== setsLine(stays) ? { ...r, sets: stays.sets, reps: stays.reps, ...(stays.repRange ? { repRange: stays.repRange } : {}) } : r];
        if (!old) return [r]; // only here today anyway
        const heir = now[was.indexOf(old)];
        if (!heir || has(was, heir) || has(today, heir)) return [];
        taken.add(heir);
        return [heir];
    });
    return [...rows, ...now.filter(r => !has(was, r) && !has(rows, r) && !taken.has(r))];
}

/** What's changed for a while, or would be, in the words the coach knows it by. */
export const forNowTold = (f) => (f ? { why: f.why, until: f.until, has: f.has || [], joint: f.joint || null, gym: f.gym || null } : null);

/**
 * What goes along with a message, as functions/own-plan-talk.js reads it.
 * @param {{plan, answers, openDay, picked, where: {today, state}, just?: Array|null, offer?: {today: boolean, days: Array}|{moves: Array}|null,
 *   ahead?: {days: Array<{date, id, fixed?, usual?}>, missed: Array<{date, id, to}>}|null}} now - ahead: move-days.js#daysAhead, so days can be moved for once
 */
export function ownScreen({ plan, answers, openDay = null, picked = null, where, just = null, offer = null, ahead = null }) {
    const keyOf = (id) => plan.days.find(d => d.templateId === id)?.key || REST;
    const plain = (rows) => talkScreen({ plan: { order: [], days: [{ key: 'x', exercises: rows }] } }).plan.days[0].exercises;
    const screen = talkScreen({ plan, answers, openDay, picked, fromCards: false });
    return {
        ...screen,
        plan: { ...screen.plan, ...(plan.dayNames ? { dayNames: plan.dayNames } : {}) },
        running: {
            ...where, ids: Object.fromEntries(plan.days.map(d => [d.key, d.templateId])), just: just ? plain(just) : null,
            ...(ahead ? { ahead: {
                days: ahead.days.map(d => ({ date: d.date, key: keyOf(d.id), ...(d.fixed ? { fixed: d.fixed } : {}), ...(d.usual ? { usual: keyOf(d.usual) } : {}) })),
                missed: ahead.missed.map(m => ({ date: m.date, key: keyOf(m.id), to: m.to })),
            } } : {}),
            offer: offer?.now ? { now: forNowTold(offer.now) } : offer?.card ? null : offer?.moves ? { moves: offer.moves.map(m => ({ date: m.date, key: keyOf(m.id) })) } : offer ? { today: offer.today === true, days: offer.days.map(d => ({ key: d.key, exercises: plain(d.exercises) })) } : null,
        },
    };
}

const BECAME = { today: 'They took it, just for today.', once: 'They took it, for that day once.', always: 'They took it, from now on.', days: 'They took it, for those days once.', now: 'They took it. It ends by itself.', answered: 'They answered it, below.', no: 'They said no.', over: 'You offered something else after.' };

/** The talk as the trainer reads it, with what became of each offer. @param {Array} talk - end: 'today'|'once'|'always'|'days'|'no'|'over', none while it's open */
export function ownTurns(talk, words) {
    const became = (m) => (m.undone ? 'They took it, and then undid it.' : BECAME[m.end] || 'They haven’t answered yet.');
    return turnsFor(talk.map(m => (m.offer ? { ...m, text: `${m.text}\n(You offered: ${m.offer.lines.join(' ')} ${became(m)})` } : m)), words);
}

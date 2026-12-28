// Plan talk — the app's side of talking to the trainer about a plan that's
// open and not started yet: what goes along with a message, and what a change
// that comes back does to the plan. The trainer's side is
// functions/plan-talk.js; the box under the plan is ui/plan-talk-ui.js.
//
// Pure. Nothing here saves anything.

import { checkAgain, swapOptions, swapIn } from './plan-start.js';
import { rowName } from './exercise-pool.js';
import { minutesOf } from './plan-diff.js';
import { kindOf } from './look-alikes.js';
import { THINGS, thingFor } from './gym-finds.js';

const lc = (s) => String(s || '').trim().toLowerCase();
const REST = 'rest';

/**
 * The plan as it stands and where they are in it, as functions/plan-talk.js#planTalk reads it.
 * @param {{plan: object, answers: object, openDay: string|null, picked: {day: string, name: string}|null, fromCards: boolean}} now
 */
export const talkScreen = ({ plan, answers, openDay, picked, fromCards }) => ({
    plan: {
        name: plan.name, programId: plan.programId || null, order: plan.order,
        days: plan.days.map(d => ({
            key: d.key, name: d.name,
            exercises: d.exercises.map(e => ({
                name: rowName(e), ...(e.equipment ? { equipment: e.equipment } : {}), sets: e.sets, reps: e.reps,
                ...(e.repRange ? { repRange: e.repRange } : {}), ...(e.role === 'primary' ? { main: true } : {}),
            })),
        })),
    },
    answers, openDay, picked, fromCards,
});

/**
 * The talk as the trainer reads it. An answer that never came is left out, with the question.
 * @param {Array<{who: 'me'|'it', text: string, failed?: boolean, tap?: boolean, lines?: string[]}>} talk - tap: the app answered it, so what changed is the answer
 * @param {string[]} [since] - what they changed by hand after the last answer
 */
export function turnsFor(talk, words, since = []) {
    const said = (m) => [m.text, ...(m.tap ? m.lines || [] : [])].filter(Boolean).join(' ');
    const told = talk.filter((m, i) => said(m) && !m.failed && !(m.who === 'me' && talk[i + 1]?.failed));
    const note = since.length ? `(Since your last answer they changed the plan themselves. ${since.join(' ')})\n\n` : '';
    return [...told.map(m => ({ role: m.who === 'me' ? 'user' : 'assistant', content: said(m) })), { role: 'user', content: note + words }];
}

/**
 * The plan with the trainer's change in it.
 * @param {{days?: Array<{key: string, name: string, exercises: Array}>, order?: string[]}} card
 * @returns {object|null} null when what came back isn't a plan
 */
export function withChange(plan, card, answers, rules) {
    const sent = card?.days || [];
    if (sent.some(d => !d?.key || !d.exercises?.length)) return null;
    // An exercise that stays keeps everything the app knows about it.
    const rowsOf = (was, rows) => rows.map((r) => {
        const had = was?.exercises.find(x => lc(rowName(x)) === lc(rowName(r)) && lc(x.equipment) === lc(r.equipment));
        return had ? { ...had, sets: r.sets, reps: r.reps, ...(r.repRange ? { repRange: r.repRange } : {}), ...(r.role ? { role: r.role } : {}) } : r;
    });
    const days = plan.days.map((was) => {
        const d = sent.find(x => x.key === was.key);
        return d ? { ...was, name: d.name || was.name, exercises: rowsOf(was, d.exercises) } : was;
    });
    const added = sent.filter(d => !plan.days.some(x => x.key === d.key));
    const order = card.order?.length ? card.order : plan.order;
    const all = [...days, ...added].filter(d => order.includes(d.key));
    if (!all.length || order.some(k => k !== REST && !all.some(d => d.key === k))) return null;
    return checkAgain({ ...plan, order, days: all }, answers, rules);
}

/** "squat", for a barbell one and for one on a machine: when it's too similar, the other one is too. */
const moveOf = (ex) => kindOf(ex)?.split(', ')[0];

/** What a gym has to have for an exercise, as it's kept on the gym: 'ab wheel', or the exercise's own name. */
const needOf = (name) => thingFor(name) || lc(name);

/**
 * One tap on an exercise, answered without the trainer.
 * same: too much like another one, so something that feels different goes in.
 * gone: their gym doesn't have it, so it goes everywhere in the plan, with
 * whatever else needs the same thing.
 * Nothing goes in that the gym may not have.
 * @returns {{days: Array, finds?: object, left: string[]}} the change, as withChange() takes it · left: what stays, because nothing else does its job
 */
export function quickChange(kind, plan, dayKey, index, answers, rules) {
    const row = plan.days.find(d => d.key === dayKey)?.exercises[index];
    if (!row) return { days: [], left: [] };
    const need = needOf(rowName(row));
    const spots = kind === 'same' ? [[dayKey, index]]
        : plan.days.flatMap(d => d.exercises.flatMap((r, i) => (!r.equipment && needOf(rowName(r)) === need ? [[d.key, i]] : [])));
    const fits = (o) => !o.unsure && (kind === 'same' ? moveOf(o) !== moveOf(row) : Boolean(o.equipment) || needOf(o.name) !== need);
    const left = [];
    let next = plan;
    for (const [key, i] of spots) {
        const to = swapOptions(next, key, i, answers, rules).find(fits);
        if (to) next = swapIn(next, key, i, to, answers, rules);
        else left.push(rowName(next.days.find(d => d.key === key).exercises[i]));
    }
    return { days: next.days.filter(d => !plan.days.includes(d)), left, ...(kind === 'gone' ? { finds: { [need]: 'no' } } : {}) };
}

/**
 * Something to ask, from their own plan. Two at most.
 * @param {object} tips - the gear notes in the plan, by day (worth-finding.js)
 */
export function tryAsking(plan, tips = {}) {
    const thing = Object.values(tips).find(t => t?.thing && THINGS[t.thing])?.thing;
    const longest = [...plan.days].sort((a, b) => minutesOf(b.exercises) - minutesOf(a.exercises))[0];
    return [...(thing ? [`Is there ${THINGS[thing].an} at my gym?`] : []), `Make ${longest.name} shorter`];
}

// What Home says about a day's workout: today's exercises with what to do,
// the same exercises with what was done, and one line of progress. Pure, but
// for the unit words. home-ui.js draws it.

import { displayWeight, unitLabel } from '../ui/ui-helpers.js';
import { muscleName } from './muscle-map.js';
import { weekTargetEffects } from './week-targets.js';
import { loggedExercises } from './used-exercises.js';
import { getTemplatesForDayOfWeek } from './metrics/aggregators.js';
import { nextWorkout } from './next-workout.js';
import { planTemplateIds } from './plan-days.js';
import { missedDay } from './own-week.js';
import { paceOf } from './plan-diff.js';
import { nextPlanned, satisfiedDays, todayCard, weekDates } from './week-plan.js';

const keyOf = (s) => String(s || '').trim().toLowerCase();
const listOf = (ex) => (Array.isArray(ex) ? ex : Object.values(ex || {}));
const nameOf = (e) => e?.name || e?.machine || '';
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const clean = (n) => String(Math.round(n * 10) / 10);

const loadOf = (set, unit) => (Number(set?.weight) > 0 ? displayWeight(set.weight, set.originalUnit || 'lbs', unit).value : 0);

/**
 * Today's exercises, before the gym: sets and reps, then what was lifted last
 * time. One can say how close it is to a record instead.
 * @param {object} template
 * @param {{workouts?: object[], library?: object[], unit?: string, target?: object|null, close?: {exercise: string, gap: number}|null}} [about]
 *   target: the plan week's changes. close: from findPRProximity.
 * @returns {Array<{name: string, line: string, tone: ''|'best'}>}
 */
export function planRows(template, { workouts = [], library = [], unit = 'lbs', target = null, close = null } = {}) {
    const log = loggedExercises(library, workouts);
    const { setDelta, repRange } = weekTargetEffects(target);
    return listOf(template?.exercises).filter(nameOf).map((e) => {
        const name = nameOf(e);
        if (close && keyOf(close.exercise) === keyOf(name)) return { name, line: `${clean(close.gap)} ${unitLabel(unit)} off your best`, tone: 'best' };
        const sets = Number(e.sets) || 0;
        const reps = repRange ? `${repRange[0]}–${repRange[1]}` : e.reps || e.defaultReps || '';
        const ask = sets ? (reps ? `${Math.max(1, sets + (setDelta || 0))} × ${reps}` : plural(Math.max(1, sets + (setDelta || 0)), 'set')) : '';
        const had = log.get(keyOf(name));
        const load = loadOf(had?.top, unit);
        const last = e.lighter ? `${e.lighter}% lighter` : load ? `last ${load} ${unitLabel(unit)}` : !had && log.size ? 'new' : '';
        return { name, line: [ask, last].filter(Boolean).join(', '), tone: '' };
    });
}

export const finished = (w) => !!(w?.completedAt && !w.cancelledAt && w.exercises);
export const working = (ex) => (ex?.sets || []).filter(s => s && s.completed !== false && Number(s.reps) > 0 && (s.type || 'working') !== 'warmup');

export function topOf(ex, unit) {
    return working(ex).map(s => ({ load: loadOf(s, unit), reps: Number(s.reps) }))
        .reduce((best, s) => (!best || s.load > best.load || (s.load === best.load && s.reps > best.reps) ? s : best), null);
}
const sameMachine = (a, b) => (a?.equipmentId && b?.equipmentId ? a.equipmentId === b.equipmentId : keyOf(a?.equipment) === keyOf(b?.equipment));

/** The time before this one: the same exercise on the same machine, since two machines' numbers don't compare. */
export function lastTime(workout, name, ex, workouts) {
    let seen = false;
    for (const w of [...workouts].filter(x => finished(x) && x.id !== workout.id && x.date <= workout.date).sort((a, b) => b.date.localeCompare(a.date))) {
        for (const [k, old] of Object.entries(w.exercises)) {
            if (keyOf(w.exerciseNames?.[k] || nameOf(old)) !== keyOf(name) || !working(old).length) continue;
            seen = true;
            if (sameMachine(ex, old)) return { ex: old, seen };
        }
    }
    return { ex: null, seen };
}

/**
 * The same list once it's done: the top set, and how it compares with last time.
 * @param {object} workout
 * @param {{workouts?: object[], unit?: string, records?: Set<string>}} [about] records: names (lowercase) with a record today
 * @returns {Array<{name: string, line: string, tone: ''|'up'|'best'}>}
 */
export function resultRows(workout, { workouts = [], unit = 'lbs', records = new Set() } = {}) {
    const word = unitLabel(unit);
    return Object.entries(workout?.exercises || {}).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true })).map(([k, ex]) => {
        const name = workout.exerciseNames?.[k] || nameOf(ex);
        const top = topOf(ex, unit);
        if (!name || !top) return null;
        const said = top.load ? `${top.load} ${word}` : plural(top.reps, 'rep');
        const { ex: old, seen } = lastTime(workout, name, ex, workouts);
        // The first time ever is a record too, but there was nothing to beat.
        if (seen && records.has(keyOf(name))) return { name, line: `${said}, new best`, tone: 'best' };
        if (!old) return { name, line: seen ? said : `${said}, first time`, tone: '' };
        const before = topOf(old, unit);
        const more = Math.round((top.load - before.load) * 10) / 10;
        if (more > 0) return { name, line: `${said}, up ${more}`, tone: 'up' };
        if (more < 0) return { name, line: `${said}, down ${-more}`, tone: '' };
        const reps = top.reps - before.reps;
        return { name, line: reps > 0 ? `${said}, ${reps} more ${reps === 1 ? 'rep' : 'reps'}` : `${said}, same`, tone: reps > 0 ? 'up' : '' };
    }).filter(Boolean);
}

/** Working sets in a finished workout. */
export const setsIn = (workout) => Object.values(workout?.exercises || {}).reduce((n, ex) => n + working(ex).length, 0);

/**
 * The one line about progress: what's going up and stuck, and up to two muscles
 * they usually train that had nothing this week.
 * @param {Array<{kind: string|null}>} trends - exerciseTrends()
 * @param {Map<string, number[]>} sets - setsByMuscle()
 * @returns {{title: string, line: string}|null} null when there's nothing to say yet
 */
export function progressLine(trends, sets) {
    const n = (kind) => trends.filter(t => t.kind === kind).length;
    const parts = [[n('up'), 'going up'], [n('stuck'), 'stuck'], [n('down'), 'going down']].filter(([k]) => k).map(([k, w]) => `${k} ${w}`);
    const often = [...sets].filter(([, weeks]) => !weeks.at(-1) && weeks.filter(Boolean).length >= 3)
        .sort(([, a], [, b]) => b.reduce((x, y) => x + y, 0) - a.reduce((x, y) => x + y, 0)).slice(0, 2).map(([m]) => muscleName(m).toLowerCase());
    if (!parts.length && !often.length) return null;
    return {
        title: parts.slice(0, 2).join(', ') || 'Your progress',
        line: often.length ? `No ${often.join(' or ')} in 7 days` : 'Every muscle you usually train got some work',
    };
}

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * What today is. The plan decides; without one it's what's usually done on this
 * day, then whatever comes next.
 * @param {{workouts: object[], templates: object[], weekPlan: object|null, inOrder: object|null, today: string, now?: Date}} about
 *   inOrder: orderView(), for a plan that runs in order
 * @returns {{kind: 'workout'|'rest'|'done'|'pick'|'open', template: object|null, planned: boolean, did: object|null, next: {template: object, when: string, date?: string}|null,
 *   missed?: {template: object, day: string}|null}}
 *   pick: the order's next workout was deleted. did: the last workout finished today.
 *   missed: an earlier day's workout to offer on an open or rest day of a week they made themselves.
 */
export function dayAhead({ workouts, templates, weekPlan, inOrder, today, now = new Date() }) {
    const live = templates.filter(t => !t.archived);
    const find = (id) => live.find(t => t.id === id) || null;
    const did = workouts.find(w => w.date === today && finished(w)) || null;
    const day = (kind, template = null, planned = false, next = null) => ({ kind, template, planned, did, next });

    if (inOrder) {
        const t = inOrder.next.template;
        if (!t) return day('pick');
        if (inOrder.kind !== 'workout') {
            const at = inOrder.coming.find(d => d.template?.id === t.id);
            return day(inOrder.kind, null, true, { template: t, when: at?.when || '', date: at?.date });
        }
        const after = inOrder.coming.find(d => d.template);
        return day('workout', t, true, after ? { template: after.template, when: after.when, date: after.date } : null);
    }

    const satisfied = weekPlan ? satisfiedDays(weekPlan, workouts.filter(w => finished(w) && w.date >= weekDates(now).mon), templates) : new Set();
    const card = weekPlan ? todayCard(weekPlan, satisfied, now) : null;
    const hasPlan = planTemplateIds(weekPlan).length > 0;
    const upNext = hasPlan ? null : nextWorkout({ templates: live, workouts });
    const after = (skipId) => {
        const up = weekPlan ? nextPlanned(weekPlan, satisfied, { today: now, skipId, known: new Set(live.map(t => t.id)) }) : null;
        if (up) return { template: find(up.templateId), when: up.label, date: up.date };
        return upNext && upNext.template.id !== skipId ? { template: upNext.template, when: '' } : null;
    };

    const late = weekPlan?.byHand && hasPlan && !did ? missedDay(weekPlan, satisfied, now) : null;
    const missed = late && find(late.templateId) ? { template: find(late.templateId), day: late.day } : null;
    if (card?.kind === 'rest' || card?.kind === 'done') return { ...day(card.kind, null, true, after()), missed: card.kind === 'rest' ? missed : null };
    const planned = card?.kind === 'workout' ? find(card.templateId) : null;
    if (planned) return day('workout', planned, true, after(planned.id));
    // In their own week an open day is open: a guess would be something they took off it.
    if (weekPlan?.byHand && hasPlan) return { ...day('open', null, true, after()), missed };
    if (!hasPlan && did) return day('done', null, false, after());
    const name = DAYS[now.getDay()];
    const usual = getTemplatesForDayOfWeek(live, workouts, now.getDay())
        .map(r => ({ ...r, set: Array.isArray(r.template.suggestedDays) && r.template.suggestedDays.includes(name) }))
        .filter(r => r.count > 0 || r.set)
        .sort((a, b) => b.set - a.set || b.score - a.score)[0]?.template;
    const template = usual || upNext?.template || null;
    return template ? day('workout', template, false, after(template.id)) : day('open');
}

/**
 * "6 exercises, about 55 min": the last time's length, or a guess from the sets.
 * @param {{asUsual?: boolean}} [opts] - false when today's workout isn't the usual one, so last time says nothing
 */
export function sizeLine(template, workouts = [], opts = {}) {
    const mins = usualMinutes(template, workouts, opts);
    return `${plural(listOf(template?.exercises).length, 'exercise')}${mins ? `, about ${mins} min` : ''}`;
}

export function usualMinutes(template, workouts = [], { asUsual = true } = {}) {
    const list = listOf(template?.exercises);
    const name = template?.name || template?.day;
    const took = asUsual && workouts.find(w => finished(w) && w.workoutType === name && w.totalDuration > 0)?.totalDuration;
    return took ? Math.round(took / 60) : Math.round(list.reduce((n, e) => n + (parseInt(e.sets, 10) || 3), 0) * paceOf(workouts));
}

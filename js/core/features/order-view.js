// Order view — what the screens say about a plan that runs in order, and what
// changing it does. Pure: order-actions.js saves, order-ui.js draws.

import { REST, isOrderPlan, planPlace, planAhead, startOrder, daysBetweenDates } from './plan-days.js';
import { DAY_KEYS } from './week-plan.js';

/** Longer than this and "8 days, then repeat" stops being something you can hold in your head. */
export const MAX_EDIT_DAYS = 14;

const isWorkout = (v) => !!v && v !== REST;
const many = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// Checked top to bottom, so "Back of legs" is legs, not back.
const COLOR_WORDS = [
    ['legs', /\b(legs?|quads?|hamstrings?|glutes?|squats?|calves|lower)\b/], ['push', /\b(push|chest|bench)\b/],
    ['shoulders', /\b(shoulders?|delts?)\b/], ['arms', /\b(arms?|biceps|triceps)\b/], ['pull', /\b(pull|back|lats?)\b/],
    ['core', /\b(core|abs)\b/], ['cardio', /\bcardio\b/],
];

/** Which category color a day gets: the workout's own, else what its name says. */
export function colorOf(template) {
    if (!template) return 'none';
    const own = String(template.category || '').toLowerCase();
    if (own && own !== 'other' && COLOR_WORDS.some(([k]) => k === own)) return own;
    const name = String(template.name || template.day || '').toLowerCase();
    return COLOR_WORDS.find(([, re]) => re.test(name))?.[0] || 'other';
}

/** 'Today' · 'Tomorrow' · 'Thursday' · 'Thu, Jan 7' */
export function whenLabel(date, today) {
    const n = daysBetweenDates(today, date);
    if (n === 0) return 'Today';
    if (n === 1) return 'Tomorrow';
    const d = new Date(`${date}T12:00:00`);
    return n > 1 && n < 7
        ? d.toLocaleDateString('en-US', { weekday: 'long' })
        : d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
}

/** The same, inside a sentence: 'tomorrow', 'Thursday'. */
export const whenInText = (date, today) => {
    const w = whenLabel(date, today);
    return w === 'Today' || w === 'Tomorrow' ? w.toLowerCase() : w;
};

/** "8 days, then repeat. 6 workouts, 2 rest days." */
export function countLine(order) {
    const w = order.filter(isWorkout).length;
    const r = order.length - w;
    return `${many(order.length, 'day')}, then repeat. ${many(w, 'workout')}${r ? `, ${many(r, 'rest day')}` : ''}.`;
}

/** Why an order can't be saved, or null. */
export function orderProblem(order) {
    if (!order.some(isWorkout)) return 'Add at least one workout';
    if (order.length > MAX_EDIT_DAYS) return `That’s ${order.length} days. Keep it to ${MAX_EDIT_DAYS} or fewer`;
    return null;
}

/**
 * Everything Home and the Plan page show for an order, or null for a plan by
 * weekday. `days` is one full time round, dated; a workout that no longer
 * exists comes back with `template: null` so the screen can say so.
 */
export function orderView(plan, { workouts = [], templates = [], today } = {}) {
    if (!isOrderPlan(plan)) return null;
    const byId = new Map((templates || []).filter(t => t && !t.archived).map(t => [t.id, t]));
    const count = plan.order.length;
    const ahead = planAhead(plan, { workouts, templates, today, count: Math.max(count, 4) });
    const place = planPlace(plan, workouts, templates);
    const day = (d) => ({
        date: d.date, when: whenLabel(d.date, today), index: d.index, rest: d.index == null,
        template: d.index == null ? null : byId.get(d.templateId) || null,
    });
    const days = ahead.days.map(day);
    const next = day(ahead.next);
    // Where the strip points: what was done today, else what's next.
    const here = ahead.today.kind === 'done' ? ahead.today.index : next.index;
    return {
        kind: ahead.today.kind, // 'workout' | 'rest' | 'done'
        rested: plan.restedOn === today && ahead.today.kind === 'rest',
        count, here,
        next,
        done: ahead.today.kind === 'done' ? byId.get(ahead.today.templateId) || null : null,
        // On a workout day the list starts after it; on a rest day with what follows.
        coming: (ahead.today.kind === 'done' ? days : days.slice(1)).slice(0, 3),
        days: days.slice(0, count),
        // The whole round from day 1: what's ticked off, and where the day comes in `days`.
        round: plan.order.map((v, i) => {
            const template = byId.get(v) || null;
            const was = place.log.filter(e => e.index === i).at(-1);
            const done = isWorkout(v) && (place.done.has(i) || (ahead.today.kind === 'done' && ahead.today.index === i));
            return { index: i, rest: !isWorkout(v), template, at: days.findIndex(d => d.index === i), done, skipped: done && was?.type === 'skip', doneOn: done && was ? was.date : null };
        }),
        strip: plan.order.map((v, i) => ({ rest: !isWorkout(v), template: byId.get(v) || null, here: i === here })),
    };
}

/** What skipping today's workout leads to: who's next, and in how many days this one is back. */
export function afterSkip(plan, skip, { workouts = [], templates = [], today } = {}) {
    const ahead = planAhead({ ...plan, skips: [...(plan.skips || []), skip] }, { workouts, templates, today, count: plan.order.length * 2 });
    const back = ahead.days.find(d => d.templateId === skip.id);
    return { nextId: ahead.next.templateId, backIn: back ? daysBetweenDates(today, back.date) : null };
}

/** The editor's rows for a plan: each remembers the place it came from. */
export const rowsOf = (order) => order.map((v, i) => ({ v, from: i }));

/**
 * An edited order that keeps its place: what was next stays next, wherever it
 * was moved to. When it was taken out, the one after it is next. Rows added or
 * moved in front of it wait for the next time round.
 */
export function editOrder(plan, rows, { workouts = [], templates = [], today, nowIso } = {}) {
    const { done, last } = planPlace(plan, workouts, templates);
    const { next } = planAhead(plan, { workouts, templates, today, count: 1 });
    const n = plan.order.length;
    const now = (i) => rows.findIndex(r => r.from === i);
    let nextIndex = -1;
    for (let k = 0; k < n && nextIndex < 0; k++) {
        const i = (next.index + k) % n;
        if (isWorkout(plan.order[i]) && !done.has(i)) nextIndex = now(i);
    }
    if (nextIndex < 0) nextIndex = rows.findIndex(r => isWorkout(r.v));
    let moved = null;
    if (last) {
        // The last workout's row, or the nearest one before it that's still there.
        let i = last.index;
        while (i >= 0 && now(i) < 0) i--;
        moved = { index: i >= 0 ? now(i) : rows.length - 1, date: last.date };
    }
    const order = rows.map(r => r.v);
    const out = startOrder(order, { nextIndex, today, nowIso, last: moved });
    const kept = rows.map((r, i) => i).filter(i => i !== nextIndex && isWorkout(order[i]) && (i < nextIndex || done.has(rows[i].from)));
    return { ...out, restedOn: plan.restedOn === today ? today : null, place: { ...out.place, done: kept } };
}

/** The same order, carrying on from another day in it. A rest that's due after today's workout still is. */
export function nextFrom(plan, index, { workouts = [], templates = [], today, nowIso } = {}) {
    const { last } = planPlace(plan, workouts, templates);
    return startOrder(plan.order, { nextIndex: index, today, nowIso, last });
}

/** Monday to Sunday from the first seven days of an order; `left` is what didn't fit. */
export function weekdaysFromOrder(order) {
    const days = {};
    const restDays = [];
    DAY_KEYS.forEach((d, i) => {
        days[d] = isWorkout(order[i]) ? order[i] : null;
        if (order[i] === REST) restDays.push(d);
    });
    const used = new Set(Object.values(days).filter(Boolean));
    return { days, restDays, left: [...new Set(order.filter(v => isWorkout(v) && !used.has(v)))] };
}

/**
 * The latest workout this week that belongs to a weekday plan, as a place in
 * the order made from it, so a day already trained today counts as done.
 */
export function lastDoneInWeek(days, weekWorkouts = [], templates = []) {
    const nameOf = (id) => String(templates.find(t => t.id === id)?.name || '').toLowerCase();
    const done = [...weekWorkouts].sort((a, b) => b.date.localeCompare(a.date));
    for (const w of done) {
        const index = DAY_KEYS.findIndex(d => days?.[d] && (w.templateId === days[d] || (nameOf(days[d]) && String(w.workoutType || '').toLowerCase() === nameOf(days[d]))));
        if (index >= 0) return { index, date: w.date };
    }
    return null;
}

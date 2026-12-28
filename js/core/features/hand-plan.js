// A plan someone builds by hand while another one is running: from an empty
// week, or from a copy of the plan they're on. It is a draft with copies of
// its workouts inside it, so nothing done here can reach the running plan.
// Using it goes the way every new plan does (plan-apply.js), so the plan
// before is kept and can be brought back.
//
// The draft: { mode: 'week' | 'order', days: [workoutKey | 'rest' | null, ...],
//              workouts: { key: { name, category, exercises } }, name, from }
// 'week' is Monday to Sunday; 'order' is any number of days, one after another.
//
// Pure: hand-plan-ui.js draws and saves it.

import { MAX_ORDER_DAYS, REST, isOrderPlan, workoutsPerWeek } from './plan-days.js';
import { DAY_KEYS, DAY_LABELS } from './week-plan.js';

const isWorkout = (v) => Boolean(v) && v !== REST;
const clone = (x) => JSON.parse(JSON.stringify(x));
const rowsOf = (t) => (Array.isArray(t?.exercises) ? t.exercises : Object.values(t?.exercises || {}));

/** A workout as the draft keeps it: a copy, so changing one never changes the other. */
const copyWorkout = (t) => ({ name: t.name || t.day || 'Workout', category: t.category || 'other', exercises: clone(rowsOf(t)) });

export const emptyPlan = () => ({ mode: 'week', name: 'My own plan', from: 'empty', days: Array(DAY_KEYS.length).fill(null), workouts: {} });

/** The plan they're on, as a draft. A workout that no longer exists leaves its day open. */
export function copyPlan(weekPlan, templates = [], { name = '' } = {}) {
    const order = isOrderPlan(weekPlan);
    const byId = new Map(templates.map(t => [t.id, t]));
    const slots = order ? weekPlan.order
        : DAY_KEYS.map(d => ((weekPlan?.restDays || []).includes(d) ? REST : weekPlan?.days?.[d] || null));
    const base = { ...emptyPlan(), mode: order ? 'order' : 'week', from: 'copy', name: name && name !== 'My plan' ? `${name}, my version` : 'My own plan' };
    const keys = new Map();
    let plan = { ...base, days: slots.map(() => null) };
    slots.forEach((v, i) => {
        if (v === REST) plan = withDay(plan, i, REST);
        else if (keys.has(v)) plan = withDay(plan, i, keys.get(v));
        else if (byId.has(v)) {
            const added = addWorkout(plan, i, byId.get(v));
            keys.set(v, added.key);
            plan = added.plan;
        } else if (order) plan = withDay(plan, i, REST);
    });
    return plan;
}

/** One day changed: a workout already in the draft, 'rest', or null for open. In order there are no open days. */
export function withDay(plan, index, value) {
    const v = value || (plan.mode === 'order' ? REST : null);
    return { ...plan, days: plan.days.map((d, i) => (i === index ? v : d)) };
}

/** A workout from somewhere else on a day, as a copy. @returns {{plan: object, key: string}} */
export function addWorkout(plan, index, workout) {
    let n = 1;
    while (plan.workouts[`w${n}`]) n += 1;
    const key = `w${n}`;
    return { key, plan: withDay({ ...plan, workouts: { ...plan.workouts, [key]: copyWorkout(workout) } }, index, key) };
}

/** A workout's name, type or exercises changed. */
export const changeWorkout = (plan, key, change) => (plan.workouts[key]
    ? { ...plan, workouts: { ...plan.workouts, [key]: { ...plan.workouts[key], ...clone(change) } } } : plan);

export const canAddDay = (plan) => plan.mode === 'order' && plan.days.length < MAX_ORDER_DAYS;
export const addDay = (plan) => (canAddDay(plan) ? { ...plan, days: [...plan.days, REST] } : plan);
export const removeDay = (plan, index) => (plan.mode === 'order' && plan.days.length > 1
    ? { ...plan, days: plan.days.filter((_, i) => i !== index) } : plan);

/**
 * The same days every week, or one after another.
 * @returns {object|null} null when there are more days than a week has
 */
export function withMode(plan, mode) {
    if (mode === plan.mode) return plan;
    if (mode === 'order') return { ...plan, mode, days: plan.days.map(d => d || REST) };
    if (plan.days.length > DAY_KEYS.length) return null;
    return { ...plan, mode, days: DAY_KEYS.map((_, i) => plan.days[i] || null) };
}

/** "Monday", or "Day 3" */
export const dayName = (plan, index) => (plan.mode === 'order' ? `Day ${index + 1}` : DAY_LABELS[DAY_KEYS[index]]);
/** "Mon", or "Day 3" */
export const shortDay = (plan, index) => (plan.mode === 'order' ? `Day ${index + 1}` : DAY_LABELS[DAY_KEYS[index]].slice(0, 3));

export const daysWith = (plan, key) => plan.days.flatMap((d, i) => (d === key ? [i] : []));
export const countDays = (plan) => plan.days.filter(isWorkout).length;
/** Something in it worth keeping, and not in use yet. */
export const isUnfinished = (plan) => Boolean(plan && !plan.usedAt && Object.keys(plan.workouts || {}).length);

/** "3 workout days so far" */
export const planLine = (plan) => { const n = countDays(plan); return n ? `${n} workout day${n === 1 ? '' : 's'} so far` : 'No days set yet'; };

/** What's in the way of using it, in words, or ''. */
export function notReady(plan) {
    const on = [...new Set(plan.days.filter(isWorkout))];
    if (!on.length) return 'Put a workout on a day first.';
    const empty = on.find(k => !plan.workouts[k]?.exercises.length);
    return empty ? `${plan.workouts[empty].name} has no exercises yet.` : '';
}

/** The seven days in own-week.js's shape, for its tip. */
export const asWeek = (plan) => ({
    days: Object.fromEntries(DAY_KEYS.map((d, i) => [d, isWorkout(plan.days[i]) ? plan.days[i] : null])),
    restDays: DAY_KEYS.filter((_, i) => plan.days[i] === REST),
});

/**
 * The draft as planWrites() takes it. What they've told the app about
 * themselves stays; only the number of days follows this plan.
 */
export function toDraft(plan, { answers = null, programId = null } = {}) {
    const keys = [...new Set(plan.days.filter(isWorkout))];
    return {
        source: 'by-hand', name: plan.name, byHand: true, weekdays: plan.mode === 'week',
        // A type they chose still says what this is only when it began as a copy of it.
        programId: plan.from === 'copy' ? programId : null,
        order: plan.days.map(d => d || REST),
        openDays: plan.days.flatMap((d, i) => (d ? [] : [i])),
        days: keys.map(key => ({ key, ...clone(plan.workouts[key]) })),
        answers: answers ? { ...answers, days: goalOf(plan) } : {},
    };
}

/** Workouts in an average week, as a weekly goal: 1 to 7. */
export const goalOf = (plan) => Math.min(7, Math.max(1, Math.round(workoutsPerWeek({ mode: 'order', order: plan.days.map(d => d || REST) }))));

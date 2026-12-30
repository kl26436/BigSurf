// The Workouts page's order: today's workout, then the plan's others by their
// next day, then the rest. Every workout is in one group only.
//
// Today comes from the same helpers as Home's card (week-plan.js todayCard, or
// the usual-day ranking and nextWorkout without a plan), so the two pages can't
// name different workouts.
//
// Pure: template-selection.js draws it.

import { workoutOn } from './moved-days.js';
import { getTemplatesForDayOfWeek } from './metrics/aggregators.js';
import { nextWorkout } from './next-workout.js';
import { addDaysTo, daysBetweenDates, isOrderPlan, MAX_ORDER_DAYS, planAhead, planTemplateIds } from './plan-days.js';
import { groupMyWorkouts, splitTemplatesForList } from './plan-sessions.js';
import { DAY_KEYS, DAY_LABELS, dayKeyOf, reflowWeek, satisfiedDays, todayCard, weekDates } from './week-plan.js';

const at = (date) => new Date(`${date}T12:00:00`);
const nameOf = (t) => t.name || t.day || '';
const finished = (w) => !!w?.date && !!w.completedAt && !w.cancelledAt;

/** The latest finished session of a workout: by its id (survives a rename), else by name. */
export function lastSessionOf(template, workouts = []) {
    const name = nameOf(template).trim().toLowerCase();
    let last = null;
    for (const w of workouts || []) {
        if (!finished(w) || (last && w.date <= last.date)) continue;
        if ((template.id && w.templateId === template.id) || String(w.workoutType || '').trim().toLowerCase() === name) last = w;
    }
    return last;
}

/** 'Tomorrow', 'Thursday', 'Next Thursday', then a date. */
export function comingLabel(date, today) {
    const days = daysBetweenDates(today, date);
    if (days === 1) return 'Tomorrow';
    const weekday = DAY_LABELS[dayKeyOf(at(date))];
    if (days < 7) return weekday;
    if (days < 14) return `Next ${weekday}`;
    return at(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Each plan workout's first day after today. */
function nextDates(weekPlan, satisfied, { templates, workouts, today }) {
    const dates = new Map();
    const add = (id, date) => { if (id && id !== 'rest' && date > today && !dates.has(id)) dates.set(id, date); };
    if (isOrderPlan(weekPlan)) {
        for (const d of planAhead(weekPlan, { workouts, templates, today, count: MAX_ORDER_DAYS * 2 }).days) add(d.templateId, d.date);
        return dates;
    }
    const week = weekDates(at(today));
    const { effective } = reflowWeek(weekPlan, satisfied, at(today));
    for (const key of DAY_KEYS) add(effective[key], week[key]);
    // Done, or no day left for it this week: next week as planned.
    for (const key of DAY_KEYS) add(workoutOn(weekPlan, addDaysTo(week[key], 7)), addDaysTo(week[key], 7));
    return dates;
}

/** Today's workout as Home picks it, or null on a rest day, a done day, or with nothing to go on. */
function todaysWorkout(weekPlan, satisfied, { templates, workouts, today }) {
    const hasPlan = planTemplateIds(weekPlan).length > 0;
    const card = weekPlan ? todayCard(weekPlan, satisfied, at(today)) : null;
    if (card?.kind === 'workout') {
        const planned = templates.find((t) => t.id === card.templateId);
        if (planned) return { template: planned, next: false };
    }
    if (card?.kind === 'rest' || card?.kind === 'done' || isOrderPlan(weekPlan) || (weekPlan?.byHand && hasPlan)) return null;
    if (!hasPlan && workouts.some((w) => finished(w) && w.date === today)) return null;
    const weekday = DAY_LABELS[dayKeyOf(at(today))].toLowerCase();
    const usual = getTemplatesForDayOfWeek(templates, workouts, at(today).getDay())
        .map((r) => ({ ...r, scheduled: Array.isArray(r.template.suggestedDays) && r.template.suggestedDays.includes(weekday) }))
        .sort((a, b) => (b.scheduled - a.scheduled) || (b.score - a.score))
        .find((r) => r.count > 0 || r.scheduled);
    if (usual) return { template: usual.template, next: false };
    const next = hasPlan ? null : nextWorkout({ templates, workouts });
    return next ? { template: next.template, next: true } : null;
}

/**
 * @param {{templates?: object[], workouts?: object[], weekPlan?: object|null, today: string}} args
 *   weekPlan: from currentWeekPlan(), not the saved record
 * @returns {{today: {template: object, next: boolean}|null, comingUp: Array<{template: object, date: string, label: string}>,
 *   others: object[], starters: object[], older: object[], archived: object[]}}
 */
export function workoutsList({ templates = [], workouts = [], weekPlan = null, today }) {
    const { mine, archived } = splitTemplatesForList(templates);
    const live = (templates || []).filter((t) => !t.archived);
    const monday = weekDates(at(today)).mon;
    const satisfied = weekPlan
        ? satisfiedDays(weekPlan, (workouts || []).filter((w) => finished(w) && w.date >= monday), live)
        : new Set();
    const ctx = { templates: live, workouts: workouts || [], today };

    const now = todaysWorkout(weekPlan, satisfied, ctx);
    const placed = new Set(now ? [now.template.id] : []);

    const comingUp = [];
    if (planTemplateIds(weekPlan).length) {
        for (const [id, date] of nextDates(weekPlan, satisfied, ctx)) {
            const template = live.find((t) => t.id === id);
            if (!template || placed.has(id)) continue;
            placed.add(id);
            comingUp.push({ template, date, label: comingLabel(date, today) });
        }
        comingUp.sort((a, b) => a.date.localeCompare(b.date));
    }

    const rest = mine.filter((t) => !placed.has(t.id));
    const lastDate = new Map(rest.map((t) => [t, lastSessionOf(t, workouts)?.date || '']));
    const byRecency = (a, b) => lastDate.get(b).localeCompare(lastDate.get(a)) || nameOf(a).localeCompare(nameOf(b));
    // A starter is never "older": never done would read as "not done in 90 days".
    const starters = rest.filter((t) => t.isDefault).sort((a, b) => (a.starterRank ?? 99) - (b.starterRank ?? 99));
    const { recent, older } = groupMyWorkouts(rest.filter((t) => !t.isDefault).sort(byRecency), {
        lastUsed: (t) => lastDate.get(t) || String(t.createdAt || t.lastUpdated || '').slice(0, 10) || null,
        today,
    });
    return { today: now, comingUp, others: recent, starters, older, archived };
}

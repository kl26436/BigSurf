// Moving a few days for once: what the next seven days hold, what an offer from
// the coach would make of them, and what's kept when they take it. The plan
// itself never changes. Reading it back is moved-days.js, the coach's side is
// functions/move-days-talk.js, the page is ui/own-plan-ui.js.
//
// Pure. Nothing here saves anything.

import { REST, addDaysTo, isOrderPlan, planAhead } from './plan-days.js';
import { MOVE_DAYS, mondayOn, shapeOf, thisWeekOf, withMoved, workoutOn } from './moved-days.js';
import { DAY_KEYS, reflowWeek, satisfiedDays, weekDates } from './week-plan.js';

const finished = (w) => Boolean(w?.completedAt && !w.cancelledAt);
const lc = (s) => String(s || '').trim().toLowerCase();
const at = (date) => new Date(`${date}T12:00:00`);

/**
 * @param {{saved: object, byHand?: boolean, settings: object, workouts: Array, templates: Array, today: string, running?: boolean}} now
 *   saved: the week plan as saved. running: they're in the middle of a workout
 * @returns {{days: Array<{date: string, id: string, fixed?: 'done'|'running'}>,
 *   missed: Array<{date: string, id: string, to: string|null}>, early: Array<{date: string, id: string, done: string}>}}
 *   id: a workout's, or 'rest'. missed: planned earlier this week and not done, with the day it goes on now, if any.
 *   early: done before the day it was planned for
 */
export function daysAhead({ saved, byHand = false, settings, workouts = [], templates = [], today, running = false }) {
    const plan = withMoved(saved, settings, today);
    const dates = Array.from({ length: MOVE_DAYS }, (_, i) => addDaysTo(today, i));
    const known = new Set(templates.filter(t => !t.archived).map(t => t.id));
    const did = workouts.find(w => finished(w) && w.date === today);
    const isIt = (w, id) => (w.templateId ? w.templateId === id : lc(templates.find(t => t.id === id)?.name) === lc(w.workoutType));
    const didId = did && templates.find(t => isIt(did, t.id))?.id;
    const missed = [];
    const early = [];
    const on = {};
    if (isOrderPlan(plan)) {
        const { days } = planAhead(plan, { workouts, templates, today, count: MOVE_DAYS });
        for (const d of days) on[d.date] = d.templateId;
    } else {
        const week = { ...thisWeekOf(plan, today), byHand };
        const monday = mondayOn(today);
        const satisfied = satisfiedDays(week, workouts.filter(w => finished(w) && w.date >= monday && w.date <= today), templates);
        const { effective } = reflowWeek(week, satisfied, at(today));
        const thisWeek = weekDates(at(today));
        for (const key of DAY_KEYS) if (key in effective) on[thisWeek[key]] = effective[key];
        for (const date of dates) if (!(date in on)) on[date] = workoutOn(plan, date);
        for (const key of DAY_KEYS) {
            const date = thisWeek[key];
            const id = week.days[key];
            const over = date < today || (date === today && did);
            if (!id || id === REST || !known.has(id)) continue;
            if (satisfied.has(key)) {
                const w = workouts.find(x => finished(x) && x.date >= monday && x.date <= today && isIt(x, id));
                if (w && w.date < date) early.push({ date, id, done: w.date });
            } else if (over && !(plan.daysFrom && date < plan.daysFrom)) {
                missed.push({ date, id, to: dates.find(d => on[d] === id && !(d === today && did) && d <= addDaysTo(monday, 6)) || null });
            }
        }
    }
    const days = dates.map((date) => {
        const id = known.has(on[date]) ? on[date] : REST;
        if (date !== today || !(did || running)) return { date, id };
        return did ? { date, id: known.has(didId) ? didId : REST, fixed: 'done' } : { date, id, fixed: 'running' };
    });
    return { days, missed, early };
}

/** What the coach's offer changes, without what's already so. @param {Array} days - daysAhead().days */
export const realChanges = (days, moves) => (moves || []).filter(m => days.some(d => d.date === m.date && !d.fixed && d.id !== m.id));

/**
 * What's kept in settings.movedDays.
 * @param {{saved: object, byHand?: boolean, settings: object, ahead: object, next: Array, changes: Array, today: string, nowIso: string}} now
 *   ahead: from daysAhead(). next: from arrange(). changes: what arrange() was given
 */
export function keepMoved({ saved, byHand = false, settings, ahead, next, changes, today, nowIso }) {
    const had = withMoved(saved, settings, today);
    const before = had.moved || had.pins || null;
    const past = (all) => Object.fromEntries(Object.entries(all || {}).filter(([d]) => d < today));
    const last = changes.map(c => c.date).sort().at(-1) || today;
    const base = { at: nowIso, shape: shapeOf(saved), from: before && before.from < today ? before.from : today };
    if (isOrderPlan(saved)) {
        // Only what was settled: the rest of the order goes around it.
        const days = { ...before?.days, ...Object.fromEntries(changes.map(c => [c.date, c.id])) };
        for (const d of Object.keys(days)) if (d < today) delete days[d];
        return { ...base, until: Object.keys(days).sort().at(-1) || last, days, gone: {} };
    }
    const until = [addDaysTo(mondayOn(last), 6), before?.until || ''].sort().at(-1);
    // Settled to the end of the week, or a missed workout would land on a day they just cleared.
    // A rest day of the plan that stays one is left alone: something missed later can still go there.
    const days = {};
    const leave = (d) => d.id === REST && d.was === REST && !before?.days?.[d.date] && [null, REST].includes(workoutOn(saved, d.date));
    for (const d of next) if (d.date <= until && !d.fixed && !leave(d)) days[d.date] = d.id;
    // Done early, and its own day has something else now: it counts on the day it was done.
    for (const e of ahead.early) if (days[e.date] && !days[e.done]) days[e.done] = e.id;
    const count = (key, id) => next.filter(d => d[key] === id).length;
    const gone = {};
    for (const m of ahead.missed) {
        const more = count('id', m.id) - count('was', m.id);
        if (m.to ? more >= 0 : more > 0) gone[m.date] = 'moved'; else if (m.to || !byHand) gone[m.date] = 'out';
    }
    return { ...base, until, days: { ...past(before?.days), ...days }, gone: { ...past(before?.gone), ...gone } };
}

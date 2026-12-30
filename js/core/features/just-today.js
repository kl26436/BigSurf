// Just today — today's version of a workout, agreed with the trainer. It's kept
// beside the plan, in settings.justToday, and never goes into the saved
// workout: it counts for one date and one workout, so tomorrow it's simply gone.
//
//   { date, templateId, was: [the workout then, short], rows: [today's], lines }
//
// The same for one coming day ("Just this Thursday"), in settings.justLater, a
// list: { from, until, ... } in place of the date. It goes with that week's
// workout, so it still counts when they do it a day early or late.
//
// A trip or a sore joint changes every workout for a while: that's for-now.js,
// and a day of it is found here like the others.
//
// Pure. ui/own-plan-ui.js saves it, workout-session.js starts from it.

import { rowName } from './exercise-pool.js';
import { carryInto, onlySwaps } from './own-plan.js';
import { forNowNote, forNowOn } from './for-now.js';
import { setsLine } from './plan-start.js';

const lc = (s) => String(s || '').trim().toLowerCase();
const rowsOf = (t) => (Array.isArray(t?.exercises) ? t.exercises : []);
const filled = (r) => ({ ...r, sets: Number(r.sets) || 3, reps: Number(r.reps || r.defaultReps) || 10 });
const short = (r) => ({ name: rowName(r), sets: r.sets, reps: r.reps, ...(r.repRange ? { repRange: r.repRange } : {}), equipment: r.equipment || null });
const alike = (a, b) => lc(rowName(a)) === lc(rowName(b)) && setsLine(a) === setsLine(b) && lc(a.equipment) === lc(b.equipment) && !a.lighter === !b.lighter;

/** @param {{date: string, template: object, rows: Array, lines: string[], gym?: string|null}} today - gym: another one than usual @returns {object} for settings.justToday */
export const keepForToday = ({ date, template, rows, lines, gym = undefined }) => JSON.parse(JSON.stringify({
    date, templateId: template.id, was: rowsOf(template).map(filled).map(short), rows, lines, gym: gym || undefined,
}));

const plusDays = (date, n) => {
    const d = new Date(`${date}T12:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
};

/**
 * The next time a day of the plan comes round, when it's one that can be changed
 * for once: a plan by weekday, with that workout on it a single time.
 * @param {{order: string[], dayNames?: string[]}} plan - own-plan.js#ownPlan
 * @returns {{date: string, name: string}|null}
 */
export function nextTime(plan, key, today) {
    const at = plan.order.indexOf(key);
    if (at < 0 || !plan.dayNames || plan.order.lastIndexOf(key) !== at) return null;
    const weekday = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7; // Monday is 0
    return { date: plusDays(today, ((at - weekday + 6) % 7) + 1), name: plan.dayNames[at] };
}

/** Add one for a coming day to settings.justLater. What was agreed for that workout before stays in it. @returns {Array} the new list */
export function keepForLater(settings, { date, today, template, rows, lines }) {
    const list = (settings?.justLater || []).filter(k => k.until >= today);
    const had = list.find(k => k.templateId === template.id);
    const now = rowsOf(template).map(filled);
    const both = had ? carryInto(carryInto(had.rows, had.was, now), now, rows) : rows;
    const { date: _date, ...kept } = keepForToday({ date, template, rows: both, lines: [...(had?.lines || []), ...lines] });
    const from = plusDays(date, -6);
    return [...list.filter(k => k !== had), { ...kept, from: from > today ? from : today, until: plusDays(date, 6) }];
}

/**
 * @param {object} template - the saved workout, as it is now
 * @returns {{rows: Array, lines: string[], note: string}|null} note: what it is, in a few words. null when today is like any other day
 */
export function todaysVersion(template, settings, today) {
    if (!template?.id) return null;
    const its = (k) => k?.rows?.length && k.templateId === template.id;
    const day = settings?.justToday;
    const forNow = forNowOn(settings, today);
    const ofNow = forNow?.days.find(its);
    const kept = its(day) && day.date === today ? day : ofNow || (settings?.justLater || []).find(k => its(k) && k.from <= today && today <= k.until);
    if (!kept) return null;
    // The plan may have changed since: that's in today's workout too.
    const now = rowsOf(template).map(filled);
    const rows = carryInto(kept.rows, kept.was || now, now);
    if (!rows.length || (rows.length === now.length && rows.every((r, i) => alike(r, now[i])))) return null;
    const note = kept === ofNow ? forNowNote(forNow) : kept.gym ? `at ${kept.gym}, just today` : 'changed just for today';
    return { rows, lines: kept.lines || forNow?.lines || [], note };
}

/**
 * How each of today's rows relates to the plan's, in the session's own words
 * (session-swap.js): in for another one, extra, or simply the plan's own.
 * @returns {Array<{_inPlanAs: string|false, _switch?: object}|null>}
 */
export function sessionMarks(planned, rows) {
    const trades = onlySwaps(planned.map(filled), rows.map(filled)) || [];
    return rows.map((r, i) => {
        const old = trades.find(t => t.index === i)?.from;
        if (old) return { _inPlanAs: rowName(old), _switch: { planned: rowName(old), from: old.equipment || null, fromId: old.equipmentId || null } };
        return planned.some(p => lc(rowName(p)) === lc(rowName(r))) ? null : { _inPlanAs: false };
    });
}

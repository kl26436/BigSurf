// Just today — today's version of a workout, agreed with the trainer. It's kept
// beside the plan, in settings.justToday, and never goes into the saved
// workout: it counts for one date and one workout, so tomorrow it's simply gone.
//
//   { date, templateId, was: [the workout then, short], rows: [today's], lines }
//
// Pure. ui/own-plan-ui.js saves it, workout-session.js starts from it.

import { rowName } from './exercise-pool.js';
import { carryInto, onlySwaps } from './own-plan.js';
import { setsLine } from './plan-start.js';

const lc = (s) => String(s || '').trim().toLowerCase();
const rowsOf = (t) => (Array.isArray(t?.exercises) ? t.exercises : []);
const filled = (r) => ({ ...r, sets: Number(r.sets) || 3, reps: Number(r.reps || r.defaultReps) || 10 });
const short = (r) => ({ name: rowName(r), sets: r.sets, reps: r.reps, ...(r.repRange ? { repRange: r.repRange } : {}), equipment: r.equipment || null });
const alike = (a, b) => lc(rowName(a)) === lc(rowName(b)) && setsLine(a) === setsLine(b) && lc(a.equipment) === lc(b.equipment);

/** @param {{date: string, template: object, rows: Array, lines: string[]}} today @returns {object} for settings.justToday */
export const keepForToday = ({ date, template, rows, lines }) => JSON.parse(JSON.stringify({
    date, templateId: template.id, was: rowsOf(template).map(filled).map(short), rows, lines,
}));

/**
 * @param {object} template - the saved workout, as it is now
 * @returns {{rows: Array, lines: string[]}|null} null when today is like any other day
 */
export function todaysVersion(template, settings, today) {
    const kept = settings?.justToday;
    if (!kept?.rows?.length || kept.date !== today || !template?.id || kept.templateId !== template.id) return null;
    // The plan may have changed since: that's in today's workout too.
    const now = rowsOf(template).map(filled);
    const rows = carryInto(kept.rows, kept.was || now, now);
    if (!rows.length || (rows.length === now.length && rows.every((r, i) => alike(r, now[i])))) return null;
    return { rows, lines: kept.lines || [] };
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

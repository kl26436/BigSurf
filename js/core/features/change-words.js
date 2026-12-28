// What the plan page, Home and the workout editor say about exercises that
// change. exercise-clock.js decides; this puts it in words and in lists.
//
// Pure.

import { VARIETY, DEFAULT_VARIETY } from './exercise-clock.js';
import { rowName } from './exercise-pool.js';

/** Weeks before its time is up that an exercise shows under "Changing soon". */
const SOON_WEEKS = 2;
/** Someone coming back to a workout after this long doesn't need last season's news. */
const NEWS_DAYS = 21;

const lc = (s) => String(s || '').trim().toLowerCase();
const weeksText = (n) => (n === 1 ? '1 week' : `${n} weeks`);
const day = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00`);
const shortDate = (d) => day(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
/** "it hadn’t gone up in 4 visits" → "It hadn’t gone up in 4 visits." */
export const sentence = (s) => (s ? `${s.charAt(0).toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? '' : '.'}` : '');

export const VARIETY_CHOICES = [['steady', 'Keep steady'], ['some', 'Some'], ['lots', 'A lot']];

/** One line under the choice, from the same numbers the rules use. */
export function varietyLine(variety) {
    const key = VARIETY[variety] ? variety : DEFAULT_VARIETY;
    const { small, main, takeTurns } = VARIETY[key];
    const often = `Smaller lifts change every ${small.from} to ${small.by} weeks, or sooner if they stall.`;
    if (takeTurns) return `${often} Some pairs take turns, a week each.`;
    return main ? often : `${often} Main lifts stay.`;
}

/** "Up 8% in 7 weeks", "5 weeks so far", "Not done yet". */
function ageText({ weeks, visits, gain }) {
    if (!visits) return 'Not done yet';
    if (weeks < 1) return visits === 1 ? 'Done once' : 'New this week';
    return gain > 0 ? `Up ${gain}% in ${weeksText(weeks)}` : weeksText(weeks);
}

/**
 * The plan's exercises in the lists the Plan page shows.
 * @param {{slots: Array, changes: Array, variety: string, today: string}} args - slots and changes from planChanges()
 * @returns {{staying: Array, soon: Array, improving: Array, rest: Array}} rows {templateId, templateName, index, name, line, keep, change, main}
 */
export function groupSlots({ slots = [], changes = [], variety = DEFAULT_VARIETY, today } = {}) {
    const rule = VARIETY[variety] || VARIETY[DEFAULT_VARIETY];
    const out = { staying: [], soon: [], improving: [], rest: [] };
    const seen = new Set();
    for (const s of slots) {
        // The same lift can sit in two workouts. A main lift is one line, whichever day it's on.
        const key = s.main ? lc(s.name) : `${s.templateId}|${lc(s.name)}`;
        if (!s.name || seen.has(key)) continue;
        seen.add(key);
        const asked = s.code === 'asked' || s.code === 'hurts';
        const row = { templateId: s.templateId, templateName: s.templateName, index: s.index, name: s.name, main: s.main, keep: s.code === 'kept', change: asked, line: ageText(s.age) };
        const span = s.main ? rule.main : rule.small;
        const turns = (s.row?.alternates || []).length ? 2 : 1;
        const near = s.code === 'early' && span && s.age.weeks >= (span.by - SOON_WEEKS) * turns;
        const coming = changes.some(c => c.templateId === s.templateId && c.index === s.index);
        if (s.code === 'kept') {
            const held = s.row?.holdUntil && today < s.row.holdUntil && !s.row.keep;
            out.staying.push({ ...row, line: held ? `Staying until ${shortDate(s.row.holdUntil)}, because you put it back` : 'You asked to keep it' });
        } else if (s.stay) {
            out.staying.push({ ...row, line: 'Nothing else at your gym does this yet' });
        } else if (asked) {
            out.soon.push({ ...row, line: s.code === 'hurts' ? 'Changes on Sunday. It was bothering you' : 'Changes on Sunday, because you asked' });
        } else if (s.main) {
            out.staying.push({ ...row, line: s.due ? `${ageText(s.age)}. Changes after your next lighter week` : ageText(s.age) });
        } else if (s.due || near) {
            const why = s.code === 'stuck' ? `Hasn’t gone up in ${s.age.stuckVisits} visits` : s.code === 'skipped' ? `Skipped ${s.age.skipped} times running` : ageText(s.age);
            out.soon.push({ ...row, line: s.due && !coming ? `${why}. After the others in this workout` : why });
        } else if (s.code === 'improving') {
            out.improving.push(row);
        } else if (s.code === 'steady') {
            out.staying.push(row);
        } else out.rest.push(row);
    }
    return out;
}

/** One change, said plainly: "Preacher Curl, in for Cable Curl". */
export function changeTitle(c) {
    if (c.kind === 'turns') return `${c.from} and ${c.to} take turns`;
    if (lc(c.from) === lc(c.to)) return `${c.to}, now on ${c.equipment || 'another machine'}`;
    return `${c.to}, in for ${c.from}`;
}

/**
 * What changed in a workout since it was last done, newest first. Read from
 * the rows themselves, so a change someone put back is simply gone.
 * @returns {Array<{to:string, title:string, why:string}>}
 */
export function newSinceLast(template, workouts = [], today) {
    const last = (workouts || []).filter(w => w?.date && w.completedAt && !w.cancelledAt
        && (w.templateId === template?.id || lc(w.workoutType) === lc(template?.name || template?.day)))
        .sort((a, b) => b.date.localeCompare(a.date))[0] || null;
    const didIt = new Set(Object.entries(last?.exercises || {}).map(([k, ex]) => `${lc(last.exerciseNames?.[k] || ex?.name || ex?.machine)}|${lc(ex?.equipment)}`));
    const rows = Array.isArray(template?.exercises) ? template.exercises : [];
    return rows.filter((r) => {
        const at = r?.rotatedFrom && r.rotatedAt ? String(r.rotatedAt).slice(0, 10) : null;
        if (!at || (last && at < last.date) || (day(today) - day(at)) / 86400000 > NEWS_DAYS) return false;
        return !didIt.has(`${lc(rowName(r))}|${lc(r.equipment)}`) && !didIt.has(`${lc(rowName(r))}|`);
    }).sort((a, b) => String(b.rotatedAt).localeCompare(String(a.rotatedAt))).map(r => ({
        to: rowName(r),
        title: changeTitle({ kind: 'swap', from: r.rotatedFrom, to: rowName(r), equipment: r.equipment }),
        why: sentence(r.rotatedWhy || ''),
    }));
}

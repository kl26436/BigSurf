// A week someone puts together themselves: Monday to Sunday, one workout per
// day, days left open for as long as they like. It is the saved week plan
// (week-plan.js, same shape), so Home, the Workouts page and the coach read it
// like any other. This decides what a change does and what the page says.
//
// Only for people whose days are their own: a plan that runs in order, or one
// the app is running week by week, has its own screens and is never changed here.
//
// Pure: own-week-ui.js draws and saves it.

import { rowName } from './exercise-pool.js';
import { setsByMuscle } from './ready-workouts.js';
import { DAY_KEYS, DAY_LABELS, dayKeyOf, weekDates } from './week-plan.js';

const nameOf = (t) => t?.name || t?.day || 'Workout';
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const rowsOf = (t) => (Array.isArray(t?.exercises) ? t.exercises : Object.values(t?.exercises || {}));

/** "Monday, Wednesday and Friday" */
export const listed = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] || '');

/**
 * The week as it stands. A workout that was deleted or archived leaves its day
 * open. Someone who never had a week starts from the days they picked on their
 * workouts, so nothing they already said is asked again.
 * @returns {{days: Object<string, string|null>, restDays: string[]}}
 */
export function weekOf(saved, templates = []) {
    const live = templates.filter(t => t && !t.archived);
    const known = new Set(live.map(t => t.id));
    const restDays = DAY_KEYS.filter(d => (saved?.restDays || []).includes(d));
    const days = {};
    for (const d of DAY_KEYS) {
        const id = saved ? saved.days?.[d]
            : live.find(t => (t.suggestedDays || []).includes(DAY_LABELS[d].toLowerCase()))?.id;
        days[d] = id && known.has(id) && !restDays.includes(d) ? id : null;
    }
    return { days, restDays };
}

/** One day changed. `value`: a workout's id, 'rest', or null for open. */
export function withDay(week, key, value) {
    return {
        days: { ...week.days, [key]: value === 'rest' ? null : value || null },
        restDays: DAY_KEYS.filter(d => (d === key ? value === 'rest' : week.restDays.includes(d))),
    };
}

/** A workout on exactly these days; it leaves the others it was on. */
export function withDays(week, id, keys) {
    return DAY_KEYS.reduce((w, d) => (keys.includes(d) ? withDay(w, d, id) : w.days[d] === id ? withDay(w, d, null) : w), week);
}

/** The days a workout is on: ['mon', 'fri'] */
export const daysOf = (week, id) => DAY_KEYS.filter(d => week.days[d] === id);

/** "Monday and Friday" */
export const dayNames = (keys) => listed(keys.map(d => DAY_LABELS[d]));

export const countSet = (week) => DAY_KEYS.filter(d => week.days[d]).length;
export const openDays = (week) => DAY_KEYS.filter(d => !week.days[d] && !week.restDays.includes(d));

/** "2 days set, 4 open" */
export function weekLine(week) {
    const set = countSet(week);
    if (!set) return 'Nothing set yet';
    const open = openDays(week).length;
    return `${plural(set, 'day')} set${open ? `, ${open} open` : ''}`;
}

/** What to say after a workout landed on a day: whose place it took, when it took one. */
export function placedLine(before, key, id, templates) {
    const name = (x) => nameOf(templates.find(t => t.id === x));
    const was = before.days[key];
    return was && was !== id
        ? `${DAY_LABELS[key]} was ${name(was)}. Now it’s ${name(id)}.`
        : `${name(id)}, every ${DAY_LABELS[key]}`;
}

// ── What a workout trains ────────────────────────────────────────────

const AREAS = {
    Chest: ['chest'], Back: ['back'], Shoulders: ['shoulders'], Arms: ['biceps', 'triceps', 'forearms'],
    Legs: ['quads', 'hamstrings', 'glutes', 'calves'], Core: ['core'],
};

/** The parts of the body a workout trains, most sets first: ['Chest', 'Arms'] */
export function areasOf(rows, library = []) {
    const sets = {};
    for (const [muscle, n] of setsByMuscle(rows, library)) {
        const area = Object.keys(AREAS).find(a => AREAS[a].includes(muscle));
        if (area) sets[area] = (sets[area] || 0) + n;
    }
    return Object.entries(sets).sort((a, b) => b[1] - a[1]).map(([a]) => a);
}

/** A name nobody has to type, and one that isn't taken: "Chest and arms", "Full body 2". */
export function nameFor(rows, library = [], taken = []) {
    const areas = areasOf(rows, library);
    const base = !areas.length ? (rowsOf({ exercises: rows }).length === 1 ? rowName(rows[0]) : 'My workout')
        : areas.length > 3 ? 'Full body'
            : areas.slice(0, 2).map((a, i) => (i ? a.toLowerCase() : a)).join(' and ');
    const used = new Set(taken.map(t => String(t || '').trim().toLowerCase()));
    let out = base;
    for (let n = 2; used.has(out.toLowerCase()); n += 1) out = `${base} ${n}`;
    return out;
}

/**
 * One thing worth knowing about the week, or null. Quiet until two days are
 * set, since one workout says nothing about a week.
 * @returns {{text: string, day: string|null, part: string|null}|null} day and part: what adding one would fill
 */
export function weekTip(week, templates = [], library = []) {
    if (countSet(week) < 2) return null;
    const on = DAY_KEYS.map(d => areasOf(rowsOf(templates.find(t => t.id === week.days[d])), library));
    const next = (i) => (i + 1) % 7;
    const free = openDays(week).map(d => DAY_KEYS.indexOf(d));
    // An open day with a day off beside it before one squeezed between two workouts.
    const day = free.find(i => !on[(i + 6) % 7].length || !on[next(i)].length) ?? free[0];
    const gap = ['Legs', 'Back', 'Chest'].find(a => !on.some(list => list.includes(a)));
    if (gap && day !== undefined) {
        return { text: `No ${gap.toLowerCase()} yet. ${DAY_LABELS[DAY_KEYS[day]]} is open.`, day: DAY_KEYS[day], part: gap };
    }
    const twice = on.findIndex((list, i) => list.length && list[0] === on[next(i)][0]);
    if (twice < 0) return null;
    const both = [twice, next(twice)].map(i => DAY_LABELS[DAY_KEYS[i]]);
    return { text: `${on[twice][0]} ${on[twice][0].endsWith('s') ? 'lead' : 'leads'} on both ${both[0]} and ${both[1]}. A day between gives ${on[twice][0].endsWith('s') ? 'them' : 'it'} time to recover.`, day: null, part: null };
}

// ── Home ─────────────────────────────────────────────────────────────

/**
 * An earlier day this week that went by without its workout. It's offered, not
 * moved. Days before the week was last changed don't count: nobody missed the
 * Monday of a week they made on Thursday.
 * @returns {{day: string, templateId: string}|null} day: 'Monday'
 */
export function missedDay(plan, satisfied, today = new Date()) {
    const dates = weekDates(today);
    const saved = plan?.updatedAt ? new Date(plan.updatedAt) : null;
    const since = saved && !Number.isNaN(saved.getTime()) ? saved : null;
    // As a local date, the way workouts are dated.
    const from = since ? weekDates(since)[dayKeyOf(since)] : '';
    const key = DAY_KEYS.slice(0, DAY_KEYS.indexOf(dayKeyOf(today)))
        .find(d => plan?.days?.[d] && !satisfied.has(d) && dates[d] >= from);
    return key ? { day: DAY_LABELS[key], templateId: plan.days[key] } : null;
}

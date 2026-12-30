// The report card's week, in the order the page tells it: workouts done, what
// went up, what comes next. features/report-card.js still works out the one
// idea for next week (and everything the coach reads); this is only what's on
// the page, so it can change without changing what the coach is told.
//
// Pure. Weights come back as numbers in the display unit; the page formats them.

import { workoutOn } from './moved-days.js';
import { buildExerciseSessions, machineKey } from './progression.js';
import { addDaysTo, isOrderPlan, planAhead, workoutsPerWeek } from './plan-days.js';
import { dayIndex } from './report-card.js';

const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'];
/** Someone is new until this many days after their first workout. */
const NEW_DAYS = 14;
const SHOWN = 3;

const round1 = (n) => Math.round(n * 10) / 10;
const words = (n) => NUMBER_WORDS[n] || String(n);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const finished = (w) => w?.date && w.completedAt && !w.cancelledAt;
const nameIn = (w, key, ex) => w.exerciseNames?.[key] || ex?.name || ex?.machine || null;
const mondayFor = (date) => addDaysTo(date, -dayIndex(date));
const daysIn = (list, from, to) => new Set(list.filter(w => w.date >= from && w.date <= to).map(w => w.date)).size;
const setsDone = (ex) => (ex?.sets || []).filter(s => s && s.completed !== false && s.reps > 0 && (s.type || 'working') !== 'warmup');

/** Every week with a finished workout, as Mondays, oldest first, none after `latest`. */
export function weeksTrained(workouts = [], latest = null) {
    return [...new Set(workouts.filter(finished).map(w => mondayFor(w.date)))].filter(m => !latest || m <= latest).sort();
}

/**
 * How many workouts were planned for a week. Only the plan that was running
 * then can say: one made after the week ended would grade it by the wrong number.
 * @returns {number|null} null = we can't know
 */
export function plannedFor(week, { weekPlan = null, program = null, settings = {}, today } = {}) {
    const startedAfter = (d) => !!d && String(d).slice(0, 10) > week.to;
    if (startedAfter(weekPlan?.updatedAt) || startedAfter(program?.startDate)) return null;
    if (today > addDaysTo(week.to, 7)) return null;
    if (isOrderPlan(weekPlan)) return Math.round(workoutsPerWeek(weekPlan)) || null;
    const days = Object.values(weekPlan?.days || {}).filter(v => v && v !== 'rest').length;
    const goal = Number(settings?.weeklyGoal);
    return days || (goal > 0 ? Math.min(7, goal) : null);
}

function lineFor({ did, of, before, first, running }) {
    if (first) return 'Off to a good start';
    if (!did) return running ? 'Your week starts here' : 'A week off';
    if (of && did > of) return `${cap(words(did - of))} more than planned`;
    if (of && did === of) return 'Everything you planned';
    if (running) return 'So far this week';
    if (!before) return 'Good to have you back';
    if (did > before) return `${cap(words(did - before))} more than the week before`;
    return did === before ? 'Same as the week before' : 'A quieter week';
}

/** Best sets with no weight on them (push-ups, pull-ups), newest first. */
function repSessions(workouts, name) {
    const out = [];
    for (const w of workouts) {
        for (const [key, ex] of Object.entries(w.exercises || {})) {
            if (nameIn(w, key, ex) !== name) continue;
            const sets = setsDone(ex);
            if (!sets.length || sets.some(s => s.weight > 0)) continue;
            out.push({ date: w.date, topWeight: 0, topReps: Math.max(...sets.map(s => s.reps)) });
        }
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
}

const beats = (a, b) => a.topWeight > b.topWeight || (a.topWeight === b.topWeight && a.topReps > b.topReps);
const bestOf = (list) => list.reduce((best, s) => (!best || beats(s, best) ? s : best), null);

/**
 * How one exercise's best set of the week compares with what came before it.
 * kind: 'best' (never done better) | 'up' (better than last time) | 'same' | 'less' | 'new'
 */
function compare(sessions, week) {
    const top = bestOf(sessions.filter(s => s.date >= week.from && s.date <= week.to).reverse());
    if (!top) return null;
    const earlier = sessions.filter(s => s.date < top.date);
    const out = { weight: top.topWeight, reps: top.topReps };
    if (!earlier.length) return { ...out, kind: 'new', gain: 0, moreWeight: 0, moreReps: 0 };
    const ever = bestOf(earlier);
    const past = beats(top, ever) ? ever : earlier[0];
    const kind = past === ever && beats(top, ever) ? 'best' : beats(top, past) ? 'up' : beats(past, top) ? 'less' : 'same';
    const worth = (s) => (s.topWeight || 1) * (1 + Math.min(s.topReps, 12) / 30);
    return {
        ...out, kind, gain: worth(top) / worth(past) - 1,
        moreWeight: Math.max(0, round1(top.topWeight - past.topWeight)),
        moreReps: top.topWeight === past.topWeight ? Math.max(0, top.topReps - past.topReps) : 0,
    };
}

/** Every exercise done this week with how it went, one entry per exercise and machine. */
function results(done, week, unit) {
    const seen = new Map();
    for (const w of done.filter(x => x.date >= week.from && x.date <= week.to)) {
        for (const [key, ex] of Object.entries(w.exercises || {})) {
            const name = nameIn(w, key, ex);
            if (!name || !setsDone(ex).length) continue;
            const id = `${name}|${machineKey(ex.equipment)}`;
            if (!seen.has(id)) seen.set(id, { name, equipment: ex.equipment || null, equipmentId: ex.equipmentId || null });
        }
    }
    const out = [];
    for (const e of seen.values()) {
        const machine = e.equipment ? { name: e.equipment, id: e.equipmentId } : null;
        const weighted = buildExerciseSessions(done, e.name, unit, { machine }).map(s => ({ date: s.date, topWeight: s.topWeight, topReps: s.topReps || s.maxReps }));
        const r = compare(weighted, week) || compare(repSessions(done, e.name), week);
        if (r) out.push({ name: e.name, ...r });
    }
    // The same exercise on two machines shows once, at its better result.
    const rank = { best: 0, up: 1, same: 2, new: 3, less: 4 };
    const byName = new Map();
    for (const r of out.sort((a, b) => rank[a.kind] - rank[b.kind] || b.gain - a.gain)) if (!byName.has(r.name)) byName.set(r.name, r);
    return [...byName.values()];
}

/** The three to show, and what to call them. Good news first; a week without any still shows the work. */
function wentUp(rows, { isNew, lighter }) {
    const of = (...kinds) => rows.filter(r => kinds.includes(r.kind));
    // All of them bests, or the bests together with the ones that beat last time.
    const best = of('best');
    const all = of('best', 'up');
    const onlyBests = best.length >= Math.min(SHOWN, all.length);
    const groups = [
        [isNew ? 'Already going up' : onlyBests ? 'Your best yet' : 'Going up', all],
        ['You kept these up', of('same')],
        [isNew ? 'What you tried' : 'New this week', of('new')],
        [lighter ? 'A lighter week' : 'What you did', of('less')],
    ];
    const at = groups.findIndex(([, list]) => list.length);
    if (at < 0) return { title: '', rows: [], more: 0 };
    const [title, list] = groups[at];
    const more = at === 0 ? Math.max(0, all.length - SHOWN) : 0;
    return { title, rows: list.slice(0, SHOWN), more };
}

/** What's planned in the seven days after a week, from today on. */
export function daysAfter(week, { weekPlan = null, workouts = [], templates = [], today } = {}) {
    const from = addDaysTo(week.to, 1);
    const to = addDaysTo(week.to, 7);
    const known = new Map(templates.map(t => [t.id, t.name || t.workoutName || 'Workout']));
    let days;
    if (isOrderPlan(weekPlan)) {
        days = planAhead(weekPlan, { workouts, templates, today, count: 15 }).days.map(d => ({ date: d.date, id: d.index == null ? null : d.templateId }));
    } else {
        days = WEEKDAYS.map((_, i) => ({ date: addDaysTo(from, i), id: workoutOn(weekPlan, addDaysTo(from, i)) }));
        const trainedToday = workouts.some(w => finished(w) && w.date === today);
        days = days.filter(d => d.date > today || (d.date === today && !trainedToday));
    }
    return days.filter(d => d.date >= from && d.date <= to && known.has(d.id))
        .map(d => ({ date: d.date, templateId: d.id, name: known.get(d.id), day: d.date === today ? 'today' : DAY_NAMES[dayIndex(d.date)] }));
}

/**
 * @param {object} args
 * @param {{from: string, to: string}} args.week - Monday to Sunday
 * @param {number|null} args.planned - from plannedFor() or the saved card
 * @param {boolean} [args.lighter] - it was meant to be a lighter week
 * @param {boolean} [args.running] - there may still be workouts to come
 * @returns {{from, to, did, of, line, first, days: Array<{date, letter, name, exercises: string[]}>,
 *   up: {title: string, rows: Array, more: number}}}
 */
export function weekStory({ workouts = [], week, planned = null, today, unit = 'lbs', lighter = false, running = today < week.to } = {}) {
    const done = workouts.filter(finished);
    const inWeek = done.filter(w => w.date >= week.from && w.date <= week.to).sort((a, b) => String(a.completedAt).localeCompare(String(b.completedAt)));
    const started = done.reduce((d, w) => (!d || w.date < d ? w.date : d), null);
    const first = !!started && started >= week.from && started <= week.to;
    const days = Array.from({ length: 7 }, (_, i) => {
        const date = addDaysTo(week.from, i);
        const here = inWeek.filter(w => w.date === date);
        return {
            date, letter: DAY_NAMES[i][0], day: DAY_NAMES[i],
            name: here[0] ? here[0].workoutType || here[0].templateName || 'Workout' : null,
            exercises: here.flatMap(w => Object.entries(w.exercises || {}).filter(([, ex]) => setsDone(ex).length).map(([k, ex]) => nameIn(w, k, ex))).filter(Boolean),
        };
    });
    const did = days.filter(d => d.name).length;
    const before = daysIn(done, addDaysTo(week.from, -7), addDaysTo(week.from, -1));
    const isNew = !!started && addDaysTo(started, NEW_DAYS) > week.to;
    return {
        from: week.from, to: week.to, did, of: planned, first, days,
        line: lineFor({ did, of: planned, before, first, running }),
        up: wentUp(results(done, week, unit), { isNew, lighter }),
    };
}

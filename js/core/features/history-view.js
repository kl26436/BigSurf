// What History says: the type of a workout, its sets in one line, what went up,
// the weeks of the list, and finding an exercise. Pure, but for the unit words.
// workout-history.js and history-search-ui.js draw it.

import { displayWeight, unitLabel } from '../ui/ui-helpers.js';
import { exerciseNameMatches, workoutCategory } from '../utils/workout-helpers.js';
import { finished, lastTime, topOf, working } from './home-day.js';
import { isCardioExercise } from './metrics/aggregators.js';
import { groupOfMuscle, muscleKey, muscleName, shoulderPartMatches } from './muscle-map.js';
import { weekDates } from './week-plan.js';

const keyOf = (s) => String(s || '').trim().toLowerCase();
const clean = (n) => String(Math.round(n * 10) / 10);
const exerciseOrder = ([a], [b]) => a.localeCompare(b, undefined, { numeric: true });
const localDate = (s) => new Date(`${s}T12:00:00`);

// The oldest workouts kept the names only on the plan they came from.
const plannedName = (workout, key) => {
    const row = workout.originalWorkout?.exercises?.[Number(key.replace('exercise_', ''))];
    return row?.name || row?.machine || '';
};

/** A workout's exercises in the order they were done: [{ key, name, ex }]. */
export const exercisesOf = (workout) => Object.entries(workout?.exercises || {}).sort(exerciseOrder)
    .map(([key, ex]) => ({ key, ex, name: workout.exerciseNames?.[key] || ex?.name || ex?.machine || plannedName(workout, key) })).filter(e => e.name);

// ── The type of a workout ───────────────────────────────────────────

/** The picture for each type; `like` is the muscle or body part shown until its own picture is loaded. */
export const WORKOUT_TYPES = {
    push: { like: 'Chest' }, pull: { like: 'Back' }, legs: { like: 'Legs' }, upper: { like: 'Chest' }, full: { like: 'Legs' },
    chest: { like: 'Chest' }, back: { like: 'Back' }, shoulders: { like: 'Shoulders' }, arms: { like: 'Arms' },
    'chest-arms': { like: 'Chest' }, 'back-shoulders': { like: 'Back' }, core: { like: 'Core' }, glutes: { like: 'Glutes' }, cardio: { like: 'Cardio' },
};

const NAMED = [['push', /\bpush\b/], ['pull', /\bpull\b/], ['legs', /\blegs?\b|\blower\b/], ['upper', /\bupper\b(?! (back|chest))/], ['full', /\bfull[- ]?body\b/], ['cardio', /\bcardio\b/]];

/**
 * Which picture a workout gets: what its name says (Push, Legs), else what most
 * of its sets were for.
 * @param {object} workout
 * @param {{name?: string, template?: object|null}} [about]
 * @returns {keyof typeof WORKOUT_TYPES}
 */
export function workoutType(workout, { name = workout?.workoutType || '', template = null } = {}) {
    const said = NAMED.filter(([, re]) => re.test(name.toLowerCase())).map(([type]) => type);
    if (said.length === 1) return said[0];
    if (said.includes('push') && said.includes('pull')) return said.includes('legs') ? 'full' : 'upper';

    const sets = {};
    let all = 0;
    let cardio = 0;
    const list = exercisesOf(workout);
    const anySets = list.some(e => working(e.ex).length);
    for (const { name: exercise, ex } of list) {
        const n = anySets ? working(ex).length : 1;
        if (isCardioExercise(exercise)) { cardio += n; continue; }
        const key = muscleKey(exercise, ex?.bodyPart);
        const part = key === 'rear-shoulders' ? 'rear' : key === 'biceps' || key === 'forearms' ? 'pullArms' : key === 'triceps' ? 'triceps' : groupOfMuscle(key);
        if (!part || !n) continue;
        sets[part] = (sets[part] || 0) + n;
        all += n;
    }
    if (cardio > all) return 'cardio';
    const of = (...parts) => parts.reduce((sum, p) => sum + (sets[p] || 0), 0);
    if (all && of('Core') / all >= 0.5) return 'core';
    const lifts = all - of('Core');
    if (!lifts) {
        const kind = workoutCategory(workout, template);
        return WORKOUT_TYPES[kind] ? kind : 'full';
    }
    const share = (...parts) => of(...parts) / lifts;
    const arms = share('pullArms', 'triceps');
    const front = share('Shoulders');
    if (share('Glutes') >= 0.5) return 'glutes';
    if (share('Legs', 'Glutes') >= 0.7) return 'legs';
    if (share('Chest') >= 0.6) return 'chest';
    if (share('Back') >= 0.6 && front < 0.15) return 'back';
    if (share('Shoulders', 'rear') >= 0.6) return 'shoulders';
    if (share('Chest', 'pullArms', 'triceps') >= 0.75 && share('Chest') >= 0.2 && share('pullArms') >= 0.1) return 'chest-arms';
    if (arms >= 0.6) return 'arms';
    if (share('Chest', 'Shoulders', 'triceps') >= 0.75) return 'push';
    if (front >= 0.15 && share('Back') >= 0.25 && share('Back', 'Shoulders', 'rear') >= 0.75) return 'back-shoulders';
    if (share('Back', 'rear', 'pullArms') >= 0.75) return 'pull';
    return share('Legs', 'Glutes') <= 0.2 ? 'upper' : 'full';
}

// ── Sets, and what went up ──────────────────────────────────────────

/** An exercise's working sets in one line: "3 × 10 at 145 lb", "10, 9, 8 at 145 lb", "10 at 135, 8 at 145 lb". */
export function setsLine(ex, unit = 'lbs') {
    const sets = working(ex).map(s => ({ reps: Number(s.reps), load: Number(s.weight) > 0 ? displayWeight(s.weight, s.originalUnit || 'lbs', unit).value : 0 }));
    if (!sets.length) return '';
    const word = unitLabel(unit);
    const reps = (group) => (group.every(s => s.reps === group[0].reps) ? (group.length > 1 ? `${group.length} × ${group[0].reps}` : String(group[0].reps)) : group.map(s => s.reps).join(', '));
    const groups = [];
    for (const s of sets) {
        if (groups.at(-1)?.[0].load === s.load) groups.at(-1).push(s);
        else groups.push([s]);
    }
    if (groups.length === 1) {
        const said = reps(groups[0]);
        return groups[0][0].load ? `${said} at ${clean(groups[0][0].load)} ${word}` : `${said} rep${said === '1' ? '' : 's'}`;
    }
    return `${groups.map(g => (g[0].load ? `${reps(g)} at ${clean(g[0].load)}` : `${reps(g)} without weight`)).join(', ')} ${groups.at(-1)[0].load ? word : ''}`.trim();
}

/** "Effort 8" or "Effort 7 to 9", when it was logged. */
export function effortLine(ex) {
    const said = working(ex).map(s => s.rpe).filter(n => n != null && n !== '').map(Number).filter(Number.isFinite);
    if (!said.length) return '';
    const low = Math.min(...said);
    const high = Math.max(...said);
    return `Effort ${low === high ? low : `${low} to ${high}`} of 10`;
}

const TIMES_BEFORE_A_BEST = 3; // before this, nearly every time would be one
const machineOf = (ex) => ex?.equipmentId || keyOf(ex?.equipment);

/**
 * The heaviest-ever lifts, by the workout they happened in. An exercise counts
 * per machine, since two machines' numbers don't compare.
 * @param {object[]} workouts
 * @returns {Map<string, Array<{name: string, load: number}>>} by workout id, the biggest step up first
 */
export function newBests(workouts, unit = 'lbs') {
    const best = new Map();
    const out = new Map();
    for (const w of (workouts || []).filter(finished).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.completedAt).localeCompare(String(b.completedAt)))) {
        for (const { name, ex } of exercisesOf(w)) {
            const top = topOf(ex, unit);
            if (!top?.load) continue;
            const key = `${keyOf(name)}|${machineOf(ex)}`;
            const had = best.get(key);
            if (had && had.times >= TIMES_BEFORE_A_BEST && top.load > had.load) {
                const id = w.docId || w.id;
                out.set(id, [...(out.get(id) || []), { name, load: top.load, step: top.load / had.load }].sort((a, b) => b.step - a.step));
            }
            best.set(key, { load: Math.max(top.load, had?.load || 0), times: (had?.times || 0) + 1 });
        }
    }
    return out;
}

/** "Cable Row 130 lb, new best", with how many more there were. */
export function bestLine(bests, unit = 'lbs') {
    if (!bests?.length) return '';
    const first = `${bests[0].name} ${clean(bests[0].load)} ${unitLabel(unit)}`;
    return bests.length === 1 ? `${first}, new best` : `${first} and ${bests.length - 1} more new best${bests.length === 2 ? '' : 's'}`;
}

/** What got better since the time before, on the same machine. '' when nothing did. */
export function betterLine(workout, name, ex, workouts, unit = 'lbs') {
    const top = topOf(ex, unit);
    const before = top && topOf(lastTime(workout, name, ex, workouts).ex, unit);
    if (!before) return '';
    const more = Math.round((top.load - before.load) * 10) / 10;
    if (more > 0) return `Up ${more} ${unitLabel(unit)}`;
    const reps = top.reps - before.reps;
    return more === 0 && reps > 0 ? `${reps} more rep${reps === 1 ? '' : 's'}` : '';
}

// ── The list ────────────────────────────────────────────────────────

const mondayOf = (date) => weekDates(localDate(date)).mon;
const addDays = (date, n) => {
    const d = localDate(date);
    d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const monthDay = (date) => localDate(date).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });

function weekName(monday, today) {
    const now = mondayOf(today);
    if (monday === now) return 'This week';
    if (monday === addDays(now, -7)) return 'Last week';
    const sunday = addDays(monday, 6);
    return `${monthDay(monday)} to ${monday.slice(0, 7) === sunday.slice(0, 7) ? Number(sunday.slice(8)) : monthDay(sunday)}`;
}

/**
 * Workouts by week, newest first. This month shows the last few weeks, wherever
 * they fall; another month shows just its own.
 * @param {object[]} workouts
 * @param {{month: string, today: string, weeks?: number}} about - month: 'YYYY-MM'
 * @returns {{weeks: Array<{name: string, workouts: object[]}>, more: boolean}}
 */
export function weeksOfHistory(workouts, { month, today, weeks = 4 }) {
    const current = month === today.slice(0, 7);
    const from = addDays(mondayOf(today), -7 * (weeks - 1));
    const dated = (workouts || []).filter(w => /^\d{4}-\d\d-\d\d$/.test(w?.date || ''));
    const shown = dated.filter(w => (current ? w.date >= from : w.date.startsWith(month)))
        .sort((a, b) => b.date.localeCompare(a.date) || String(b.startedAt || '').localeCompare(String(a.startedAt || '')));
    const byWeek = new Map();
    for (const w of shown) {
        const monday = mondayOf(w.date);
        byWeek.set(monday, [...(byWeek.get(monday) || []), w]);
    }
    return { weeks: [...byWeek].map(([monday, list]) => ({ name: weekName(monday, today), workouts: list })), more: current && dated.some(w => w.date < from) };
}

/** The row over the list when the log has something odd, or '' */
export function logCheckTitle(problems) {
    const n = problems?.length || 0;
    if (!n) return '';
    if (problems.every(p => p.kind === 'weight' && p.problem?.why !== 'reps')) return `${n} weight${n === 1 ? ' looks' : 's look'} off`;
    return `${n} thing${n === 1 ? '' : 's'} in your log look${n === 1 ? 's' : ''} off`;
}

// ── Finding an exercise ─────────────────────────────────────────────

/**
 * Every exercise in the log with each time it was done, newest first. An old
 * name counts for the exercise it belongs to now.
 * @returns {Array<{name: string, aka: string[], muscle: string, group: string, times: Array<{workout: object, ex: object}>}>} most recent first
 */
export function exerciseLog(workouts, library = []) {
    const now = new Map();
    for (const e of library || []) for (const a of e?.aka || []) now.set(keyOf(a), e);
    for (const e of library || []) now.set(keyOf(e?.name || e?.machine), e);
    const out = new Map();
    for (const workout of (workouts || []).filter(finished).sort((a, b) => String(b.date).localeCompare(String(a.date)))) {
        for (const { name: said, ex } of exercisesOf(workout)) {
            if (!working(ex).length) continue;
            const entry = now.get(keyOf(said));
            const name = entry?.name || entry?.machine || said;
            if (!out.has(keyOf(name))) {
                const muscle = muscleKey(name, entry?.bodyPart || ex.bodyPart);
                out.set(keyOf(name), { name, aka: entry?.aka || [], muscle: muscleName(muscle), group: groupOfMuscle(muscle) || '', times: [] });
            }
            out.get(keyOf(name)).times.push({ workout, ex });
        }
    }
    return [...out.values()];
}

/**
 * @param {ReturnType<typeof exerciseLog>} log
 * @param {string} query
 * @param {(name: string, query: string) => boolean} [otherNames] - the picture library's own other names
 * @returns {{found: object[], byMuscle: boolean}} best match first. byMuscle: the words were a body part, not a name
 */
export function findExercises(log, query, otherNames = () => false) {
    const q = keyOf(query);
    if (!q) return { found: log, byMuscle: false };
    const rank = (e) => (keyOf(e.name) === q ? 0 : keyOf(e.name).startsWith(q) ? 1 : 2);
    const named = log.filter(e => exerciseNameMatches({ name: e.name, aka: e.aka }, q) || otherNames(e.name, q));
    const delts = log.filter(e => shoulderPartMatches({ name: e.name, bodyPart: e.group }, q));
    const part = delts.length ? delts : log.filter(e => [e.muscle, e.group].some(m => m && keyOf(m).startsWith(q.replace(/s$/, ''))));
    const isPart = delts.length > 0 || part.some(e => [e.muscle, e.group].some(m => keyOf(m).replace(/s$/, '') === q.replace(/s$/, '')));
    if (isPart || !named.length) return { found: [...part, ...named.filter(e => !part.includes(e))], byMuscle: part.length > 0 };
    return { found: named.sort((a, b) => rank(a) - rank(b) || b.times.length - a.times.length), byMuscle: false };
}

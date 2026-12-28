// What the Progress page says: sets per muscle, week by week, and whether each
// exercise is going up, stuck, going down, or hasn't been done in a while.
//
// "Up" and "stuck" are the same rules Home and the lift screen use
// (progress-scoreboard.js, progression.js), so the pages can't disagree. Pure.

import { canonicalBodyPart } from './exercise-taxonomy.js';
import { muscleKey } from './muscle-map.js';
import { buildExerciseSessions, stallState } from './progression.js';
import { liftSessions, SCOREBOARD_WINDOW_DAYS, trendOf } from './progress-scoreboard.js';
import { shiftDay } from './training-rules.js';
import { loggedExercises } from './used-exercises.js';

const keyOf = (s) => String(s || '').trim().toLowerCase();
const finished = (w) => !!(w?.date && w.completedAt && !w.cancelledAt && w.exercises);
const daysBetween = (from, to) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86400000);
/** The same sets weekly volume counts: done, and not a warm-up. */
const countable = (ex) => (ex?.sets || []).filter(s => s && s.completed !== false && (s.type || 'working') !== 'warmup').length;

/** Which muscle a logged name trains, remembered: a year of workouts repeats the same names. */
function muscleReader(library) {
    const seen = new Map();
    return (name) => {
        if (!seen.has(name)) seen.set(name, muscleKey(name, canonicalBodyPart(name, { library })));
        return seen.get(name);
    };
}

/**
 * @returns {Map<string, number[]>} muscle → sets in each of the last `weeks` 7-day stretches, oldest first, today's last
 */
export function setsByMuscle({ workouts = [], library = [], today, weeks = 8 }) {
    const muscleOf = muscleReader(library);
    const out = new Map();
    for (const w of workouts) {
        if (!finished(w) || w.date > today) continue;
        const ago = Math.floor(daysBetween(w.date, today) / 7);
        if (ago >= weeks) continue;
        for (const [k, ex] of Object.entries(w.exercises)) {
            const muscle = muscleOf(w.exerciseNames?.[k] || ex?.name || ex?.machine || '');
            const n = countable(ex);
            if (!muscle || !n) continue;
            if (!out.has(muscle)) out.set(muscle, new Array(weeks).fill(0));
            out.get(muscle)[weeks - 1 - ago] += n;
        }
    }
    return out;
}

const OFTEN = 3; // done fewer times than this isn't something they stopped doing
const GIVEN_UP_DAYS = 180; // and neither is one from last winter

/**
 * Every exercise in the log, newest first.
 * kind: 'up' | 'down' | 'stuck' | 'away' (not done lately), or null when there's nothing to say yet.
 * delta: change in estimated max over 4 weeks. run: workouts in a row at one weight.
 * points: estimated max per workout over 8 weeks, for a small chart.
 * @returns {Array<{name, muscle, kind, delta, run, last, times, points: Array<{x: number, y: number}>}>}
 */
export function exerciseTrends({ workouts = [], library = [], today, unit = 'lbs', increment = unit === 'kg' ? 2.5 : 5 }) {
    const done = workouts.filter(w => finished(w) && w.date <= today);
    const muscleOf = muscleReader(library);
    const spelled = new Map((library || []).map(e => [keyOf(e.name || e.machine), e.name || e.machine]));
    for (const w of done) for (const [k, ex] of Object.entries(w.exercises)) {
        const name = w.exerciseNames?.[k] || ex?.name || ex?.machine;
        if (name && !spelled.has(keyOf(name))) spelled.set(keyOf(name), name);
    }
    const from = shiftDay(today, -(SCOREBOARD_WINDOW_DAYS - 1));
    const prevFrom = shiftDay(today, -(2 * SCOREBOARD_WINDOW_DAYS - 1));
    const out = [];
    for (const [key, { times, date }] of loggedExercises(library, done)) {
        const name = spelled.get(key) || key;
        const about = { name, muscle: muscleOf(name), kind: null, delta: null, run: 0, last: date, times, points: [] };
        out.push(about);
        if (date < from) {
            if (times >= OFTEN && daysBetween(date, today) <= GIVEN_UP_DAYS) about.kind = 'away';
            continue;
        }
        // One machine's numbers: the one it was last done on.
        const all = liftSessions(done, name, unit, today);
        const on = all[0]?.equipment || all[0]?.equipmentId ? { name: all[0].equipment, id: all[0].equipmentId } : null;
        const sessions = (on ? liftSessions(done, name, unit, today, on) : all).filter(s => s.e1rm > 0 && s.date >= prevFrom);
        const best = (list) => (list.length ? Math.max(...list.map(s => s.e1rm)) : null);
        const now = best(sessions.filter(s => s.date >= from));
        const before = best(sessions.filter(s => s.date < from));
        about.points = [...sessions].reverse().map((s, i) => ({ x: i, y: s.e1rm }));
        const trend = trendOf(now, before, increment);
        if (trend === 'up' || trend === 'down') {
            Object.assign(about, { kind: trend, delta: Math.round(now - before) });
            continue;
        }
        const stall = stallState(buildExerciseSessions(done, all[0]?.spelling || name, unit, { machine: on }));
        if (stall.rung) Object.assign(about, { kind: 'stuck', run: stall.run });
    }
    return out.sort((a, b) => b.last.localeCompare(a.last) || b.times - a.times);
}

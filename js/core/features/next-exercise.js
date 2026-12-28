// "Add as I go": what to put in front of someone picking their next exercise.
// Their own, or easy ones to start with, and parts not trained yet today first.
// Pure.

/** Easy to set up and hard to get wrong. In the order to offer them. */
const EASY = ['Leg Press', 'Seated Chest Press', 'Lat Pulldown', 'Seated Row Machine', 'Goblet Squats', // copy-ok: library names
    'Dumbbell Shoulder Press', 'Seated Leg Curl Machine', 'Triceps Pushdown', 'Plank'];
const KNOWN = 5; // exercises in the log from which someone picks from their own

const keyOf = (s) => String(s || '').trim().toLowerCase();
const nameOf = (ex) => ex?.name || ex?.machine || '';

/**
 * @param {{library: object[], log: Map<string, {times: number}>, inWorkout: string[], partOf: (ex: object) => string, limit?: number}} about
 *   log: loggedExercises(). inWorkout: names already in today's workout.
 * @returns {object[]} library exercises, best first
 */
export function suggestNext({ library = [], log = new Map(), inWorkout = [], partOf, limit = 5 }) {
    const byName = new Map(library.map(ex => [keyOf(nameOf(ex)), ex]));
    const here = new Set(inWorkout.map(keyOf));
    const trained = new Set([...here].map(k => byName.get(k)).filter(Boolean).map(partOf));
    const own = [...log].sort(([, a], [, b]) => b.times - a.times).map(([k]) => byName.get(k)).filter(Boolean);
    const easy = EASY.map(n => byName.get(keyOf(n))).filter(Boolean);
    const from = [...new Set(own.length >= KNOWN ? own : [...own, ...easy])].filter(ex => !here.has(keyOf(nameOf(ex))));

    // Up to two of a part, parts not trained yet before the rest.
    const used = new Map();
    const spread = from.filter(ex => { const n = used.get(partOf(ex)) || 0; used.set(partOf(ex), n + 1); return n < 2; });
    return [...spread.filter(ex => !trained.has(partOf(ex))), ...spread.filter(ex => trained.has(partOf(ex)))].slice(0, limit);
}

// "Similar exercises" on an exercise's page: ones that train the same muscle,
// the same movement first. Pure.

import { isLessCommon, labelsFor } from './exercise-taxonomy.js';
import { muscleFor } from './muscle-map.js';

const nameOf = (ex) => String(ex?.name || ex?.machine || '').trim();

/**
 * @param {string} name
 * @param {object[]} library
 * @param {{done?: Set<string>, limit?: number}} [opts] - done: lowercase names this person has logged; they come first
 * @returns {object[]} library entries
 */
export function similarExercises(name, library = [], { done = new Set(), limit = 4 } = {}) {
    const key = String(name || '').trim().toLowerCase();
    const about = (ex) => {
        const { bodyPart, pattern } = labelsFor(ex, { library });
        return { muscle: muscleFor(nameOf(ex), bodyPart)?.key || bodyPart, pattern };
    };
    const own = (library || []).find(ex => nameOf(ex).toLowerCase() === key) || { name };
    const me = about(own);
    if (!me.muscle) return [];
    const score = (ex) => {
        const it = about(ex);
        if (it.muscle !== me.muscle) return 0;
        return 1 + (it.pattern && it.pattern === me.pattern ? 4 : 0)
            + (own.like === nameOf(ex) ? 3 : 0)
            + (done.has(nameOf(ex).toLowerCase()) ? 2 : 0)
            - (isLessCommon(ex, done) ? 0.5 : 0);
    };
    return (library || [])
        .filter(ex => nameOf(ex) && nameOf(ex).toLowerCase() !== key)
        .map((ex, i) => ({ ex, i, n: score(ex) }))
        .filter(x => x.n > 0)
        .sort((a, b) => b.n - a.n || a.i - b.i)
        .slice(0, limit)
        .map(x => x.ex);
}

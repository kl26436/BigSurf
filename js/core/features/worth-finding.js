// What to say about gear nobody told the app about. An exercise that needs
// something the gym may not have: what to do if it isn't there. And one thing
// worth looking for, that would go in place of a smaller exercise.
//
// Pure, and only for the screens.

import { THINGS, thingFor } from './gym-finds.js';
import { buildPool, standIns, rowName } from './exercise-pool.js';

const lc = (s) => String(s || '').trim().toLowerCase();

const HOME = 'home'; // they know what's in their own home
const sizeOf = (level) => level || 'standard';

/** What fits in one row's place, from these options. */
function standIn(rows, i, options, { avoid = null, maxLearn = 3, today = null, library = [] }) {
    return standIns(rows[i], options, {
        usedNames: rows.map(rowName), usedMachines: rows.map(r => r.equipment).filter(Boolean), avoid, maxLearn, today, library,
        extras: 'last', unlike: rows.filter((_, j) => j !== i),
    })[0] || null;
}

const knownHere = (pool) => new Set(pool.filter(o => !o.unsure).map(o => lc(o.name)));

/**
 * The first exercise in a workout that needs something nobody knows the gym has.
 * @param {Array} rows - the workout's exercises
 * @param {object} rules - { pool, level, finds } from poolFor(), and { library, avoid, maxLearn, today }
 * @returns {{kind: 'ask'|'gone', thing: string, index: number, backup: object|null}|null} gone: they've said it isn't there
 */
export function inDoubt(rows, rules) {
    const { pool, level = null, finds = {} } = rules;
    if (sizeOf(level) === HOME) return null;
    const known = knownHere(pool);
    const index = rows.findIndex((r) => {
        const thing = !r.equipment && thingFor(rowName(r));
        return thing && finds[thing] !== 'yes' && (finds[thing] === 'no' || !known.has(lc(rowName(r))));
    });
    if (index < 0) return null;
    const thing = thingFor(rowName(rows[index]));
    return { kind: finds[thing] === 'no' ? 'gone' : 'ask', thing, index, backup: standIn(rows, index, pool, { ...rules, avoid: { ...rules.avoid, sure: true } }) };
}

/**
 * One thing worth looking for, for a whole plan: the likeliest to be there that
 * suits one of its workouts, in place of a smaller exercise.
 * @param {Array<Array>} workouts - each workout's exercises; an empty one is passed over
 * @param {object} rules - as above, and { workouts } with what's been logged, as `logged`
 * @returns {{kind: 'look', at: number, thing: string, index: number, option: object}|null} at: which workout
 */
export function worthLooking(workouts, rules) {
    const { pool, level = null, finds = {}, library = [], logged = [] } = rules;
    const size = sizeOf(level);
    const known = [...knownHere(pool)].map(thingFor); // it's here under another name, or they've done it
    const open = Object.keys(THINGS).filter(k => !finds[k] && THINGS[k].at.includes(size) && !known.includes(k));
    if (size === HOME || !open.length) return null;
    const could = buildPool({ library, level: size, workouts: logged, finds: Object.fromEntries(open.map(k => [k, 'yes'])) });
    for (const thing of open) {
        const options = could.filter(o => !o.equipment && !o.extra && thingFor(o.name) === thing);
        if (!options.length) continue;
        for (const [at, rows] of workouts.entries()) {
            // From the end: the small exercises, never the one the workout is built on.
            for (let i = rows.length - 1; i > 0; i -= 1) {
                if (rows[i].role === 'primary' || rows[i].keep) continue;
                const option = standIn(rows, i, options, rules);
                if (option) return { kind: 'look', at, thing, index: i, option };
            }
        }
    }
    return null;
}

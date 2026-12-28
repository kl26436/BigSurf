// Swapping an exercise in the middle of a workout: which three to offer, what
// the new row looks like, and what the saved workout should make of it later.
//
// `_inPlanAs` on a session exercise answers that last one:
//   'Preacher Curl'  stands in for that row today; the saved workout keeps it
//   false            extra today, because the one it took over from already had
//                    sets done and stayed in the list
//   (not set)        an ordinary row
//
// Pure: no DOM, no Firestore.

import { standIns, rowName, optionKey, sureFirst } from './exercise-pool.js';
import { findInLibrary } from './exercise-taxonomy.js';
import { thingFor } from './gym-finds.js';

const lc = (s) => String(s || '').trim().toLowerCase();

/** The three answers to "why?", in the order they're shown. */
export const REASONS = [['busy', 'Someone’s on it'], ['bored', 'Bored of it'], ['hurts', 'It hurts']];
/** A fourth, only for something this gym may not have (gym-finds.js). */
export const NOT_HERE = ['missing', 'It’s not here'];
/** Bored of it, it hurts or it's not here: that's true next week too. Someone on the machine isn't. */
export const changesPlan = (reason) => reason === 'bored' || reason === 'hurts' || reason === 'missing';
/** Stored with the change, and read back as "it was bothering you". */
export const WHY = { bored: 'you were bored of it', hurts: 'it was bothering you', missing: 'your gym doesn’t have what it needs' };

/** The name this session row has in the saved workout. */
export const nameInPlan = (ex) => ex?.variantOf || ex?._inPlanAs || rowName(ex);

/** The other half of a pair that takes turns, when this row has one. */
export function turnsPartner(exercise, planRow) {
    if (!planRow) return null;
    const pick = (r) => (r ? { name: rowName(r), equipment: r.equipment || null, equipmentId: r.equipmentId || null } : null);
    return exercise?.variantOf ? pick(planRow) : pick(planRow.alternates?.[0]);
}

/**
 * Up to three, best first. The way back, then a pair's other half, then the rules' picks.
 * @param {object} exercise - the session row
 * @param {object} rules - { pool, library, avoid, maxLearn, today, extras, recent, distinct }
 * @param {{reason?: string|null, inWorkout?: string[], inPlan?: string[], partner?: object|null, usual?: object|null, onMachine?: string|null, main?: boolean}} [at]
 *   inWorkout: every name in today's workout · inPlan: names in the plan's other workouts · onMachine: the machine in use now
 *   usual: what this row is standing in for today, so there's a way back · main: a main lift hands over to a close relative
 */
export function somethingElse(exercise, rules, { reason = null, inWorkout = [], inPlan = [], partner = null, usual = null, onMachine = null, main = false } = {}) {
    const name = rowName(exercise);
    const machine = lc(onMachine || exercise?.equipment);
    const here = new Set(inWorkout.map(lc));
    const out = [];
    const offer = (own, mark) => {
        if (!own?.name || here.has(lc(own.name)) || out.some(o => lc(o.name) === lc(own.name))) return;
        if ((rules.avoid?.names || []).some(n => lc(n) === lc(own.name))) return;
        const known = rules.pool.find(o => lc(o.name) === lc(own.name) && (!own.equipment || lc(o.equipment) === lc(own.equipment))) || {};
        out.push({ ...known, ...own, equipment: own.equipment || known.equipment || null, equipmentId: own.equipmentId || known.equipmentId || null, ...mark });
    };
    offer(usual, { usual: true });
    offer(partner, { turns: true });
    const find = (extraUsed) => sureFirst(standIns({ ...exercise, name, equipment: onMachine || exercise?.equipment }, rules.pool, {
        usedNames: [...inWorkout, ...extraUsed], recent: rules.recent || [], avoid: { ...rules.avoid, sure: false }, maxLearn: rules.maxLearn,
        today: rules.today, library: rules.library, extras: rules.extras, newExercise: reason === 'hurts' || (reason === 'bored' && main ? 'main' : false),
        ...(rules.distinct ? { unlike: inWorkout.filter(n => lc(n) !== lc(name)).map(n => ({ name: n })) } : {}),
    })).filter(o => !(reason === 'busy' && o.equipment && lc(o.equipment) === machine) && !(reason === 'missing' && thingFor(o.name) === thingFor(name)));
    // When it's for good, something the plan doesn't have yet comes before a repeat.
    const lists = changesPlan(reason) ? [find(inPlan), find([])] : [find([])];
    const seen = new Set(out.map(o => lc(o.name)));
    for (const o of lists.flat()) {
        if (out.length === 3) break;
        if (seen.has(lc(o.name))) continue; // one line per exercise, on its best machine
        seen.add(lc(o.name));
        out.push(o);
    }
    return out;
}

/** What the switch does, in words. */
export function switchLine({ from, inPlan }) {
    if (inPlan) return `What you pick takes the place of ${from} from now on.`;
    return `Your plan stays the same. Next time you’ll be back on ${from}.`;
}

/** The session row for the exercise coming in: the planned sets and reps, on its own machine. */
export function standInRow(exercise, option, { library = [] } = {}) {
    const lib = findInLibrary(option.name, library) || {};
    const keep = {};
    for (const k of ['sets', 'reps', 'defaultReps', 'category', 'group', 'role', '_rpeTarget', '_weekSetDelta', 'variantOf']) if (exercise?.[k] != null) keep[k] = exercise[k];
    const body = option.bodyPart || lib.bodyPart || exercise?.bodyPart || null;
    return {
        sets: 3, reps: 10, ...keep,
        name: option.name, machine: option.name, weight: 0, video: '',
        equipment: option.equipment || null, equipmentId: option.equipmentId || null, equipmentLocation: null,
        ...(body ? { bodyPart: body } : {}),
        ...(option.equipmentType || lib.equipmentType ? { equipmentType: option.equipmentType || lib.equipmentType } : {}),
        ...(option.pattern || lib.pattern ? { pattern: option.pattern || lib.pattern } : {}),
    };
}

/** Today's exercises by the names the saved workout knows them by; today's extras left out. */
export function namesAsPlanned(exercises = []) {
    return exercises.filter(ex => ex?._inPlanAs !== false).map(ex => ex?._inPlanAs || ex?.machine || ex?.name || 'Unknown');
}

/** Sets and reps on this exercise the last time, heaviest first. Null when it's new. */
export function lastBestSet(workouts, name, equipment = null) {
    const newest = [...(workouts || [])].filter(w => w?.completedAt && !w.cancelledAt && w.date).sort((a, b) => b.date.localeCompare(a.date));
    for (const w of newest) {
        for (const [k, ex] of Object.entries(w.exercises || {})) {
            if (lc(w.exerciseNames?.[k] || ex?.name) !== lc(name) || (equipment && ex?.equipment && lc(ex.equipment) !== lc(equipment))) continue;
            const sets = (ex?.sets || []).filter(s => s && s.completed !== false && (s.type || 'working') !== 'warmup' && s.reps);
            if (sets.length) return sets.reduce((m, s) => ((Number(s.weight) || 0) > (Number(m.weight) || 0) ? s : m));
        }
    }
    return null;
}

/** The exercise's own keys, so a change made moments ago isn't offered straight back. */
export const keyOf = (ex) => optionKey(rowName(ex), ex?.equipment || null);

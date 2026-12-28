// Exercises folded into another one, and what it takes to bring one person's
// saved data along. Pure: the script reads, this decides, the script writes.
//
// Only fields that hold an EXERCISE name are looked at. A machine can be
// called "Converging Chest Press" too, and a machine keeps its name.
import { createRequire } from 'node:module';

// The functions/ copies: plain Node can't import the browser modules by name.
const require = createRequire(import.meta.url);
const { inferPattern } = require('../../functions/movement-patterns.js');
const { PATTERN_BODY_PART } = require('../../functions/exercise-taxonomy.js');

export const NAME_MOVES = {
    'Hanging Leg Raise / Cable Knee Tuck': 'Hanging Leg Raise',
    'Converging Chest Press': 'Seated Chest Press',
};

const lc = (s) => String(s || '').trim().toLowerCase();
const moves = new Map(Object.entries(NAME_MOVES).map(([from, to]) => [lc(from), to]));
export const movedTo = (name) => moves.get(lc(name)) || null;

const partOf = (thing) => {
    const part = PATTERN_BODY_PART[inferPattern(thing)];
    return part === 'Glutes' ? 'Legs' : part || null;
};
/** A leg raise linked to a chest press is a wrong link. Moving it would only make it look right. */
const wrongMachine = (doc, name) => {
    const machine = partOf({ name: doc.function || doc.name });
    const exercise = partOf({ name });
    return !!machine && !!exercise && machine !== exercise;
};

const row = (r) => {
    if (!r || typeof r !== 'object') return r;
    const next = { ...r };
    for (const k of ['machine', 'name']) if (typeof r[k] === 'string' && movedTo(r[k])) next[k] = movedTo(r[k]);
    return next;
};
const changed = (a, b) => JSON.stringify(a) !== JSON.stringify(b);

/**
 * @param {object} args - one account's docs, each `{ id, ...data }`
 * @returns {{writes: Array<{collection, id, patch, before}>, look: string[]}}
 *   `patch` holds whole top-level fields; `look` is for a person to sort out
 */
export function planNameMoves({ workouts = [], workoutTemplates = [], equipment = [], stats = [], exerciseOverrides = [], hiddenExercises = [] } = {}) {
    const writes = [];
    const look = [];
    const write = (collection, doc, patch) => {
        const fields = Object.keys(patch).filter(k => changed(doc[k], patch[k]));
        if (fields.length) writes.push({ collection, id: doc.id, patch: Object.fromEntries(fields.map(k => [k, patch[k]])), before: Object.fromEntries(fields.map(k => [k, doc[k]])) });
    };
    for (const w of workouts) {
        const patch = {};
        if (w.exerciseNames) patch.exerciseNames = Object.fromEntries(Object.entries(w.exerciseNames).map(([k, n]) => [k, movedTo(n) || n]));
        if (w.exercises && !Array.isArray(w.exercises)) patch.exercises = Object.fromEntries(Object.entries(w.exercises).map(([k, e]) => [k, row(e)]));
        for (const f of ['originalWorkout', 'initialTemplateSnapshot']) {
            if (Array.isArray(w[f]?.exercises)) patch[f] = { ...w[f], exercises: w[f].exercises.map(row) };
        }
        write('workouts', w, patch);
    }
    for (const t of workoutTemplates) if (Array.isArray(t.exercises)) write('workoutTemplates', t, { exercises: t.exercises.map(row) });
    for (const e of equipment) {
        const patch = {};
        if (Array.isArray(e.exerciseTypes)) {
            const next = [];
            for (const n of e.exerciseTypes) {
                const to = movedTo(n);
                if (to && wrongMachine(e, to)) look.push(`${e.name}: linked to "${n}", which doesn't fit this machine. Remove that link by hand.`);
                const name = to && !wrongMachine(e, to) ? to : n;
                if (!next.some(x => lc(x) === lc(name))) next.push(name);
            }
            patch.exerciseTypes = next;
        }
        if (e.exerciseSettings && !Array.isArray(e.exerciseSettings)) {
            const next = { ...e.exerciseSettings };
            for (const k of Object.keys(next)) {
                const to = movedTo(k);
                if (!to) continue;
                if (next[to] === undefined) next[to] = next[k];
                delete next[k];
            }
            patch.exerciseSettings = next;
        }
        write('equipment', e, patch);
    }
    for (const s of stats) {
        if (!s.exercisePRs) continue;
        const next = { ...s.exercisePRs };
        for (const k of Object.keys(next)) {
            const to = movedTo(k);
            if (!to) continue;
            if (next[to]) { look.push(`Records exist for both "${k}" and "${to}". Tap Rebuild PRs on this account.`); continue; }
            next[to] = next[k];
            delete next[k];
        }
        write('stats', s, { exercisePRs: next });
    }
    for (const [what, docs] of [['edited', exerciseOverrides], ['hid', hiddenExercises]]) {
        for (const d of docs) if (movedTo(d.originalName || d.name)) look.push(`This person ${what} "${d.originalName || d.name}". Nothing breaks, but that no longer has any effect.`);
    }
    return { writes, look };
}

// A row's machine NAME and its hidden id move together (four-fixes PR 3/4,
// Dec 2026). Pure — no Firebase. Several screens used to change only the
// name, so a row pointed at two machines: history matches on either one
// (progression.js#sameMachine), two machines' numbers blended into one
// trend, and the bar weight came from the machine the id pointed at.
//
// Every place a picker's answer is stored calls setRowEquipment; every
// workout save runs its rows through reconcileRowEquipment. Matching here is
// exact name or alias only — never the fuzzy matcher, which happily joins
// "Panatta Monolith — Leg Press" to "Panatta Monolith — Leg Extension".

import { normalizeEquipName } from './equipment-id-resolver.js';
import { sameMachine } from '../features/progression.js';
import { stripSessionFields, templateSetCount, exerciseKeysInOrder } from '../utils/template-helpers.js';

const usable = (docs) => (Array.isArray(docs) ? docs.filter((d) => d && d.id) : []);

/** One row's machine: by id, then by name, then by an old name only one machine has. */
export function machineOf(name, id, docs) {
    const list = usable(docs);
    const own = id ? list.find((d) => d.id === id) : null;
    if (own) return own;
    const lower = String(name || '').toLowerCase();
    const named = lower ? list.find((d) => d.name?.toLowerCase() === lower) : null;
    if (named) return named;
    const hits = machinesNamed(name, list);
    return hits.length === 1 ? hits[0] : null;
}

/** Does this machine answer to `norm` (its name or one of its aliases)? */
function answersTo(doc, norm) {
    return normalizeEquipName(doc?.name) === norm
        || (Array.isArray(doc?.aliases) && doc.aliases.some((a) => normalizeEquipName(a) === norm));
}

/**
 * The machines a name points at: exact names first; only if none, aliases.
 * More than one back means the name alone can't say which.
 */
export function machinesNamed(name, docs) {
    const norm = normalizeEquipName(name);
    if (!norm) return [];
    const list = usable(docs);
    const exact = list.filter((d) => normalizeEquipName(d.name) === norm);
    if (exact.length) return exact;
    return list.filter((d) => Array.isArray(d.aliases) && d.aliases.some((a) => normalizeEquipName(a) === norm));
}

const withoutId = (row) => {
    const next = { ...row };
    delete next.equipmentId;
    return next;
};

/**
 * A new row on machine `{ name, id }`. The picker passes both; with no id the
 * name is looked up and used only when exactly one machine has it. An empty
 * name clears both.
 */
export function setRowEquipment(row, { name, id } = {}, docs = []) {
    const next = { ...(row || {}) };
    if (!name || !String(name).trim()) {
        next.equipment = null;
        delete next.equipmentId;
        return next;
    }
    next.equipment = name;
    let eid = id || null;
    if (!eid) {
        const hits = machinesNamed(name, docs);
        eid = hits.length === 1 ? hits[0].id : null;
    }
    if (eid) next.equipmentId = eid;
    else delete next.equipmentId;
    return next;
}

/**
 * Repair a row on save. The name decides only when it clearly belongs to a
 * different machine — renaming a machine doesn't rename saved workouts, so
 * an old name with a good id is normal.
 *
 * | The row's name matches          | Then                                 |
 * | the machine its id points to    | leave it (keeps a same-name choice)  |
 * | exactly one other machine       | use that machine's id                |
 * | several, none of them its id    | remove the id                        |
 * | nothing                         | leave it (renamed, or list not in)   |
 *
 * With no machine list loaded, nothing changes.
 */
export function reconcileRowEquipment(row, docs) {
    if (!row || typeof row !== 'object') return row;
    const list = usable(docs);
    if (!list.length) return row;
    const norm = normalizeEquipName(row.equipment);
    if (!norm) return row.equipmentId ? withoutId(row) : row;

    const own = row.equipmentId ? list.find((d) => d.id === row.equipmentId) : null;
    if (own && answersTo(own, norm)) return row;

    const hits = machinesNamed(row.equipment, list);
    if (hits.length === 1) return { ...row, equipmentId: hits[0].id };
    if (hits.length > 1) return row.equipmentId ? withoutId(row) : row;
    return row;
}

/** The machine a session slot was done on: what was logged, else the plan's. */
export function loggedMachine(savedEx, orig) {
    if (savedEx?.equipment) return { name: savedEx.equipment, id: savedEx.equipmentId || null };
    if (orig?.equipment) return { name: orig.equipment, id: orig.equipmentId || null };
    return { name: null, id: null };
}

/**
 * A finished workout's exercises as saved-workout rows, on the machines
 * actually logged (Workout complete → Update workout / Save as new /
 * Save as workout).
 *
 * `stored`: the saved workout's rows now, when it is being updated in place.
 * They keep what a session doesn't carry (main lift, pairs, "keep this"), an
 * exercise that only stood in for today leaves its row alone, and one that was
 * extra today isn't added (session-swap.js).
 */
export function completedTemplateRows(workoutData, docs = [], { stored = null } = {}) {
    const exercises = workoutData?.exercises || {};
    const storedOf = (n) => (stored || []).find((r) => exKey(rowName(r)) === exKey(n)) || null;
    return exerciseKeysInOrder(exercises).flatMap((key) => {
        const idx = key.replace('exercise_', '');
        const orig = workoutData.originalWorkout?.exercises?.[idx] || {};
        const savedEx = exercises[key] || {};
        const named = workoutData.exerciseNames?.[key];
        const was = stored ? storedOf(orig.variantOf || orig._inPlanAs || named || rowName(orig)) : null;
        if (stored && orig._inPlanAs === false) return [];
        if (was && orig._inPlanAs) return [was];
        if (was && orig.variantOf) return [{ ...was, sets: templateSetCount(orig, savedEx), reps: orig.reps || was.reps || 10 }];
        const row = {
            ...(was || {}),
            ...stripSessionFields(orig),
            machine: named || orig.machine || orig.name,
            name: named || orig.name || orig.machine,
            sets: templateSetCount(orig, savedEx),
            reps: orig.reps || 10,
            weight: orig.weight || 0,
        };
        delete row.variantOf;
        if (was && !row.bodyPart) row.bodyPart = was.bodyPart || null;
        // This gym's own machine isn't the plan's.
        const machine = was && orig._atGym ? { name: was.equipment, id: was.equipmentId } : loggedMachine(savedEx, orig);
        return [setRowEquipment(row, machine, docs)];
    });
}

const exKey = (n) => String(n || '').trim().toLowerCase();
const rowName = (r) => r?.machine || r?.name || '';

function countBy(names) {
    const m = new Map();
    names.forEach((n) => { if (n) m.set(n, (m.get(n) || 0) + 1); });
    return m;
}

/**
 * Machines used today that differ from the saved workout — one day's choice
 * until you say "From now on". Matched BY EXERCISE NAME, never by
 * position: reordering, or doing Leg Extension in the Leg Press slot, isn't
 * a machine change. Skipped: exercises not in the saved workout, names that
 * appear twice (either side), and machines already listed as that row's
 * alternate (a planned alternating week isn't a change).
 *
 * @returns {Array<{index:number, exercise:string, from:{name:string|null,id:string|null}, to:{name:string,id:string|null}}>}
 */
export function machineChanges(workout, template) {
    const rows = Array.isArray(template?.exercises) ? template.exercises : [];
    const exercises = workout?.exercises || {};
    if (!rows.length) return [];

    // A stand-in picked for today only was already asked about.
    const today = (k) => workout.originalWorkout?.exercises?.[k.replace('exercise_', '')]?._inPlanAs !== undefined;
    const logged = Object.keys(exercises).filter((k) => !today(k)).map((k) => ({
        name: exKey(workout.exerciseNames?.[k] || exercises[k]?.name),
        ex: exercises[k] || {},
    }));
    const rowCounts = countBy(rows.map((r) => exKey(rowName(r))));
    const loggedCounts = countBy(logged.map((l) => l.name));

    const out = [];
    rows.forEach((row, index) => {
        const n = exKey(rowName(row));
        if (!n || rowCounts.get(n) !== 1 || loggedCounts.get(n) !== 1) return;
        const { ex } = logged.find((l) => l.name === n);
        if (!ex.equipment) return;
        const to = { name: ex.equipment, id: ex.equipmentId || null };
        const from = { name: row.equipment || null, id: row.equipmentId || null };
        if (from.name && sameMachine(to.name, to.id, { equipment: from.name, equipmentId: from.id })) return;
        const alts = Array.isArray(row.alternates) ? row.alternates : [];
        if (alts.some((a) => a?.equipment && sameMachine(to.name, to.id, a))) return;
        out.push({ index, exercise: rowName(row), from, to });
    });
    return out;
}

/**
 * Is a "last time" machine a real mix-up, or an old name of one you have?
 * A renamed machine keeps its old names as aliases, and history keeps the
 * name it was logged under, so both names go through machinesNamed.
 * @returns {{machine:object|null, missing:boolean, notLinked:boolean}|null}
 *   null when it's the machine that was asked for
 */
export function surfacedMachineProblem({ surfaced, asked = null, exercise, docs = [] }) {
    const hits = machinesNamed(surfaced, docs);
    const askedIds = new Set(machinesNamed(asked, docs).map((d) => d.id));
    if (hits.some((d) => askedIds.has(d.id))) return null;
    const linked = (d) => (d.exerciseTypes || []).some((n) => exKey(n) === exKey(exercise));
    const machine = hits.find(linked) || hits[0] || null;
    return { machine, missing: !machine, notLinked: !!machine && !linked(machine) };
}

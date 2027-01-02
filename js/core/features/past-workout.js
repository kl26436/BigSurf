// Changing a workout that's already logged: its exercises as a list, what
// typing in a set does to it, moving sets to another exercise, its name, day
// and gym, and building one that was never logged. Pure.
// past-exercise-sheet.js and past-workout-ui.js are the screens;
// past-workout-save.js saves.

import { convertWeight, displayWeight } from '../ui/ui-helpers.js';
import { exercisesOf } from './history-view.js';

const keyOf = (s) => String(s || '').trim().toLowerCase();
const listOf = (x) => (Array.isArray(x) ? x : Object.values(x || {}));
const copy = (v) => JSON.parse(JSON.stringify(v ?? null));
const round1 = (n) => Math.round(n * 10) / 10;
const unitOf = (u) => (u === 'kg' ? 'kg' : 'lbs');
const nameOf = (e) => e?.machine || e?.name || '';
const pad = (n) => String(n).padStart(2, '0');

export const placeOf = (workout) => (typeof workout?.location === 'object' ? workout.location?.name : workout?.location) || '';
export const noteOf = (workout) => workout?.workoutNotes || workout?.manualNotes || workout?.notes || '';

// ── Its exercises, as a list ────────────────────────────────────────

/**
 * A row for each exercise, logged or only planned, in the workout's order.
 * `plan` is its row of the plan it came from: the one with its NUMBER. A
 * skipped exercise has a row there and nothing logged, so it stays in the list
 * with `ex: null`, and the ones after it keep their own plan.
 * @returns {Array<{key: string, name: string, ex: object|null, plan: object|null, unit: string|null, named: boolean}>}
 */
export function rowsOf(workout) {
    const logged = workout?.exercises || {};
    const plan = listOf(workout?.originalWorkout?.exercises);
    const numbers = Object.keys(logged).map((k) => Number(k.replace('exercise_', ''))).filter(Number.isInteger);
    const rows = [];
    for (const i of [...new Set([...numbers, ...plan.keys()])].sort((a, b) => a - b)) {
        const key = `exercise_${i}`;
        const planned = copy(plan[i]);
        const ex = copy(logged[key]);
        const name = workout.exerciseNames?.[key] || ex?.name || nameOf(planned) || (ex ? 'Exercise' : '');
        if (!name) continue;
        // The plan's machine counts only while the plan's row is still for this
        // exercise: after a swap mid-workout it belongs to the one before.
        if (ex && !ex.equipment && planned?.equipment && nameOf(planned) === name) {
            Object.assign(ex, { equipment: planned.equipment, equipmentId: planned.equipmentId || null, equipmentLocation: ex.equipmentLocation || planned.equipmentLocation || null });
        }
        rows.push({ key, name, ex, plan: planned, unit: workout.exerciseUnits?.[i] || null, named: !!workout.exerciseNames?.[key] });
    }
    return rows;
}

/** Everything a set carries stays with it (effort, body weight, plates). */
const savedSet = (s) => ({ ...s, reps: s.reps ?? null, weight: s.weight ?? null, originalUnit: s.originalUnit || 'lbs', type: s.type || 'working', completed: s.completed !== false });

function savedExercise({ name, ex }) {
    const out = { ...ex, name, equipment: ex.equipment || null, equipmentLocation: ex.equipmentLocation || null, sets: (ex.sets || []).filter(Boolean).map(savedSet), notes: ex.notes || '', completed: ex.completed !== false };
    if (!out.equipment || !out.equipmentId) delete out.equipmentId;
    if (!out.equipment || !out.bar) delete out.bar;
    return out;
}

function savedPlan({ name, ex, plan }) {
    if (!ex) return plan;
    // A plan's row for another exercise only lends its numbers.
    const from = plan && nameOf(plan) !== name ? { sets: plan.sets, reps: plan.reps, weight: plan.weight } : plan || {};
    const out = { ...from, machine: name, name, sets: from.sets ?? (ex.sets || []).length, reps: from.reps ?? 10, weight: from.weight ?? 0, video: from.video || '', equipment: ex.equipment || null, equipmentLocation: ex.equipmentLocation || null };
    if (ex.equipment && ex.equipmentId) out.equipmentId = ex.equipmentId;
    else delete out.equipmentId;
    return out;
}

/** The fields to save for these rows. Everything kept by position is written together, so it stays in step. */
export function patchFor(workout, rows) {
    const patch = { exercises: {}, exerciseNames: {} };
    const units = {};
    rows.forEach((row, i) => {
        if (row.ex) patch.exercises[`exercise_${i}`] = savedExercise(row);
        if (row.ex || row.named) patch.exerciseNames[`exercise_${i}`] = row.name;
        if (row.unit) units[i] = row.unit;
    });
    if (workout.exerciseUnits) patch.exerciseUnits = units;
    if (workout.originalWorkout) patch.originalWorkout = { ...workout.originalWorkout, exercises: rows.map(savedPlan).map((p) => p || {}) };
    if (workout.totalExercises != null) patch.totalExercises = rows.length;
    return patch;
}

/** The same fields as they were, to take a change back. */
export const wayBack = (workout, patch) => Object.fromEntries(Object.keys(patch).map((k) => [k, copy(workout[k])]));

/** Did anything change? Compared as it would be saved, so an old workout's missing fields don't count. */
export const rowsChanged = (workout, rows) => JSON.stringify(patchFor(workout, rows)) !== JSON.stringify(patchFor(workout, rowsOf(workout)));

// ── A set ───────────────────────────────────────────────────────────

/** Sets that were done. A planned set nobody did stays saved but isn't shown. */
export const isDone = (set) => !!set && set.completed !== false;
export const isBlank = (set) => !(Number(set?.reps) > 0) && !(Number(set?.weight) > 0);

/** What a set's two boxes say, in `unit`. */
export function boxesOf(set, unit) {
    return {
        reps: set.reps == null || set.reps === '' ? '' : String(set.reps),
        weight: Number(set.weight) > 0 ? String(displayWeight(set.weight, set.originalUnit || 'lbs', unit).value) : '',
    };
}

/** The unit most of these sets were logged in. */
export function unitForSets(sets, fallback = 'lbs') {
    const kg = (sets || []).filter((s) => s?.originalUnit === 'kg').length;
    if (!sets?.length) return unitOf(fallback);
    return kg > sets.length / 2 ? 'kg' : 'lbs';
}

/**
 * A set with what was typed in its boxes. A box that still says what it said
 * changes nothing, so looking at a set in another unit never rounds it.
 */
export function typedSet(set, { reps, weight }, unit) {
    const was = boxesOf(set, unit);
    const out = { ...set };
    if (reps !== was.reps) {
        const n = parseInt(reps, 10);
        out.reps = n >= 0 ? n : null;
    }
    if (weight !== was.weight) {
        const n = parseFloat(weight);
        out.weight = n >= 0 ? n : null;
        if (out.weight != null) out.originalUnit = unitOf(unit);
        rebaseEditedSet(out, set);
        delete out.weightOk; // "it's right" was said about the other number
    }
    return out;
}

const recordsPlates = (s) => typeof s?._plateWeight === 'number' && s._equipBaseWeight > 0;

/**
 * On a machine with a starting weight a set stores the TOTAL in `weight` and
 * what was loaded in `_plateWeight` (+ `_equipBaseWeight`). After the total
 * changes, the plates become the new total minus the starting weight, in the
 * set's unit now. A cleared weight drops both.
 * @param {object} set - already holding the new weight and unit
 * @param {object} before - the set before
 */
export function rebaseEditedSet(set, before) {
    if (before.isBodyweight) return rebaseBodyweight(set, before);
    if (set.weight == null) {
        delete set._plateWeight;
        delete set._equipBaseWeight;
        return set;
    }
    if (!recordsPlates(before)) return set;
    const from = unitOf(before.originalUnit);
    const to = unitOf(set.originalUnit);
    if (from === to && set.weight === before.weight) return set;
    const base = from === to ? before._equipBaseWeight : convertWeight(before._equipBaseWeight, from, to);
    set._equipBaseWeight = base;
    set._plateWeight = Math.max(0, round1(set.weight - base));
    return set;
}

/** Your own weight stays what it was; the rest of the new total is what you added. */
function rebaseBodyweight(set, before) {
    const to = unitOf(set.originalUnit);
    if (set.weight === before.weight && to === unitOf(before.originalUnit)) return set;
    const own = convertWeight(before.bodyWeight || 0, before.bodyWeightUnit || 'lbs', to);
    // Less than your own weight can only mean what you added.
    const added = set.weight == null ? 0 : set.weight < own ? set.weight : round1(set.weight - own);
    return Object.assign(set, { bodyWeight: own, bodyWeightUnit: to, addedWeight: added, weight: round1(own + added) || null });
}

/**
 * A changed machine: each set goes back to its plates, then takes the new
 * machine's starting weight if it has one. `baseFor(unit)` is that starting
 * weight in a set's unit (0 = none). Sets that never recorded their plates
 * (older history, bodyweight) stay as logged: a total alone can't say which
 * part was plates.
 */
export function moveSetsToMachine(sets, baseFor) {
    for (const s of sets || []) {
        if (s?.isBodyweight || !recordsPlates(s)) continue;
        const base = Number(baseFor(s.originalUnit || 'lbs')) || 0;
        if (base > 0) {
            s._equipBaseWeight = base;
            s.weight = round1(s._plateWeight + base);
        } else {
            s.weight = s._plateWeight;
            delete s._plateWeight;
            delete s._equipBaseWeight;
        }
    }
    return sets;
}

// ── Sets that belong to another exercise ────────────────────────────

const sameMachine = (a, b) => !a?.equipment || !b?.equipment || (a.equipmentId && b.equipmentId ? a.equipmentId === b.equipmentId : keyOf(a.equipment) === keyOf(b.equipment));

/**
 * Move some or all of a row's sets to the exercise they really were. They join
 * that exercise when it's in the workout on the same machine; on another
 * machine, or not there yet, they get a row of their own.
 * @param {object[]} rows - changed in place
 * @param {number} at - the row they're in
 * @param {object[]} going - the sets (the row's own objects)
 * @returns {number} the row they're in now
 */
export function moveSets(rows, at, going, to) {
    const from = rows[at];
    const staying = from.ex.sets.filter((s) => !going.includes(s));
    const all = !staying.some(isDone);
    const there = rows.find((r) => r !== from && keyOf(r.name) === keyOf(to) && sameMachine(r.ex, from.ex));
    let row = there;
    const { bodyPart, category, ...about } = from.ex; // eslint-disable-line no-unused-vars -- they describe the exercise it isn't
    if (there?.ex) {
        there.ex.sets = [...there.ex.sets.filter(isDone), ...going];
        if (all && from.ex.notes && !there.ex.notes) there.ex.notes = from.ex.notes;
    } else {
        const ex = { ...about, sets: going, notes: all ? from.ex.notes || '' : '' };
        if (there) Object.assign(there, { ex, unit: from.unit });
        else row = { name: to, ex, plan: all ? from.plan : null, unit: from.unit, named: true };
    }
    if (all) rows.splice(at, 1, ...(there ? [] : [row]));
    else {
        from.ex.sets = staying;
        if (!there) rows.splice(at + 1, 0, row);
    }
    return rows.indexOf(row);
}

// ── Last time ───────────────────────────────────────────────────────

const forNow = ({ rpe, weightOk, doneAt, restSec, ...set }) => ({ ...set, completed: true }); // eslint-disable-line no-unused-vars -- how hard it felt was that day

/**
 * An exercise as it was last logged: its sets and its machine, whole. On the
 * machine asked for when it was ever done there, else wherever it was done last.
 * @returns {{sets: object[], equipment?: string, equipmentId?: string, bar?: object}|null}
 */
export function lastLogged(name, workouts, { on = null, until = '9999', not = null } = {}) {
    let anywhere = null;
    const before = (workouts || []).filter((w) => w?.completedAt && !w.cancelledAt && w.date <= until && (w.docId || w.id) !== not)
        .sort((a, b) => b.date.localeCompare(a.date));
    for (const w of before) {
        for (const e of exercisesOf(w)) {
            const sets = (e.ex?.sets || []).filter((s) => isDone(s) && Number(s.reps) > 0);
            if (keyOf(e.name) !== keyOf(name) || !sets.length) continue;
            const { equipment, equipmentId, equipmentLocation, bar } = e.ex;
            const found = () => copy({ sets: sets.map(forNow), ...(equipment ? { equipment, ...(equipmentId ? { equipmentId } : {}), equipmentLocation: equipmentLocation || null, ...(bar ? { bar } : {}) } : {}) });
            if (!on?.equipment || (equipment && sameMachine(on, e.ex))) return found();
            anywhere ||= found();
        }
    }
    return anywhere;
}

// ── Its name, day, length, gym and note ─────────────────────────────

const daysApart = (a, b) => Math.round((new Date(`${b}T12:00:00`) - new Date(`${a}T12:00:00`)) / 86400000);
function shifted(iso, days) {
    const at = new Date(iso);
    if (typeof iso !== 'string' || Number.isNaN(at.getTime())) return iso;
    at.setDate(at.getDate() + days); // the same time of day, also when the clocks change between
    return at.toISOString();
}

/**
 * The fields to save when the details change; {} when nothing did.
 * @param {object} was - what the sheet said: { name, date, minutes, gym, note }
 * @param {object} now - what it says now
 */
export function detailsPatch(workout, was, now) {
    const patch = {};
    const name = now.name.trim();
    // `renamed`: a workout from a saved one is otherwise shown under that one's name.
    if (name && name !== was.name) Object.assign(patch, { workoutType: name, renamed: true });
    const done = !!workout.completedAt;
    if (now.date && now.date !== was.date) {
        const days = daysApart(was.date, now.date);
        patch.date = now.date;
        if (workout.startedAt) patch.startedAt = shifted(workout.startedAt, days);
        if (done) patch.completedAt = shifted(workout.completedAt, days);
    }
    if (now.minutes !== was.minutes) {
        patch.totalDuration = now.minutes * 60;
        const start = new Date(patch.startedAt || workout.startedAt);
        if (done && !Number.isNaN(start.getTime())) patch.completedAt = new Date(start.getTime() + now.minutes * 60000).toISOString();
    }
    if (now.gym !== was.gym) patch.location = now.gym || null;
    const note = now.note.trim();
    if (note !== was.note) {
        patch.workoutNotes = note;
        for (const old of ['manualNotes', 'notes']) if (workout[old]) patch[old] = '';
    }
    return patch;
}

// ── One that was never logged ───────────────────────────────────────

const localDay = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const dayBefore = (today) => { const d = new Date(`${today}T12:00:00`); d.setDate(d.getDate() - 1); return localDay(d); };

/** A row for an exercise added by hand: last time's sets, else the plan's, else one empty set. */
export function newRow(name, { plan = null, unit = 'lbs', workouts = [], until, not } = {}) {
    const last = lastLogged(name, workouts, { on: plan?.equipment ? plan : null, until, not });
    const planned = () => Array.from({ length: Number(plan?.sets) || 1 }, () => ({
        reps: plan ? parseInt(plan.defaultReps || plan.reps, 10) || 10 : null, weight: Number(plan?.weight) || null, originalUnit: unitOf(plan?.weightUnit || unit), type: 'working', completed: true,
    }));
    const machine = !last && plan?.equipment ? { equipment: plan.equipment, ...(plan.equipmentId ? { equipmentId: plan.equipmentId } : {}) } : {};
    return { name, named: true, unit: null, plan: plan && copy(plan), ex: { notes: '', ...machine, ...(last || { sets: planned() }) } };
}

/**
 * A finished workout for a day that wasn't logged, with last time's numbers.
 * @param {{id: string, date: string, template?: object|null, last?: object|null, workouts?: object[], unit?: string}} args
 *   last: the latest time this workout was done, for its length and gym
 */
export function pastWorkout({ id, date, template = null, last = null, workouts = [], unit = 'lbs' }) {
    const minutes = Math.round((last?.totalDuration || 3600) / 60);
    const start = new Date(`${date}T12:00:00`);
    const name = template?.name || template?.day || 'Workout';
    const rows = listOf(template?.exercises).filter(nameOf).map((e) => newRow(e.name || e.machine, { plan: e, unit, workouts, until: date }));
    const workout = {
        workoutId: id, workoutType: name, date, isManual: true, status: 'completed', version: '3.0',
        ...(template?.id ? { templateId: template.id } : {}), ...(template?.category ? { category: template.category } : {}),
        startedAt: start.toISOString(), completedAt: new Date(start.getTime() + minutes * 60000).toISOString(), totalDuration: minutes * 60,
        location: placeOf(last) || null, workoutNotes: '', originalWorkout: { day: name, exercises: [] }, totalExercises: 0,
    };
    return copy({ ...workout, ...patchFor(workout, rows) });
}

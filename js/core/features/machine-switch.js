// "I'm on a different machine": the exercise follows the machine.
//
// Three questions, all pure:
//   1. The machine they walked over to: does it do this exercise, one other, or
//      several? (exerciseFor)
//   2. When the workout is done: which switches were there, and is one worth
//      asking about? (switchesIn)
//   3. "From now on" at one gym: the workout's row there. (rowAtGym)
//
// The record of a switch is `_switch: { planned, from, fromId }` on the session
// row that came in. The workout around it says which gym and which day.
//
// `atGyms` on a saved workout's row: [{ gym, gymId, inPlaceOf, name, equipment,
// equipmentId }]. It counts only while the row still is `inPlaceOf`. A
// `justToday` on it is a "no": that switch isn't asked about again.

import { fitProblem, kindOf } from './equipment-fit.js';
import { findInLibrary } from './exercise-taxonomy.js';
import { inferPattern } from './movement-patterns.js';
import { standInRow } from './session-swap.js';
import { rowName } from './exercise-pool.js';
import { machineOf, machineChanges } from '../data/equipment-row.js';
import { sameMachine } from './progression.js';

const lc = (s) => String(s || '').trim().toLowerCase();
const bare = (n) => lc(n).replace(/\s*\(machine\)$|\s+machine$/, '');
const has = (list, value) => (list || []).some((x) => lc(x) === lc(value));

/** Ways of doing an exercise, not another exercise: one leg at a time on the leg press is still the leg press. */
const WAYS = /\b(single|one)[- ](leg|arm)\b|\b(unilateral|paused?|tempo|(close|wide|reverse|neutral)[- ]grip)\b/g;
const plain = (n) => bare(n).replace(WAYS, ' ').replace(/\s+/g, ' ').trim();
const sameExercise = (a, b) => plain(a) === plain(b);

/** What this machine is for, by name: looked up, or put on it by the person. Wrong pairs left out. */
export function exercisesOn(doc, library = []) {
    const names = [...(doc?.uses || []).map((u) => u?.exercise), ...(doc?.exerciseTypes || []), ...(doc?.confirmedFor || [])];
    const out = [];
    for (const n of names) {
        if (!n || out.some((x) => bare(x) === bare(n)) || fitProblem({ exercise: n, doc, library })) continue;
        out.push(findInLibrary(n, library) ? rowName(findInLibrary(n, library)) : n);
    }
    return out;
}

const words = (n) => bare(n).replace(/\(machine\)/g, '').split(/[^a-z0-9]+/).filter(Boolean).map((w) => (w.length > 3 ? w.replace(/([^s])s$/, '$1') : w));

/**
 * What a machine could be for, from its name alone: "Precor Chest Press" is a
 * Seated Chest Press. Only ever offered, never assumed, so one missing word is
 * fine as long as the movement (the last word) is there.
 */
export function guessFromName(machineName, library = []) {
    const onIt = new Set(words(machineName));
    const cable = onIt.has('cable');
    const fit = (n) => {
        const w = [...new Set(words(n))];
        const hit = w.filter((x) => onIt.has(x)).length;
        return { hit, missing: w.length - hit, moves: onIt.has(w[w.length - 1]) };
    };
    const found = library.flatMap((e) => {
        const kind = kindOf({ name: rowName(e), equipmentType: e.equipmentType });
        if ([kind, e.equipmentType].some((k) => ['Barbell', 'Dumbbell', 'Bodyweight', 'Cardio', 'Kettlebell', 'Band'].includes(k)) || (kind === 'Cable' && !cable)) return [];
        const best = [rowName(e), ...(e.aka || [])].map(fit).filter((f) => f.hit && f.moves && f.missing <= 1).sort((x, y) => y.hit - x.hit || x.missing - y.missing)[0];
        return best ? [{ name: rowName(e), ...best, later: e.extra ? 1 : 0 }] : [];
    });
    const most = Math.max(0, ...found.map((f) => f.hit));
    return found.filter((f) => f.hit === most).sort((x, y) => x.missing - y.missing || x.later - y.later).map((f) => f.name);
}

/**
 * What to do with the exercise when they're on `doc` now.
 *   stay    the machine does it
 *   follow  it does one other exercise: `to`
 *   choose  it does several, or it's only a guess: `options`
 * @param {{exercise: string, doc: object, library?: Array, isNew?: boolean}} at - isNew: just added, so nothing is known about it
 * @returns {{do: 'stay'}|{do: 'follow', to: string}|{do: 'choose', options: string[], guess: boolean}}
 */
export function exerciseFor({ exercise, doc, library = [], isNew = false }) {
    const stay = { do: 'stay' };
    const kind = kindOf(doc);
    if (!exercise || !doc || ['Barbell', 'Dumbbell', 'Bodyweight', 'Cardio'].includes(kind) || ['bench', 'rack'].includes(lc(doc.equipmentType))) return stay;
    const linked = [...(doc.uses || []).map((u) => u?.exercise), ...(doc.exerciseTypes || []), ...(doc.confirmedFor || [])];
    if (linked.some((n) => n && bare(n) === bare(exercise))) return stay;
    const does = exercisesOn(doc, library);
    if (does.some((n) => sameExercise(n, exercise))) return stay;
    if (lc(exercise) === 'leg press calf raise' && does.some((n) => /leg press/i.test(n))) return stay;

    if (!does.length) {
        const guesses = guessFromName(doc.function || doc.name, library);
        if (guesses.some((n) => sameExercise(n, exercise))) return stay;
        const options = guesses.slice(0, 3);
        return options.length || isNew ? { do: 'choose', options, guess: true } : stay;
    }
    // A cable station or a Smith machine does far more than anyone wrote down.
    const open = kind === 'Cable' || kind === 'Smith';
    if (open && kindOf({ name: exercise, equipmentType: findInLibrary(exercise, library)?.equipmentType }) === kind) return stay;
    if (does.length === 1 && !open) return { do: 'follow', to: does[0] };
    return { do: 'choose', options: does, guess: false };
}

/** Does this machine work the same movement? What the picker shows as similar. */
export function isSimilar(exercise, doc, library = []) {
    const pattern = (n) => inferPattern(findInLibrary(n, library) || { name: n }, { equipment: doc });
    const mine = pattern(exercise);
    return !!mine && exercisesOn(doc, library).some((n) => pattern(n) === mine);
}

// ── When the workout is done ──

const gymOf = (w) => (typeof w?.location === 'object' ? w.location?.name : w?.location) || null;
const isDone = (w) => !!(w?.completedAt && !w.cancelledAt && w.date);
const did = (w, key) => (w.exercises?.[key]?.sets || []).some((s) => s && s.completed && s.type !== 'warmup');
const sameTo = (a, b) => lc(a?.name) === lc(b?.name) && (a?.equipment || b?.equipment ? !!a?.equipment && !!b?.equipment && sameMachine(a.equipment, a.equipmentId, b) : true);

/** The switches in a workout that got at least one set: [{ planned, to }], the last one for each planned exercise. */
function recorded(w) {
    const out = new Map();
    (w?.originalWorkout?.exercises || []).forEach((row, i) => {
        const key = `exercise_${i}`;
        if (!row?._switch?.planned || !did(w, key)) return;
        const ex = w.exercises[key];
        out.set(lc(row._switch.planned), { planned: row._switch.planned, to: { name: w.exerciseNames?.[key] || rowName(row), equipment: ex.equipment || row.equipment || null, equipmentId: ex.equipmentId || row.equipmentId || null } });
    });
    return [...out.values()];
}

const atThisGym = (gym, gymId) => (e) => (e?.gymId && gymId ? e.gymId === gymId : lc(e?.gym) === lc(gym));

/** What this row is at a gym, by "From now on" there. Null when it's the plan's own. */
export function pickAtGym(row, gym, gymId = null) {
    if (!gym) return null;
    return (row?.atGyms || []).find((e) => atThisGym(gym, gymId)(e) && e.name && lc(e.inPlaceOf) === lc(rowName(row))) || null;
}

/**
 * Today's switches, and whether to ask about each.
 * @param {object} workout - the finished workout
 * @param {object} template - the saved workout it came from
 * @param {{docs?: Array, workouts?: Array, gymId?: string|null}} [known]
 * @returns {Array<{planned: string, from: {name, id}, to: {name, equipment, equipmentId}, twice: boolean, why: 'notHere'|'again'|null}>}
 */
export function switchesIn(workout, template, { docs = [], workouts = [], gymId = null } = {}) {
    const rows = Array.isArray(template?.exercises) ? template.exercises : [];
    const gym = gymOf(workout);
    const all = (w) => {
        const known = recorded(w);
        const rest = machineChanges(w, template).filter((c) => !known.some((k) => lc(k.planned) === lc(c.exercise)));
        return [...known, ...rest.map((c) => ({ planned: c.exercise, to: { name: c.exercise, equipment: c.to.name, equipmentId: c.to.id } }))];
    };
    const before = gym ? (workouts || []).filter((w) => isDone(w) && w.templateId === workout.templateId && lc(gymOf(w)) === lc(gym)
        && w.startedAt !== workout.startedAt && w.date <= workout.date).sort((a, b) => (b.startedAt || b.date).localeCompare(a.startedAt || a.date))[0] : null;
    const last = before ? all(before) : [];

    return all(workout).flatMap(({ planned, to }) => {
        const mine = rows.filter((r) => lc(rowName(r)) === lc(planned));
        if (mine.length !== 1) return [];
        const row = mine[0];
        const own = { name: rowName(row), equipment: row.equipment || null, equipmentId: row.equipmentId || null };
        if (sameTo(own, to) || sameTo(pickAtGym(row, gym, gymId), to)) return [];
        const from = { name: own.equipment, id: own.equipmentId };
        const doc = own.equipment ? machineOf(own.equipment, own.equipmentId, docs) : null;
        const elsewhere = !!gym && !!doc?.locations?.length && !has(doc.locations, gym);
        const again = last.some((l) => lc(l.planned) === lc(planned) && sameTo(l.to, to));
        const saidNo = (row.atGyms || []).some((e) => atThisGym(gym, gymId)(e) && e.justToday && sameTo(e.justToday, to));
        // Already in this workout: from now on would put it in there twice.
        const twice = lc(to.name) !== lc(own.name) && rows.some((r) => lc(rowName(r)) === lc(to.name));
        return [{ planned: own.name, from, to, twice, why: saidNo || twice ? null : elsewhere ? 'notHere' : again ? 'again' : null }];
    });
}

/** Other gyms they've trained at lately, newest first. */
export function otherGyms(workouts, gym, { today, days = 180 } = {}) {
    const floor = today ? new Date(`${today}T12:00:00`).getTime() - days * 86400000 : -Infinity;
    const out = [];
    for (const w of [...(workouts || [])].filter(isDone).sort((a, b) => b.date.localeCompare(a.date))) {
        const g = gymOf(w);
        if (g && lc(g) !== lc(gym) && !has(out, g) && new Date(`${w.date}T12:00:00`).getTime() >= floor) out.push(g);
    }
    return out;
}

// ── From now on ──

/** A row with this gym's entry set to `entry` (null takes it out). */
export function withGymEntry(row, { gym, gymId = null }, entry) {
    const rest = (row.atGyms || []).filter((e) => !atThisGym(gym, gymId)(e));
    const next = { ...row };
    delete next.atGyms;
    const list = entry ? [...rest, { gym, gymId, inPlaceOf: rowName(row), ...entry }] : rest;
    return list.length ? { ...next, atGyms: list } : next;
}

/** The session row for a saved row at this gym: the plan's own, or what they do there. */
export function rowAtGym(row, gym, gymId = null, library = []) {
    const pick = pickAtGym(row, gym, gymId);
    if (!pick) return row;
    if (lc(pick.name) === lc(rowName(row))) return { ...row, equipment: pick.equipment || null, equipmentId: pick.equipmentId || null, _atGym: true };
    return { ...standInRow(row, pick, { library }), _inPlanAs: rowName(row), _atGym: true };
}

/** Lines for the workout's page: what's different at which gym. */
export function gymLines(row) {
    return (row?.atGyms || []).filter((e) => e.name && lc(e.inPlaceOf) === lc(rowName(row)))
        .map((e) => ({ gym: e.gym, gymId: e.gymId || null, what: lc(e.name) === lc(rowName(row)) ? e.equipment || e.name : e.name }));
}

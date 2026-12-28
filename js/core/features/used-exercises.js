// Exercises someone has in a saved workout or in their log that aren't in the
// exercise list: the coach wrote them in, or the list had another name for
// them. Without these, searching for something you do every week finds nothing.
//
// Pure.

import { inferEquipmentType } from '../data/catalog-search.js';

const keyOf = (s) => String(s || '').trim().toLowerCase();
const rowsOf = (ex) => (Array.isArray(ex) ? ex : Object.values(ex || {}));

/**
 * @param {object[]} library - the exercise list
 * @param {object[]} templates - saved workouts
 * @param {object[]} workouts - the log
 * @returns {Array<{id, name, machine, bodyPart, equipmentType, pattern, usedIn: 'workout'|'log'}>}
 */
export function usedOutsideLibrary(library = [], templates = [], workouts = []) {
    const known = new Set((library || []).flatMap(e => [e?.name, e?.machine, ...(e?.aka || [])]).map(keyOf));
    const out = new Map();
    const add = (name, row, usedIn) => {
        const key = keyOf(name);
        if (!key || known.has(key) || out.has(key)) return;
        out.set(key, {
            id: `used_${key}`, name: String(name).trim(), machine: String(name).trim(),
            bodyPart: row?.bodyPart || null, equipmentType: row?.equipmentType || inferEquipmentType(name), pattern: row?.pattern || null, usedIn,
        });
    };
    for (const t of templates || []) {
        if (t?.archived) continue;
        for (const r of rowsOf(t?.exercises)) add(r?.machine || r?.name, r, 'workout');
    }
    for (const w of workouts || []) {
        // A cancelled workout isn't in the log: a test typed there stays off the list.
        if (w?.cancelledAt) continue;
        for (const [k, r] of Object.entries(w?.exercises || {})) add(w.exerciseNames?.[k] || r?.name || r?.machine, r, 'log');
    }
    return [...out.values()];
}

const hasSet = (row) => (row?.sets || []).some(s => s && (s.completed || Number(s.reps) > 0 || Number(s.duration) > 0));

const inLb = (s) => (Number(s.weight) || 0) * (s.originalUnit === 'kg' ? 2.20462 : 1);
/** The set to remember a workout by: the heaviest, then the most reps. */
const topSet = (row) => (row?.sets || []).filter(s => Number(s?.reps) > 0)
    .reduce((best, s) => (!best || inLb(s) > inLb(best) || (inLb(s) === inLb(best) && Number(s.reps) > Number(best.reps)) ? s : best), null);

/**
 * What the log says about each exercise: how many workouts it's been in with a
 * set logged, when it was last done, and that day's sets with the top one. An old name
 * counts for the exercise it belongs to now.
 * @returns {Map<string, {times: number, date: string, top: object|null, sets: object[]}>} by lowercase name
 */
export function loggedExercises(library = [], workouts = []) {
    const nowCalled = new Map((library || []).flatMap(e => (e?.aka || []).map(a => [keyOf(a), keyOf(e.name || e.machine)])));
    for (const e of library || []) nowCalled.set(keyOf(e?.name || e?.machine), keyOf(e?.name || e?.machine));
    const out = new Map();
    for (const w of workouts || []) {
        if (w?.cancelledAt) continue;
        const inThis = new Map();
        for (const [k, r] of Object.entries(w?.exercises || {})) {
            const key = keyOf(w.exerciseNames?.[k] || r?.name || r?.machine);
            if (key && hasSet(r)) inThis.set(nowCalled.get(key) || key, r);
        }
        const date = String(w?.date || '');
        for (const [key, r] of inThis) {
            const had = out.get(key);
            const latest = !had || date >= had.date;
            out.set(key, { times: (had?.times || 0) + 1, date: latest ? date : had.date, top: latest ? topSet(r) : had.top, sets: latest ? (r.sets || []).filter(s => Number(s?.reps) > 0) : had.sets });
        }
    }
    return out;
}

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
        for (const [k, r] of Object.entries(w?.exercises || {})) add(w.exerciseNames?.[k] || r?.name || r?.machine, r, 'log');
    }
    return [...out.values()];
}

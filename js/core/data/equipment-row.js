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

const usable = (docs) => (Array.isArray(docs) ? docs.filter((d) => d && d.id) : []);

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

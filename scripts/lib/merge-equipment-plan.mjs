// Pure planner for scripts/merge-equipment.mjs. No I/O.
//
// One Barbell with a choice of bar, one Dumbbells, and one entry where the
// same machine was added twice. Every logged and saved row moves to the entry
// that stays, and a barbell row says which bar it was on. No weight changes:
// a set's total is already right whatever its bar is called.

import { isDeepStrictEqual } from 'node:util';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { kindOf } = require('../../functions/equipment-fit.js');

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const uniq = (list) => [...new Set(list.filter(Boolean))];

/** The bar an old barbell entry stood for, or null when nobody said what it weighs. */
export function barFrom(doc) {
    const weight = Number(doc?.baseWeight) || 0;
    if (!(weight > 0)) return null;
    const unit = doc.baseWeightUnit === 'kg' ? 'kg' : 'lbs';
    const name = norm(doc.name);
    const label = /\bez\b/.test(name) ? 'EZ bar'
        : /preacher/.test(name) ? 'Preacher bar'
            : unit === 'lbs' && weight === 45 ? 'Olympic bar'
                : unit === 'kg' && weight === 20 ? 'Olympic bar (kg)'
                    : doc.name;
    return { name: label, weight, unit };
}

const USUAL = ['Olympic bar', 'Olympic bar (kg)'];

function rowsOf(doc) {
    const ex = doc?.exercises;
    return Array.isArray(ex) ? ex : Object.values(ex || {});
}

/** Everything known about the entries, on one. The first in the list wins a tie. */
function combine(docs) {
    const out = { ...docs[0] };
    for (const k of ['locations', 'locationIds', 'exerciseTypes', 'confirmedFor']) {
        const all = uniq(docs.flatMap((d) => d[k] || []));
        if (all.length) out[k] = all;
    }
    for (const k of ['exerciseVideos', 'exerciseSettings']) {
        const all = Object.assign({}, ...[...docs].reverse().map((d) => d[k] || {}));
        if (Object.keys(all).length) out[k] = all;
    }
    const uses = new Map();
    docs.flatMap((d) => d.uses || []).forEach((u) => { if (!uses.has(norm(u.exercise))) uses.set(norm(u.exercise), u); });
    if (uses.size) out.uses = [...uses.values()];
    out.notes = uniq(docs.map((d) => d.notes)).join('\n');
    const aliases = uniq(docs.flatMap((d) => [d.name, ...(d.aliases || [])]));
    out.aliases = aliases;
    return out;
}

const withoutOwnName = (doc) => {
    const aliases = doc.aliases.filter((a) => norm(a) !== norm(doc.name));
    const next = { ...doc, aliases };
    if (!aliases.length) delete next.aliases;
    return next;
};

/**
 * @param {object} data - {equipment, workouts, workoutTemplates, customExercises}, each [{id, data}]
 * @param {{keep?: string[]}} [opts] - equipment ids to leave alone
 * @returns {{groups:Array, changes:Array<{col, id, path:string[]|null, before, after}>, skipped:Array<{name, why}>}}
 */
export function planMerge(data, { keep = [] } = {}) {
    const equipment = (data.equipment || []).filter((e) => e.data?.name && !keep.includes(e.id));
    const finished = (data.workouts || []).filter((w) => w.data?.completedAt && !w.data.cancelledAt);
    const used = new Map();
    finished.forEach((w) => rowsOf(w.data).forEach((r) => { if (r?.equipmentId) used.set(r.equipmentId, (used.get(r.equipmentId) || 0) + 1); }));
    const byUse = (a, b) => (used.get(b.id) || 0) - (used.get(a.id) || 0) || (b.data.baseWeight || 0) - (a.data.baseWeight || 0);

    const groups = [];
    const skipped = [];
    const free = { Barbell: 'Barbell', Dumbbell: 'Dumbbells' };
    for (const [kind, name] of Object.entries(free)) {
        const mine = equipment.filter((e) => kindOf(e.data) === kind)
            .sort((a, b) => (norm(b.data.name) === norm(name)) - (norm(a.data.name) === norm(name)) || byUse(a, b));
        if (!mine.length || (mine.length === 1 && mine[0].data.name === name && mine[0].data.kind === kind)) continue;
        const doc = { ...combine(mine.map((e) => e.data)), id: mine[0].id, name, function: name, brand: null, line: null, machine: name, equipmentType: kind, kind };
        for (const k of ['catalogRef', 'pattern', 'startingWeight', 'preferredUnit', 'weightStep']) delete doc[k];
        if (kind === 'Barbell') {
            Object.assign(doc, { baseWeight: 45, baseWeightUnit: 'lbs' });
            const own = new Map();
            mine.flatMap((e) => [...(e.data.bars || []), barFrom(e.data)]).forEach((b) => { if (b && !USUAL.includes(b.name) && !own.has(b.name)) own.set(b.name, b); });
            if (own.size) doc.bars = [...own.values()];
        }
        groups.push({ kind, into: mine[0].id, doc: withoutOwnName(doc), from: mine });
    }

    const taken = new Set(groups.flatMap((g) => g.from.map((e) => e.id)));
    const byName = new Map();
    equipment.filter((e) => !taken.has(e.id)).forEach((e) => byName.set(norm(e.data.name), [...(byName.get(norm(e.data.name)) || []), e]));
    for (const same of byName.values()) {
        if (same.length < 2) continue;
        same.sort(byUse);
        const weights = uniq(same.map((e) => (e.data.baseWeight > 0 ? `${e.data.baseWeight} ${e.data.baseWeightUnit || 'lbs'}` : '')));
        const name = same[0].data.name;
        if (weights.length > 1) { skipped.push({ name, why: `the copies have different starting weights (${weights.join(', ')})` }); continue; }
        const heavy = same.find((e) => e.data.baseWeight > 0);
        // Sets logged on a copy that said 0 hold plates only. Moving them to one with a weight would make them read as totals.
        const bare = heavy && finished.some((w) => rowsOf(w.data).some((r) => (r?.equipmentId ? same.some((e) => e.id === r.equipmentId && !(e.data.baseWeight > 0)) : norm(r?.equipment) === norm(name))
            && r.sets?.some((s) => s?.weight > 0 && !(s._equipBaseWeight > 0))));
        if (bare) { skipped.push({ name, why: 'one copy has a starting weight and another has logged sets without it. Set the same starting weight on both in the app first' }); continue; }
        const doc = { ...combine(same.map((e) => e.data)), id: same[0].id };
        if (heavy) Object.assign(doc, { baseWeight: heavy.data.baseWeight, baseWeightUnit: heavy.data.baseWeightUnit || 'lbs' });
        groups.push({ kind: 'same name', into: same[0].id, doc: withoutOwnName(doc), from: same });
    }

    // ── Rows ──
    const known = new Set((data.equipment || []).map((e) => e.id));
    const nameCount = new Map();
    (data.equipment || []).forEach((e) => { const n = norm(e.data?.name); nameCount.set(n, uniq([...(nameCount.get(n) || []), e.id])); });
    const home = new Map(); // old id → {group, bar}
    groups.forEach((g) => g.from.forEach((e) => home.set(e.id, { g, bar: g.kind === 'Barbell' ? barFrom(e.data) : null })));
    /** Where a row belongs: by its id, or by name when it has no working id and every entry with that name is in one group. */
    const homeOf = (row) => {
        if (!row?.equipment && !row?.equipmentId) return null;
        if (known.has(row.equipmentId)) return home.get(row.equipmentId) || null;
        const homes = (nameCount.get(norm(row.equipment)) || []).map((id) => home.get(id));
        return homes.length && homes.every((h) => h && h.g === homes[0].g) ? homes[0] : null;
    };
    const moved = (row, { bars }) => {
        const h = homeOf(row);
        if (!h) return row;
        const next = { ...row, equipment: h.g.doc.name, equipmentId: h.g.into };
        if (bars && h.bar && !row.bar) next.bar = h.bar;
        return isDeepStrictEqual(next, row) ? row : next;
    };
    const planned = (row) => {
        if (!row || typeof row !== 'object') return row;
        const next = moved(row, { bars: false });
        if (!Array.isArray(row.alternates)) return next;
        const alternates = row.alternates.map((a) => moved(a, { bars: false }));
        return alternates.some((a, i) => a !== row.alternates[i]) ? { ...next, alternates } : next;
    };
    const list = (rows) => (Array.isArray(rows) ? rows.map(planned)
        : Object.fromEntries(Object.entries(rows).map(([k, r]) => [k, planned(r)])));

    const changes = [];
    const add = (col, id, path, before, after) => { if (!isDeepStrictEqual(before, after)) changes.push({ col, id, path, before: before ?? null, after: after ?? null }); };
    for (const w of data.workouts || []) {
        for (const [key, row] of Object.entries(w.data?.exercises || {})) {
            const next = moved(row, { bars: true });
            if (next !== row) for (const f of ['equipment', 'equipmentId', 'bar']) add('workouts', w.id, ['exercises', key, f], row[f], next[f]);
        }
        const was = w.data?.originalWorkout?.exercises;
        if (was) add('workouts', w.id, ['originalWorkout', 'exercises'], was, list(was));
    }
    for (const t of data.workoutTemplates || []) if (t.data?.exercises) add('workoutTemplates', t.id, ['exercises'], t.data.exercises, list(t.data.exercises));
    for (const c of data.customExercises || []) {
        const next = moved({ equipment: c.data?.equipment }, { bars: false });
        if (c.data?.equipment) add('customExercises', c.id, ['equipment'], c.data.equipment, next.equipment);
    }
    // Entries last: a run that stops part way still finds the old ones and picks up.
    for (const g of groups) {
        const was = g.from.find((e) => e.id === g.into).data;
        add('equipment', g.into, null, was, g.doc);
        g.from.filter((e) => e.id !== g.into).forEach((e) => add('equipment', e.id, null, e.data, null));
    }
    return { groups, changes, skipped };
}

const at = (obj, path) => path.reduce((o, k) => o?.[k], obj);

/**
 * The changes that put a run back. A row edited since stays as it is and is
 * listed. Equipment entries always go back, or the rows would point at nothing.
 */
export function planUndo(changes, data) {
    const out = { changes: [], changedSince: [] };
    const now = (c) => (data[c.col] || []).find((d) => d.id === c.id)?.data;
    const back = changes.map((c) => ({ ...c, before: c.after, after: c.before }));
    for (const c of back.filter((x) => x.col === 'equipment')) {
        if (now(c) && !isDeepStrictEqual(now(c), c.before)) out.changedSince.push(`${now(c).name} was edited after the merge, and that edit is lost`);
        out.changes.push(c);
    }
    for (const c of back.filter((x) => x.col !== 'equipment')) {
        if (isDeepStrictEqual(at(now(c), c.path) ?? null, c.before)) out.changes.push(c);
        else out.changedSince.push(`${c.col} ${c.id}, ${c.path.join('.')}: left as it is now`);
    }
    return out;
}

/** The same data with the changes made. For previews from a backup, and the tests. */
export function applyTo(data, changes) {
    const next = structuredClone(data);
    for (const { col, id, path, after } of changes) {
        next[col] ||= [];
        const i = next[col].findIndex((d) => d.id === id);
        if (!path) {
            if (after === null) { if (i >= 0) next[col].splice(i, 1); }
            else if (i >= 0) next[col][i].data = structuredClone(after);
            else next[col].push({ id, data: structuredClone(after) });
            continue;
        }
        const parent = at(next[col][i].data, path.slice(0, -1));
        if (after === null) delete parent[path.at(-1)];
        else parent[path.at(-1)] = structuredClone(after);
    }
    return next;
}

const isPlain = (v) => v && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const mapAll = (v, fn) => (Array.isArray(v) ? v.map((x) => fn(x))
    : isPlain(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fn(x)])) : v);

/** For the undo file: JSON has no Firestore date, so it is written as its two numbers. */
export function pack(v) {
    return typeof v?.toDate === 'function' && typeof v.nanoseconds === 'number'
        ? { __timestamp: [v.seconds, v.nanoseconds] } : mapAll(v, pack);
}

/** @param {Function} Timestamp - admin.firestore.Timestamp */
export function unpack(v, Timestamp) {
    return isPlain(v) && Array.isArray(v.__timestamp)
        ? new Timestamp(...v.__timestamp) : mapAll(v, (x) => unpack(x, Timestamp));
}

/** The undo file's text, or an error when reading it back wouldn't give exactly the same. */
export function undoText(saved, Timestamp) {
    const text = JSON.stringify(pack(saved), null, 1);
    if (!isDeepStrictEqual(unpack(JSON.parse(text), Timestamp), saved)) throw new Error('Something here can\'t be saved in the undo file, so nothing was changed.');
    return text;
}

/** Every field of a whole entry, for an update: [name, value], undefined where a field goes away. */
export function fieldsOf(now, after) {
    return [...Object.entries(after), ...Object.keys(now || {}).filter((k) => !(k in after)).map((k) => [k, undefined])];
}

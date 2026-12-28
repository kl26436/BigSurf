// Pure planner for scripts/standing-lateral-raise.mjs. No I/O.
//
// A machine's name got logged as an exercise. It becomes a plain exercise,
// done on whichever machine the row already says. Names only: no set, weight
// or machine changes, and records come from Rebuild PRs.

import { isDeepStrictEqual } from 'node:util';

export const FROM = 'MaxPump Evolution — Standing Lateral Raise & Fly';
export const TO = 'Standing Lateral Raise Machine';
/** The same lift was logged as this too, on machines you stand at. On the seated ones it stays. */
export const GENERIC = 'Lateral Raise Machine';

const lc = (s) => String(s || '').trim().toLowerCase();
const same = (a, b) => lc(a) === lc(b);
const isStanding = (doc) => /standing (lateral raise|multi flight)/i.test(doc?.name || '');
const rowName = (r) => r?.name || r?.machine;
const isObject = (v) => v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/**
 * @param {object} data - {workouts, workoutTemplates, equipment, programs, planChanges}, each [{id, data}]
 * @returns {{changes: Array<{col, id, path: string[], before, after}>, moved: Array<{date, finished, was, machine, sets}>, stay: Array}}
 *   `stay`: Lateral Raise Machine workouts that keep that name, in the same shape
 */
export function planStandingRaise(data) {
    const standing = (data.equipment || []).filter((e) => isStanding(e.data));
    const onStanding = (r) => standing.some((e) => (r?.equipmentId ? e.id === r.equipmentId : same(e.data.name, r?.equipment)));
    const moves = (name, r) => same(name, FROM) || (same(name, GENERIC) && onStanding(r));

    /** A row, and the exercises it takes turns with, under the new name. */
    const row = (r, goes = moves) => {
        if (!isObject(r)) return r;
        const next = { ...r };
        if (goes(rowName(r), r)) for (const k of ['name', 'machine']) if (same(r[k], rowName(r))) next[k] = TO;
        if (Array.isArray(r.alternates)) next.alternates = r.alternates.map((a) => row(a, goes));
        return next;
    };
    /** Rows anywhere inside, and the from/to of a planned change. For records of earlier plan changes. */
    const deep = (v) => {
        if (Array.isArray(v)) return v.map(deep);
        if (!isObject(v)) return v;
        const next = row(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])));
        if (typeof v.from === 'string' && moves(v.from, { equipment: v.fromEquipment })) next.from = TO;
        if (typeof v.to === 'string' && moves(v.to, v)) next.to = TO;
        return next;
    };

    const changes = [];
    const moved = [];
    const stay = [];
    const add = (col, id, path, before, after) => { if (!isDeepStrictEqual(before, after)) changes.push({ col, id, path, before: before ?? null, after: after ?? null }); };

    for (const { id, data: w } of data.workouts || []) {
        const stays = new Set();
        const went = new Set();
        for (const [key, name] of Object.entries(w.exerciseNames || {})) {
            const r = w.exercises?.[key];
            const logged = { date: w.date, finished: Boolean(w.completedAt && !w.cancelledAt), was: name, machine: r?.equipment || null, sets: r?.sets?.length || 0 };
            if (!moves(name, r)) { stays.add(lc(name)); if (same(name, GENERIC)) stay.push(logged); continue; }
            went.add(lc(name));
            add('workouts', id, ['exerciseNames', key], name, TO);
            for (const k of ['name', 'machine']) if (same(r?.[k], name)) add('workouts', id, ['exercises', key, k], r[k], TO);
            moved.push(logged);
        }
        // The plan it started from follows what was logged, whatever machine the plan had.
        const goes = (name, r) => same(name, FROM) || (went.has(lc(name)) ? !stays.has(lc(name)) : moves(name, r) && !stays.has(lc(name)));
        for (const f of ['originalWorkout', 'initialTemplateSnapshot']) {
            const rows = w[f]?.exercises;
            if (Array.isArray(rows)) add('workouts', id, [f, 'exercises'], rows, rows.map((r) => row(r, goes)));
        }
    }
    for (const t of data.workoutTemplates || []) if (Array.isArray(t.data.exercises)) add('workoutTemplates', t.id, ['exercises'], t.data.exercises, t.data.exercises.map((r) => row(r)));
    for (const col of ['programs', 'planChanges']) {
        for (const d of data[col] || []) for (const [k, v] of Object.entries(d.data)) add(col, d.id, [k], v, deep(v));
    }

    for (const { id, data: e } of data.equipment || []) {
        const to = (n) => (same(n, FROM) || (isStanding(e) && same(n, GENERIC)) ? TO : n);
        for (const k of ['exerciseTypes', 'confirmedFor']) if (Array.isArray(e[k])) add('equipment', id, [k], e[k], [...new Set(e[k].map(to))]);
        for (const k of ['exerciseSettings', 'exerciseVideos']) {
            if (!isObject(e[k])) continue;
            const next = {};
            for (const [n, v] of Object.entries(e[k])) if (to(n) === n || !(to(n) in next)) next[to(n)] = v;
            add('equipment', id, [k], e[k], next);
        }
        if (Array.isArray(e.uses)) add('equipment', id, ['uses'], e.uses, e.uses.map((u) => (to(u?.exercise) === u?.exercise ? u : { ...u, exercise: to(u.exercise) })));
    }
    return { changes, moved, stay };
}

const at = (obj, path) => path.reduce((o, k) => o?.[k], obj);

/** The changes that put a run back. Anything edited since stays, and is listed. */
export function planRenameUndo(changes, data) {
    const out = { changes: [], changedSince: [] };
    for (const c of changes) {
        const now = at((data[c.col] || []).find((d) => d.id === c.id)?.data, c.path) ?? null;
        if (isDeepStrictEqual(now, c.after)) out.changes.push({ ...c, before: c.after, after: c.before });
        else if (!isDeepStrictEqual(now, c.before)) out.changedSince.push(`${c.col} ${c.id}, ${c.path.join('.')}: left as it is now`);
    }
    return out;
}

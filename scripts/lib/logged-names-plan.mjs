// Pure planner for scripts/fix-logged-names.mjs. No I/O.
//
// Two lifts were logged under the wrong exercise:
//   - standing lateral raises, under a machine's name or as Lateral Raise Machine
//   - calf raises on a leg press, as Calf Raise Machine
// Each moves to its own exercise, on whichever machine the row already says.
// Names only, with one exception: a calf raise saved with no machine, or with a
// machine from another gym, takes the leg press used in that same workout.
// Records come from Rebuild PRs.

import { isDeepStrictEqual } from 'node:util';

export const FROM = 'MaxPump Evolution — Standing Lateral Raise & Fly';
export const TO = 'Standing Lateral Raise Machine';
/** The same lift was logged as this too, on machines you stand at. On the seated ones it stays. */
export const GENERIC = 'Lateral Raise Machine';
export const CALF = 'Calf Raise Machine';
export const PRESS_CALF = 'Leg Press Calf Raise';
/** A calf raise with no machine saved counts as a leg press one from this weight, more than a calf machine is loaded to. */
export const NO_MACHINE_LB = 250;

const lc = (s) => String(s || '').trim().toLowerCase();
const same = (a, b) => lc(a) === lc(b);
const isStanding = (doc) => /standing (lateral raise|multi flight)/i.test(doc?.name || '');
const isLegPress = (doc) => /leg press/i.test(doc?.name || '');
const inLb = (weight, unit) => (Number(weight) || 0) * (unit === 'kg' ? 2.20462 : 1);
/** Heaviest set, or the planned weight of a saved row. */
const topLb = (r) => Math.max(0, inLb(r?.weight, r?.unit), ...(Array.isArray(r?.sets) ? r.sets : []).map((s) => inLb(s?.weight, s?.originalUnit)));
/** The same plates on another machine: its own empty weight replaces the old one. A set without its plates saved stays. */
const onto = (s, doc) => {
    const base = Number(doc.baseWeight);
    const adds = s?._equipBaseWeight > 0 && Math.abs(s.weight - (s._plateWeight + s._equipBaseWeight)) < 0.15;
    if (!adds || !(base > 0) || (doc.baseWeightUnit || 'lbs') !== (s.originalUnit || 'lbs')) return s;
    return { ...s, weight: Math.round((s._plateWeight + base) * 10) / 10, _equipBaseWeight: base };
};
const rowName = (r) => r?.name || r?.machine;
const isObject = (v) => v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;

/**
 * @param {object} data - {workouts, workoutTemplates, equipment, programs, planChanges}, each [{id, data}]
 * @returns {{changes: Array<{col, id, path: string[], before, after}>, moved: Array, stay: Array, saved: Array<{plan, was, to, machine}>}}
 *   `moved` and `stay` hold {date, finished, was, to, machine, from, sets, top} per logged row, `from` being the machine it had when that changes; `stay` is the rows that keep a name others leave
 */
export function planLoggedNames(data) {
    const entryOf = (r) => (data.equipment || []).find((e) => (r?.equipmentId ? e.id === r.equipmentId : r?.equipment && same(e.data.name, r.equipment)));
    const docOf = (r) => entryOf(r)?.data;
    const isAt = (doc, gym) => (doc?.locations || []).some((l) => same(l, gym));
    /** The leg press of the same workout, when this row has no machine or one that isn't at that gym. */
    const pressInstead = (w, r) => {
        if (!w.location || ((r?.equipment || r?.equipmentId) && (!docOf(r) || isAt(docOf(r), w.location)))) return null;
        const presses = Object.entries(w.exerciseNames).filter(([, n]) => same(n, 'Leg Press')).map(([k]) => entryOf(w.exercises?.[k]));
        return presses.find((e) => isLegPress(e?.data) && isAt(e.data, w.location)) || null;
    };
    /** The exercise a row belongs under, or null when its name is right. */
    const target = (name, r) => {
        if (same(name, FROM)) return TO;
        if (same(name, GENERIC)) return isStanding(docOf(r)) ? TO : null;
        if (!same(name, CALF)) return null;
        const noMachine = !r?.equipment && !r?.equipmentId;
        return isLegPress(docOf(r)) || (noMachine && topLb(r) >= NO_MACHINE_LB) ? PRESS_CALF : null;
    };

    /** A row, and the exercises it takes turns with, under the new name. */
    const row = (r, goes = target) => {
        if (!isObject(r)) return r;
        const next = { ...r };
        const to = goes(rowName(r), r);
        if (to) for (const k of ['name', 'machine']) if (same(r[k], rowName(r))) next[k] = to;
        // What a planned change took out: "Put back" shows it, and the coach reads it next to the plan-change records.
        const out = typeof r.rotatedFrom === 'string' && target(r.rotatedFrom, { equipment: r.rotatedFromEquipment });
        if (out) next.rotatedFrom = out;
        if (Array.isArray(r.alternates)) next.alternates = r.alternates.map((a) => row(a, goes));
        return next;
    };
    /** Rows anywhere inside, and the from/to of a planned change. For records of earlier plan changes. */
    const deep = (v) => {
        if (Array.isArray(v)) return v.map(deep);
        if (!isObject(v)) return v;
        const next = row(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])));
        if (typeof v.from === 'string') next.from = target(v.from, { equipment: v.fromEquipment }) || v.from;
        if (typeof v.to === 'string') next.to = target(v.to, v) || v.to;
        return next;
    };

    const changes = [];
    const moved = [];
    const stay = [];
    const saved = [];
    const gained = new Set();
    const add = (col, id, path, before, after) => { if (!isDeepStrictEqual(before, after)) changes.push({ col, id, path, before: before ?? null, after: after ?? null }); };

    for (const { id, data: w } of data.workouts || []) {
        const stays = new Set();
        const went = new Map();
        for (const [key, name] of Object.entries(w.exerciseNames || {})) {
            const r = w.exercises?.[key];
            const to = target(name, r);
            const logged = { date: w.date, finished: Boolean(w.completedAt && !w.cancelledAt), was: name, to, machine: r?.equipment || null, sets: r?.sets?.length || 0, top: Math.round(topLb(r)) };
            if (!to) { stays.add(lc(name)); if (same(name, GENERIC) || same(name, CALF)) stay.push(logged); continue; }
            went.set(lc(name), to);
            add('workouts', id, ['exerciseNames', key], name, to);
            const press = to === PRESS_CALF && logged.finished ? pressInstead(w, r) : null;
            if (press) {
                gained.add(press.id);
                const next = { ...r, equipment: press.data.name, equipmentId: press.id, sets: (r.sets || []).map((x) => onto(x, press.data)) };
                for (const k of ['name', 'machine']) if (same(r[k], name)) next[k] = to;
                add('workouts', id, ['exercises', key], r, next);
                moved.push({ ...logged, machine: press.data.name, top: Math.round(topLb(next)), from: logged.machine || 'no machine saved' });
                continue;
            }
            for (const k of ['name', 'machine']) if (same(r?.[k], name)) add('workouts', id, ['exercises', key, k], r[k], to);
            moved.push(logged);
        }
        // The plan it started from follows what was logged, whatever machine the plan had.
        const goes = (name, r) => {
            if (stays.has(lc(name)) && !same(name, FROM)) return null;
            return went.get(lc(name)) || target(name, r);
        };
        for (const f of ['originalWorkout', 'initialTemplateSnapshot']) {
            const rows = w[f]?.exercises;
            if (Array.isArray(rows)) add('workouts', id, [f, 'exercises'], rows, rows.map((r) => row(r, goes)));
        }
    }
    for (const t of data.workoutTemplates || []) {
        const rows = t.data.exercises;
        if (!Array.isArray(rows)) continue;
        add('workoutTemplates', t.id, ['exercises'], rows, rows.map((r) => row(r)));
        for (const r of rows) {
            const to = target(rowName(r), r);
            if (to || same(rowName(r), GENERIC) || same(rowName(r), CALF)) saved.push({ plan: t.data.name || t.id, was: rowName(r), to, machine: r.equipment || null });
        }
    }
    for (const col of ['programs', 'planChanges']) {
        for (const d of data[col] || []) for (const [k, v] of Object.entries(d.data)) add(col, d.id, [k], v, deep(v));
    }

    for (const { id, data: e } of data.equipment || []) {
        const to = (n) => (same(n, FROM) || (isStanding(e) && same(n, GENERIC)) ? TO : isLegPress(e) && same(n, CALF) ? PRESS_CALF : n);
        for (const k of ['exerciseTypes', 'confirmedFor']) if (Array.isArray(e[k])) add('equipment', id, [k], e[k], [...new Set([...e[k].map(to), ...(k === 'exerciseTypes' && gained.has(id) ? [PRESS_CALF] : [])])]);
        for (const k of ['exerciseSettings', 'exerciseVideos']) {
            if (!isObject(e[k])) continue;
            const next = {};
            for (const [n, v] of Object.entries(e[k])) if (to(n) === n || !(to(n) in next)) next[to(n)] = v;
            add('equipment', id, [k], e[k], next);
        }
        if (Array.isArray(e.uses)) {
            const has = (n) => e.uses.some((u) => same(u?.exercise, n));
            const next = e.uses.filter((u) => to(u?.exercise) === u?.exercise || !has(to(u.exercise)));
            add('equipment', id, ['uses'], e.uses, next.map((u) => (to(u?.exercise) === u?.exercise ? u : { ...u, exercise: to(u.exercise) })));
        }
    }
    return { changes, moved, stay, saved };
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

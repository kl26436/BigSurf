// Pure planner for scripts/load-machine-facts.mjs. No I/O: the CLI reads
// Firestore (or a backup file), this decides what would change, and the tests
// exercise it directly.
//
// Why the logged sets change too: on a machine with a starting weight, a set
// stores the TOTAL in `weight`, plus `_plateWeight` (what was typed) and
// `_equipBaseWeight`. Sets logged while the machine said 0 hold the plates
// alone. Filling in the starting weight without touching them makes the app
// read 270 of plates as a 270 total, so it suggests too little and calls the
// next session a record. Rewriting them in the shape a set logged today would
// have means every reader (progression, records, volume, the coach) is right
// without knowing anything happened.

import { isDeepStrictEqual } from 'node:util';
// The functions/ copies are the ones plain Node can import.
import outcomes from '../../functions/coach-outcomes.js';

const { convertToUnit } = outcomes;

/** Config.PR_CUTOFF_DATE (the test keeps the two the same). */
export const PR_CUTOFF_DATE = '2025-07-01';

const norm = (s) => String(s || '').trim().toLowerCase();
const round1 = (n) => Math.round(n * 10) / 10;

const hasBase = (set) => set?._equipBaseWeight > 0 && typeof set._plateWeight === 'number';
const addsUp = (set) => hasBase(set) && Math.abs(Number(set.weight) - (set._plateWeight + set._equipBaseWeight)) < 0.15;

/**
 * Could this set's `weight` already include the machine, with nothing left to
 * say so? The History editor shows totals and, until Dec 2026, saved every set
 * in the workout without the two underscore fields. `type: 'working'` is its
 * mark (the lift screen leaves it out). Adding the machine to one of those
 * would count it twice.
 * @param {boolean} hadBase - the machine had a starting weight when this was logged
 * @param {boolean} loaded - this script has filled the machine in before
 */
export function mayBeTotal(set, { hadBase, loaded }) {
    if (!(Number(set?.weight) > 0) || set.isBodyweight || addsUp(set)) return false;
    if (hasBase(set)) return loaded;
    return (loaded || hadBase) && 'type' in set && !set._userEdited;
}

/** A logged set as it would have been stored with `baseLb` on the machine. Same object back when nothing changes. */
export function withBase(set, baseLb) {
    const weight = Number(set?.weight);
    if (!set || set.isBodyweight || !(weight > 0)) return set;
    const unit = set.originalUnit === 'kg' ? 'kg' : 'lbs';
    const base = convertToUnit(baseLb, 'lbs', unit);
    // Trust the saved plates only while they add up: before Dec 2026 a set
    // copied from last time could be finished without the machine added.
    const plates = addsUp(set) ? set._plateWeight : weight;
    const next = { ...set, weight: round1(plates + base), _plateWeight: plates, _equipBaseWeight: base };
    return isDeepStrictEqual(next, set) ? set : next;
}

/** "5 kg" → {value, unit}. A stack that changes step part way has no single step. */
export function parseWeightStep(stack) {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(kg|lbs?)\s*$/i.exec(stack?.step || '');
    return m ? { value: Number(m[1]), unit: m[2].toLowerCase() === 'kg' ? 'kg' : 'lbs' } : null;
}

/** Best weight, reps and volume, by the rules of pr-tracker.js#rebuildPRsFromHistory. */
export function recordsFrom(rows) {
    const out = {};
    const ordered = rows.filter(r => r.date >= PR_CUTOFF_DATE).sort((a, b) => a.date.localeCompare(b.date));
    for (const { date, location, set } of ordered) {
        if (set.type === 'warmup' || !set.reps) continue;
        const weight = set.isBodyweight ? (Number(set.bodyWeight) || 0) + (Number(set.addedWeight) || 0) : Number(set.weight) || 0;
        if (!weight && !set.isBodyweight) continue;
        const pr = { weight, reps: set.reps, date, location, unit: set.originalUnit || 'lbs' };
        const volume = weight * set.reps;
        if (!out.maxWeight || weight > out.maxWeight.weight) out.maxWeight = pr;
        if (!out.maxReps || set.reps > out.maxReps.reps) out.maxReps = pr;
        if (!out.maxVolume || volume > out.maxVolume.volume) out.maxVolume = { ...pr, volume };
    }
    return out;
}

/** The key an exercise's records live under for a machine (pr-tracker.js#resolvePrEquipKey), or null. */
function recordKey(entries, id, name) {
    if (id && entries[id]) return id;
    if (name && entries[name]) return name;
    return Object.keys(entries).find(k => k !== 'bodyPart' && norm(entries[k]?.equipmentName) === norm(name) && name) || null;
}

/** What to write about a machine's starting weight: a number with its source, "unknown", or nothing. */
function startingWeightOf(fact, ownLb) {
    const s = fact.startingWeight || {};
    const known = (s.status === 'published' || s.status === 'measured') && s.totalLb > 0;
    if (known && (s.status === 'measured' || !ownLb || ownLb === Math.round(s.totalLb) || ownLb === s.replaces)) {
        const src = s.sources?.[0] || {};
        const record = {
            status: s.status, lb: s.totalLb,
            ...(s.basis ? { basis: s.basis } : {}), ...(s.confidence ? { confidence: s.confidence } : {}),
            ...(src.url ? { source: src.url } : {}), ...(src.checked ? { checked: src.checked } : {}),
        };
        return { baseLb: Math.round(s.totalLb), record };
    }
    if (ownLb) return { own: known ? '' : s.status === 'sources-disagree' ? ', and published numbers disagree, so worth weighing' : null };
    return fact.loading === 'plates' ? { record: { status: 'unknown' }, unknown: true } : {};
}

const cleanUse = (u) => ({ exercise: u.exercise, pattern: u.pattern, basis: u.basis, ...(u.how ? { how: u.how } : {}) });

/** equipment id → the first day a set was saved with a starting weight on it. */
function firstDatesWithBase(workouts, rebase, byName) {
    const first = new Map();
    for (const { data: d } of workouts) {
        for (const ex of Object.values(d?.exercises || {})) {
            const hit = rebase.has(ex?.equipmentId) ? ex.equipmentId : byName.get(norm(ex?.equipment));
            if (!hit || !d.date || !ex.sets?.some?.(hasBase)) continue;
            if (!first.has(hit) || d.date < first.get(hit)) first.set(hit, d.date);
        }
    }
    return first;
}

/**
 * @param {object} args
 * @param {Array} args.facts - machines.json `machines`
 * @param {Array<{id, data}>} args.equipment - users/{uid}/equipment
 * @param {Array<{id, data}>} [args.workouts] - users/{uid}/workouts
 * @param {object} [args.prs] - stats/personalRecords `exercisePRs`
 * @param {string[]} [args.libraryNames] - exercises that exist (built in + custom)
 */
export function planMachineFacts({ facts = [], equipment = [], workouts = [], prs = {}, libraryNames = [] } = {}) {
    const plan = { equipment: [], workouts: [], prs: [], notFilled: [], toWeigh: [], leftAlone: [] };
    const docs = new Map(equipment.map(e => [e.id, e]));
    const library = new Set(libraryNames.map(norm));
    const rebase = new Map(); // equipment id → {baseLb, name, loaded, bar, uses}

    for (const fact of facts) {
        const eq = docs.get(fact.equipmentId);
        if (!eq) { plan.notFilled.push({ machine: fact.name, why: "it isn't in your library any more" }); continue; }
        const { data } = eq;
        const name = data.name || fact.name;
        const want = {};
        const ownLb = data.baseWeight > 0 ? convertToUnit(data.baseWeight, data.baseWeightUnit === 'kg' ? 'kg' : 'lbs', 'lbs') : 0;
        const sw = startingWeightOf(fact, ownLb);
        if (sw.record) want.startingWeight = sw.record;
        if (sw.baseLb) {
            if (sw.baseLb !== ownLb) Object.assign(want, { baseWeight: sw.baseLb, baseWeightUnit: 'lbs' });
        }
        // With a number already in the app and none to replace it, older sets follow the app's.
        const baseLb = sw.baseLb || ownLb;
        if (baseLb) {
            // A record with a number means an earlier run already did this machine's sets.
            rebase.set(eq.id, { baseLb, name, loaded: data.startingWeight?.lb > 0, bar: fact.loading !== 'plates', uses: new Set((fact.uses || []).map(u => norm(u.exercise))) });
        }
        if (sw.own != null) plan.notFilled.push({ machine: name, why: `the app already says ${data.baseWeight} ${data.baseWeightUnit || 'lbs'}${sw.own}` });
        if (sw.unknown) plan.toWeigh.push(name);

        if (fact.uses?.length) want.uses = fact.uses.map(cleanUse);
        const linked = data.exerciseTypes || [];
        const has = new Set(linked.map(norm));
        const add = (fact.uses || []).filter(u => u.basis !== 'name' && library.has(norm(u.exercise)) && !has.has(norm(u.exercise))).map(u => u.exercise);
        if (add.length) want.exerciseTypes = [...linked, ...add];
        const step = parseWeightStep(fact.stack);
        if (step) want.weightStep = step;

        const set = Object.fromEntries(Object.entries(want).filter(([k, v]) => !isDeepStrictEqual(data[k], v)));
        if (Object.keys(set).length) {
            plan.equipment.push({ id: eq.id, name, set, before: Object.fromEntries(Object.keys(set).map(k => [k, data[k] ?? null])) });
        }
    }

    // ── Logged sets on the machines that now have a starting weight ──
    const byName = new Map();
    for (const [id, r] of rebase) byName.set(norm(r.name), id);
    const touched = new Set(); // "exercise\nrecord key"
    const recordRows = []; // every finished row, with the sets as they will be
    const firstWithBase = firstDatesWithBase(workouts, rebase, byName);
    for (const w of workouts) {
        const d = w.data || {};
        if (!d.completedAt || d.cancelledAt || !d.date) continue;
        const rows = [];
        for (const [key, ex] of Object.entries(d.exercises || {})) {
            const exercise = d.exerciseNames?.[key];
            if (!exercise || !Array.isArray(ex?.sets)) continue;
            const planned = d.originalWorkout?.exercises?.[key.replace('exercise_', '')];
            const id = ex.equipmentId || planned?.equipmentId || null;
            const name = ex.equipment || planned?.equipment || null;
            let sets = ex.sets;
            let rowKeyId = id;
            // The row's own name goes with the row's own id. The plan's can still point at an
            // earlier pick. (Records keep `id`, which is what the app files them under.)
            const rowId = ex.equipment ? ex.equipmentId || null : id;
            const idHit = rebase.has(rowId) ? rowId : null;
            const nameHit = byName.get(norm(name)) || null;
            const hit = idHit || nameHit;
            if (hit) {
                const m = rebase.get(hit);
                // On a bar the number typed is often the total already, so only sets that say
                // what their plates were can be corrected.
                const skip = (s) => m.bar && !hasBase(s) && Number(s?.weight) > 0 && !s.isBodyweight;
                if (ex.sets.some(skip)) plan.leftAlone.push({ date: d.date, machine: m.name, exercise, why: 'its sets may already include the bar' });
                const after = ex.sets.map(s => (skip(s) ? s : withBase(s, m.baseLb)));
                if (after.some((s, i) => s !== ex.sets[i])) {
                    const conflict = (rowId && name) && idHit !== nameHit;
                    const unclear = ex.sets.some(s => mayBeTotal(s, { hadBase: firstWithBase.get(hit) <= d.date, loaded: m.loaded }));
                    if (conflict || !m.uses.has(norm(exercise)) || unclear) {
                        plan.leftAlone.push({
                            date: d.date, machine: m.name, exercise,
                            why: conflict ? 'its name and id point at two different machines'
                                : !m.uses.has(norm(exercise)) ? "the machine isn't known to do this exercise"
                                    : "it can't tell whether the weight already includes the machine",
                        });
                    } else {
                        // Without its own id the app takes the plan's, and files the records under that machine.
                        const stale = ex.equipment && !ex.equipmentId && id && id !== hit;
                        if (stale) rowKeyId = hit;
                        rows.push({ key, machine: m.name, exercise, before: ex.sets, after, ...(stale ? { equipmentId: { before: null, after: hit } } : {}) });
                        sets = after;
                        const k = recordKey(prs[exercise] || {}, rowKeyId, name);
                        if (k) touched.add(`${exercise}\n${k}`);
                    }
                }
            }
            recordRows.push({ exercise, id: rowKeyId, name, date: d.date, location: d.location || 'Unknown Location', sets });
        }
        if (rows.length) plan.workouts.push({ id: w.id, date: d.date, rows });
    }

    // ── The records that came from them ──
    for (const t of touched) {
        const [exercise, key] = t.split('\n');
        const before = prs[exercise][key];
        const fresh = recordsFrom(recordRows
            .filter(r => r.exercise === exercise && recordKey(prs[exercise], r.id, r.name) === key)
            .flatMap(r => r.sets.map(set => ({ date: r.date, location: r.location, set }))));
        const after = { ...before };
        for (const k of ['maxWeight', 'maxReps', 'maxVolume']) if (before[k] && fresh[k]) after[k] = fresh[k];
        if (!isDeepStrictEqual(after, before)) plan.prs.push({ exercise, key, before, after });
    }
    return plan;
}

/**
 * Put back what a run changed. Anything that no longer looks the way the run
 * left it has been changed since, so it stays and is listed.
 * @param {object} record - the file the run saved
 * @param {{equipment, workouts, prs}} current - what is stored now
 */
export function planUndo(record, { equipment = [], workouts = [], prs = {} }) {
    const out = { equipment: [], workouts: [], prs: [], changedSince: [] };
    const eq = new Map(equipment.map(e => [e.id, e.data]));
    const wo = new Map(workouts.map(w => [w.id, w.data]));
    for (const e of record.equipment || []) {
        const now = eq.get(e.id);
        const mine = Object.keys(e.after).every(k => isDeepStrictEqual(now?.[k], e.after[k]));
        if (mine) out.equipment.push({ id: e.id, name: e.name, set: e.before });
        else out.changedSince.push(e.name);
    }
    for (const w of record.workouts || []) {
        const now = wo.get(w.id);
        const rows = w.rows.filter(r => isDeepStrictEqual(now?.exercises?.[r.key]?.sets, r.after));
        if (rows.length) out.workouts.push({ id: w.id, date: w.date, rows: rows.map(r => ({
            ...r, before: r.after, after: r.before,
            ...(r.equipmentId ? { equipmentId: { before: r.equipmentId.after, after: r.equipmentId.before } } : {}),
        })) });
        if (rows.length < w.rows.length) out.changedSince.push(`workout ${w.date}`);
    }
    for (const p of record.prs || []) {
        if (isDeepStrictEqual(prs[p.exercise]?.[p.key], p.after)) out.prs.push({ ...p, before: p.after, after: p.before });
        else out.changedSince.push(`records for ${p.exercise}`);
    }
    return out;
}

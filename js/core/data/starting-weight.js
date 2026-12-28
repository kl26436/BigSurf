// Changing what a machine or bar weighs empty, without breaking its history.
//
// On gear with a starting weight a logged set stores the TOTAL in `weight`,
// plus `_plateWeight` (what was typed) and `_equipBaseWeight`. Sets logged
// while the gear said 0 hold the plates alone. Saving a new starting weight on
// its own made the app read 270 of plates as a 270 total: suggestions too low,
// and a false record next time. So the logged sets change with it.
//
// Same rules as scripts/lib/machine-facts-plan.mjs (starting-weight.test.js
// holds the two together). Pure: no Firebase.

import { convertToUnit } from '../features/coach-outcomes.js';
import { machinesNamed, loggedMachine } from './equipment-row.js';

const round1 = (n) => Math.round(n * 10) / 10;
const unitOf = (u) => (u === 'kg' ? 'kg' : 'lbs');
const hasBase = (s) => s?._equipBaseWeight > 0 && typeof s._plateWeight === 'number';
const addsUp = (s) => hasBase(s) && Math.abs(Number(s.weight) - (s._plateWeight + s._equipBaseWeight)) < 0.15;

/** A bar's typed number is often the total already, so its bare sets can't be read. */
const isBar = (doc) => /barbell|bar\b/i.test(`${doc?.equipmentType || ''} ${doc?.name || ''}`);

/**
 * One logged set as it would be stored with `base` on the gear.
 * Same object back when nothing changes, null when its number can't be read.
 * @param {{weight:number, unit:string}} base - 0 takes the starting weight off
 * @param {{bar?:boolean, hadBase?:boolean}} opts - hadBase: the gear had a
 *   starting weight when this set was logged, so a bare number may be a total
 */
export function setWithBase(set, base, { bar = false, hadBase = false } = {}) {
    const weight = Number(set?.weight);
    if (!set || set.isBodyweight || !(weight > 0)) return set;
    if (!addsUp(set)) {
        if (hasBase(set) || bar) return null;
        // The History editor used to save totals with nothing to say so; `type` is its mark.
        if (hadBase && 'type' in set && !set._userEdited) return null;
    }
    const plates = addsUp(set) ? set._plateWeight : weight;
    const own = convertToUnit(base.weight, unitOf(base.unit), unitOf(set.originalUnit));
    if (!(own > 0)) {
        if (!addsUp(set)) return set;
        const bare = { ...set, weight: plates };
        delete bare._plateWeight;
        delete bare._equipBaseWeight;
        return bare;
    }
    if (addsUp(set) && set._equipBaseWeight === own) return set;
    return { ...set, weight: round1(plates + own), _plateWeight: plates, _equipBaseWeight: own };
}

/** Was this logged on `doc`? 'yes', 'no', or 'unclear' when its name and id disagree. */
function loggedOn(doc, machine, docs) {
    const named = machinesNamed(machine.name, docs);
    const nameSays = named.some((d) => d.id === doc.id);
    if (machine.id) {
        if (machine.id !== doc.id) return 'no';
        return named.length && !nameSays ? 'unclear' : 'yes';
    }
    if (!nameSays) return 'no';
    return named.length === 1 ? 'yes' : 'unclear';
}

/**
 * Which finished workouts change when `doc` gets starting weight `base`.
 * @param {object} args
 * @param {object} args.doc - the equipment doc
 * @param {{weight:number, unit:string}} args.base
 * @param {Array<object>} args.workouts - workout docs with their `id`
 * @param {Array<object>} args.docs - every equipment doc, to read names
 * @returns {{workouts:Array<{id:string, rows:Array<{key:string, before:Array, after:Array}>}>, sets:number, unread:number}}
 *   `unread`: sets left alone because their number may already be the total
 */
export function planStartingWeight({ doc, base, workouts = [], docs = [] }) {
    const plan = { workouts: [], sets: 0, unread: 0 };
    const bar = isBar(doc);
    const mine = [];
    for (const w of workouts) {
        if (!w?.completedAt || w.cancelledAt) continue;
        for (const [key, ex] of Object.entries(w.exercises || {})) {
            if (!Array.isArray(ex?.sets)) continue;
            const planned = w.originalWorkout?.exercises?.[key.replace('exercise_', '')];
            const on = loggedOn(doc, loggedMachine(ex, planned), docs);
            if (on === 'no') continue;
            if (on === 'unclear') { plan.unread += ex.sets.filter((s) => s?.weight > 0).length; continue; }
            mine.push({ w, key, sets: ex.sets });
        }
    }
    const firstWithBase = mine.filter((r) => r.sets.some(hasBase)).map((r) => r.w.date || '').sort()[0];
    for (const { w, key, sets } of mine) {
        const hadBase = firstWithBase !== undefined && (w.date || '') >= firstWithBase;
        const next = sets.map((s) => setWithBase(s, base, { bar, hadBase }));
        plan.unread += next.filter((s) => s === null).length;
        const after = next.map((s, i) => s || sets[i]);
        const changed = after.filter((s, i) => s !== sets[i]).length;
        if (!changed) continue;
        plan.sets += changed;
        let entry = plan.workouts.find((x) => x.id === w.id);
        if (!entry) { entry = { id: w.id, rows: [] }; plan.workouts.push(entry); }
        entry.rows.push({ key, before: sets, after });
    }
    return plan;
}

const sorted = (v) => (v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]))
    : Array.isArray(v) ? v.map(sorted) : v);
const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

/** Put a plan's rows back. A row edited since then stays as it is now. */
export function planUndo(changed, workouts = []) {
    return changed.map((c) => {
        const now = workouts.find((w) => w.id === c.id);
        const rows = c.rows.filter((r) => same(now?.exercises?.[r.key]?.sets, r.after));
        return { id: c.id, rows: rows.map((r) => ({ key: r.key, before: r.after, after: r.before })) };
    }).filter((c) => c.rows.length);
}

/**
 * The same change for the workout being lifted right now, in place. Rows not
 * ticked yet hold plates too, so they say so: the screen would otherwise take
 * the starting weight off a number that never had it.
 * @returns {number} rows changed
 */
export function rebaseLiveWorkout(live, { doc, base, docs = [] }) {
    let n = 0;
    Object.values(live?.exercises || {}).forEach((ex) => {
        if (!Array.isArray(ex?.sets) || loggedOn(doc, loggedMachine(ex, null), docs) !== 'yes') return;
        ex.sets = ex.sets.map((s) => {
            let next;
            if (s?.completed) next = setWithBase(s, base) || s;
            else if (base.weight > 0 && s?.weight > 0 && s._plateWeight == null && !s.isBodyweight) next = { ...s, _plateWeight: s.weight };
            else next = s;
            if (next !== s) n += 1;
            return next;
        });
    });
    return n;
}

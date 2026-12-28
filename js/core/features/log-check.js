// What in the log looks like a slip: the wrong machine for an exercise, a
// weight far from the usual, the same machine saved twice. Pure. The lift
// screen reads one exercise's history from here, the Check your log page all.

import { fitProblem, kindOf, weightProblem } from './equipment-fit.js';
import { machineKey, sameMachine } from './progression.js';

const norm = (s) => String(s || '').trim().toLowerCase();
const finished = (w) => !!(w?.exercises && w.date && w.completedAt && !w.cancelledAt);
const nameOf = (w, key) => w.exerciseNames?.[key] || w.exercises[key]?.name || w.exercises[key]?.machine || '';
const ticked = (row) => (row?.sets || []).filter((s) => s && s.completed !== false);

/**
 * Finished workouts with this exercise on this machine, newest first. With no
 * machine, only the ones that didn't record one either: numbers from different
 * machines don't compare.
 * @returns {Array<{date:string, sets:Array<object>}>}
 */
export function sessionsOn(workouts, exercise, { name = null, id = null } = {}) {
    const out = [];
    for (const w of workouts || []) {
        if (!finished(w)) continue;
        for (const [key, row] of Object.entries(w.exercises)) {
            if (nameOf(w, key) !== exercise) continue;
            if (name || id ? !row?.equipment || !sameMachine(name, id, row) : row?.equipment) continue;
            out.push({ date: w.date, sets: ticked(row) });
        }
    }
    return out.sort((a, b) => b.date.localeCompare(a.date));
}

const docFor = (row, equipment) => (row.equipmentId && equipment.find((e) => e.id === row.equipmentId))
    || equipment.find((e) => norm(e.name) === norm(row.equipment)) || null;

/** "Leg Curl" and "Leg Curl Machine" by one maker are one machine; two makers' are two. */
const twinKey = (e) => {
    const name = norm(e.name).replace(/\bmachines?\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
    return name ? [kindOf(e), norm(e.brand), name].join('|') : null;
};

/**
 * Everything worth a look, wrong pairs first, then weights, then twins, each
 * newest first.
 * @param {{workouts:Array, equipment:Array, library:Array, answers?:string[]}} args
 *   answers: keys someone already said are right
 * @returns {Array<{key:string, kind:'pair'|'weight'|'twice', exercise?:string, equipmentId?:string,
 *   machine?:string, date?:string, docId?:string, count?:number, problem?:object, twins?:Array}>}
 */
export function findLogProblems({ workouts = [], equipment = [], library = [], answers = [] }) {
    const settled = new Set(answers);
    const pairs = new Map();
    const weights = [];
    const lifts = new Map(); // exercise + machine -> earlier sessions, newest first
    const usedIn = new Map();
    const oldestFirst = workouts.filter(finished).sort((a, b) => a.date.localeCompare(b.date));
    for (const w of oldestFirst) {
        const docId = w.docId || w.id;
        for (const [key, row] of Object.entries(w.exercises)) {
            const exercise = nameOf(w, key);
            const sets = ticked(row);
            if (!exercise || !row || !sets.length) continue;
            const doc = row.equipment ? docFor(row, equipment) : null;
            if (doc) {
                usedIn.set(doc.id, (usedIn.get(doc.id) || 0) + 1);
                const k = `pair|${doc.id}|${norm(exercise)}`;
                const seen = pairs.get(k);
                if (seen) Object.assign(seen, { date: w.date, docId, count: seen.count + 1 });
                else {
                    const problem = fitProblem({ exercise, doc, library });
                    pairs.set(k, { key: k, kind: 'pair', exercise, equipmentId: doc.id, machine: doc.name, date: w.date, docId, count: 1, problem });
                }
            }
            const lift = `${norm(exercise)}|${doc?.id || machineKey(row.equipment) || ''}`;
            const sessions = lifts.get(lift) || [];
            const odd = sets.map((set, i) => (set.weightOk ? null : weightProblem({ set, sessions, today: sets.slice(0, i) }))).find(Boolean);
            const k = `weight|${docId}|${key}`;
            if (odd) weights.push({ key: k, kind: 'weight', exercise, equipmentId: doc?.id || null, machine: row.equipment || null, date: w.date, docId, problem: odd });
            // An odd one nobody vouched for must not become the best that hides the next.
            const vouched = !odd || settled.has(k);
            lifts.set(lift, vouched ? [{ date: w.date, sets }, ...sessions] : sessions);
        }
    }
    const twins = new Map();
    for (const e of equipment) {
        const k = e?.id && twinKey(e);
        if (k) twins.set(k, [...(twins.get(k) || []), { id: e.id, name: e.name, count: usedIn.get(e.id) || 0 }]);
    }
    const twice = [...twins.values()].filter((t) => t.length > 1).map((t) => ({
        key: `twice|${t.map((x) => x.id).sort().join('|')}`, kind: 'twice', twins: t.sort((a, b) => b.count - a.count),
    }));
    const newest = (a, b) => b.date.localeCompare(a.date);
    return [
        ...[...pairs.values()].filter((p) => p.problem).sort(newest),
        ...weights.sort(newest),
        ...twice,
    ].filter((p) => !settled.has(p.key));
}

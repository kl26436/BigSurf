// What in the log looks like a slip: the wrong machine for an exercise, a
// weight or reps far from the usual, one exercise under two names, a machine
// that's gone, blank, doubled or at the wrong gym. Pure. The lift screen reads
// one exercise's history from here, the Check your log page all.

import { fitProblem, kindOf, setProblem } from './equipment-fit.js';
import { machineKey, sameMachine } from './progression.js';
import { exerciseTwin, machineNamed } from './same-exercise.js';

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
    || equipment.find((e) => norm(e.name) === norm(row.equipment))
    || equipment.find((e) => (e.aliases || []).some((n) => norm(n) === norm(row.equipment))) || null;

const gymOf = (w) => (typeof w.location === 'object' ? w.location?.name : w.location) || null;
const planRows = (t) => Object.values(t?.exercises || {}).filter(Boolean);
const OTHER_GYM_MIN = 3;

/** "Leg Curl" and "Leg Curl Machine" by one maker are one machine; two makers' are two. */
const twinKey = (e) => {
    const name = norm(e.name).replace(/\bmachines?\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
    return name ? [kindOf(e), norm(e.brand), name].join('|') : null;
};

/**
 * Exercises under a second name, or named after a machine. One entry for each
 * machine they were logged on, since that's how they are moved.
 */
function nameProblems(names, equipment, library) {
    const out = [];
    for (const [exercise, on] of names) {
        const twin = exerciseTwin(exercise, library);
        const entry = library.find((ex) => (ex.name || ex.machine) === exercise);
        const machine = twin || (entry && !entry.isCustom) ? null : machineNamed(exercise, equipment);
        if (!twin && !machine) continue;
        for (const [id, seen] of on) {
            out.push({
                key: `name|${id}|${norm(exercise)}`, kind: 'name', exercise, equipmentId: id || null,
                to: twin ? twin.name || twin.machine : null, ...seen,
            });
        }
    }
    return out;
}

/** Machines saved with no name of their own, twice, or at a gym they were never used at. */
function machineProblems(equipment, used, planned) {
    const count = (e) => [...(used.get(e.id)?.values() || [])].reduce((a, n) => a + n, 0);
    const spare = (e) => !count(e) && !planned.has(e.id);
    const out = [];
    const twins = new Map();
    for (const e of equipment) {
        if (!e?.id) continue;
        const k = twinKey(e);
        if (!k || norm(e.name) === norm(e.brand)) {
            out.push({ key: `blank|${e.id}`, kind: 'blank', equipmentId: e.id, machine: String(e.name || '').trim(), count: count(e), spare: spare(e) ? e.id : null });
            continue;
        }
        twins.set(k, [...(twins.get(k) || []), { id: e.id, name: e.name, count: count(e), spare: spare(e) }]);
        const gyms = used.get(e.id) || new Map();
        if (count(e) < OTHER_GYM_MIN || !['Machine', 'Cable', 'Smith'].includes(kindOf(e))) continue;
        for (const gym of e.locations || []) {
            if ([...gyms.keys()].some((g) => norm(g) === norm(gym))) continue;
            const main = [...gyms].filter(([g]) => g).sort((a, b) => b[1] - a[1])[0];
            if (!main) continue;
            out.push({ key: `gym|${e.id}|${norm(gym)}`, kind: 'gym', equipmentId: e.id, machine: e.name, gym, count: main[1], usedAt: main[0] });
        }
    }
    const twice = [...twins.values()].filter((t) => t.length > 1).map((t) => {
        const sorted = t.sort((a, b) => b.count - a.count);
        const last = sorted[sorted.length - 1];
        return { key: `twice|${t.map((x) => x.id).sort().join('|')}`, kind: 'twice', twins: sorted, spare: last.spare ? last.id : null };
    });
    return [...twice, ...out];
}

/**
 * Everything worth a look: wrong pairs first, then odd sets, names, machines
 * that are gone, and the machines themselves, each newest first.
 * @param {{workouts:Array, equipment:Array, library:Array, templates?:Array, answers?:string[]}} args
 *   answers: keys someone already said are right
 * @returns {Array<{key:string, kind:'pair'|'weight'|'name'|'gone'|'plan'|'twice'|'blank'|'gym', exercise?:string,
 *   equipmentId?:string, machine?:string, date?:string, docId?:string, count?:number, problem?:object,
 *   to?:string|null, templateId?:string, workout?:string, gym?:string, usedAt?:string, spare?:string|null, twins?:Array}>}
 */
export function findLogProblems({ workouts = [], equipment = [], library = [], templates = [], answers = [] }) {
    const settled = new Set(answers);
    const pairs = new Map();
    const weights = [];
    const lifts = new Map(); // exercise + machine -> earlier sessions, newest first
    const used = new Map(); // machine id -> gym -> workouts
    const names = new Map(); // exercise -> machine id -> { count, date, docId }
    const gone = new Map();
    const oldestFirst = workouts.filter(finished).sort((a, b) => a.date.localeCompare(b.date));
    for (const w of oldestFirst) {
        const docId = w.docId || w.id;
        for (const [key, row] of Object.entries(w.exercises)) {
            const exercise = nameOf(w, key);
            const sets = ticked(row);
            if (!exercise || !row || !sets.length) continue;
            const doc = row.equipment ? docFor(row, equipment) : null;
            const on = names.get(exercise) || new Map();
            names.set(exercise, on.set(doc?.id || '', { count: (on.get(doc?.id || '')?.count || 0) + 1, date: w.date, docId }));
            if (row.equipment && !doc) {
                const g = `gone|${norm(row.equipment)}`;
                gone.set(g, { key: g, kind: 'gone', exercise, machine: row.equipment, date: w.date, docId, count: (gone.get(g)?.count || 0) + 1 });
            }
            if (doc) {
                const gyms = used.get(doc.id) || new Map();
                const gym = gymOf(w) || '';
                used.set(doc.id, gyms.set(gym, (gyms.get(gym) || 0) + 1));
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
            const odd = sets.map((set, i) => setProblem({ set, sessions, today: sets.slice(0, i) })).find(Boolean);
            const k = `weight|${docId}|${key}`;
            if (odd) weights.push({ key: k, kind: 'weight', exercise, equipmentId: doc?.id || null, machine: row.equipment || null, date: w.date, docId, problem: odd });
            // An odd one nobody vouched for must not become the best that hides the next.
            const vouched = !odd || settled.has(k);
            lifts.set(lift, vouched ? [{ date: w.date, sets }, ...sessions] : sessions);
        }
    }
    const planned = new Set();
    const plans = [];
    for (const t of templates) {
        if (t?.archived) continue;
        for (const row of planRows(t)) {
            if (!row.equipment) continue;
            const doc = docFor(row, equipment);
            if (doc) { planned.add(doc.id); continue; }
            const exercise = row.name || row.machine || '';
            plans.push({ key: `plan|${t.id}|${norm(exercise)}|${norm(row.equipment)}`, kind: 'plan', exercise, machine: row.equipment, templateId: t.id, workout: t.name });
        }
    }
    const newest = (a, b) => b.date.localeCompare(a.date);
    return [
        ...[...pairs.values()].filter((p) => p.problem).sort(newest),
        ...weights.sort(newest),
        ...nameProblems(names, equipment, library).sort(newest),
        ...[...gone.values()].sort(newest),
        ...plans,
        ...machineProblems(equipment, used, planned),
    ].filter((p) => !settled.has(p.key));
}

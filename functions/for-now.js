// For now — a workout done differently for a while: with another gym's
// machines, with only the gear there is on a trip, or without what loads a sore
// joint. Which exercise stands in is worked out here, by the same rules the rest
// of the app picks with (exercise-pool.js), never by the coach.
//
// Pure, server-only. What's said about it is for-now-talk.js; the app keeps it
// beside the plan (js/core/features/for-now.js).

const { buildPool, loadsSore, standIns, musclesOf, rowName, WELL_MAPPED_MACHINES } = require('./exercise-pool');
const { findInLibrary } = require('./exercise-taxonomy');
const { inferPattern } = require('./movement-patterns');
const { likelyJoints } = require('./look-alikes');
const { repsFor } = require('./program-catalog');

/** What they can say there is. The app's buttons send the same words (ui/for-now-card.js). */
const GEAR = ['dumbbells', 'bench', 'cables', 'barbells', 'chest press', 'pulldown', 'row machine', 'leg machines', 'bands', 'kettlebells', 'pull-up bar'];
const JOINTS = ['shoulder', 'elbow', 'wrist', 'lower back', 'hip', 'knee'];
/** How much lighter a sore joint's exercises get, in percent. */
const LIGHTER = 15;

const lc = (s) => String(s || '').trim().toLowerCase();
const same = (a, b) => lc(a) === lc(b);
const isMachine = (o) => ['machine', 'cardio'].includes(lc(o.equipmentType)) || /smith/i.test(o.name);

const SETUP_NEEDS = { bench: 'bench', rack: 'barbells', bar: 'pull-up bar', band: 'bands', kettlebell: 'kettlebells' };
const LEG_MOVES = ['knee-dominant', 'knee-flexion', 'hip-dominant', 'calf', 'abduction', 'adduction'];

/** Can this be done with only these things? */
function canWith(option, has) {
    const there = (thing) => has.includes(thing);
    const special = (option.setup && option.setup !== 'bench' && !SETUP_NEEDS[option.setup]) || /smith/i.test(option.name);
    if (special || (option.setup && !there(SETUP_NEEDS[option.setup]))) return false;
    switch (lc(option.equipmentType)) {
        case 'bodyweight': case 'band': case 'kettlebell': return true;
        case 'dumbbell': return there('dumbbells');
        case 'barbell': return there('barbells');
        case 'cable':
            if (option.pattern === 'vertical-pull' && option.compound && there('pulldown')) return true;
            if (option.pattern === 'horizontal-pull' && option.compound && there('row machine')) return true;
            return there('cables');
        case 'machine':
            if (option.pattern === 'horizontal-push') return option.compound && there('chest press');
            if (option.pattern === 'horizontal-pull') return option.compound && there('row machine');
            return LEG_MOVES.includes(option.pattern) && there('leg machines');
        default: return false;
    }
}

/** Everything there is with only these things, wherever they are. */
function gearPool(has, { library, workouts }) {
    const own = [...(has.includes('bands') ? ['band'] : []), ...(has.includes('kettlebells') ? ['kettlebell'] : [])];
    return buildPool({ library, level: 'full', workouts, gear: own }).filter(o => !o.equipment && canWith(o, has));
}

/**
 * What another gym can do: the machines on its list, and free weights. With a
 * short list those are a guess, and marked as one.
 * @param {Array<{name: string, does: string[], doubted?: boolean}>} machines
 */
function gymPool(machines, { has = [], notThere = [], library, workouts }) {
    const docs = machines.filter(m => !notThere.some(n => same(n, m.name))).map((m, i) => ({ id: `there${i}`, name: m.name, exerciseTypes: m.does }));
    const doubted = new Set(machines.filter(m => m.doubted).map(m => m.name));
    const full = docs.length >= WELL_MAPPED_MACHINES;
    const said = has.length > 0;
    const out = [];
    for (const o of buildPool({ library, equipment: docs, level: 'full', workouts })) {
        if (o.equipment) { out.push({ ...o, equipmentId: null, unsure: doubted.has(o.equipment) || undefined }); continue; }
        if (said) { if (canWith(o, has)) out.push({ ...o, unsure: undefined }); continue; }
        if (isMachine(o) || (o.setup && !['bench', 'rack'].includes(o.setup))) continue;
        const nothing = lc(o.equipmentType) === 'bodyweight' && !o.setup;
        out.push({ ...o, unsure: nothing || full ? undefined : true });
    }
    return out.filter(o => !notThere.some(n => same(n, o.name)));
}

/** What a row of the plan loads, known or likely. */
const jointsOf = (row, library) => {
    const lib = findInLibrary(rowName(row), library);
    return Array.isArray(lib?.joints) ? lib.joints : likelyJoints({ name: rowName(row), pattern: inferPattern(lib || row), equipment: row.equipment ? { name: row.equipment } : null }, library) || [];
};
/** Squats and lunges all bend a loaded knee, and side and front raises all load the shoulder, also the ones the list doesn't mark. */
const ALWAYS = { knee: 'knee-dominant', shoulder: 'lateral-delt' };
const isOn = (pattern, joint) => Boolean(pattern) && ALWAYS[joint] === pattern;
const loads = (row, joint, library) => jointsOf(row, library).includes(joint) || isOn(inferPattern(findInLibrary(rowName(row), library) || row), joint);
/** Off a sore joint: also what they do every week, which a plan leaves alone. */
const offJoint = (pool, joint) => pool.filter(o => !loadsSore(o, { joints: [joint], likely: true }) && !isOn(o.pattern, joint));

/** Sets of a muscle, to find something else for it when nothing does the same movement. */
const mainMuscle = (o) => Object.entries(musclesOf(o)).sort((a, b) => b[1] - a[1])[0]?.[0] || null;

/**
 * One workout with only what's in the pool.
 * @param {{exercises: Array}} day - from the plan
 * @param {(row: object) => object|null} stays - the row as it stays, or null when it can't
 * @param {string|null} [instead] - a movement to do when nothing does the same: hips for legs that can't squat
 * @returns {{rows: Array, out: string[]}} rows: `was` on the ones that are in for another. out: nothing fits in its place
 */
function versionOf(day, pool, { stays, library, today, maxLearn = 3, instead = null }) {
    const kept = day.exercises.map(stays);
    const used = new Set(kept.filter(Boolean).map(r => lc(rowName(r))));
    const rows = [];
    const out = [];
    day.exercises.forEach((row, i) => {
        if (kept[i]) { rows.push(kept[i]); return; }
        const opts = { usedNames: [...used], unlike: [...kept.filter(Boolean), ...rows.filter(r => r.was)], maxLearn, today, library, extras: 'last' };
        // Nothing hard they've never done, a loaded exercise for a loaded one, known to be there before a guess,
        // and dumbbells or a cable before a barbell and its rack.
        const loaded = lc(findInLibrary(rowName(row), library)?.equipmentType) !== 'bodyweight';
        const order = [(o) => loaded && o.easyBodyweight, (o) => o.unsure, (o) => lc(o.equipmentType) === 'barbell'];
        const doable = (all) => all.filter(o => o.learn < 3 || o.times);
        const best = (all) => doable(all).sort((a, b) => order.map(is => Boolean(is(a)) - Boolean(is(b))).find(Boolean) || 0)[0];
        const lib = findInLibrary(rowName(row), library);
        const muscle = mainMuscle({ ...lib, ...row, name: rowName(row) });
        const near = () => pool.filter(o => !used.has(lc(o.name)) && o.addOn !== 'only' && !o.extra && mainMuscle(o) === muscle)
            .sort((a, b) => Number(b.compound) - Number(a.compound) || b.times - a.times || a.name.localeCompare(b.name));
        const first = best(standIns(row, pool, opts));
        const pick = first && !(loaded && first.easyBodyweight) ? first : (muscle && best(near().filter(o => !o.easyBodyweight))) || first || (muscle ? best(near()) : null)
            || (instead && row.sets && best(standIns({ name: rowName(row), pattern: instead, sets: row.sets, reps: row.reps }, pool.filter(o => o.pattern === instead), opts))) || null;
        if (!pick) { out.push(rowName(row)); return; }
        used.add(lc(pick.name));
        rows.push({
            name: pick.name, sets: row.sets, ...repsFor(pick, row.repRange || [Math.max(1, row.reps - 2), row.reps]), was: rowName(row),
            ...(pick.equipment ? { equipment: pick.equipment, on: true } : {}), ...(pick.unsure ? { unsure: true } : {}), ...(row.role ? { role: row.role } : {}),
        });
    });
    return { rows, out };
}

/** A row of the plan with what there is: the same exercise, on whatever does it there. */
function stayWith(pool, library) {
    return (row) => {
        const name = findInLibrary(rowName(row), library)?.name || rowName(row);
        const all = pool.filter(o => same(o.name, name));
        const it = all.find(o => same(o.equipment, row.equipment)) || all.find(o => o.equipment && !o.unsure) || all[0];
        if (!it) return null;
        const { equipment, equipmentId, ...rest } = row;
        if (same(it.equipment, equipment)) return { ...row, ...(it.unsure ? { unsure: true } : {}) };
        // Free weights and cables are the same exercise anywhere: no machine to name.
        return { ...rest, ...(it.equipment ? { equipment: it.equipment, on: true, wasOn: equipment || null } : {}), ...(it.unsure ? { unsure: true } : {}) };
    };
}

module.exports = { GEAR, JOINTS, LIGHTER, gearPool, gymPool, offJoint, loads, versionOf, stayWith };

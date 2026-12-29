// Ready-made workouts: by body part, by how hard, for the time and gear there is.
//
// A kind of workout is a list of movements. Each movement has the exercises a
// trainer would reach for first at each level; when a gym has none of them,
// another of the same movement takes its place. So nothing here is a fixed list:
// the same "Chest" uses this person's own machines, and leaves out what hurts.
//
// Pure: ready-workouts-ui.js draws it.

import { allowed, buildPool, isExtra, musclesOf, rowName, shapeOf } from './exercise-pool.js';
import { findInLibrary } from './exercise-taxonomy.js';
import { tooAlike } from './look-alikes.js';
import { MINUTES_PER_SET } from './program-catalog.js';

/** `learn` on an exercise is 1 (a minute to pick up) to 3 (takes practice); a level allows up to `learn`. */
export const LEVELS = [
    { key: 'easy', label: 'Easy', learn: 1, what: 'Moves you can pick up in a minute, 2 or 3 sets of each.' },
    { key: 'medium', label: 'Medium', learn: 2, what: 'More free weights, 3 or 4 sets of each.' },
    { key: 'hard', label: 'Hard', learn: 3, what: 'The harder lifts, heavier, with fewer reps on the big ones.' },
];
export const MINUTES = [20, 30, 45, 60];
export const GEAR = [['gym', 'My gym'], ['dumbbells', 'Dumbbells only'], ['none', 'No equipment']];
export const PARTS = ['Chest', 'Back', 'Shoulders', 'Arms', 'Legs', 'Glutes', 'Core', 'Full body'];

/** Movement, whether it's a big lift, then the first choices at easy, medium and hard. */
const SLOTS = {
    press: ['horizontal-push', 1, 'Seated Chest Press, Dumbbell Floor Press, Incline Push-Up', 'Dumbbell Bench Press, Push-Up', 'Flat Barbell Bench Press, Dumbbell Bench Press, Push-Up'],
    incline: ['horizontal-push', 1, 'Incline Chest Press (Machine), Incline Dumbbell Press', 'Incline Dumbbell Press', 'Barbell Incline Bench Press, Incline Dumbbell Press'],
    lowpress: ['horizontal-push', 1, 'Decline Chest Press', 'Decline Chest Press, Decline Dumbbell Press', 'Chest Dip, Decline Dumbbell Press'],
    fly: ['horizontal-push', 0, 'Pec Deck, Cable Chest Fly', 'Cable Crossover, Dumbbell Fly', 'Low-to-High Cable Fly, Dumbbell Fly'],
    pushup: ['horizontal-push', 1, 'Incline Push-Up', 'Push-Up', 'Push-Up'],
    overhead: ['vertical-push', 1, 'Shoulder Press Machine, Dumbbell Shoulder Press', 'Dumbbell Shoulder Press, Pike Push-Up', 'Barbell Overhead Press, Arnold Press, Pike Push-Up'],
    side: ['lateral-delt', 0, 'Lateral Raise Machine, Dumbbell Lateral Raise', 'Dumbbell Lateral Raise, Cable Lateral Raise', 'Cable Lateral Raise, Leaning Dumbbell Lateral Raise'],
    rear: ['rear-delt', 0, 'Reverse Pec Deck, Chest-Supported Rear Delt Raise, Prone Y Raise', 'Rope Face Pulls, Dumbbell Rear Delt Fly, Prone Y Raise', 'Rear Delt Cable Fly, Dumbbell Rear Delt Fly, Prone Y Raise'],
    front: ['lateral-delt', 0, 'Dumbbell Front Raise', 'Dumbbell Front Raise', 'Front Raise (Cable), Dumbbell Front Raise'],
    pulldown: ['vertical-pull', 1, 'Lat Pulldown', 'Close-Grip Lat Pulldown, Lat Pulldown', 'Pull-Up, Lat Pulldown'],
    row: ['horizontal-pull', 1, 'Seated Row Machine, Chest-Supported Dumbbell Row, Dumbbell Rows', 'Cable Rows, Dumbbell Rows', 'Barbell Bent-Over Row, Bent-Over Dumbbell Row'],
    row2: ['horizontal-pull', 1, 'Chest-Supported Dumbbell Row', 'Chest-Supported T-Bar Row, Chest-Supported Dumbbell Row', 'Chest-Supported T-Bar Row, Chest-Supported Dumbbell Row'],
    pullover: ['vertical-pull', 0, 'Cable Straight Arm Pulldown', 'Cable Straight Arm Pulldown, Dumbbell Pullover', 'Dumbbell Pullover, Cable Straight Arm Pulldown'],
    curl: ['elbow-flex', 0, 'Preacher Curl Machine, Dumbbell Bicep Curls', 'Dumbbell Bicep Curls', 'Barbell Curl, Dumbbell Bicep Curls'],
    curl2: ['elbow-flex', 0, 'Rope Hammer Curl, Dumbbell Hammer Curl', 'Dumbbell Hammer Curl', 'Incline Dumbbell Curl, Dumbbell Hammer Curl'],
    curl3: ['elbow-flex', 0, 'Dumbbell Hammer Curl, Concentration Curl', 'Preacher Curl (EZ Bar), Concentration Curl', 'Preacher Curl (EZ Bar), Dumbbell Hammer Curl, Concentration Curl'],
    tri: ['elbow-ext', 0, 'Triceps Pushdown, Dumbbell Triceps Kickback, Bench Dip', 'Triceps Pushdown, Dumbbell Tricep Extensions, Bench Dip', 'Close-Grip Bench Press, Dumbbell Tricep Extensions, Diamond Push-Up'],
    tri2: ['elbow-ext', 0, 'Cable Overhead Triceps Extension, Dumbbell Tricep Extensions', 'Cable Overhead Triceps Extension, Dumbbell Triceps Kickback', 'EZ Bar Skull Crusher, Dumbbell Triceps Kickback'],
    tri3: ['elbow-ext', 0, 'Dumbbell Triceps Kickback', 'EZ Bar Skull Crusher', 'Cable Overhead Triceps Extension'],
    squat: ['knee-dominant', 1, 'Leg Press, Goblet Squats, Bodyweight Squat', 'Goblet Squats, Hack Squat Machine, Reverse Lunge', 'Barbell Back Squat, Bulgarian Split Squat, Goblet Squats'],
    squat2: ['knee-dominant', 1, 'Goblet Squats, Dumbbell Step-Up', 'Leg Press, Dumbbell Step-Up', 'Hack Squat Machine, Goblet Squats'],
    lunge: ['knee-dominant', 1, 'Dumbbell Step-Up, Reverse Lunge', 'Reverse Lunge, Walking Lunge', 'Bulgarian Split Squat, Walking Lunge'],
    quad: ['knee-dominant', 0, 'Leg Extension', 'Leg Extension', 'Leg Extension'],
    hinge: ['hip-dominant', 1, 'Cable Glute Pull-Through', 'Dumbbell Romanian Deadlift', 'Barbell Romanian Deadlift, Dumbbell Romanian Deadlift'],
    dead: ['hip-dominant', 1, 'Trap Bar Deadlift', 'Trap Bar Deadlift', 'Barbell Deadlift, Dumbbell Romanian Deadlift'],
    thrust: ['hip-dominant', 1, 'Hip Thrust Machine, Dumbbell Hip Thrust, Glute Bridge', 'Dumbbell Hip Thrust, Single-Leg Glute Bridge', 'Barbell Hip Thrust, Dumbbell Hip Thrust, Single-Leg Glute Bridge'],
    kick: ['hip-dominant', 0, 'Glute Kickback Machine, Bodyweight Glute Kickback', 'Glute Kickbacks, Bodyweight Glute Kickback', 'Glute Kickbacks, Bodyweight Glute Kickback'],
    abd: ['abduction', 0, 'Hip Abduction Machine, Side-Lying Hip Abduction', 'Hip Abduction Machine, Side-Lying Hip Abduction', 'Cable Hip Abduction, Side-Lying Hip Abduction'],
    legcurl: ['knee-flexion', 0, 'Seated Leg Curl Machine, Dumbbell Leg Curl', 'Seated Leg Curl Machine, Dumbbell Leg Curl, Sliding Leg Curl', 'Lying Leg Curl Machine, Dumbbell Leg Curl, Nordic Curl'],
    calf: ['calf', 0, 'Calf Raise Machine, Dumbbell Calf Raise, Single-Leg Calf Raise', 'Calf Raise Machine, Dumbbell Calf Raise, Single-Leg Calf Raise', 'Smith Machine Calf Raise, Single-Leg Calf Raise'],
    crunch: ['trunk-flex', 0, 'Machine Crunch, Crunch', 'Cable Crunch, Stability Ball Crunch, Crunch', 'Cable Crunch, Crunch'],
    legraise: ['trunk-flex', 0, 'Reverse Crunch', "Captain's Chair Leg Raise, Reverse Crunch", 'Hanging Leg Raise, Reverse Crunch'],
    brace: ['anti-extension', 0, 'Dead Bug, Plank', 'Plank', 'Ab Wheel Rollout, Plank'],
    twist: ['anti-rotation', 0, 'Side Planks', 'Pallof Press, Side Planks', 'Cable Woodchoppers, Side Planks'],
};

/** `parts`: where it's listed, its own part first. `lead`: 0 no main lift, 1 the first one gets more, 2 the day is about it. */
const kind = (id, name, parts, slots, lead = 1) => ({ id, name, parts, slots: slots.split(' '), lead });
export const KINDS = [
    kind('chest', 'Chest', ['Chest'], 'press incline fly lowpress pushup'),
    kind('back', 'Back', ['Back'], 'pulldown row row2 pullover rear'),
    kind('shoulders', 'Shoulders', ['Shoulders'], 'overhead side rear front'),
    kind('arms', 'Arms', ['Arms'], 'curl tri curl2 tri2 curl3 tri3', 0),
    kind('legs', 'Legs', ['Legs'], 'squat hinge legcurl squat2 quad calf'),
    kind('quads', 'Front of legs', ['Legs'], 'squat lunge quad squat2 calf'),
    kind('glutes', 'Glutes and hamstrings', ['Glutes', 'Legs'], 'thrust hinge legcurl abd lunge kick'),
    kind('core', 'Core', ['Core'], 'crunch brace twist legraise', 0),
    kind('full', 'Full body', ['Full body', 'Chest', 'Back', 'Legs'], 'squat press row hinge side curl tri brace'),
    kind('upper', 'Upper body', ['Chest', 'Back', 'Shoulders'], 'press row overhead pulldown curl tri side'),
    kind('push', 'Push', ['Chest', 'Shoulders', 'Arms'], 'press overhead incline side tri fly'),
    kind('pull', 'Pull', ['Back', 'Arms'], 'pulldown row rear curl curl2 row2'),
    kind('chestback', 'Chest and back', ['Chest', 'Back'], 'press row incline pulldown fly row2'),
    kind('chesttri', 'Chest and triceps', ['Chest', 'Arms'], 'press tri incline tri2 fly'),
    kind('backbi', 'Back and biceps', ['Back', 'Arms'], 'pulldown curl row curl2 row2'),
    kind('shoulderarms', 'Shoulders and arms', ['Shoulders', 'Arms'], 'overhead curl tri side curl2 tri2 rear'),
    kind('squatday', 'Heavy squat day', ['Legs'], 'squat legcurl lunge quad calf brace', 2),
    kind('benchday', 'Heavy bench day', ['Chest'], 'press row incline tri rear', 2),
    kind('deadday', 'Heavy deadlift day', ['Back', 'Legs', 'Glutes'], 'dead pulldown quad row2 brace', 2),
];

/** Counted like core work: no big or small lift among them. */
const CORE = new Set(['crunch', 'brace', 'twist', 'legraise']);
const HIGH_REPS = new Set(['side', 'rear', 'calf', 'abd']);

/** What a workout needs to deserve its name; a slash means either will do. Otherwise its first movement. */
const NEEDS = {
    back: ['row'], pull: ['row', 'curl'], upper: ['press', 'row'], chestback: ['press', 'row'], backbi: ['row', 'curl'], arms: ['curl', 'tri'],
    shoulderarms: ['overhead', 'curl', 'tri'], chesttri: ['press', 'tri'], glutes: ['thrust'], legs: ['squat', 'hinge/legcurl'], full: ['squat', 'press'],
};

const MUSCLES_IN = { Chest: ['chest'], Back: ['back'], Shoulders: ['shoulders'], Arms: ['biceps', 'triceps'], Legs: ['quads', 'hamstrings'], Glutes: ['glutes'], Core: ['core'] };

const levelIndex = (level) => Math.max(0, LEVELS.findIndex(l => l.key === level));

/** What there is to choose from. `mine` is poolFor()'s pool for the gym they train at. */
export function readyPool(gear, { mine = [], library = [] } = {}) {
    if (gear === 'gym') return mine;
    const pool = buildPool({ library, level: 'home', gear: gear === 'dumbbells' ? ['bench'] : [] });
    return gear === 'none' ? pool.filter(o => o.equipmentType === 'Bodyweight') : pool;
}

/** Sets and reps for the exercise that fills a slot. */
function dose(o, slot, first, lv, { parts, lead }) {
    const opens = first && lead > 0;
    let sets = opens ? [3, 4, 4][lv] : [2, 3, 3][lv];
    let reps = SLOTS[slot][1] ? [12, 10, 8][lv] : HIGH_REPS.has(slot) ? 15 : 12;
    if (CORE.has(slot)) reps = o.learn > 1 ? 10 : [10, 12, 15][lv];
    if (opens && lv === 2) reps = 6;
    if (opens && lead === 2) { sets = [3, 4, 5][lv]; reps = [8, 6, 5][lv]; }
    if (parts.length === 1 && lv === 0) sets = 3;
    if (o.equipmentType === 'Bodyweight' && !CORE.has(slot)) reps = o.learn > 2 ? 6 : 12;
    if (o.name === 'Close-Grip Bench Press') reps = 8;
    return { sets, reps: o.hold ? 1 : reps };
}

const toRow = ({ o, sets, reps }) => ({
    name: o.name, machine: o.name, bodyPart: o.bodyPart || '', equipmentType: o.equipmentType || '', sets, reps,
    ...(o.equipment ? { equipment: o.equipment } : {}), ...(o.equipmentId ? { equipmentId: o.equipmentId } : {}),
    ...(o.hold ? { progression: 'hold' } : {}),
});

/** Rows for exactly this long, or null when this gear can't fill it or can't earn the name. */
function build(kind, lv, minutes, pool, avoid) {
    const budget = Math.floor(minutes / MINUTES_PER_SET);
    let left = budget;
    const picked = [];
    const fits = (o) => o.learn <= LEVELS[lv].learn && allowed(o, { avoid }) && !tooAlike(o, picked.map(p => p.o));
    for (const slot of kind.slots) {
        if (left < 2) break;
        const [pattern, big, ...choices] = SLOTS[slot];
        // On the machine they know, when the gym has the exercise on more than one.
        const named = (n) => pool.filter(o => o.name === n && fits(o)).sort((a, b) => b.times - a.times)[0];
        const usual = choices[lv].split(', ');
        const o = usual.map(named).find(Boolean) || pool
            .filter(x => x.pattern === pattern && (CORE.has(slot) || x.compound === Boolean(big)) && x.addOn !== 'only' && !isExtra(x)
                && !shapeOf(x.name) === !shapeOf(choices[0].split(', ')[0]) && fits(x))
            .sort((a, b) => b.learn - a.learn || b.times - a.times || a.name.localeCompare(b.name))[0];
        if (!o) continue;
        const d = dose(o, slot, !picked.length, lv, kind);
        const sets = Math.min(d.sets, left);
        left -= sets;
        picked.push({ o, slot, reps: d.reps, sets });
    }
    // Time left over: another set of the first ones.
    for (const p of picked) if (left > 0 && p.sets < (lv ? 4 : 3)) { p.sets += 1; left -= 1; }
    const has = (need) => need.split('/').some(s => picked.some(p => p.slot === s));
    if (picked.length < 3 || !(NEEDS[kind.id] || [kind.slots[0]]).every(has)) return null;
    return (budget - left) * MINUTES_PER_SET < minutes * 0.7 ? null : picked.map(toRow);
}

/**
 * One ready-made workout. When there isn't enough to fill the time, the
 * longest shorter one: an easy shoulder workout is done in 30 minutes.
 * @param {string} id - a kind
 * @param {{level: string, minutes: number, gear: string, pool: Array, avoid?: object|null}} at
 * @returns {{id: string, name: string, level: string, minutes: number, gear: string, rows: Array}|null}
 */
export function readyWorkout(id, { level, minutes, gear, pool, avoid = null }) {
    const kind = KINDS.find(k => k.id === id);
    const lv = levelIndex(level);
    if (!kind || (kind.lead === 2 && (gear !== 'gym' || lv === 0))) return null;
    for (const m of [...MINUTES].reverse()) {
        if (m > minutes || (kind.lead === 2 && m < 45)) continue;
        const rows = build(kind, lv, m, pool, avoid);
        if (rows) return { id, name: kind.name, level: LEVELS[lv].key, minutes: minutesOf(rows), gear, rows };
    }
    return null;
}

/** About how long, to the nearest five. */
export function minutesOf(rows) {
    const sets = (rows || []).reduce((n, r) => n + (parseInt(r.sets, 10) || 3), 0);
    return sets ? Math.max(5, Math.round((sets * MINUTES_PER_SET) / 5) * 5) : 0;
}

/** Sets per muscle, most first: what each set is for, not what helps along. */
export function setsByMuscle(rows, library = []) {
    const out = {};
    for (const row of rows || []) {
        const known = findInLibrary(rowName(row), library) || {};
        for (const [m, share] of Object.entries(musclesOf({ ...known, ...row, tags: row.tags || known.tags, pattern: row.pattern || known.pattern }))) {
            if (share === 1) out[m] = (out[m] || 0) + (parseInt(row.sets, 10) || 3);
        }
    }
    return Object.entries(out).sort((a, b) => b[1] - a[1]);
}

// ── Next to the days around it ───────────────────────────────────────

const WORD = { chest: 'chest', back: 'back', shoulders: 'shoulders', biceps: 'arms', triceps: 'arms', quads: 'legs', hamstrings: 'legs', glutes: 'glutes' };
/** This many sets of a muscle and it needs the next day off. */
const A_LOT = 5;
const enough = (rows, library) => setsByMuscle(rows, library).filter(([m, n]) => WORD[m] && n >= A_LOT).map(([m]) => m);

/** Upper body and legs, front and back, in one go. */
export const trainsEverything = (rows, library = []) => {
    const done = new Set(setsByMuscle(rows, library).map(([m]) => WORD[m]));
    return ['chest', 'back', 'legs'].every(part => done.has(part));
};

/** The rows of a logged workout, with the sets that were done. */
export const loggedRows = (w) => Object.entries(w?.exercises || {}).map(([k, ex]) => ({
    name: w.exerciseNames?.[k] || ex?.name || ex?.machine || '', sets: (ex?.sets || []).filter(s => s && s.completed !== false && s.type !== 'warmup').length,
})).filter(r => r.name && r.sets);

/**
 * How a workout sits with the days around it.
 * @param {Array} rows
 * @param {{today?: Array, yesterday?: Array, tomorrow?: Array, library?: Array}} days - rows trained or planned
 * @returns {{bad: 0|1|2, line: string}}
 */
export function fitsWeek(rows, { today = [], yesterday = [], tomorrow = [], library = [] }) {
    const mine = enough(rows, library);
    const clash = (other) => { const theirs = enough(other, library); return mine.find(m => theirs.includes(m)); };
    const now = clash(today);
    if (now) return { bad: 2, line: `You trained ${WORD[now]} today` };
    const before = clash(yesterday);
    if (before) return { bad: 2, line: `You trained ${WORD[before]} yesterday` };
    const after = clash(tomorrow);
    return after ? { bad: 1, line: `You have ${WORD[after]} tomorrow` } : { bad: 0, line: '' };
}

/**
 * The list. With a body part, that part's own workouts first; without one,
 * what suits today first.
 * @returns {Array<{id, name, level, minutes, gear, rows, fit: {bad: number, line: string}}>}
 */
export function readyList({ part = '', days = {}, library = [], ...at }) {
    return KINDS.filter(k => !part || k.parts.includes(part))
        .map((k, n) => ({ k, n, w: readyWorkout(k.id, at) }))
        .filter(({ w }) => w && (!MUSCLES_IN[part] || setsByMuscle(w.rows, library).some(([m]) => MUSCLES_IN[part].includes(m))))
        .map(x => ({ ...x, fit: fitsWeek(x.w.rows, { ...days, library }) }))
        .sort((a, b) => (part ? a.k.parts.indexOf(part) - b.k.parts.indexOf(part) || a.k.parts.length - b.k.parts.length : a.fit.bad - b.fit.bad) || a.n - b.n)
        .map(({ w, fit }) => ({ ...w, fit }));
}

/** "Easy chest and triceps": what it's called once it's started or saved, so it can't be taken for the plan's "Push". */
export function fullName({ name, level }, taken = []) {
    const base = `${LEVELS[levelIndex(level)].label} ${name.charAt(0).toLowerCase()}${name.slice(1)}`;
    const used = new Set(taken.map(t => String(t || '').trim().toLowerCase()));
    let out = base;
    for (let n = 2; used.has(out.toLowerCase()); n += 1) out = `${base} ${n}`;
    return out;
}

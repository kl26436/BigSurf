// When an exercise mentions a machine at all, and what it says. Pure.
//
// Out of the box nobody is asked about machines: the line shows only where one
// was picked. The "Show machine on every exercise" setting is for people who
// track them all.

// A barbell at another gym is still a barbell.
const PLACELESS = new Set(['barbell', 'dumbbell', 'bench', 'rack', 'bodyweight']);

const typeOf = (x) => String(x?.equipmentType || x?.type || '').toLowerCase();

/** 'barbell' | 'dumbbell' | null, from the exercise itself or the library. */
export function freeWeightOf(exercise, library = []) {
    const name = String(exercise?.name || exercise?.machine || '').toLowerCase();
    const type = String(exercise?.equipmentType
        || (library || []).find((e) => String(e.name || e.machine || '').toLowerCase() === name)?.equipmentType
        || '').toLowerCase();
    return type === 'barbell' || type === 'dumbbell' ? type : null;
}

/** Bodyweight and band exercises have no machine to ask about. */
export function needsNoMachine(exercise, library = []) {
    const name = String(exercise?.name || exercise?.machine || '').toLowerCase();
    const type = exercise?.equipmentType || (library || []).find((e) => String(e.name || e.machine || '').toLowerCase() === name)?.equipmentType;
    return ['bodyweight', 'band'].includes(String(type || '').toLowerCase());
}

/**
 * The words that offer the picker when nothing is picked.
 * `line` is the question on the exercise, `link` the quiet way in from a menu
 * (null for dumbbells: there's nothing worth picking).
 */
export function machinePrompt(exercise, library = []) {
    const free = freeWeightOf(exercise, library);
    if (free === 'barbell') return { line: 'Which bar?', link: 'Choose a bar' };
    if (free === 'dumbbell') return { line: 'Which dumbbells?', link: null };
    return { line: 'Which machine?', link: 'Track which machine I use' };
}

/**
 * @returns {{kind: 'hidden'|'choose'|'machine'|'elsewhere', usualGym?: string}}
 */
export function machineLineState({ equipmentName, equipDoc = null, gym = null, showAlways = false }) {
    if (!equipmentName) return { kind: showAlways ? 'choose' : 'hidden' };
    const places = equipDoc?.locations || [];
    const here = places.some((l) => l.toLowerCase() === String(gym || '').toLowerCase());
    if (gym && places.length && !here && !PLACELESS.has(typeOf(equipDoc))) {
        return { kind: 'elsewhere', usualGym: places[0] };
    }
    return { kind: 'machine' };
}

/**
 * Should "Show machine on every exercise" start on? True when at least half the
 * exercises in the last 20 finished workouts had a machine. Null = can't tell
 * yet (too few workouts, or history didn't load), so decide another time.
 */
export function startsWithMachinesShown(workouts, { minWorkouts = 5, recent = 20 } = {}) {
    const done = (workouts || []).filter((w) => w.completedAt && !w.cancelledAt)
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    if (done.length < minWorkouts) return null;
    const rows = done.slice(0, recent).flatMap((w) => Object.values(w.exercises || {}))
        .filter((e) => (e.sets || []).length > 0);
    if (!rows.length) return null;
    return rows.filter((e) => e.equipment).length / rows.length >= 0.5;
}

const TYPE_LABELS = { Selectorized: 'Pin and weight stack', 'Plate-Loaded': 'You load plates' };

/**
 * How a machine loads, in plain words. For showing only: the stored type is what
 * icons, base weights and catalog matching read.
 */
export const machineTypeLabel = (type) => TYPE_LABELS[type] || type || '';

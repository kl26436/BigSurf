// Built-in weights (starter workouts, the default exercise library) are in
// pounds but carry no unit, and everything else assumes a saved weight is in
// the user's own unit — so a kg user saw Leg Press "300" and one tap logged
// 300 kg (~660 lb) (Dec 2026 new-user walkthrough). The smallest safe fix:
// convert the built-in numbers as they load, and again when the unit
// changes, always from the original pounds (`_builtInLbs`) so switching back
// and forth never drifts. Pure — no Firebase, no DOM.

const LB_PER_KG = 2.20462;

/** Pounds unchanged; kg rounded to the nearest 2.5, never below 2.5 unless 0. */
export function builtInWeight(lbs, unit) {
    if (typeof lbs !== 'number' || !Number.isFinite(lbs)) return lbs;
    if (unit !== 'kg') return lbs;
    if (lbs <= 0) return 0;
    return Math.max(2.5, Math.round(lbs / LB_PER_KG / 2.5) * 2.5);
}

/**
 * Is this row's weight still the app's own number, the same for everybody?
 * A first-timer isn't offered it (135 lb bench for all); a weight the user
 * saved is theirs and has no `_builtInLbs`, or no longer matches it.
 */
export function isBuiltInWeight(row, unit) {
    return typeof row?._builtInLbs === 'number' && row.weight === builtInWeight(row._builtInLbs, unit);
}

/**
 * Remember a built-in row's original pounds, then show it in `unit`.
 * Mutates and returns `row`. `_` fields never reach a saved workout.
 */
export function localizeBuiltIn(row, unit) {
    if (!row || typeof row !== 'object') return row;
    if (typeof row._builtInLbs !== 'number') {
        if (typeof row.weight !== 'number') return row;
        row._builtInLbs = row.weight;
    }
    row.weight = builtInWeight(row._builtInLbs, unit);
    return row;
}

/**
 * Redo it for everything built in that's loaded: starter workouts' rows and
 * unedited built-in exercises. The user's own workouts and any exercise
 * they've edited are theirs, in their unit — never touched.
 */
export function relocalizeBuiltIns(state) {
    const unit = state?.globalUnit || 'lbs';
    for (const t of state?.workoutPlans || []) {
        if (!t?.isDefault) continue;
        for (const ex of t.exercises || []) localizeBuiltIn(ex, unit);
    }
    for (const ex of state?.exerciseDatabase || []) {
        if (ex?.isDefault && !ex.isOverridden) localizeBuiltIn(ex, unit);
    }
}

// What the History editor and the bodyweight lifts got wrong before the fix of
// Dec 2026 (tests/unit/keep-every-set.test.js), found in someone's workouts.
// Only reads. Used by scripts/find-changed-sets.mjs.

const setsOf = (w) => Object.entries(w?.exercises || {}).flatMap(([key, e]) => (e?.sets || []).map((s, i) => ({
    s, i, name: String(w.exerciseNames?.[key] || e.name || '').trim(),
})));
const finished = (w) => Boolean(w?.completedAt) && !w.cancelledAt;

/**
 * Saved from the History editor: every ticked set carries `_userEdited`, and
 * the editor dropped it (with the effort rating) and gave each set a `type`.
 */
export function wasEdited(w) {
    const sets = setsOf(w).filter(({ s }) => s?.completed);
    return finished(w) && sets.length > 0 && sets.every(({ s }) => s._userEdited === undefined && s.type)
        && String(w.lastUpdated || '') > String(w.completedAt);
}

const LOST = ['rpe', 'isBodyweight', 'bodyWeight', 'bodyWeightUnit', 'addedWeight'];

/** Fields an older copy of the same workout still has: [{ name, set, field, value }]. */
export function lostSince(now, before) {
    const old = setsOf(before);
    return setsOf(now).flatMap(({ s, i, name }) => {
        const was = old.find((o) => o.i === i && o.name.toLowerCase() === name.toLowerCase())?.s;
        return LOST.filter((f) => was?.[f] != null && s?.[f] === undefined).map((field) => ({ name, set: i + 1, field, value: was[field] }));
    });
}

/** Your own weight counted twice (the suggestion was the total), or added in pounds to kilos. */
export function wrongBodyweight(w) {
    return setsOf(w).filter(({ s }) => s?.isBodyweight && s.completed && s.bodyWeight > 0).flatMap(({ s, i, name }) => {
        const twice = s.addedWeight >= s.bodyWeight * 0.9;
        const mixed = s.originalUnit === 'kg' && (s.bodyWeightUnit || 'lbs') === 'lbs';
        return twice || mixed ? [{ name, set: i + 1, weight: s.weight, unit: s.originalUnit || 'lbs', why: twice ? 'body weight counted twice' : 'pounds added to kilos' }] : [];
    });
}

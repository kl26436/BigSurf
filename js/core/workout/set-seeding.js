// Set seeding - core/workout/set-seeding.js
//
// Pure rules for how autofill writes prefilled numbers onto an exercise's set
// rows. Kept out of active-workout-ui.js so they're directly testable (that
// module needs a DOM to import). Tests mock ui-helpers (convertWeight).
//
// Why it exists: rendering pads blank rows onto the exercise before autofill's
// history read lands, and autofill used to seed only an EMPTY set list — so
// every mid-workout change (replace, add, switch machine) showed the new
// "Last:" card above blank or stale rows.

import { convertWeight } from '../ui/ui-helpers.js';
import { scaleLoadableWeight, computeOverloadNudge, sameMachine } from '../features/progression.js';

/** Back-off factor for CP-2 stall rung 2 (mirrors progression.js). */
const BACK_OFF_FACTOR = 0.9;

/**
 * Turn last session's sets into today's prefilled rows.
 *
 * - Earned bump (prog.bumped): each weighted working set +inc, relative to
 *   its own last weight so a ramp keeps its shape; flagged `_suggested` (↑).
 * - Stall rung 2 (prog.backOff): each weighted set −10%, plate-loadable;
 *   flagged `_adjusted:'back-off'` (↓).
 * - Deload intent (AP-7): never a bump; each weighted set scaled by the
 *   intent's percentage, reps clamped into its band; flagged
 *   `_adjusted:'deload'` (↓) when the weight actually dropped. `alreadyLight`
 *   (the source session was itself a deload) skips the scaling so a second
 *   deload day can't compound to 0.65².
 * - Otherwise last session's exact numbers — never a number the user didn't earn.
 * Warmups and unweighted sets are copied as they were, and a set's type
 * (warmup / dropset / failure) comes with it.
 *
 * `targetSets` (the plan's count for this slot) sets how many working rows
 * there are: last session's extras are dropped and a short list repeats its
 * last working set. Warmups don't count toward it. Without a plan (freestyle,
 * an exercise added mid-workout) last session's count stands. Copying the
 * count blindly ratcheted (11/06): a +1-set week's extra row was logged, so
 * the next session started from 5 and added one again.
 *
 * A source set that recorded its plate load comes back plate-relative
 * (getLastSessionDefaults), so the seeded number IS plates — `_plateWeight`
 * says so, or completion would subtract the base a second time.
 */
export function seedSetsFromLastSession(lastSets, prog, intent, unit, inc, { alreadyLight = false, fallbackUnit = 'lbs', fromTarget = false, targetSets = null } = {}) {
    const rows = seedRowsFromLastSession(lastSets, prog, intent, unit, inc, { alreadyLight, fallbackUnit, fromTarget });
    return fitToTarget(rows, lastSets || [], targetSets);
}

const isWarmup = (s) => (s?.type || 'working') === 'warmup';
const typeOf = (s) => (s?.type && s.type !== 'working' ? { type: s.type } : {});

function fitToTarget(rows, sources, targetSets) {
    const target = Number(targetSets);
    if (!(target > 0)) return rows;
    const out = [];
    let working = 0;
    let lastWorking = null;
    rows.forEach((row, i) => {
        if (isWarmup(sources[i])) { out.push(row); return; }
        if (working >= target) return;
        out.push(row);
        lastWorking = row;
        working++;
    });
    while (lastWorking && working < target) {
        out.push({ ...lastWorking });
        working++;
    }
    return out;
}

function seedRowsFromLastSession(lastSets, prog, intent, unit, inc, { alreadyLight, fallbackUnit, fromTarget }) {
    const deload = intent?.mode === 'deload';
    // AU-10(a) / AU-11 — the session these rows would copy was skipped as
    // light (or the target came from an earlier session): seed the working
    // sets FROM THE TARGET so rows, card and coach say the same number.
    if (fromTarget && !deload && prog?.weight > 0) {
        return (lastSets || []).map((s) => {
            const working = !isWarmup(s);
            if (!working || !(s.weight > 0)) {
                return { weight: s.weight > 0 ? s.weight : null, reps: s.reps > 0 ? s.reps : null, completed: false, originalUnit: s.originalUnit || fallbackUnit, ...typeOf(s) };
            }
            return {
                weight: prog.weight, reps: prog.reps || (s.reps > 0 ? s.reps : null), completed: false, originalUnit: unit,
                ...typeOf(s),
                ...(prog.bumped ? { _suggested: true } : {}),
            };
        });
    }
    const pct = deload && !alreadyLight && typeof intent.weightPct === 'number' ? intent.weightPct : null;
    const repRange = deload && Array.isArray(intent.repRange) ? intent.repRange : null;
    const bump = !deload && !!prog && prog.bumped && prog.weight > 0;
    const backOff = !deload && !!prog && prog.backOff && prog.weight > 0;
    const step = inc || (unit === 'kg' ? 2.5 : 5);

    return (lastSets || []).map(s => {
        const working = !isWarmup(s);
        const weighted = s.weight > 0 && working;
        const bumpThis = bump && weighted;
        const backThis = !bumpThis && backOff && weighted;
        const deloadThis = !!pct && weighted;
        const lastW = weighted ? convertWeight(s.weight, s.originalUnit || 'lbs', unit) : 0;
        const weight = bumpThis
            ? Math.round((lastW + step) * 10) / 10
            : backThis
                ? scaleLoadableWeight(lastW, BACK_OFF_FACTOR, step)
                : deloadThis
                    ? scaleLoadableWeight(lastW, 1 + pct / 100, step)
                    : ((s.weight && s.weight > 0) ? s.weight : null);
        let reps = bumpThis && prog.reps ? prog.reps : ((s.reps && s.reps > 0) ? s.reps : null);
        if (repRange && working && reps != null) reps = Math.min(repRange[1], Math.max(repRange[0], reps));
        const converted = bumpThis || backThis || deloadThis;
        const lowered = (backThis || deloadThis) && weight != null && weight < lastW;
        const platesKnown = typeof s._plateWeight === 'number' && s._equipBaseWeight > 0;
        return {
            weight,
            reps,
            completed: false,
            originalUnit: converted ? unit : (s.originalUnit || fallbackUnit),
            ...typeOf(s),
            ...(bumpThis ? { _suggested: true } : {}),
            ...(lowered ? { _adjusted: deloadThis ? 'deload' : 'back-off' } : {}),
            ...((platesKnown && weight != null) ? { _plateWeight: weight } : {}),
        };
    });
}

/**
 * Rows for an exercise with no history on this machine — template defaults.
 *
 * `useTemplateWeight` (no history for the exercise ANYWHERE): the template's
 * weight is the starting point. It used to read `defaultWeight`, which only
 * manual entry sets, so a live workout never showed the template weight — and
 * in a deload week the program's % never reached a new exercise at all
 * (§3.4). A deload scales it like a history row (plate-loadable, ↓ marker).
 * History from a DIFFERENT machine passes false: a new machine starts fresh.
 */
export function seedSetsFromTemplate(exercise, intent, { useTemplateWeight = false, inc = null, unit = 'lbs' } = {}) {
    const deload = intent?.mode === 'deload';
    const repRange = deload && Array.isArray(intent.repRange) ? intent.repRange : null;
    let reps = exercise?.defaultReps || exercise?.reps || null;
    if (repRange && reps != null) reps = Math.min(repRange[1], Math.max(repRange[0], reps));
    const templateWeight = Number(exercise?.defaultWeight ?? (useTemplateWeight ? exercise?.weight : null)) || null;
    const pct = deload && typeof intent.weightPct === 'number' ? intent.weightPct : null;
    const step = inc || (unit === 'kg' ? 2.5 : 5);
    const weight = templateWeight && pct ? scaleLoadableWeight(templateWeight, 1 + pct / 100, step) : templateWeight;
    const lowered = !!templateWeight && weight < templateWeight;
    return Array.from({ length: exercise?.sets || 3 }, () => ({
        weight,
        reps,
        completed: false,
        ...(lowered ? { _adjusted: 'deload' } : {}),
    }));
}

/**
 * The number a set row shows in its weight field on a base-weight machine
 * (AP-4 / D6). Storage keeps the TOTAL; the row shows what's ON the machine.
 * A row that knows its typed plates (`_plateWeight` — completed sets and
 * plate-relative seeds) shows them; a number typed this session already is
 * plates; anything else is a legacy total and loses the base. Seeded rows
 * used to have the base subtracted from a number that was already plates —
 * the card said 270, the row said 180.
 */
export function plateRelativeDisplay(set, baseWeight) {
    const w = set?.weight;
    // Your own weight: the box says "Added".
    if (set?.isBodyweight && set.completed && set.addedWeight != null) return set.addedWeight || null;
    if (!(baseWeight > 0) || w == null) return w;
    if (typeof set._plateWeight === 'number') return set._plateWeight;
    if (set._userEdited && !set.completed) return w;
    return Math.max(0, w - baseWeight);
}

/**
 * Re-key an index-keyed map after deleting slot `deletedIdx` (AP-5 / D10):
 * entries above it shift down one, the deleted one goes. Works for both
 * shapes the workout uses — `exercise_<i>` keys (savedData.exercises) and
 * bare `<i>` keys (AppState.exerciseUnits). Pure.
 */
export function reindexAfterDelete(map, deletedIdx) {
    const out = {};
    for (const [key, value] of Object.entries(map || {})) {
        const m = /^(exercise_)?(\d+)$/.exec(key);
        if (!m) { out[key] = value; continue; }
        const i = Number(m[2]);
        if (i === deletedIdx) continue;
        out[`${m[1] || ''}${i > deletedIdx ? i - 1 : i}`] = value;
    }
    return out;
}

/** Re-key the same maps after putting something new in at `at`: from there on, everything shifts up one. Pure. */
export function reindexAfterInsert(map, at) {
    const out = {};
    for (const [key, value] of Object.entries(map || {})) {
        const m = /^(exercise_)?(\d+)$/.exec(key);
        const i = m ? Number(m[2]) : -1;
        out[m && i >= at ? `${m[1] || ''}${i + 1}` : key] = value;
    }
    return out;
}

/**
 * The week's set change (`_weekSetDelta`) after the user adds (+1) or removes
 * (−1) a set by hand. A tap against the week's change answers the week first:
 * swiping away a build week's extra set turns the week down, and adding back
 * a lighter week's missing set turns it up — neither is a change to the plan.
 * Without this the write-back (templateSetCount) took the week's change off a
 * count the user had already put back: a 3-set lift saved as 2 after a "+1"
 * week, or as 4 after a lighter one. Any other tap leaves it alone. Pure.
 */
export function weekDeltaAfterSetTap(weekDelta, tap) {
    const d = Number(weekDelta) || 0;
    if (tap < 0 && d > 0) return d - 1;
    if (tap > 0 && d < 0) return d + 1;
    return d;
}

/**
 * The lift screen's set count, saying where a changed count came from: a plan
 * week that adds or removes sets reads "5 sets (4 + 1 this week)", so the
 * extra rows aren't a mystery (11/17: three "the sets keep growing" reports
 * were the plan's +1 / +2 weeks). No week change → "4 sets". Pure.
 */
export function setCountLabel(sets, weekDelta) {
    const n = Number(sets) || 3;
    const d = Number(weekDelta) || 0;
    const word = n === 1 ? 'set' : 'sets';
    if (!d || n - d < 1) return `${n} ${word}`;
    return `${n} ${word} (${n - d} ${d > 0 ? '+' : '−'} ${Math.abs(d)} this week)`;
}

/**
 * No history to copy from: the rows below follow the set just logged, so a
 * first workout is typed once, not once per set. Only rows nobody has touched,
 * and only from a working set. Copies what was TYPED (the added weight on
 * bodyweight lifts, the plates on a machine with its own weight), never the
 * stored total, or ticking the next row would add the base twice.
 * `onlyBlank` (there IS a last session): only rows it left without a weight.
 * Mutates `sets`; returns how many rows it filled.
 */
export function fillDownFrom(sets, fromIdx, { onlyBlank = false } = {}) {
    const src = sets?.[fromIdx];
    if (!src?.completed || (src.type || 'working') !== 'working') return 0;
    const plates = typeof src._plateWeight === 'number' ? src._plateWeight : null;
    const weight = src.isBodyweight ? (src.addedWeight || null) : (plates ?? src.weight) || null;
    let filled = 0;
    for (let i = fromIdx + 1; i < sets.length; i++) {
        const row = sets[i];
        if (isTouchedSet(row) || (row?.type && row.type !== 'working') || (onlyBlank && row?.weight)) continue;
        sets[i] = {
            weight, reps: (onlyBlank && row?.reps) || src.reps || null, completed: false,
            ...(src.originalUnit ? { originalUnit: src.originalUnit } : {}),
            ...(plates != null && weight != null ? { _plateWeight: weight } : {}),
        };
        filled++;
    }
    return filled;
}

/** A row the user has logged or typed into — autofill never overwrites it. */
export function isTouchedSet(set) {
    return !!set && !!(set.completed || set._userEdited);
}

/**
 * Untouched AND empty — the placeholder rows render pads in. 0 counts as
 * empty: saveWorkoutData's validator writes a blank row back as 0/0, so a
 * resumed doc's padded rows come home as zeros.
 */
export function isBlankSet(set) {
    return !set || (!isTouchedSet(set) && !set.weight && !set.reps);
}

/**
 * Last time's set as a total. getLastSessionDefaults hands sets back as plates,
 * so comparing one with a ticked set (a total) counted the machine's own
 * weight as progress.
 */
export const loggedTotal = (s) => (s?.isBodyweight && s.addedWeight != null
    ? convertWeight(s.bodyWeight || 0, s.bodyWeightUnit || 'lbs', s.originalUnit || 'lbs') + s.addedWeight
    : typeof s?._plateWeight === 'number' && s._equipBaseWeight > 0
    ? s._plateWeight + s._equipBaseWeight : s?.weight);

/**
 * Replace every untouched row with the freshly seeded one. Touched rows stay
 * exactly where they are. Untouched rows past the end of the new seed are
 * cleared (an old machine's 4th set must not survive a switch to a machine
 * logged with 3), and trailing cleared rows are dropped — render pads the
 * list back to the exercise's set count.
 */
export function mergeSeededSets(existing, seeded) {
    const cur = Array.isArray(existing) ? existing : [];
    const next = Array.isArray(seeded) ? seeded : [];
    const out = [];
    for (let i = 0; i < Math.max(cur.length, next.length); i++) {
        if (isTouchedSet(cur[i])) out.push(cur[i]);
        else out.push(next[i] ? { ...next[i] } : { reps: null, weight: null, completed: false });
    }
    while (out.length > next.length && isBlankSet(out[out.length - 1])) out.pop();
    return out;
}

/**
 * Did this history come from the machine the exercise is on now? No machine
 * picked → any history for the exercise applies. A source that recorded no
 * machine can't be called a different one. Otherwise match by stable id, then
 * by name ignoring case and separators.
 */
export function historyFromSameMachine(equipName, equipId, lastSession) {
    // One definition (AU-12): progression.js#sameMachine, also used to key
    // the progression and scoreboard series by machine.
    return sameMachine(equipName, equipId, lastSession);
}

/**
 * AP-22 — which completed set asks for RPE. The fatigue rule reads only the
 * top set, so one tap per exercise: the heaviest completed working set (ties
 * → the later set, the harder effort). Sets that already carry an RPE keep
 * their chips separately (the caller shows those too).
 * @returns {number} set index, or -1 when nothing is completed
 */
export function rpePromptSetIndex(sets) {
    let best = -1;
    let bestW = -Infinity;
    (sets || []).forEach((s, i) => {
        if (!s?.completed || s.type === 'warmup') return;
        const w = Number(s.weight) || 0;
        if (w >= bestW) { bestW = w; best = i; }
    });
    return best;
}

/**
 * AU-3 — the multi-session nudge for base-weight gear whose history stores
 * TOTALS (no recorded plate load): the same stall ladder as every other lift,
 * on plate-relative weights, so the card says "hold 140 and chase a rep",
 * never a single-session "Beat it — try N". `sessions` is
 * buildExerciseSessions() output in `unit`; `base` is the machine's base
 * weight in `baseUnit`.
 * @returns {string|null}
 */
export function plateRelativeNudge(sessions, { base, baseUnit = 'lbs', unit = 'lbs', repTarget = null, inc, intent = null } = {}) {
    if (!Array.isArray(sessions) || !sessions.length || !(base > 0)) return null;
    const b = convertWeight(base, /^kg/i.test(baseUnit) ? 'kg' : 'lbs', unit);
    const rel = sessions.map(x => ({ ...x, topWeight: Math.max(0, Math.round((x.topWeight - b) * 10) / 10) }));
    return computeOverloadNudge(rel, unit, repTarget, inc, intent);
}

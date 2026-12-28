// Aggregators — pure functions for volume, 1RM, body-part breakdown
// All functions take workout arrays + date bounds, return computed data.

import { AppState } from '../../utils/app-state.js';
import { convertWeight } from '../../ui/ui-helpers.js';
import { canonicalBodyPart, dashboardBodyPart } from '../exercise-taxonomy.js';

// ===================================================================
// EXERCISE NAME RESOLVER
// ===================================================================

/**
 * Resolve an exercise's display name. Workouts store names at the workout
 * level in `w.exerciseNames[key]`, NOT on the exercise object — so reading
 * `ex.name` directly returns undefined for most workouts. Fall back through
 * every place the name might live so body-part classification works
 * consistently regardless of how the workout was created.
 */
function getExerciseName(ex, key, workout) {
    return ex?.name
        || ex?.machine
        || workout?.exerciseNames?.[key]
        || null;
}

/**
 * Iterate a workout's exercises with `name` resolved from the workout-level
 * exerciseNames map. Returns an array of shallow-copied exercise objects with
 * `.name` populated — safe to use anywhere `Object.values(w.exercises)` was
 * previously used.
 */
function withResolvedNames(workout) {
    const exercises = workout?.exercises || {};
    return Object.entries(exercises).map(([key, ex]) => ({
        ...ex,
        name: getExerciseName(ex, key, workout),
    }));
}

// ===================================================================
// BODY PART CLASSIFICATION
// ===================================================================

/**
 * Dashboard card key for an exercise name — 'chest' | 'back' | 'legs' |
 * 'shoulders' | 'arms' | 'core' | 'cardio' | 'other'. LB-3: the one
 * classifier (exercise-taxonomy.js) folded to the six cards, so Calves and
 * Glutes land in Legs, Abs in Core, Lower Back in Back — nothing a stored
 * label names is dropped from the cards any more.
 */
function classifyBodyPart(exerciseName) {
    if (!exerciseName) return 'other';
    return dashboardBodyPart(canonicalBodyPart(exerciseName, { library: AppState.exerciseDatabase || [] }));
}

// ===================================================================
// DATE HELPERS
// ===================================================================

function isInRange(dateStr, start, end) {
    if (!dateStr) return false;
    const parts = dateStr.split('-');
    const d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
    return d >= start && d <= end;
}

// ===================================================================
// VOLUME AGGREGATORS
// ===================================================================

/**
 * Total volume (reps * weight) within a date range.
 */
export function aggregateVolume(workouts, { start, end }) {
    let total = 0;
    for (const w of workouts) {
        if (!isInRange(w.date, start, end)) continue;
        if (w.cancelledAt) continue;
        for (const ex of withResolvedNames(w)) {
            for (const set of ex.sets || []) {
                if (set.reps && set.weight) total += set.reps * set.weight;
            }
        }
    }
    return total;
}

/**
 * Volume broken down by body part within a date range.
 * Returns { chest: 10200, back: 8400, ... }
 */
export function aggregateVolumeByBodyPart(workouts, { start, end }) {
    const out = { chest: 0, back: 0, legs: 0, arms: 0, core: 0, shoulders: 0 };
    for (const w of workouts) {
        if (!isInRange(w.date, start, end)) continue;
        if (w.cancelledAt) continue;
        for (const ex of withResolvedNames(w)) {
            const part = classifyBodyPart(ex.name);
            if (!Object.hasOwn(out, part)) out[part] = 0;
            for (const set of ex.sets || []) {
                if (set.reps && set.weight) {
                    out[part] = (out[part] || 0) + set.reps * set.weight;
                }
            }
        }
    }
    return out;
}

/**
 * Volume per body part bucketed by day or week (for stacked area chart).
 * Returns [{ date, chest, back, legs, ... }, ...]
 */
export function aggregateVolumeTimeseries(workouts, { start, end }, bucketBy = 'week') {
    const buckets = new Map();
    for (const w of workouts) {
        if (!isInRange(w.date, start, end)) continue;
        if (w.cancelledAt) continue;
        const parts = w.date.split('-');
        const d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
        const key = bucketKey(d, bucketBy);
        if (!buckets.has(key)) buckets.set(key, { date: key, chest: 0, back: 0, legs: 0, arms: 0, core: 0, shoulders: 0 });
        const bucket = buckets.get(key);
        for (const ex of withResolvedNames(w)) {
            const part = classifyBodyPart(ex.name);
            for (const set of ex.sets || []) {
                if (set.reps && set.weight) {
                    bucket[part] = (bucket[part] || 0) + set.reps * set.weight;
                }
            }
        }
    }
    return Array.from(buckets.values()).sort((a, b) => a.date.localeCompare(b.date));
}

function bucketKey(date, bucket) {
    if (bucket === 'day') return date.toISOString().slice(0, 10);
    if (bucket === 'week') {
        const d = new Date(date);
        const day = (d.getDay() + 6) % 7; // Monday=0
        d.setDate(d.getDate() - day);
        return d.toISOString().slice(0, 10);
    }
    if (bucket === 'month') return date.toISOString().slice(0, 7);
    return date.toISOString().slice(0, 10);
}

// ===================================================================
// STRENGTH / 1RM AGGREGATORS
// ===================================================================

/**
 * Best 1RM estimate per workout for a specific exercise (Epley formula).
 * Returns [{ date, oneRM }, ...]
 */
export function aggregate1RMSeries(workouts, exerciseName, { start, end }) {
    const out = [];
    for (const w of workouts) {
        if (!isInRange(w.date, start, end)) continue;
        if (w.cancelledAt) continue;
        let best = 0;
        for (const ex of withResolvedNames(w)) {
            if (ex.name !== exerciseName) continue;
            for (const set of ex.sets || []) {
                if (!set.reps || !set.weight || set.reps === 0) continue;
                const oneRM = set.weight * (1 + set.reps / 30); // Epley
                if (oneRM > best) best = oneRM;
            }
        }
        if (best > 0) out.push({ date: w.date, oneRM: best });
    }
    return out;
}

/**
 * "Top Lifts" — combined 1RM change for the big compound lifts.
 */
const BIG_LIFTS = ['Bench Press', 'Squat', 'Deadlift', 'Overhead Press'];

export function aggregateTopLifts(workouts, range, getRangeBoundsFn, getPrevBoundsFn) {
    const curBounds = getRangeBoundsFn(range);
    const prevBounds = getPrevBoundsFn(range);

    function getPeak1RMs(bounds) {
        const peaks = {};
        if (!bounds) return peaks;
        for (const lift of BIG_LIFTS) {
            const series = aggregate1RMSeries(workouts, lift, bounds);
            const maxRM = series.reduce((max, p) => Math.max(max, p.oneRM), 0);
            if (maxRM > 0) peaks[lift] = maxRM;
        }
        return peaks;
    }

    const cur = getPeak1RMs(curBounds);
    const prev = getPeak1RMs(prevBounds);
    const totalDelta = BIG_LIFTS.reduce((sum, l) => sum + ((cur[l] || 0) - (prev[l] || 0)), 0);
    return { totalDelta, perLift: cur, prevPerLift: prev };
}

/**
 * Sparkline points for combined top-lift 1RM trend.
 */
export function getTopLiftsTrendPoints(workouts, { start, end }) {
    // Collect all workout dates in range and compute combined peak 1RM per date
    const dateMap = new Map();
    for (const w of workouts) {
        if (!isInRange(w.date, start, end)) continue;
        if (w.cancelledAt) continue;
        let combined = dateMap.get(w.date) || 0;
        for (const lift of BIG_LIFTS) {
            for (const ex of withResolvedNames(w)) {
                if (ex.name !== lift) continue;
                for (const set of ex.sets || []) {
                    if (!set.reps || !set.weight) continue;
                    combined = Math.max(combined, (dateMap.get(w.date) || 0));
                    // Track per-workout best across all lifts
                    let best = 0;
                    for (const s of ex.sets || []) {
                        if (s.reps && s.weight) best = Math.max(best, s.weight * (1 + s.reps / 30));
                    }
                    combined += best;
                    break; // Only count first match per exercise per workout
                }
            }
        }
        dateMap.set(w.date, combined);
    }

    // Simpler approach: running sum of best 1RMs per workout
    const points = [];
    const runningBest = {};
    const sorted = [...dateMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    for (const [date] of sorted) {
        // Recalculate from workouts on this date
        const dayWorkouts = workouts.filter(w => w.date === date && !w.cancelledAt);
        for (const lift of BIG_LIFTS) {
            for (const w of dayWorkouts) {
                for (const ex of withResolvedNames(w)) {
                    if (ex.name !== lift) continue;
                    for (const set of ex.sets || []) {
                        if (set.reps && set.weight) {
                            const rm = set.weight * (1 + set.reps / 30);
                            runningBest[lift] = Math.max(runningBest[lift] || 0, rm);
                        }
                    }
                }
            }
        }
        const total = Object.values(runningBest).reduce((s, v) => s + v, 0);
        if (total > 0) points.push({ x: points.length, y: Math.round(total) });
    }
    return points;
}

// ===================================================================
// SESSION / SET COUNTING
// ===================================================================

/**
 * Count sessions and sets for a given body part within a range.
 */
export function countSessionsAndSets(workouts, bodyPart, { start, end }) {
    let sessions = 0;
    let sets = 0;
    for (const w of workouts) {
        if (!isInRange(w.date, start, end)) continue;
        if (w.cancelledAt) continue;
        let foundInSession = false;
        for (const ex of withResolvedNames(w)) {
            if (classifyBodyPart(ex.name) === bodyPart) {
                if (!foundInSession) { sessions++; foundInSession = true; }
                sets += (ex.sets || []).filter(s => s.reps && s.weight).length;
            }
        }
    }
    return { sessions, sets };
}

/**
 * Per-body-part volume trend points (for sparklines in breakdown rows).
 */
export function bodyPartTrendPoints(workouts, bodyPart, { start, end }) {
    const dateMap = new Map();
    for (const w of workouts) {
        if (!isInRange(w.date, start, end)) continue;
        if (w.cancelledAt) continue;
        let vol = 0;
        for (const ex of withResolvedNames(w)) {
            if (classifyBodyPart(ex.name) !== bodyPart) continue;
            for (const set of ex.sets || []) {
                if (set.reps && set.weight) vol += set.reps * set.weight;
            }
        }
        if (vol > 0) {
            const prev = dateMap.get(w.date) || 0;
            dateMap.set(w.date, prev + vol);
        }
    }
    return [...dateMap.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))
        .map((entry, i) => ({ x: i, y: entry[1], date: entry[0] }));
}

// ===================================================================
// V2 DASHBOARD AGGREGATORS
// ===================================================================

/**
 * Count how many times each template has been used on each day of the week.
 * Returns both raw counts (for display copy) and recency-decayed scores (for
 * ranking): each session contributes 0.5^(ageDays/28), so a habit you dropped
 * two months ago scores ~0.2 per old session while last week's choice scores
 * ~0.85. Without decay, a user who switched their Monday workout keeps seeing
 * the abandoned one ranked first forever — all-time counts never forget.
 */
export function aggregateSessionsPerDayOfWeek(workouts, today = new Date()) {
    const HALF_LIFE_DAYS = 28;
    const counts = new Map();
    const scores = new Map();
    for (const w of workouts) {
        const name = w.workoutType;
        if (!name || !w.completedAt) continue;
        const parts = w.date.split('-');
        const d = new Date(parseInt(parts[0]), parseInt(parts[1]) - 1, parseInt(parts[2]));
        const dow = d.getDay();
        if (!counts.has(name)) {
            counts.set(name, Array(7).fill(0));
            scores.set(name, Array(7).fill(0));
        }
        counts.get(name)[dow]++;
        const ageDays = Math.max(0, (today - d) / 86400000);
        scores.get(name)[dow] += Math.pow(0.5, ageDays / HALF_LIFE_DAYS);
    }
    return { counts, scores };
}

/**
 * Return templates ordered by recent day-of-week usage (recency-decayed).
 * `count` stays the raw all-time count for display copy; `score` drives the
 * order so stale habits fade out of the top slot.
 */
export function getTemplatesForDayOfWeek(templates, workouts, dow) {
    const { counts, scores } = aggregateSessionsPerDayOfWeek(workouts);
    return templates
        .map(t => ({
            template: t,
            count: counts.get(t.name || t.day)?.[dow] || 0,
            score: scores.get(t.name || t.day)?.[dow] || 0,
        }))
        .sort((a, b) => b.score - a.score);
}

/**
 * Single entry point for rendering a body-part card or detail page.
 *
 * Memoized per `(workouts identity, bodyPart, range)` because the dashboard
 * calls this 6 times in a row with the same workouts array but different
 * body parts (one card per group). With ~1000 workouts in cache, that
 * collapses 6 full-array scans into 1 per body part per data refresh.
 *
 * The WeakMap is keyed by the workouts array reference, so the cache
 * automatically clears when loadAllWorkouts returns a fresh array (cache TTL
 * expired or invalidation hook fired).
 */
const _bodyPartStatsCache = new WeakMap();
/**
 * Get PRs for a specific body part.
 */
export function getPRsForBodyPart(workouts, bodyPart) {
    const prs = new Map(); // exerciseName → { weight, reps, date }
    // In the display unit, like aggregateExerciseStats: the page prints every
    // weight in it, so a 95 kg set read "95 lb" and lost to 180 lb (Dec 2026).
    const displayUnit = AppState.globalUnit || 'lbs';
    const sorted = [...workouts].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    for (const w of sorted) {
        if (w.cancelledAt) continue;
        for (const ex of withResolvedNames(w)) {
            if (classifyBodyPart(ex.name) !== bodyPart) continue;
            for (const set of ex.sets || []) {
                if (!set.weight || !set.reps) continue;
                const weight = convertWeight(set.weight, set.originalUnit || displayUnit, displayUnit);
                if (!weight) continue;
                const current = prs.get(ex.name);
                if (!current || weight > current.weight) {
                    prs.set(ex.name, { exercise: ex.name, weight, reps: set.reps, date: w.date });
                }
            }
        }
    }
    return [...prs.values()].sort((a, b) => b.weight - a.weight);
}

/**
 * For the Level 3 exercise detail page.
 */
export function aggregateExerciseStats(workouts, exerciseName, range = 'All', equipment = null) {
    const { getRangeBounds } = _rangeFns;
    const bounds = getRangeBounds(range);
    // Normalize every set to the user's display unit BEFORE any math. Without
    // this, a user with mixed-unit history (a session logged in kg, another
    // in lbs) saw the kg numbers plotted as raw values against lb numbers —
    // 40 kg (~88 lbs) rendered as "40" next to "100 lbs" and looked like a
    // massive regression. The 7/2 "graphs show declines for months" report.
    const displayUnit = AppState.globalUnit || 'lbs';
    const toDisplay = (weight, originalUnit) =>
        convertWeight(weight, originalUnit || displayUnit, displayUnit);
    // UX-1: an explicit equipment filter (a machine picker pill) narrows the
    // trend to one machine. `''`/null means "all machines". Machines have
    // different starting resistance, so a combined trend can read a machine
    // swap as a PR or a regression — filtering restores an honest line.
    const equipFilter = equipment == null ? null : equipment;
    const sessions = [];
    const allSets = [];

    for (const w of workouts) {
        if (!isInRange(w.date, bounds.start, bounds.end)) continue;
        if (w.cancelledAt) continue;
        let matching = withResolvedNames(w).filter(e => e.name === exerciseName);
        if (matching.length === 0) continue;
        if (equipFilter !== null) {
            matching = matching.filter(e => (e.equipment || '') === equipFilter);
            if (matching.length === 0) continue;
        }

        const wLocation = typeof w.location === 'object' ? w.location?.name : w.location;
        const sessionSets = matching
            .flatMap(e => (e.sets || []).map(s => ({ ...s, equipment: e.equipment || null })))
            .filter(s => s.weight && s.reps)
            .map(s => ({ ...s, reps: Number(s.reps), weight: toDisplay(s.weight, s.originalUnit), date: w.date, location: wLocation || null })); // reps are text in 2025 workouts
        if (sessionSets.length === 0) continue;

        // Name the session's equipment when it's unambiguous (one machine
        // across all sets); `null` when a session mixed machines (rare).
        const sessionEquips = [...new Set(sessionSets.map(s => s.equipment).filter(Boolean))];
        const sessionEquip = sessionEquips.length === 1 ? sessionEquips[0] : null;

        sessions.push({ date: w.date, sets: sessionSets, equipment: sessionEquip, location: wLocation || null });
        allSets.push(...sessionSets);
    }

    if (allSets.length === 0) {
        return { maxWeight: 0, heaviestSet: null, est1RM: 0, totalVolume: 0, sessions, topSets: [], trend: [], displayUnit };
    }

    const maxWeight = Math.max(...allSets.map(s => s.weight));
    const heaviestSet = allSets.reduce((best, s) => {
        return (!best || s.weight > best.weight || (s.weight === best.weight && s.reps > best.reps))
            ? { ...s, totalWeight: s.weight }
            : best;
    }, null);
    const est1RM = Math.max(...allSets.map(s => s.weight * (1 + s.reps / 30)));
    const totalVolume = allSets.reduce((sum, s) => sum + s.weight * s.reps, 0);

    // Heaviest weight per session — for the trend chart. Each point carries
    // its session equipment so the chart can flag machine-change points.
    const trend = sessions.map(({ date, sets, equipment: eq }) => ({
        date,
        y: Math.max(...sets.map(s => s.weight)),
        equipment: eq,
    }));

    // Top 4 best sets ever by estimated 1RM — sets already carry date,
    // location, and equipment for the best-set rows.
    const topSets = [...allSets]
        .map(s => ({ ...s, totalWeight: s.weight, est1RM: s.weight * (1 + s.reps / 30) }))
        .sort((a, b) => b.est1RM - a.est1RM)
        .slice(0, 4);

    return { maxWeight, heaviestSet, est1RM, totalVolume, sessions, topSets, trend, displayUnit };
}

/**
 * Per-equipment session counts for the exercise-detail machine picker (UX-1).
 * Counts distinct sessions (workouts) that logged real sets of the exercise,
 * grouped by the equipment used. A session counts once per distinct machine
 * it used. Returns `{ total, byEquipment: [{equipment, count}] }` sorted by
 * count desc; `equipment` is `null` for sets logged with no machine.
 */
export function exerciseEquipmentCounts(workouts, exerciseName, range = 'All') {
    const { getRangeBounds } = _rangeFns;
    const bounds = getRangeBounds(range);
    const counts = new Map(); // equipment name (or '' for none) -> session count
    let total = 0;

    for (const w of workouts) {
        if (!isInRange(w.date, bounds.start, bounds.end)) continue;
        if (w.cancelledAt) continue;
        const matching = withResolvedNames(w).filter(e => e.name === exerciseName);
        if (matching.length === 0) continue;

        // Distinct machines this session logged a real set on.
        const equips = new Set();
        let hasRealSet = false;
        for (const e of matching) {
            const real = (e.sets || []).some(s => s.weight && s.reps);
            if (!real) continue;
            hasRealSet = true;
            equips.add(e.equipment || '');
        }
        if (!hasRealSet) continue;

        total++;
        for (const eq of equips) counts.set(eq, (counts.get(eq) || 0) + 1);
    }

    const byEquipment = [...counts.entries()]
        .map(([eq, count]) => ({ equipment: eq || null, count }))
        .sort((a, b) => b.count - a.count);

    return { total, byEquipment };
}

/**
 * PR-proximity nudge (UX-2): from a list of candidates, pick the exercise a
 * lifter is closest to PR-ing today — recent best is BELOW the PR but within
 * `thresholdPct`. Pure: caller normalizes weights to one unit first. Returns
 * the closest candidate augmented with `gap`/`pct`, or null when none qualify.
 *
 * @param {Array<{exercise:string, equipment?:string, unit?:string, prWeight:number, recentBest:number}>} candidates
 * @param {{thresholdPct?:number}} [opts]
 */
export function findPRProximity(candidates, { thresholdPct = 5 } = {}) {
    let best = null;
    for (const c of candidates || []) {
        if (!c || !(c.prWeight > 0) || !(c.recentBest > 0)) continue;
        if (c.recentBest >= c.prWeight) continue;          // already at/over PR
        const gap = c.prWeight - c.recentBest;
        const pct = (gap / c.prWeight) * 100;
        if (pct > thresholdPct) continue;                  // not close enough
        if (!best || gap < best.gap) best = { ...c, gap, pct };
    }
    return best;
}

/** Export classifyBodyPart for use by other modules. */
export { classifyBodyPart };

// Late-bound range functions (avoids circular import with range-filter.js)
let _rangeFns = {
    getRangeBounds: (range) => {
        const RANGE_DAYS = { W: 7, M: 30, '3M': 90, '6M': 180, Y: 365, All: Infinity };
        const end = new Date();
        const start = new Date();
        const days = RANGE_DAYS[range] || 7;
        if (days === Infinity) { start.setTime(0); } else { start.setDate(end.getDate() - days); }
        return { start, end, days };
    },
    getPreviousRangeBounds: (range) => {
        const { start } = _rangeFns.getRangeBounds(range);
        const RANGE_DAYS = { W: 7, M: 30, '3M': 90, '6M': 180, Y: 365, All: Infinity };
        const days = RANGE_DAYS[range] || 7;
        if (days === Infinity) return null;
        const prevEnd = new Date(start);
        const prevStart = new Date(start);
        prevStart.setDate(prevStart.getDate() - days);
        return { start: prevStart, end: prevEnd };
    },
};

/** Allow range-filter to inject its functions (avoids circular deps). */
export function setRangeFunctions(getRangeBounds, getPreviousRangeBounds) {
    _rangeFns = { getRangeBounds, getPreviousRangeBounds };
}

// ===================================================================
// CONDITIONING (July decision: no Cardio body-part card — weight volume
// means nothing for cardio — just a small line on Progress)
// ===================================================================

// Name fallback for cardio the exercise database doesn't know (same terms
// movement-patterns.js uses for its 'cardio' pattern).
const CARDIO_NAME_RE = /treadmill|stationary bike|elliptical|rowing machine|stair ?climber|jump rope|\bcardio\b|conditioning|\brun(ning)?\b|cycling|\bski ?erg|assault|\bbike\b|sprint/i;

export function isCardioExercise(name) {
    if (!name) return false;
    // The exercise database decides when it knows the exercise ("Bike
    // Crunch" is core); the name pattern is the fallback for ones it doesn't.
    const known = (AppState.exerciseDatabase || []).find(ex => (ex.name || ex.machine || '').toLowerCase() === name.toLowerCase());
    if (known?.bodyPart) return classifyBodyPart(name) === 'cardio';
    return CARDIO_NAME_RE.test(name) || classifyBodyPart(name) === 'cardio';
}

function hasLoggedSet(ex) {
    return (ex.sets || []).some(s => s && (s.completed || s.reps || s.weight));
}

/**
 * Sessions with cardio in the range, plus minutes where they're knowable.
 * Cardio still logs as sets (there's no duration field), so minutes come
 * from the workout timer and only when the whole session was cardio — a
 * leg day with a 10-minute bike finisher has no honest cardio minutes.
 * `minutesComplete` says whether every counted session contributed.
 *
 * @returns {{sessions:number, minutes:number, minutesComplete:boolean, lastDate:string|null}}
 *          `lastDate` is the most recent cardio session ever (not range-bound).
 */
export function aggregateConditioning(workouts, { start, end }) {
    let sessions = 0;
    let seconds = 0;
    let minutesComplete = true;
    let lastDate = null;
    for (const w of workouts || []) {
        if (w.cancelledAt || !w.completedAt) continue;
        const exercises = withResolvedNames(w).filter(hasLoggedSet);
        const cardio = exercises.filter(ex => isCardioExercise(ex.name));
        if (cardio.length === 0) continue;
        if (w.date && (!lastDate || w.date > lastDate)) lastDate = w.date;
        if (!isInRange(w.date, start, end)) continue;
        sessions++;
        if (cardio.length === exercises.length && w.totalDuration > 0) seconds += w.totalDuration;
        else minutesComplete = false;
    }
    return { sessions, minutes: Math.round(seconds / 60), minutesComplete, lastDate };
}

// ===================================================================
// HELPERS
// ===================================================================

export function formatNumber(n, decimals = 0) {
    if (n == null || isNaN(n)) return '0';
    return Number(n).toLocaleString('en-US', { maximumFractionDigits: decimals });
}

export function formatVolume(v) {
    if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
    return Math.round(v).toString();
}

export function capitalize(s) {
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
}

/** Body part name → category color token */
export const BP_TO_CAT = {
    chest: 'push', back: 'pull', legs: 'legs',
    arms: 'arms', core: 'core', shoulders: 'shoulders',
    glutes: 'legs', cardio: 'cardio', other: 'other',
};

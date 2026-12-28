// Pure helper functions for template management
// Extracted for testability (no DOM or Firebase dependencies)

import { PATTERNS, ROLES, PROGRESSIONS, normalizeRepRange, normalizeRpeTarget } from '../features/movement-patterns.js';

/**
 * Reorder an exercise in a template's exercise array.
 * Returns a new array with the exercise moved.
 * @param {Array} exercises - array of exercise objects
 * @param {number} fromIndex - index of the exercise to move
 * @param {'up'|'down'} direction - direction to move
 * @returns {Array} new array with reordered exercises, or same array if move is invalid
 */
export function reorderTemplateExercise(exercises, fromIndex, direction) {
    if (!Array.isArray(exercises) || exercises.length < 2) return exercises;

    const toIndex = direction === 'up' ? fromIndex - 1 : fromIndex + 1;

    if (fromIndex < 0 || fromIndex >= exercises.length) return exercises;
    if (toIndex < 0 || toIndex >= exercises.length) return exercises;

    const result = [...exercises];
    const temp = result[fromIndex];
    result[fromIndex] = result[toIndex];
    result[toIndex] = temp;
    return result;
}

/**
 * Normalize exercises from object format to array format.
 * Handles both array format: [{...}, {...}]
 * and object format: {exercise_0: {...}, exercise_1: {...}}
 * Also merges exerciseNames map into exercise objects if present.
 * @param {Array|Object} exercises
 * @param {Object} [exerciseNames] - optional map of {exercise_0: "Bench Press", ...}
 * @returns {Array}
 */
const slotNumber = (key) => {
    const n = parseInt(String(key).split('_')[1], 10);
    return Number.isFinite(n) ? n : Number.MAX_SAFE_INTEGER;
};

/**
 * `exercise_N` keys by N. A plain .sort() is alphabetical — exercise_10 lands
 * before exercise_2 — and several callers SAVE the array they build, so a
 * workout of 11 or more exercises would be stored scrambled.
 */
export function exerciseKeysInOrder(exercises) {
    return Object.keys(exercises || {}).sort((a, b) => slotNumber(a) - slotNumber(b) || a.localeCompare(b));
}

export function normalizeExercisesToArray(exercises, exerciseNames = null) {
    if (!exercises) return [];

    let result;

    if (Array.isArray(exercises)) {
        result = exercises;
    } else if (typeof exercises === 'object') {
        const keys = exerciseKeysInOrder(exercises);
        result = keys.map((key) => {
            const ex = exercises[key];
            if (!ex) return null;
            // Merge name from exerciseNames map if the exercise doesn't have one
            if (exerciseNames && exerciseNames[key] && !ex.name) {
                return { ...ex, name: exerciseNames[key] };
            }
            return ex;
        }).filter(Boolean);
    } else {
        return [];
    }

    return result;
}

const isWarmupRow = (s) => (s?.type || 'working') === 'warmup';
const hasNumbers = (s) => !!(s && (s.reps || s.weight));

/**
 * A session exercise row made fit to store on a workout: every `_`-prefixed
 * field is session or display state (`_addedLive`, `_weekSetDelta`,
 * `_rpeTarget`, `_lastSessionSets`, `_view`…) and never belongs on the saved
 * row. A stored `_addedLive` switched the row's planned set count off for
 * good, so every later start copied last session's row count again.
 */
export function stripSessionFields(row) {
    if (!row || typeof row !== 'object') return row;
    const out = {};
    for (const [k, v] of Object.entries(row)) {
        if (!k.startsWith('_')) out[k] = v;
    }
    return out;
}

/**
 * The set count to write back to a workout from a session exercise: the
 * session's planned count (which already includes the add-set / remove-set
 * taps) minus this week's set change (`_weekSetDelta`, stamped by
 * applySetDeltaToExercise), so a +1-set week never becomes the plan. Rows
 * aren't counted: prefilled rows you never did and warmups grew the plan a
 * set at a time (11/06, 11/11). Only an exercise with no plan (added
 * mid-workout) counts the working sets you logged.
 *
 * @param {Object} ex - session exercise (currentWorkout row or originalWorkout row)
 * @param {Object} [savedEx] - its savedData entry ({ sets: [...] })
 */
export function templateSetCount(ex, savedEx = null) {
    if (ex?._addedLive) {
        const logged = loggedWorkingSets(savedEx?.sets).length;
        if (logged > 0) return logged;
    }
    const base = Number(ex?.sets) > 0 ? Number(ex.sets) : 3;
    return Math.max(1, base - (Number(ex?._weekSetDelta) || 0));
}

/** Working sets with numbers — only the completed ones once anything is marked done. */
function loggedWorkingSets(sets) {
    const rows = (Array.isArray(sets) ? sets : []).filter(s => hasNumbers(s) && !isWarmupRow(s));
    const done = rows.filter(s => s.completed === true);
    return done.length ? done : rows;
}

/** The last working set you logged (a warmup or an untouched prefill never sets the default). */
export function lastWorkingSet(sets) {
    const rows = loggedWorkingSets(sets);
    return rows.length ? rows[rows.length - 1] : null;
}

/**
 * Convert a completed workout's data into template format.
 * Workouts store exercises as {exercise_0: {sets: [...], ...}} objects,
 * templates store them as [{name, sets, reps, weight, ...}] arrays.
 * @param {Object} workoutData - saved workout document from Firestore
 * @returns {Object} template-shaped object ready for the template editor
 */
export function normalizeWorkoutToTemplate(workoutData) {
    if (!workoutData) return null;

    const template = {
        name: '',
        category: guessCategory(workoutData.workoutType || ''),
        exercises: [],
    };

    // Use originalWorkout if available (it has the template structure)
    if (workoutData.originalWorkout && workoutData.originalWorkout.exercises) {
        const origExercises = Array.isArray(workoutData.originalWorkout.exercises)
            ? workoutData.originalWorkout.exercises
            : normalizeExercisesToArray(workoutData.originalWorkout.exercises);

        // Merge actual performance data from the workout into the template defaults
        const exerciseNames = workoutData.exerciseNames || {};
        const exerciseData = workoutData.exercises || {};

        template.exercises = origExercises.map((origEx, i) => {
            const key = `exercise_${i}`;
            const actual = exerciseData[key];
            const name = origEx.name || origEx.machine || exerciseNames[key] || 'Unknown';

            // The plan's set count (templateSetCount), the last working set's
            // reps and weight.
            const sets = templateSetCount(origEx, actual);
            let reps = origEx.reps || 10;
            let weight = origEx.weight || 0;
            const lastSet = lastWorkingSet(actual?.sets);
            if (lastSet) {
                reps = lastSet.reps || reps;
                weight = lastSet.weight || weight;
            }

            // The machine logged, with ITS id; else the plan's own. Without the
            // id, two machines sharing a name ("Leg Press" at two gyms) could
            // land on the other one (Dec 2026). Same rule as equipment-row.js
            // loggedMachine, which imports this file.
            const equipment = actual?.equipment || origEx.equipment || '';
            const equipmentId = actual?.equipment ? actual.equipmentId : origEx.equipmentId;

            return {
                name,
                machine: origEx.machine || name,
                bodyPart: origEx.bodyPart || '',
                equipmentType: origEx.equipmentType || '',
                equipment,
                ...(equipment && equipmentId ? { equipmentId } : {}),
                equipmentLocation: origEx.equipmentLocation || '',
                sets,
                reps,
                weight,
                video: origEx.video || '',
            };
        });

        return template;
    }

    // Fallback: build from workout exercises directly (no originalWorkout)
    const exerciseNames = workoutData.exerciseNames || {};
    const exercises = workoutData.exercises || {};
    const keys = exerciseKeysInOrder(exercises);

    template.exercises = keys.map((key) => {
        const ex = exercises[key];
        if (!ex) return null;

        const name = exerciseNames[key] || ex.name || 'Unknown';
        let sets = 3;
        let reps = 10;
        let weight = 0;

        // No plan to read: the working sets logged (warmups don't count).
        const logged = loggedWorkingSets(ex.sets);
        if (logged.length > 0) {
            sets = logged.length;
            const lastSet = logged[logged.length - 1];
            reps = lastSet.reps || reps;
            weight = lastSet.weight || weight;
        }

        return {
            name,
            machine: name,
            bodyPart: '',
            equipmentType: '',
            equipment: ex.equipment || '',
            ...(ex.equipment && ex.equipmentId ? { equipmentId: ex.equipmentId } : {}),
            equipmentLocation: '',
            sets,
            reps,
            weight,
            video: '',
        };
    }).filter(Boolean);

    return template;
}

/**
 * Validate template data before saving.
 * @param {Object} template
 * @returns {{valid: boolean, error: string|null}}
 */
export function validateTemplate(template) {
    if (!template) return { valid: false, error: 'Pick a workout' };
    if (!template.name || !template.name.trim()) return { valid: false, error: 'Add a name' };
    if (!template.exercises || template.exercises.length === 0) return { valid: false, error: 'At least one exercise is required' };
    // CP-1 prescription fields are optional; when present they must be sane,
    // and the rule set is the same one the server normalizer applies.
    for (const ex of template.exercises) {
        if (!ex || typeof ex !== 'object') continue;
        if (ex.repRange != null && !normalizeRepRange(ex.repRange)) {
            return { valid: false, error: `Rep range for ${ex.machine || ex.name || 'an exercise'} must be [low, high] within 1–50` };
        }
        if (ex.rpeTarget != null && normalizeRpeTarget(ex.rpeTarget) == null) {
            return { valid: false, error: `Effort target for ${ex.machine || ex.name || 'an exercise'} must be between 6 and 10` };
        }
        if (ex.role != null && !ROLES.includes(ex.role)) return { valid: false, error: `Unknown role "${ex.role}"` };
        if (ex.pattern != null && !PATTERNS.includes(ex.pattern)) return { valid: false, error: `Unknown pattern "${ex.pattern}"` };
        if (ex.progression != null && !PROGRESSIONS.includes(ex.progression)) return { valid: false, error: `Unknown progression "${ex.progression}"` };
    }
    return { valid: true, error: null };
}

/**
 * Guess workout category from template/workout name.
 */
function guessCategory(name) {
    const lower = (name || '').toLowerCase();
    if (lower.includes('push') || lower.includes('chest')) return 'push';
    if (lower.includes('pull') || lower.includes('back')) return 'pull';
    if (lower.includes('leg') || lower.includes('squat')) return 'legs';
    if (lower.includes('cardio') || lower.includes('run')) return 'cardio';
    return 'other';
}

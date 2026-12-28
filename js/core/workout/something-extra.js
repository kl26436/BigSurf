// "Something extra": one or two short exercises offered once everything planned
// is done. Two sets, for today only; the saved workout never changes.
// What fits, and why: features/add-ons.js.

import { AppState } from '../utils/app-state.js';
import { addOns } from '../features/add-ons.js';
import { rowName } from '../features/exercise-pool.js';
import { answersFrom } from '../features/program-catalog.js';

/** How many were added today already. */
const addedToday = () => (AppState.currentWorkout?.exercises || []).filter(ex => ex?._addOn).length;

/** Every exercise of a saved workout has all its sets ticked. */
export function planDone() {
    const exercises = AppState.currentWorkout?.exercises || [];
    return AppState.savedData?.isFreestyle !== true && exercises.length > 0 && exercises.every((_, i) => {
        const sets = AppState.savedData?.exercises?.[`exercise_${i}`]?.sets;
        return Array.isArray(sets) && sets.length > 0 && sets.every(s => s?.completed);
    });
}

/** Today as a finished workout, so the reasons count what was just done. */
function todayAsDone(today) {
    const names = Object.fromEntries((AppState.currentWorkout?.exercises || []).map((ex, i) => [`exercise_${i}`, rowName(ex)]));
    return { date: today, completedAt: `${today}T12:00:00`, exercises: AppState.savedData?.exercises || {}, exerciseNames: names };
}

/** @returns {Promise<Array>} up to three, best first. None on a lighter day or after two. */
export async function findExtras() {
    const { rulesHere } = await import('./something-else-ui.js');
    const rules = await rulesHere();
    const known = answersFrom(AppState.settings || {}, rules.plan);
    return addOns(rules.pool, {
        inWorkout: AppState.currentWorkout?.exercises || [], workouts: [...(rules.workouts || []), todayAsDone(rules.today)], library: rules.library, today: rules.today,
        bringUp: known.bringUp, avoid: rules.avoid, maxLearn: rules.maxLearn, isNew: known.experience === 'new',
        light: ['deload', 'peak'].includes(AppState.savedData?.sessionIntent?.mode), added: addedToday(),
    });
}

/** The same answer is good until the workout's exercises change. */
export const extrasKey = () => [AppState.savedData?.startedAt, AppState.savedData?.sessionIntent?.mode || '', ...(AppState.currentWorkout?.exercises || []).map(rowName)].join('|');

/** "2 × 20", or "2 holds" for one that's held. */
export const extraDose = (pick) => (pick.hold ? `${pick.sets} holds` : `${pick.sets} × ${pick.reps}`);

/** The session row for one: two sets, today only. */
export function extraRow(pick, library = AppState.exerciseDatabase || []) {
    const lib = library.find(e => rowName(e).toLowerCase() === pick.name.toLowerCase()) || {};
    return {
        name: pick.name, machine: pick.name, sets: pick.sets, reps: pick.reps, defaultReps: pick.reps, weight: 0, video: lib.video || '',
        equipment: pick.equipment || null, equipmentId: pick.equipmentId || null, equipmentLocation: null,
        bodyPart: pick.bodyPart || lib.bodyPart || null, equipmentType: pick.equipmentType || lib.equipmentType || null,
        ...(lib.pattern ? { pattern: lib.pattern } : {}),
        _inPlanAs: false, _addOn: true,
    };
}

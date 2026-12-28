// Saves a machine's starting weight together with the sets logged on it.
// The rules are in starting-weight.js; this reads and writes.

import { AppState } from '../utils/app-state.js';
import { db, doc, collection, getDocsFromServer, writeBatch } from './firebase-config.js';
import { historyChanged, debouncedSaveWorkoutData } from './data-manager.js';
import { planStartingWeight, planUndo, rebaseLiveWorkout } from './starting-weight.js';

const MAX_WRITES = 400;
const uid = () => AppState.currentUser.uid;

/** From the server only: a change made from half the history would leave the other half wrong. */
async function readWorkouts() {
    const snap = await getDocsFromServer(collection(db, 'users', uid(), 'workouts'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
}

/** Write `rows` and the machine's new starting weight, then refresh everything that reads them. */
async function write(equipment, base, changed, docs) {
    const fields = { baseWeight: base.weight, baseWeightUnit: base.unit };
    const writes = changed.map((w) => [
        doc(db, 'users', uid(), 'workouts', w.id),
        { ...Object.fromEntries(w.rows.map((r) => [`exercises.${r.key}.sets`, r.after])), lastUpdated: new Date().toISOString() },
    ]);
    // The machine goes last, so a save that stops part way can be run again:
    // sets already changed say what their plates were and come out the same.
    writes.push([doc(db, 'users', uid(), 'equipment', equipment.id), fields]);
    for (let i = 0; i < writes.length; i += MAX_WRITES) {
        const batch = writeBatch(db);
        writes.slice(i, i + MAX_WRITES).forEach(([ref, data]) => batch.update(ref, data));
        await batch.commit();
    }

    if (rebaseLiveWorkout(AppState.savedData, { doc: equipment, base, docs })) debouncedSaveWorkoutData(AppState);
    [equipment, (AppState._cachedEquipment || []).find((e) => e.id === equipment.id)]
        .forEach((e) => { if (e) Object.assign(e, fields); });

    if (changed.length) {
        await historyChanged(AppState);
        const { rebuildPRsFromHistory } = await import('../features/pr-tracker.js');
        await rebuildPRsFromHistory();
    }
}

/**
 * @param {object} equipment - the equipment doc, with its id
 * @param {{weight:number, unit:string}} base
 * @param {Array<object>} docs - every equipment doc
 * @returns {Promise<{sets:number, unread:number, undo:() => Promise<void>}>}
 *   throws when offline
 */
export async function saveStartingWeight(equipment, base, docs) {
    const old = { weight: Number(equipment.baseWeight) || 0, unit: equipment.baseWeightUnit === 'kg' ? 'kg' : 'lbs' };
    const plan = planStartingWeight({ doc: equipment, base, workouts: await readWorkouts(), docs });
    await write(equipment, base, plan.workouts, docs);
    return {
        sets: plan.sets,
        unread: plan.unread,
        undo: async () => write(equipment, old, planUndo(plan.workouts, await readWorkouts()), docs),
    };
}

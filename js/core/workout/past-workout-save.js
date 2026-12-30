// Saving a change to a past workout: the page shows it at once, one Undo takes
// all of it back, and the lists and records follow.

import { AppState } from '../utils/app-state.js';
import { pastWorkoutsChanged, updateHistoricalWorkout } from '../data/data-manager.js';
import { wayBack } from '../features/past-workout.js';
import { showNotification } from '../ui/ui-helpers.js';
import { navigateBack } from '../ui/navigation.js';

export const workoutIdOf = (w) => w?.docId || w?.id || w?.workoutId;

// One after another: an Undo tapped while its change is still on its way must land after it.
let queue = Promise.resolve();
const inTurn = (fn) => {
    const run = queue.then(fn);
    queue = run.catch(() => { /* its own caller said so */ });
    return run;
};

/** Every change on its way so far (tests). */
export const pastSaves = () => queue;

/** The workout being lifted right now is saved whole from memory, so a change beside it would be lost. */
export const isRunning = (workout) => !workout?.completedAt && !workout?.cancelledAt
    && !!AppState.currentWorkout && AppState.savedData?.workoutId === workoutIdOf(workout);

async function refreshLists() {
    const wh = window.workoutHistory;
    if (!wh) return;
    try {
        await wh.loadHistory();
        await wh.loadCalendarWorkouts();
        wh.updateCalendarDisplay();
    } catch (e) {
        console.warn('History refresh after a change failed:', e);
    }
}

async function write(from, patch) {
    const id = workoutIdOf(from);
    const to = { ...from, ...patch };
    window.workoutHistory?.showChanged?.(to);
    try {
        await inTurn(() => updateHistoricalWorkout(AppState, id, patch));
    } catch (e) {
        console.error('❌ Saving a past workout failed:', e);
        window.workoutHistory?.showChanged?.(from);
        showNotification("Couldn't save that. Try again", 'error');
        return false;
    }
    // An unfinished one is resumed from this copy.
    const open = window.inProgressWorkout;
    if (open && workoutIdOf(open) === id) window.inProgressWorkout = { ...open, ...patch };
    await refreshLists();
    return true;
}

/**
 * @param {object} workout - as it was before the change
 * @param {object} patch - the fields that change
 * @param {string|null} [said] - null saves without a word or an Undo (leaving the app mid-edit)
 */
export function savePastWorkout(workout, patch, said = 'Saved') {
    const saving = write(workout, patch);
    if (said) {
        showNotification(said, 'success', null, {
            label: 'Undo',
            onClick: () => write({ ...workout, ...patch }, wayBack(workout, patch)),
        });
    }
    return saving;
}

/** Put a workout nobody logged on its day, and open it. */
export async function addPastWorkout(workout, said) {
    const uid = AppState.currentUser?.uid;
    const id = workout.workoutId;
    const { db, doc, setDoc, deleteDoc } = await import('../data/firebase-config.js');
    const { validateWorkoutData } = await import('../utils/validation.js');
    const ref = doc(db, 'users', uid, 'workouts', id);
    try {
        await inTurn(() => setDoc(ref, validateWorkoutData(workout)));
    } catch (e) {
        console.error('❌ Adding a past workout failed:', e);
        showNotification("Couldn't add it. Try again", 'error');
        return false;
    }
    window.workoutHistory?.showFixedWorkoutModal({ ...workout, docId: id }, { replace: true });
    showNotification(said, 'success', null, {
        label: 'Undo',
        onClick: async () => {
            const wh = window.workoutHistory;
            if (wh?._detailDocId === id && !document.getElementById('workout-detail-section')?.classList.contains('hidden')) navigateBack();
            await inTurn(async () => {
                (await import('../data/workout-copies.js')).dropCopy(uid, id);
                await deleteDoc(ref);
            }).catch((e) => {
                console.error('❌ Taking the workout off again failed:', e);
                showNotification("Couldn't take it off. Try again", 'error');
            });
            await pastWorkoutsChanged(AppState);
            await refreshLists();
        },
    });
    await pastWorkoutsChanged(AppState);
    await refreshLists();
    return true;
}

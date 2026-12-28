// Getting this phone's workouts and the server's to agree — js/core/data/workout-sync.js
//
// workout-copies.js keeps a copy of each workout on the phone. This puts back
// what Firestore's own queue lost, and listens to the server for sets another
// device added, or for an older copy that arrived late and replaced newer sets.

import { AppState } from '../utils/app-state.js';
import { db, doc, setDoc, getDocFromCache, onSnapshot } from './firebase-config.js';
import { checkSignal, markServerReachable } from './offline.js';
import { compareSaves, copiesFor, copyOf, countSave, keepCopy, markSent, mergeWorkouts, whatWasDone } from './workout-copies.js';

const following = new Map(); // workoutId → stop()
const refFor = (uid, id) => doc(db, 'users', uid, 'workouts', id);
const isLive = (id) => Boolean(AppState.currentWorkout) && AppState.savedData?.workoutId === id && !window.editingHistoricalWorkout;
// An older copy from another phone can arrive hours after the finish, and only a
// phone that has the rest can put it right: keep listening for the day.
const RECENT_MS = 12 * 60 * 60 * 1000;
const isOver = (id, w) => !isLive(id) && !(Date.now() - Date.parse(w?.lastUpdated) < RECENT_MS);
const plain = (x) => JSON.parse(JSON.stringify(x));
const nameOf = (row) => String(row?.machine || row?.name || '').trim().toLowerCase();

async function write(uid, workout) {
    const next = plain({ ...workout, savesBy: countSave(workout.savesBy) });
    keepCopy(uid, next);
    await setDoc(refFor(uid, next.workoutId), next);
    return next;
}

/**
 * At launch, before anything reads workouts: whatever is on the phone but not
 * in Firestore's cache goes back in. Works with no signal. Never throws.
 */
export async function putBackLostSets(uid, { most = 1500 } = {}) {
    const job = Promise.all(copiesFor(uid).filter((c) => !c.sent).map(async ({ doc: mine }) => {
        try {
            let known = null;
            try {
                const snap = await getDocFromCache(refFor(uid, mine.workoutId));
                known = snap.exists() ? snap.data() : null;
            } catch { /* never reached Firestore */ }
            const how = known ? compareSaves(mine, known) : 'newer';
            if (how === 'newer') await setDoc(refFor(uid, mine.workoutId), plain(mine));
            else if (how === 'both') await write(uid, mergeWorkouts(mine, known));
        } catch (e) {
            console.error('❌ Putting a workout back failed:', e);
        }
    }));
    await Promise.race([job, new Promise((r) => setTimeout(r, most))]);
}

const FIRESTORE_SDK_URL = 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';
const LOOK_EVERY_MS = 15000;
const LATE_MS = 10000;
let looking = null;

/**
 * After a few failed tries Firestore waits up to a minute before the next, and
 * a connection that starts answering again tells it nothing. So when a workout
 * has been waiting and the server does answer, start the connection over.
 * @returns {Promise<boolean>} true when it did
 */
export async function hurryUp(uid, { now = Date.now(), ask = checkSignal, loadSdk = () => import(FIRESTORE_SDK_URL) } = {}) {
    if (!copiesFor(uid).some((c) => !c.sent && now - c.at > LATE_MS)) return false;
    if (!(await ask())) return false;
    markServerReachable();
    const { disableNetwork, enableNetwork } = await loadSdk();
    await disableNetwork(db);
    await enableNetwork(db);
    return true;
}

/** Compare every copy on the phone with the server, as soon as it answers. */
export function followCopies(uid) {
    clearInterval(looking);
    looking = setInterval(() => {
        if (AppState.currentUser?.uid !== uid) { clearInterval(looking); return; }
        if (!document.hidden) hurryUp(uid).catch((e) => console.error('❌ Reconnecting failed:', e));
    }, LOOK_EVERY_MS);
    // Firestore's queue can outlive the copy when a phone dies: keep one again.
    const open = window.inProgressWorkout;
    if (open?.workoutId && open.savesBy && !copyOf(uid, open.workoutId)) keepCopy(uid, plain(open));
    copiesFor(uid).forEach((c) => followWorkout(uid, c.doc.workoutId));
}

/** Listen to one workout until the server has all of it and it's no longer recent. */
export function followWorkout(uid, id) {
    if (!uid || !id || following.has(id)) return;
    let stop = null;
    let stopped = false;
    const end = () => { stopped = true; following.delete(id); stop?.(); };
    following.set(id, end);
    stop = onSnapshot(refFor(uid, id), { includeMetadataChanges: true }, (snap) => {
        if (stopped || AppState.currentUser?.uid !== uid) { end(); return; }
        if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) return; // not the server's word yet
        if (!snap.exists()) { if (copyOf(uid, id)?.sent) end(); return; }
        settle(uid, snap.data(), end).catch((e) => console.error('❌ Matching a workout with the server failed:', e));
    }, (e) => { console.error('❌ Following a workout failed:', e); end(); });
    if (stopped) stop();
}

export function stopFollowing() {
    [...following.values()].forEach((end) => end());
}

async function settle(uid, server, end) {
    const id = server.workoutId;
    const mine = copyOf(uid, id)?.doc;
    if (!mine) { if (!isLive(id)) end(); return; }
    const how = compareSaves(server, mine);
    if (how === 'older') return; // ours is on its way
    if (how === 'same') {
        markSent(uid, server);
        if (isOver(id, server)) end();
        return;
    }

    const together = how === 'both' ? mergeWorkouts(server, mine) : server;
    const serverLacksSome = how === 'both' && whatWasDone(together) !== whatWasDone(server);
    let shown = together;
    if (serverLacksSome) shown = await write(uid, together);
    else keepCopy(uid, together, { sent: true });

    if (isLive(id)) await showLive(shown);
    else {
        if (!serverLacksSome && isOver(id, shown)) end();
        const { pastWorkoutsChanged } = await import('./data-manager.js');
        await pastWorkoutsChanged(AppState);
        window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'workouts' } }));
    }
}

/** The running workout changed on another device: show it here. */
async function showLive(workout) {
    // Not under someone's thumb: wait until they've finished typing.
    if (document.activeElement?.matches?.('#active-workout input, #active-workout textarea')) {
        setTimeout(() => {
            const latest = copyOf(AppState.currentUser?.uid, workout.workoutId)?.doc;
            if (latest && isLive(workout.workoutId)) showLive(mergeWorkouts(latest, workout)).catch(() => {});
        }, 1000);
        return;
    }
    if (workout.completedAt || workout.cancelledAt) {
        const { closeWorkoutEndedElsewhere } = await import('../workout/workout-session.js');
        closeWorkoutEndedElsewhere({ cancelled: Boolean(workout.cancelledAt) });
        return;
    }
    const ui = await import('../workout/active-workout-ui.js');
    if (!isLive(workout.workoutId)) return;
    const had = [...(AppState.currentWorkout.exercises || [])];
    const on = nameOf(had[ui.getCurrentExerciseIdx()]);
    let fresh = false;
    const rows = (workout.originalWorkout?.exercises || []).map((row) => {
        const i = had.findIndex((h) => nameOf(h) === nameOf(row) && (h.equipment || null) === (row.equipment || null));
        if (i < 0) { fresh = true; return { ...row }; }
        const [same] = had.splice(i, 1);
        return { ...same, sets: row.sets };
    });
    AppState.currentWorkout.exercises = rows;
    AppState.savedData = plain(workout);
    AppState.exerciseUnits = { ...(workout.exerciseUnits || {}) };
    window.inProgressWorkout = { ...AppState.savedData, originalWorkout: AppState.currentWorkout };
    const at = rows.findIndex((r) => nameOf(r) === on);
    if (at >= 0) ui.setCurrentExerciseIdx(at);
    if (fresh) await ui.loadAutofillForAllExercises({ trigger: 'resume' });
    if (!document.getElementById('active-workout')?.classList.contains('hidden')) ui.renderAll();
}

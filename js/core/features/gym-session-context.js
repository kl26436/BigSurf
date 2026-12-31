// Gym Session Context - core/features/gym-session-context.js
//
// Resolves "which gym is the user at?" before a workout starts, for the machine
// photo check, the Equipment page and exercise history. GPS detection otherwise
// only runs at workout start. The answer is kept for the app session; the gym
// picked in a workout always wins over it.
//
// Deliberately does NOT call detectLocation(): that function stamps
// location-service's session location as a side effect, which would make
// workout start skip its own detection/confirmation flow. We reuse the pure
// pieces (getCurrentPosition + findNearbyLocation) instead.

import { AppState } from '../utils/app-state.js';
import { getCurrentPosition, getLastGeoError, findNearbyLocation, getSessionLocation, matchRadius } from './location-service.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { Config, debugLog } from '../utils/config.js';

let resolved = false;
let sessionGym = null;   // string | null
let resolving = null;    // in-flight promise guard

/** The gym the current workout is at, as far as the workout knows. */
function workoutGym() {
    const loc = AppState.savedData?.location;
    return getSessionLocation() || (typeof loc === 'object' ? loc?.name : loc) || null;
}

/** The gym you're at, by name (null = unknown). Read live, so correcting the gym in a workout counts. */
export function getSessionGym() {
    return workoutGym() || sessionGym;
}

/**
 * Resolve the session gym once per app session: an active workout's location
 * wins; otherwise GPS → nearest saved gym within radius. Unusable accuracy
 * counts as no GPS (same gate as detectLocation). Never throws.
 */
export async function resolveSessionGym() {
    if (resolved) return sessionGym;
    if (resolving) return resolving;
    // A running workout knows. It isn't kept: once it's over, they may be anywhere.
    if (workoutGym()) return workoutGym();

    resolving = (async () => {
        try {
            const mgr = new FirebaseWorkoutManager(AppState);
            const saved = await mgr.getUserLocations();
            if (!Array.isArray(saved) || saved.length === 0) {
                sessionGym = null;
                return null;
            }

            await locateGym(saved);
            return sessionGym;
        } catch (e) {
            debugLog('resolveSessionGym failed:', e);
            sessionGym = null;
            return null;
        } finally {
            resolved = true;
            resolving = null;
        }
    })();

    return resolving;
}

/**
 * Look for the person now, for a screen that shows the answer (Machines and Gyms).
 * @returns {Promise<{state: 'matched'|'unmatched'|'failed', gym?: string, error?: string}>}
 */
export async function locateGym(saved) {
    const coords = await getCurrentPosition();
    if (!coords) return { state: 'failed', error: getLastGeoError()?.label };
    if (coords.accuracy > Config.GPS_UNUSABLE_ACCURACY_METERS) return { state: 'failed' };
    sessionGym = findNearbyLocation(saved, coords, matchRadius(coords))?.name || null;
    resolved = true;
    foundAt = Date.now();
    return sessionGym ? { state: 'matched', gym: sessionGym } : { state: 'unmatched' };
}

const LOOK_AGAIN_MS = 2 * 60 * 1000;
const STILL_THERE_MS = 10 * 60 * 1000;
let looked = 0;
let foundAt = 0; // when the phone last said where they are
let looking = null;

/** The gym of the workout they're doing now: not of an old one they're correcting, nor of one left open for hours. */
function runningGym() {
    if (!AppState.currentWorkout || window.editingHistoricalWorkout) return null;
    const since = Date.parse(AppState.savedData?.startedAt || '');
    return since < Date.now() - Config.ABANDONED_WORKOUT_TIMEOUT_HOURS * 3600000 ? null : workoutGym();
}

/** The gym they're at right now, or null when that isn't certain: a workout running there, or the phone said so in the last ten minutes. getSessionGym is the best guess instead. */
export function gymNow() {
    return runningGym() || (Date.now() - foundAt < STILL_THERE_MS ? sessionGym : null);
}

/** For a page that depends on being there: where they are now, not where they opened the app. Asks the phone at most every two minutes, never with "Auto-detect gym" off, and a workout's gym needs no asking. */
export async function lookForGym(saved) {
    if (!runningGym() && AppState.settings?.autoDetectLocation !== false && Date.now() - looked > LOOK_AGAIN_MS) {
        looked = Date.now();
        looking = locateGym(saved).catch((e) => debugLog('lookForGym failed:', e)).finally(() => { looking = null; });
    }
    await looking;
    return gymNow();
}

/** Reset (e.g. after sign-out). Next resolve re-runs detection. */
export function resetSessionGym() {
    resolved = false;
    sessionGym = null;
    resolving = null;
    looked = 0;
    foundAt = 0;
}

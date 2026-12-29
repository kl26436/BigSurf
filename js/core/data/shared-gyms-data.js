// Shared gyms: what the app reads from the shared lists, and what it asks the
// server to add. The rules are features/shared-gyms.js; the screens are
// ui/shared-gym-ui.js and ui/shared-lists-ui.js.
//
// The app never writes a shared list itself. The server reads the person's own
// saved gym and machines, and refuses home gyms whatever is sent from here.

import { db, functions, httpsCallable, collection, query, where, getDocs } from './firebase-config.js';
import { isOnline, isOfflineError } from './offline.js';
import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { mayShareGym } from '../features/shared-gyms.js';
import { machineOf } from './equipment-row.js';

// A big gym takes a while: wait as long as the server may.
const call = async (name, data) => (await httpsCallable(functions, name, { timeout: 300000 })(data)).data;

/** Is "Help fill in gym lists" on? */
export const helpsFillLists = () => Config.SHARED_GYMS_ENABLED && AppState.settings?.shareGymLists !== false;

/** Shared gyms within about 2 km. The nearest few are picked out by whichGym. */
export async function sharedGymsNear({ latitude, longitude }) {
    const span = 0.02;
    const snap = await getDocs(query(collection(db, 'sharedGyms'),
        where('latitude', '>=', latitude - span), where('latitude', '<=', latitude + span)));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id })).filter((g) => Math.abs(g.longitude - longitude) < 0.1);
}

const KEEP_MS = 10 * 60 * 1000;
const lists = new Map(); // gym id → { at, machines }

/** A shared gym's machines. Read again after ten minutes, or when something was said about one. */
export async function sharedMachinesAt(gymId, { fresh = false } = {}) {
    const had = lists.get(gymId);
    if (had && !fresh && Date.now() - had.at < KEEP_MS) return had.machines;
    const snap = await getDocs(collection(db, 'sharedGyms', gymId, 'machines'));
    // No signal and never read before: that's not an empty list.
    if (snap.empty && snap.metadata?.fromCache) throw new Error('No signal');
    const machines = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
    lists.set(gymId, { at: Date.now(), machines });
    return machines;
}

/** @param {{locationId: string, gymId?: string|null, isNew?: boolean}} ask */
export async function shareGym(ask) {
    const result = await call('shareGym', ask);
    if (result.gymId) lists.delete(result.gymId);
    return result;
}

/** Stop sharing. The server takes the gym off the lists too when nobody else has added to it. */
export async function leaveGym(locationId) {
    const result = await call('leaveGym', { locationId });
    lists.clear();
    return result;
}

/** @param {{locationId: string, said: 'used'|'here'|'gone', machineId?: string, equipmentId?: string, lb?: number}} ask */
export async function reportMachine(ask) {
    const result = await call('reportMachine', ask);
    lists.clear();
    return result;
}

// ── Using a machine says it's there ──────────────────────────────────
// Sent after a workout, and kept on the phone until there's signal.

const waitingKey = () => `bigsurf-gym-answers:${AppState.currentUser?.uid}`;
function waiting() {
    try { return JSON.parse(localStorage.getItem(waitingKey())) || []; } catch { return []; }
}
function keepWaiting(rows) {
    try {
        if (rows.length) localStorage.setItem(waitingKey(), JSON.stringify(rows.slice(-100)));
        else localStorage.removeItem(waitingKey());
    } catch { /* no storage: the next workout says it again */ }
}
const sameRow = (a, b) => a.locationId === b.locationId && a.equipmentId === b.equipmentId;

/**
 * A plan fills in the machine from their usual gym by itself. Picking one here
 * tags it with this gym. One with no gym at all is here only if there's no other gym it could be at.
 */
const isHere = (m, gym, gyms) => (m.locationIds?.length ? m.locationIds.includes(gym.id)
    : m.locations?.length ? m.locations.includes(gym.name) : gyms.length === 1);

/** The machines a finished workout used at a gym that's shared. Pure. */
export function machinesUsed(workout, { locations = [], equipment = [] }) {
    const gym = locations.find((l) => l.name === workout?.location);
    if (!mayShareGym(gym).ok) return [];
    const ids = new Set();
    for (const ex of Object.values(workout.exercises || {})) {
        if (!(ex.sets || []).some((s) => s.completed || s.reps)) continue;
        const machine = machineOf(ex.equipment, ex.equipmentId, equipment);
        if (machine && isHere(machine, gym, locations)) ids.add(machine.id);
    }
    // The server counts in UTC days, like completedAt.
    const on = String(workout.completedAt || workout.date || '').slice(0, 10);
    return [...ids].map((equipmentId) => ({ locationId: gym.id, equipmentId, ...(on ? { on } : {}) }));
}

/** After a workout. Never in the way: whatever fails is tried again after the next one. */
export async function workoutLogged(workout) {
    if (!helpsFillLists() || !AppState.currentUser) return;
    const used = machinesUsed(workout, { locations: AppState._cachedLocations || [], equipment: AppState._cachedEquipment || [] });
    const before = waiting();
    keepWaiting([...before.filter((b) => !used.some((u) => sameRow(b, u))), ...used]);
    await sendWaiting();
}

const TRIES = 5; // after that it isn't a bad moment, it's a no

let sending = false;
export async function sendWaiting() {
    if (sending || !helpsFillLists() || !isOnline()) return;
    sending = true;
    try {
        for (const row of waiting()) {
            const gym = (AppState._cachedLocations || []).find((l) => l.id === row.locationId);
            // Saved as shared with no signal: finish that first.
            if (gym && !gym.sharedGymId) {
                const { state, gymId } = await shareGym({ locationId: gym.id, ...(gym.shareAnswer || {}) });
                if (state !== 'shared') { keepWaiting(waiting().filter((r) => r.locationId !== row.locationId)); continue; }
                gym.sharedGymId = gymId;
            }
            try {
                await reportMachine({ locationId: row.locationId, equipmentId: row.equipmentId, said: 'used', ...(row.on ? { on: row.on } : {}) });
            } catch (error) {
                if (isOfflineError(error)) throw error;
                // Too busy or broken: kept for next time. Any other answer is a no.
                const tries = (row.tries || 0) + 1;
                if (/resource-exhausted|internal|aborted|deadline-exceeded/.test(error?.code || '') && tries < TRIES) {
                    keepWaiting(waiting().map((r) => (sameRow(r, row) ? { ...r, tries } : r)));
                    continue;
                }
            }
            keepWaiting(waiting().filter((r) => !sameRow(r, row)));
        }
    } catch (error) {
        if (!isOfflineError(error)) console.error('❌ Gym list answers failed:', error);
    } finally {
        sending = false;
    }
}

// ── The owner's list ─────────────────────────────────────────────────

/** Everything waiting for the owner or gone in lately. The rules let only the owner read it. */
export async function loadSuggestions() {
    const snap = await getDocs(collection(db, 'catalogSuggestions'));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
}

/** Every shared gym with how many machines it lists, for the owner. */
export async function allSharedGyms() {
    const snap = await getDocs(collection(db, 'sharedGyms'));
    return Promise.all(snap.docs.map(async (d) => ({ ...d.data(), id: d.id, count: (await sharedMachinesAt(d.id, { fresh: true })).length })));
}

export async function decideShared(choice) {
    const result = await call('decideShared', choice);
    lists.clear();
    return result;
}

/** For "download my data". */
export const mySharedAnswers = () => call('mySharedAnswers', {});

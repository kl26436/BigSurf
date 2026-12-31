// Shared gyms: what the app reads from the shared lists, and what it asks the
// server to add. The rules are features/shared-gyms.js; the screens are
// ui/shared-gym-ui.js and ui/shared-lists-ui.js.
//
// The app never writes a shared list itself. The server reads the person's own
// saved gym and machines, and refuses home gyms whatever is sent from here.

import { db, functions, httpsCallable, collection, doc, query, where, getDoc, getDocs } from './firebase-config.js';
import { isOnline, isOfflineError } from './offline.js';
import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { mayShareGym } from '../features/shared-gyms.js';
import { machineOf } from './equipment-row.js';

// A big gym takes a while: wait as long as the server may.
async function call(name, data) {
    try {
        return (await httpsCallable(functions, name, { timeout: 300000 })(data)).data;
    } catch (error) {
        // The SDK's bare "internal" is a connection that broke: the server may have done it all
        // the same. Its own errors come with a sentence.
        if (error?.code === 'functions/internal' && /^internal$/i.test(error.message || '')) {
            throw Object.assign(new Error('Network error: no answer'), { code: 'functions/unavailable', lost: true });
        }
        throw error;
    }
}

/** How long to wait before asking again. */
export const AGAIN = { waits: [1500, 4000] };
/** Sharing and stopping can be asked twice: the second time finishes or repeats the first. */
async function callAgain(name, data, isWorthIt) {
    for (const wait of AGAIN.waits) {
        try {
            return await call(name, data);
        } catch (error) {
            if (!isWorthIt(error)) throw error;
            await new Promise((r) => { setTimeout(r, wait); });
        }
    }
    return call(name, data);
}

/** Is "Help fill in gym lists" on? */
export const helpsFillLists = () => Config.SHARED_GYMS_ENABLED && AppState.settings?.shareGymLists !== false;

/** Shared gyms within about 2 km. The nearest few are picked out by whichGym. */
export async function sharedGymsNear({ latitude, longitude }) {
    const span = 0.02;
    const snap = await getDocs(query(collection(db, 'sharedGyms'),
        where('latitude', '>=', latitude - span), where('latitude', '<=', latitude + span)));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id })).filter((g) => Math.abs(g.longitude - longitude) < 0.1);
}

/** Shared gyms by Apple's id for them. One that nobody's phone has been to yet has no position to look near. */
export async function sharedGymsByPlace(placeIds) {
    const ids = [...new Set(placeIds.filter(Boolean))].slice(0, 30); // the most one query takes
    if (!ids.length) return [];
    const snap = await getDocs(query(collection(db, 'sharedGyms'), where('placeId', 'in', ids)));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }));
}

const KEEP_MS = 10 * 60 * 1000;
const lists = new Map(); // gym id → { at, machines }

/** A shared gym's machines. Read again after ten minutes, or when something was said about one. */
/** The list as it was last read, without asking for it. */
export const sharedMachinesNow = (gymId) => lists.get(gymId)?.machines || [];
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

/**
 * @param {{locationId: string, gymId?: string|null, isNew?: boolean}} ask
 * @param {{wanted?: () => boolean}} [o] - false once they stopped sharing: then it isn't asked again
 */
export async function shareGym(ask, { wanted = () => true } = {}) {
    // "not-asked": on a slow signal the server hears this before their choice has reached it.
    const result = await callAgain('shareGym', ask, (e) => wanted() && (e.lost || /not-asked/.test(e.message || '')));
    if (result.gymId) lists.delete(result.gymId);
    return result;
}

/**
 * It isn't a public gym: what they added comes off its list. The server takes the gym off too when nobody else has added to it.
 * @param {{keep?: boolean}} [o] - keep: they only deleted it from their own gyms, so its list stays
 */
export async function leaveGym(locationId, { keep = false } = {}) {
    const result = await callAgain('leaveGym', { locationId, ...(keep ? { keep } : {}) }, (e) => e.lost);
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
const sameRow = (a, b) => a.locationId === b.locationId && a.equipmentId === b.equipmentId && a.machineId === b.machineId && (a.said || 'used') === (b.said || 'used') && a.shot === b.shot;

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

// ── A machine they just added ────────────────────────────────────────

const savedGym = (name) => (AppState._cachedLocations || []).find((l) => l.name === name);
/** Does what they add at this gym go to its shared list? The server checks it all again. */
export const sharesAt = (gym) => helpsFillLists() && !!gym?.sharedGymId && mayShareGym(gym).ok;

const sharedAs = new Map(); // gym/machine → its id on the shared list, for Undo

/** It joins the gym's list right away, or once there's signal. @returns {Promise<boolean>} is it this kind of gym? */
export async function shareAdded(equipment, gymName) {
    const gym = savedGym(gymName);
    if (!sharesAt(gym)) return false;
    keepWaiting([...waiting(), { locationId: gym.id, equipmentId: equipment.id, said: 'added' }]);
    await sendWaiting();
    return true;
}

/** Undo. Never sent: nothing to take back. */
export async function takeBackAdded(equipment, gymName) {
    const gym = savedGym(gymName);
    if (!gym) return;
    await sendingNow;
    const mine = (r) => r.locationId === gym.id && r.equipmentId === equipment.id;
    keepWaiting(waiting().filter((r) => !mine(r)));
    const machineId = sharedAs.get(`${gym.id}/${equipment.id}`);
    if (!machineId) return;
    sharedAs.delete(`${gym.id}/${equipment.id}`);
    keepWaiting([...waiting(), { locationId: gym.id, machineId, said: 'unadd' }]);
    await sendWaiting();
}

const TRIES = 5; // after that it isn't a bad moment, it's a no

let sendingNow = null;
/** One at a time, in order. What was kept while it ran goes along. */
export function sendWaiting() {
    if (!isOnline() || !waiting().length) return Promise.resolve();
    sendingNow ||= sendRows().finally(() => { sendingNow = null; });
    return sendingNow;
}

async function sendRows() {
    const seen = new Set();
    // Taking a photo down works with sharing off too.
    const next = () => waiting().find((r) => (helpsFillLists() || r.said === 'unshare') && !seen.has(JSON.stringify([r.locationId, r.equipmentId, r.machineId, r.said, r.shot])));
    try {
        for (let row = next(); row; row = next()) {
            seen.add(JSON.stringify([row.locationId, row.equipmentId, row.machineId, row.said, row.shot]));
            const gym = (AppState._cachedLocations || []).find((l) => l.id === row.locationId);
            // Stopped since: there's nobody to tell, and it mustn't hold up the rest.
            if (gym && gym.shared !== true) { keepWaiting(waiting().filter((r) => r.locationId !== row.locationId)); continue; }
            // Saved as shared with no signal: finish that first.
            if (gym && !gym.sharedGymId) {
                const { state, gymId } = await shareGym({ locationId: gym.id, ...(gym.shareAnswer || {}) });
                if (state !== 'shared') { keepWaiting(waiting().filter((r) => r.locationId !== row.locationId)); continue; }
                gym.sharedGymId = gymId;
            }
            try {
                const { tries: _tries, shot: _shot, said = 'used', ...ask } = row;
                if (said === 'photo') photoSaid.set(row.equipmentId, (await callPhoto({ action: 'share', ...ask }))?.state);
                else if (said === 'unshare') await callPhoto({ action: said, ...ask });
                else {
                    const { machineId } = await reportMachine({ ...ask, said });
                    if (said === 'added' && machineId) sharedAs.set(`${row.locationId}/${row.equipmentId}`, machineId);
                }
            } catch (error) {
                if (isOfflineError(error)) throw error;
                // Too busy or broken: kept for next time. Any other answer is a no.
                const tries = (row.tries || 0) + 1;
                if (/resource-exhausted|internal|aborted|deadline-exceeded/.test(error?.code || '') && tries < TRIES) {
                    const at = row;
                    keepWaiting(waiting().map((r) => (sameRow(r, at) ? { ...r, tries } : r)));
                    continue;
                }
                if (row.said === 'photo') photoSaid.set(row.equipmentId, 'unfit');
            }
            const sent = row;
            keepWaiting(waiting().filter((r) => !sameRow(r, sent)));
        }
    } catch (error) {
        if (!isOfflineError(error)) console.error('❌ Gym list answers failed:', error);
    }
}

// ── Photos (functions/gym-photos.js) ─────────────────────────────────

const callPhoto = (ask) => call('machinePhoto', ask);
const photos = new Map(); // gym id → Map(machine id → small photo)
const photosAt = new Map(); // gym id → when they were read: somebody may have added one since

/** Read the lists and their photos again next time. */
export function forgetSharedLists() { lists.clear(); photos.clear(); }

/** The small photos people took at a shared gym. */
export async function gymPhotos(gymId, { fresh = false } = {}) {
    if (!photos.has(gymId) || fresh || Date.now() - photosAt.get(gymId) >= KEEP_MS) {
        const snap = await getDocs(collection(db, 'sharedGyms', gymId, 'photos'));
        photosAt.set(gymId, Date.now());
        photos.set(gymId, new Map(snap.docs.map((d) => [d.id, d.data().thumb])));
    }
    return photos.get(gymId);
}
export const photosLoaded = (gymId) => photos.has(gymId);
export const gymPhotosNow = (gymId) => photos.get(gymId) || new Map();

/** The big one, or null when it's gone. */
export async function gymPhoto(gymId, machineId) {
    const snap = await getDoc(doc(db, 'sharedGyms', gymId, 'photosFull', machineId));
    return snap.exists() ? snap.data().full : null;
}

const photoSaid = new Map(); // machine id → what the server said about its photo

/** After the machine itself, so it's on the list by then. @returns {Promise<string|undefined>} the server's answer, undefined while there's no signal */
export async function sharePhoto(equipment, gym) {
    if (!sharesAt(gym)) return undefined;
    photoSaid.delete(equipment.id);
    const shot = `${Date.now()}-${Math.random()}`; // a newer photo isn't taken for the one being sent
    keepWaiting([...waiting().filter((r) => !(r.said === 'photo' && r.equipmentId === equipment.id)), { locationId: gym.id, equipmentId: equipment.id, said: 'photo', shot }]);
    await sendWaiting();
    // Kept just as the last round was ending: nobody sent it yet.
    if (waiting().some((r) => r.shot === shot)) await sendWaiting();
    photos.delete(gym.sharedGymId);
    return photoSaid.get(equipment.id);
}

/** Their own photo off every shared list, now or as soon as there's signal. */
export function unsharePhoto(equipmentId) {
    keepWaiting([...waiting().filter((r) => !(['photo', 'unshare'].includes(r.said) && r.equipmentId === equipmentId)), { equipmentId, said: 'unshare' }]);
    return sendWaiting().then(() => { photos.clear(); });
}

/** @param {{locationId: string, machineId?: string, equipmentId?: string, undo?: boolean}} ask */
export async function reportPhoto(ask) {
    const result = await callPhoto({ action: 'report', ...ask });
    photos.clear();
    return result;
}

/** "Listed twice": the owner looks. */
export const sayTheyAreOne = (equipmentId, otherId) => callPhoto({ action: 'same', equipmentId, otherId });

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
    forgetSharedLists(); // a photo let in shows at once
    return result;
}

/** For "download my data". */
export const mySharedAnswers = () => call('mySharedAnswers', {});

// Gyms around — which gym they're at when they tell the coach it's another one,
// and what's on its list. The phone's place and the shared gyms' lists, plus the
// gyms they've saved themselves. Only looked up when they say something about a
// gym, and kept for the rest of that talk.
//
// What the coach does with it is functions/for-now-talk.js.

import { AppState } from '../utils/app-state.js';
import { debugLog } from '../utils/config.js';
import { sharedGymsNear, sharedMachinesAt } from '../data/shared-gyms-data.js';
import { addFromGymList, exercisesOfListing, undoAdded, refOf } from '../data/machine-add.js';
import { isOnline } from '../data/offline.js';
import { aboutGym } from './coach-pick.js';
import { clearlyAt } from './gym-ask.js';
import { machinesListed } from './gym-list.js';
import { getCurrentPosition } from './location-service.js';
import { whichGym } from './shared-gyms.js';

const MOST = 4;           // gyms to ask about
const MOST_MACHINES = 150;
const AGAIN_MS = 10 * 60000; // later than this they may be somewhere else

let _kept = null; // { who, day, at, gyms: [{ name, sure, machines }] } machines as gym-list.js has them

const lc = (s) => String(s || '').trim().toLowerCase();
const hasPlace = (g) => Number.isFinite(g.latitude) && Number.isFinite(g.longitude);

export function forgetPlaces() { _kept = null; }

const now = () => (_kept?.who === AppState.currentUser?.uid && _kept.day === AppState.getTodayDateString() ? _kept : null);
const toSend = (kept) => (kept?.gyms || []).map(({ name, sure, machines }) => ({
    name, sure, machines: machines.slice(0, MOST_MACHINES).map(m => ({ name: m.name, does: m.exerciseTypes || [], doubted: m.doubted === true })),
}));

async function machinesAt({ own, shared }) {
    const mine = own ? (AppState._cachedEquipment || []).filter(m => (m.locations || []).includes(own.name)) : [];
    const id = shared?.id || own?.sharedGymId;
    const listings = id ? await sharedMachinesAt(id).catch((e) => { debugLog('coach: a gym’s list could not be read', e); return []; }) : [];
    return machinesListed(mine, listings, { exercisesOf: exercisesOfListing, refOf });
}

/**
 * @param {string} said - what they just wrote
 * @param {{usual?: string|null}} [o] - the gym they always go to: that one isn't "a different gym"
 * @returns {Promise<Array<{name: string, sure: boolean, machines: Array<{name, does, doubted}>}>>} [] when it isn't known
 */
export async function placesFor(said, { usual = null } = {}) {
    const had = now();
    if (!aboutGym(said) || (had?.gyms.length && Date.now() - had.at < AGAIN_MS)) return toSend(had);
    const own = (AppState._cachedLocations || []).filter(g => g.name && lc(g.name) !== lc(usual));
    const coords = await getCurrentPosition().catch(() => null);
    const near = coords ? await sharedGymsNear(coords).catch((e) => { debugLog('coach: gyms nearby could not be read', e); return []; }) : [];
    const usualId = (AppState._cachedLocations || []).find(g => lc(g.name) === lc(usual))?.sharedGymId;
    const within = (gyms) => (coords ? whichGym({ ...coords, name: '' }, gyms).gyms : []);
    const mineNear = within(own);
    const named = own.filter(g => lc(said).includes(lc(g.name)));
    const picked = [
        ...[...named, ...mineNear.filter(g => !named.includes(g))].map(g => ({ name: g.name, at: g, own: g })),
        ...within(near.filter(g => g.id !== usualId && !own.some(o => o.sharedGymId === g.id))).map(g => ({ name: g.name, at: g, shared: g })),
    ].slice(0, MOST);
    const here = clearlyAt(coords, picked.map(p => p.at).filter(hasPlace));
    const gyms = await Promise.all(picked.map(async p => ({ name: p.name, sure: p.at === here, machines: await machinesAt(p) })));
    _kept = { who: AppState.currentUser?.uid, day: AppState.getTodayDateString(), at: Date.now(), gyms };
    return toSend(_kept);
}

/**
 * They take a workout on that gym's machines: the machines go in their own list,
 * so what's logged on one is that machine's. Only a gym they've saved is written
 * on them. Without signal the row keeps the name alone, which works too.
 * @returns {Promise<{rows: Array, undo: () => Promise<void>}>}
 */
export async function machinesTaken(gymName, rows) {
    const there = now()?.gyms.find(g => lc(g.name) === lc(gymName))?.machines || [];
    const saved = (AppState._cachedLocations || []).some(g => g.name === gymName) ? gymName : null;
    const added = [];
    const next = [];
    for (const row of rows) {
        const machine = row.equipment && !row.equipmentId && there.find(m => lc(m.name) === lc(row.equipment));
        let its = machine && !machine.listing ? machine : null;
        if (machine?.listing && isOnline()) {
            try {
                const got = await addFromGymList(machine.listing, saved, machine.exerciseTypes || []);
                if (got) { added.push(got); its = got.equipment; }
            } catch (e) { console.error('❌ Adding a machine from that gym failed:', e); }
        }
        next.push(its ? { ...row, equipment: its.name, equipmentId: its.id } : row);
    }
    return { rows: next, undo: async () => { for (const a of added) if (a.isNew || a.newHere) await undoAdded(a); } };
}

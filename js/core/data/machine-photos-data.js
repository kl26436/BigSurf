// The photos somebody took of their machines: saved small on the machine and larger next to it, and shared only from the gym they were taken at - core/data/machine-photos-data.js

import { db, deleteDoc, deleteField, doc, getDoc, setDoc, updateDoc } from './firebase-config.js';
import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { isHomeGym } from '../features/shared-gyms.js';
import { normalizeLocationName } from './location-id-resolver.js';
import { sharePhoto, sharesAt, unsharePhoto } from './shared-gyms-data.js';

const mine = (kind, id) => doc(db, 'users', AppState.currentUser.uid, kind, id);
const cached = (id) => (AppState._cachedEquipment || []).find((e) => e.id === id);
const onMachine = (equipment, fields) => { for (const e of new Set([equipment, cached(equipment.id)])) if (e) Object.assign(e, fields); };

/** One gym can be saved twice, a capital or a space apart. */
export const samePlace = (a, b) => !!a && !!b && normalizeLocationName(a) === normalizeLocationName(b);

/**
 * Would a photo taken now go on this gym's shared list? Only when the gym is
 * shared and it's the one they're at, so nothing photographed at home does.
 */
export const photoIsForAll = (gym, sessionGym) => sharesAt(gym) && samePlace(gym.name, sessionGym);

/**
 * A machine is photographed at its gym or not at all, so nobody wonders who
 * gets to see one taken somewhere else (Kevin, Dec 31, 2026). Home gyms too.
 * One that's at no gym can be photographed anywhere.
 * @param {string[]} places - the names of the gyms the machine is at, or only the one whose list they opened it from
 * @param {string|null} here - the gym they're at now
 * @returns {string|null} where they have to be first, or null: go ahead
 */
export const photoWaitsFor = (places, here) => (places.some((p) => samePlace(p, here)) ? null : places.join(' or ') || null);
export const photoWaitsText = (where) => `You can add a photo when you're at ${where}. Starting a workout there counts too`;

/**
 * Why a photo taken now is theirs alone, in words: at a public gym people
 * expect it to be shared, so say what would do that.
 * @param {object[]} gyms - the gyms the machine is at
 */
export function whyOnlyYou(gyms, sessionGym) {
    const shared = gyms.find(sharesAt);
    if (shared && !samePlace(shared.name, sessionGym)) return `Only you see it. Take it while you're at ${shared.name} to share it there`;
    const unsaid = gyms.find((g) => g && !isHomeGym(g) && g.shared === undefined);
    return unsaid ? `Only you see it, until you say if ${unsaid.name} is a public gym` : 'Only you see it';
}

/**
 * @param {object} equipment
 * @param {{thumb: string, full: string, nobody?: boolean}} photo - from ui/machine-photo.js, which leaves the camera's notes out. Without `nobody` it isn't shared, whatever the gym
 * @param {object|null} gym - the shared gym they're standing in, or null: then it stays theirs
 * @returns {Promise<{answer: Promise<string|null>}>} saved. `answer`: what the server said about sharing it, null when it wasn't asked or there's no signal
 */
export async function savePhoto(equipment, { nobody, ...photo }, gym) {
    const had = equipment.photoAt;
    const at = nobody === true && gym?.id || null;
    await setDoc(mine('machinePhotos', equipment.id), { ...photo, at });
    const ids = equipment.locationIds || [];
    // The machine may know this gym by name only, and the server takes a photo only from a gym it's saved at.
    const now = { photo: photo.thumb, photoAt: at, photoNo: null, ...(at && !ids.includes(at) ? { locationIds: [...ids, at] } : {}) };
    await updateDoc(mine('equipment', equipment.id), now);
    onMachine(equipment, now);
    if (!at && had) unsharePhoto(equipment.id);
    return { answer: at ? sharePhoto(equipment, gym).then((state) => hear(equipment, photo.thumb, state)) : Promise.resolve(null) };
}

/** Turned down: theirs alone, and the page says why. */
async function hear(equipment, thumb, state) {
    if (!NOT_SHARED[state] || equipment.photo !== thumb) return state || null; // a newer photo has its own answer
    const no = { photoAt: null, photoNo: state };
    onMachine(equipment, no);
    await updateDoc(mine('equipment', equipment.id), no).catch((error) => console.warn('A photo\'s answer was not kept:', error));
    return state;
}

/** What happens to a photo taken now at a shared gym. The owner's own goes straight up (functions/gym-photos.js). */
export const othersWillSee = () => (AppState.currentUser?.uid === Config.ADMIN_UID ? 'People at this gym see it' : "People at this gym see it once we've checked it");

/** Why the server didn't put a photo on the gym's list (functions/gym-photos.js). */
export const NOT_SHARED = {
    taken: 'Only you see this photo. The gym already has one of this machine',
    refused: "Only you see this photo. We took down one you shared of this machine before",
    later: "Only you see this photo. You've shared all you can today",
    unfit: "Only you see this photo. It couldn't be shared",
    private: "Only you see this photo. This machine isn't on the gym's list",
};

/** Off their machine. `listed`: off the gym's shared list too, for a mistake or somebody in it. */
export async function removePhoto(equipment, { listed = true } = {}) {
    await updateDoc(mine('equipment', equipment.id), { photo: deleteField(), photoAt: deleteField(), photoNo: deleteField() });
    await dropPhotoOf(equipment, { listed });
    onMachine(equipment, { photo: undefined, photoAt: undefined, photoNo: undefined });
}

/** The machine is being deleted, or left the gym its photo is from. A shared photo is the gym's by then, and stays on its list. */
export async function dropPhotoOf(equipment, { listed = false } = {}) {
    if (!equipment?.photo) return;
    await deleteDoc(mine('machinePhotos', equipment.id));
    if (listed && equipment.photoAt) unsharePhoto(equipment.id);
}

/** The large one, or null. */
export async function loadPhoto(equipmentId) {
    const snap = await getDoc(mine('machinePhotos', equipmentId));
    return snap.exists() ? snap.data().full : null;
}

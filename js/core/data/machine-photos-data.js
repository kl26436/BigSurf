// The photos somebody took of their machines: saved small on the machine and larger next to it, and shared only from the gym they were taken at - core/data/machine-photos-data.js

import { db, deleteDoc, deleteField, doc, getDoc, setDoc, updateDoc } from './firebase-config.js';
import { AppState } from '../utils/app-state.js';
import { isHomeGym } from '../features/shared-gyms.js';
import { sharePhoto, sharesAt, unsharePhoto } from './shared-gyms-data.js';

const mine = (kind, id) => doc(db, 'users', AppState.currentUser.uid, kind, id);
const cached = (id) => (AppState._cachedEquipment || []).find((e) => e.id === id);
const onMachine = (equipment, fields) => { for (const e of new Set([equipment, cached(equipment.id)])) if (e) Object.assign(e, fields); };

/**
 * Would a photo taken now go on this gym's shared list? Only when the gym is
 * shared and it's the one they're at, so nothing photographed at home does.
 */
export const photoIsForAll = (gym, sessionGym) => sharesAt(gym) && !!sessionGym && gym.name === sessionGym;

/**
 * Why a photo taken now is theirs alone, in words: at a public gym people
 * expect it to be shared, so say what would do that.
 * @param {object[]} gyms - the gyms the machine is at
 */
export function whyOnlyYou(gyms, sessionGym) {
    const shared = gyms.find(sharesAt);
    if (shared && shared.name !== sessionGym) return `Only you see it. Take it while you're at ${shared.name} to share it there`;
    const unsaid = gyms.find((g) => g && !isHomeGym(g) && g.shared === undefined);
    return unsaid ? `Only you see it, until you say if ${unsaid.name} is a public gym` : 'Only you see it';
}

/**
 * @param {object} equipment
 * @param {{thumb: string, full: string, nobody?: boolean}} photo - from ui/machine-photo.js, which leaves the camera's notes out. Without `nobody` it isn't shared, whatever the gym
 * @param {object|null} gym - the shared gym they're standing in, or null: then it stays theirs
 */
export async function savePhoto(equipment, { nobody, ...photo }, gym) {
    const had = equipment.photoAt;
    const at = nobody === true && gym?.id || null;
    await setDoc(mine('machinePhotos', equipment.id), { ...photo, at });
    await updateDoc(mine('equipment', equipment.id), { photo: photo.thumb, photoAt: at });
    onMachine(equipment, { photo: photo.thumb, photoAt: at });
    if (at) sharePhoto(equipment, gym);
    else if (had) unsharePhoto(equipment.id);
}

/** Off their machine. `listed`: off the gym's shared list too, for a mistake or somebody in it. */
export async function removePhoto(equipment, { listed = true } = {}) {
    await updateDoc(mine('equipment', equipment.id), { photo: deleteField(), photoAt: deleteField() });
    await dropPhotoOf(equipment, { listed });
    onMachine(equipment, { photo: undefined, photoAt: undefined });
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

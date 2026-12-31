// Adding a machine, whichever screen asks: from the list or as typed, sharing it at once, and taking it back - core/data/machine-add.js

import { AppState } from '../utils/app-state.js';
import { composeEquipmentName } from '../utils/equipment-name.js';
import { exercisesForGear, suggestExercisesForMachine } from '../features/machine-exercise-matcher.js';
import { listedRef, MACHINE_TYPES } from '../features/machine-finds.js';
import { inferEquipmentType } from './catalog-search.js';
import { augmentStaticCatalog, resolveCatalogRef } from './equipment-catalog-firestore.js';
import { EQUIPMENT_CATALOG } from './equipment-catalog.js';
import { catalogExercises } from './equipment-catalog-helpers.js';
import { suggestedBaseWeight } from './equipment-create.js';
import { FirebaseWorkoutManager } from './firebase-workout-manager.js';
import { dropPhotoOf, removePhoto } from './machine-photos-data.js';
import { shareAdded, takeBackAdded } from './shared-gyms-data.js';

let builtIn = null;
/** The big list: the loaded one, or the one the app came with until then. */
export function catalogNow() {
    if (AppState.equipmentCatalog) return AppState.equipmentCatalog;
    builtIn ||= augmentStaticCatalog(EQUIPMENT_CATALOG);
    return builtIn;
}

const manager = () => new FirebaseWorkoutManager(AppState);
/** Everything they have, read once. */
async function owned() {
    if (!AppState._cachedEquipment) AppState._cachedEquipment = await manager().getUserEquipment();
    return AppState._cachedEquipment;
}

/** What a machine is for: what the list says, else a careful guess from its name. */
export function suggestMachineExercises(name, type, machine = null) {
    const names = (AppState.exerciseDatabase || []).map((ex) => ex.name || ex.machine).filter(Boolean);
    const known = catalogExercises(machine, names);
    return known.length ? known : suggestExercisesForMachine(name, exercisesForGear(AppState.exerciseDatabase, { name, type }));
}

/** What a listed machine is used for: what the list says, or what its catalog entry does. */
export const exercisesOfListing = (l) => l.exercises
    || suggestMachineExercises(l.name, l.loads, resolveCatalogRef(l.catalogRef, catalogNow())?.machine || null);

/** Its place in the machine list when that's certain, else ''. */
export const refOf = (m) => listedRef(m, catalogNow());

/** @returns {Promise<{equipment, isNew, newHere, gym}|null>} newHere: this put it at the gym */
async function add(name, fields, gym) {
    const before = await owned();
    const had = new Set(before.map((e) => e.id));
    const wasHere = new Set(before.filter((e) => (e.locations || []).includes(gym)).map((e) => e.id));
    const equipment = await manager().getOrCreateEquipment(name, { ...fields, ...(gym ? { locations: [gym] } : {}), knownEquipment: before });
    if (!equipment) return null;
    const added = { equipment, isNew: !had.has(equipment.id), newHere: !!gym && !wasHere.has(equipment.id), gym };
    if (added.newHere) added.shared = shareAdded(equipment, gym);
    return added;
}

/**
 * A machine from the list.
 * @param {string} catalogRef
 * @param {{gym?: string|null, exerciseTypes?: string[], lb?: number|null, unit?: string}} [o]
 *   lb: what the label says, when that isn't what the list says
 */
export async function addFromList(catalogRef, { gym = null, exerciseTypes = [], lb = null, unit = 'lbs' } = {}) {
    const hit = resolveCatalogRef(catalogRef, catalogNow());
    if (!hit) return null;
    const { brand, line, machine } = hit;
    const type = machine.type || line.type || 'Other';
    const own = lb > 0;
    return add(composeEquipmentName({ brand: brand.name, line: line.name, function: machine.name }), {
        brand: brand.name, line: line.name, function: machine.name, equipmentType: type, catalogRef,
        baseWeight: own ? lb : suggestedBaseWeight(type, unit), baseWeightUnit: unit, baseWeightSaid: own,
        ...(exerciseTypes.length ? { exerciseTypes } : {}),
        // Linked exercises are what makes a workout offer it.
        suggestedExercises: suggestMachineExercises(machine.name, type, machine),
        sameCatalogMachineAt: gym,
    }, gym);
}

/** What `type` a typed machine gets: what they tapped, else what its name says. */
export function typeOf(name, picked) {
    const guess = inferEquipmentType(name);
    if (!picked) return guess;
    return picked === 'Other' && !MACHINE_TYPES.includes(guess) ? guess : picked;
}

/**
 * A machine as it was typed.
 * @param {{name: string, maker?: string, type?: string|null, lb?: number|null, unit?: string, gym?: string|null,
 *   exerciseTypes?: string[], unsure?: boolean}} o - unsure: they saw the ones it could be, and it stays a question
 */
export function addTyped({ name, maker = '', type = null, lb = null, unit = 'lbs', gym = null, exerciseTypes = [], unsure = false }) {
    const equipmentType = typeOf(name, type);
    return add(maker ? composeEquipmentName({ brand: maker, function: name }) : name, {
        ...(maker ? { brand: maker, function: name } : {}),
        equipmentType, baseWeight: lb > 0 ? lb : suggestedBaseWeight(equipmentType, unit), baseWeightUnit: unit, preferredUnit: unit,
        ...(exerciseTypes.length ? { exerciseTypes } : {}),
        ...(unsure ? { findsNo: ['unsure'] } : {}),
    }, gym);
}

/** One of their own, now at this gym too. */
export async function addOwned(equipment, gym) {
    await owned();
    const cached = AppState._cachedEquipment.find((e) => e.id === equipment.id) || equipment;
    if ((cached.locations || []).includes(gym)) return { equipment: cached, isNew: false, newHere: false, gym };
    await manager().addLocationToEquipment(cached.id, gym);
    const locations = [...new Set([...(cached.locations || []), gym])];
    const now = (AppState._cachedEquipment || []).find((e) => e.id === cached.id);
    for (const e of [cached, now]) if (e) Object.assign(e, { locations, locationIds: manager()._deriveLocationIds(locations) });
    return { equipment: now || cached, isNew: false, newHere: true, gym, shared: shareAdded(cached, gym) };
}

/** One somebody else put on a shared gym's list. In the big list or not. */
export function addFromGymList(l, gym, exercises = []) {
    if (resolveCatalogRef(l.catalogRef, catalogNow())) return addFromList(l.catalogRef, { gym });
    const type = l.loads || 'Other';
    return add(composeEquipmentName({ brand: l.maker, line: l.line, function: l.name }), {
        brand: l.maker, line: l.line || null, function: l.name, model: l.model || null, equipmentType: type,
        baseWeight: suggestedBaseWeight(type, 'lbs'), baseWeightUnit: 'lbs', exerciseTypes: exercises, listedFor: exercises,
    }, gym);
}

/** Undo: gone from the shared list, and from theirs when it's new. One they had only leaves this gym. */
export async function undoAdded({ equipment, isNew, newHere, gym, photoSaved = null }) {
    // A photo still on its way is let in first, so it can't turn up after this.
    if (await photoSaved) await (isNew ? dropPhotoOf : removePhoto)(equipment, { listed: true });
    if (newHere) await takeBackAdded(equipment, gym);
    if (isNew) {
        const rest = (AppState._cachedEquipment || []).filter((e) => e.id !== equipment.id);
        await manager().deleteEquipment(equipment.id);
        AppState._cachedEquipment = rest;
    } else if (newHere) {
        const locations = (equipment.locations || []).filter((l) => l !== gym);
        const locationIds = manager()._deriveLocationIds(locations);
        await manager().updateEquipment(equipment.id, { locations, locationIds });
        const cached = (AppState._cachedEquipment || []).find((e) => e.id === equipment.id);
        for (const e of [equipment, cached]) if (e) Object.assign(e, { locations, locationIds });
    }
}

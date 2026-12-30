// Location UI Module - core/location-ui.js
// Handles location management UI - uses Firebase locations

import { isHomeGym } from './shared-gyms.js';
import { machinesListed, onlyYouSee } from './gym-list.js';
import { machinesAtGym } from './machines-list.js';
import { sharedMachinesAt } from '../data/shared-gyms-data.js';
import { Config } from '../utils/config.js';
import { gymMap, pinchToZoom } from '../ui/gym-map.js';
import { openPlacePicker, phoneAt, pickedGym, pickedHTML, pickedPlace, placeFound } from '../ui/gym-place.js';
import { closeSheet } from '../ui/sheet.js';
import { showNotification, escapeHtml, escapeAttr, escapeJsArg } from '../ui/ui-helpers.js';
import { confirmSheet } from '../ui/confirm-sheet.js';
import { AppState } from '../utils/app-state.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { calculateDistance, getSessionLocation, setSessionLocation, findNearbyLocation } from './location-service.js';
import { once } from '../ui/busy.js';
import { navigateBack } from '../ui/navigation.js';
import { EQUIPMENT_LEVELS, LEVEL_LABELS, gymLevel } from './gym-profile.js';
import { addTheRest, askIfListed, askToShare, isShared, linkToListed, nameForListed, sharingStatus, stopSharing, takeOffLists } from '../ui/shared-gym-ui.js';

let workoutManager = null;
let cachedLocations = [];
let currentLocationName = null;

const ADD_GYM = 'add-gym-sheet';
const MOVE_PIN = 'move-pin-sheet';

// Initialize workout manager
function getWorkoutManager() {
    if (!workoutManager) {
        workoutManager = new FirebaseWorkoutManager(AppState);
    }
    return workoutManager;
}

// ===================================================================
// GYM DETAILS (a gym's name, place and size; the list is Gyms & machines)
// ===================================================================

// Which gym's details the page shows. Kept, so Back from one of its machines
// comes back to it.
let detailsId = null;

/** "Gym details" on a gym in Gyms & machines. */
export function openGymDetails(locationId) {
    detailsId = locationId;
    window.navigateTo('gym-details');
}

/** The page itself, by route. A gym that's gone goes to the list. */
export async function showGymDetails() {
    const section = document.getElementById('location-management-section');
    if (!section) return;
    section.classList.remove('hidden');
    const title = section.querySelector('.page-header__title');
    if (title) title.textContent = 'Gym details';
    document.getElementById('location-management-list').innerHTML = '<div class="loading"><div class="spinner"></div></div>';

    await loadLocations();
    // A machine saved a moment ago clears the list this page counts from.
    if (!AppState._cachedEquipment) AppState._cachedEquipment = await getWorkoutManager().getUserEquipment();
    if (section.classList.contains('hidden')) return; // left while it loaded
    if (cachedLocations.some((l) => l.id === detailsId)) showLocationDetail(detailsId);
    else window.openGymsAndMachines({ replace: true });
}

/** The gym list shows a change made here. */
const gymsChanged = (opts) => window.refreshGymsPage?.(opts);

/** Deleted, with Undo still showing: the list leaves it out already. */
export const isGymBeingDeleted = (name) => _pendingLocationDelete?.name === name;

/**
 * Load locations from Firebase
 */
async function loadLocations() {
    try {
        const manager = getWorkoutManager();
        cachedLocations = await manager.getUserLocations();
        // Get current session location
        currentLocationName = getSessionLocation();
    } catch (error) {
        console.error('Error loading locations:', error);
        cachedLocations = [];
    }
}

const nameAndAdd = (name = '', add = 'Add gym') => `
    <div class="field">
        <label class="field-label" for="add-location-name-input">Your name for it</label>
        <input type="text" id="add-location-name-input" class="field-input" autocomplete="off" maxlength="80" value="${escapeAttr(name)}">
    </div>
    <button type="button" class="btn btn-primary btn-full" onclick="saveNewLocationFromModal()">${add}</button>`;

const stepButton = (step, text, kind = 'btn-text') => `<button type="button" class="btn ${kind} btn-full" data-step="${step}">${text}</button>`;

/** "Add a gym": tapped on the map, found by name, or a pin and a name for one that isn't there. */
export function detectAndAddLocation() {
    const nameTyped = () => document.getElementById('add-location-name-input')?.value.trim() || '';
    let typed = '';
    openPlacePicker({
        id: ADD_GYM,
        title: 'Add a gym',
        near: lastGymWithPlace(),
        add: true,
        footer(step, { gym, searched, failed }) {
            typed = nameTyped() || typed;
            if (step === 'look') return `<p class="place-hint">Tap your gym on the map, or search for it.</p>${stepButton('place', "It's not on the map", 'btn-secondary')}`;
            if (step === 'place') return `<p class="place-hint">Move the map until the pin is on the gym.</p>${stepButton('spot', 'Put the pin here', 'btn-primary')}${stepButton('look', 'Back to the gyms')}`;
            if (step === 'spot') return nameAndAdd(typed) + (failed ? '' : stepButton('place', 'Move the pin'));
            if (gym.listed) return `${pickedHTML(gym)}<button type="button" class="btn btn-primary btn-full" onclick="saveNewLocationFromModal()">Use this gym</button>`;
            // Their own words, not Apple's: its names may be shown, not saved.
            return pickedHTML(gym) + nameAndAdd(typed || searched, 'Add this gym');
        },
    });
}

/** Where to start the map when the phone can't say where it is. */
const lastGymWithPlace = () => [...(cachedLocations.length ? cachedLocations : AppState._cachedLocations || [])].filter((l) => l.latitude && l.longitude)
    .sort((a, b) => String(b.lastVisit || '').localeCompare(String(a.lastVisit || '')))[0] || null;

/** "Move the pin" on a gym's page. */
export const moveGymPin = (locationId) => openGymOnMap(locationId, 'place');

/** The big map of one gym. Looking at it can't move the pin: that takes the button. */
function openGymOnMap(locationId, start) {
    const gym = cachedLocations.find((l) => l.id === locationId);
    if (!gym) return;
    const known = gym.latitude || gym.placeId;
    openPlacePicker({
        id: MOVE_PIN,
        title: known ? gym.name : `Where is ${gym.name}?`,
        start,
        at: gym.latitude && gym.longitude ? { latitude: gym.latitude, longitude: gym.longitude } : null,
        footer: (step) => (step === 'look'
            ? stepButton('place', 'Move the pin', 'btn-secondary')
            : `<p class="place-hint">Move the map until the pin is on the gym.</p><button type="button" class="btn btn-primary btn-full" onclick="saveGymPin('${escapeJsArg(locationId)}')">Save this spot</button>`),
        near: lastGymWithPlace(),
        place: gym.latitude ? null : gym.placeId,
    });
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export const saveGymPin = (locationId) => once('gym-pin', () => saveGymPinNow(locationId));

async function saveGymPinNow(locationId) {
    const gym = cachedLocations.find((l) => l.id === locationId);
    const spot = pickedPlace();
    if (!gym) return;
    if (!spot) {
        showNotification(gym.placeId && !gym.latitude ? 'Drag the map until the pin is on the door, then save' : 'Zoom in and put the pin on the gym first', 'warning');
        return;
    }
    // The default radius again: the old one belonged to the old spot. Far from
    // there it's another town too, which the gym list looks up by itself.
    const place = { latitude: spot.latitude, longitude: spot.longitude, radius: null };
    const apart = gym.latitude ? calculateDistance(gym.latitude, gym.longitude, spot.latitude, spot.longitude) : null;
    if (apart === null || apart > 3000) Object.assign(place, { address: null, cityState: null });
    if (apart > 500) place.placeId = null; // another building than the one they found by name
    try {
        await getWorkoutManager().updateLocation(locationId, place);
        Object.assign(gym, place);
        closeSheet(MOVE_PIN);
        showNotification('Pin saved', 'success');
        if (detailsId === locationId) showLocationDetail(locationId);
        gymsChanged();
    } catch (error) {
        console.error('❌ Moving the pin failed:', error);
        showNotification("Couldn't move the pin — try again", 'error');
    }
}

/**
 * Save new location from modal
 */
/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function saveNewLocationFromModal(...args) {
    return once('gym-save', () => saveNewLocationFromModalNow(...args));
}

async function saveNewLocationFromModalNow() {
    const found = pickedGym();
    const input = document.getElementById('add-location-name-input');
    const locationName = found?.listed ? found.listed.name : input?.value?.trim();

    if (!locationName) {
        showNotification('Add a gym name', 'warning');
        return;
    }

    // Check if name already exists
    await loadLocations();
    if (!found?.listed && cachedLocations.some((loc) => loc.name.toLowerCase() === locationName.toLowerCase())) {
        showNotification('You already have a gym with that name', 'warning');
        return;
    }

    // Where the pin is. No map and no position: saved without a place, which the
    // first workout there fills in.
    // A shared gym has the place people gave it. One from Apple's search gets the
    // phone's, if it's there: Apple's own position may be shown but not saved.
    const coords = found?.listed || pickedPlace() || (found ? await phoneAt(found) : await placeFound());
    const spot = coords || found;

    // Same-spot guard: creating a second gym
    // inside an existing gym's radius splits equipment and history.
    const nearby = findNearbyLocation(cachedLocations, spot);
    if (nearby) {
        const useExisting = await confirmSheet({
            title: `You already saved ${nearby.name} here`,
            message: 'A second gym at the same place splits your machines and history between the two.',
            confirmLabel: `Use ${nearby.name}`,
            cancelLabel: 'Add another',
        });
        if (useExisting) {
            closeSheet(ADD_GYM);
            showNotification(`Using ${nearby.name}`, 'success');
            return;
        }
    }

    // One that other people already listed here? Asked before anything is saved.
    const listed = found?.listed ? { gym: found.listed, asked: true } : await askIfListed({ name: locationName, latitude: spot?.latitude, longitude: spot?.longitude });
    if (!listed) return; // closed without choosing: back to what they typed
    const name = (listed.gym && nameForListed(listed.gym, cachedLocations.map((l) => l.name))) || locationName;

    try {
        // Save location with or without GPS
        const manager = getWorkoutManager();
        const saved = await manager.saveLocation({
            name,
            latitude: (coords || listed.gym)?.latitude || null,
            longitude: (coords || listed.gym)?.longitude || null,
            placeId: found?.placeId || null,
            radius: 150,
            visitCount: 0,
        });

        closeSheet(ADD_GYM);
        await loadLocations();
        const gym = cachedLocations.find((l) => l.id === (saved?.id || saved));
        if (gym && listed.gym) {
            // Not linked is fine: it's saved, private, and can be shared from its details.
            await linkToListed(gym, listed.gym).catch((error) => console.error('❌ Linking a gym failed:', error));
            // Straight to its machines: that's what they said yes to.
            if (await gymsChanged()) window.openGymDetail?.(gym.id);
            showNotification(`Added ${name}`, 'success');
            return;
        }
        gymsChanged({ look: true });
        showNotification(!coords && found ? `Added ${name}. Pick it at your first workout there, and Big Surf knows it from then on` : listed.asked ? `Added ${name}. Only you can see it` : `Added ${name}`, 'success', !coords && found ? 5000 : undefined);
        if (gym && coords && !listed.asked) askToShare(gym, { onDone: gymsChanged });
    } catch (error) {
        console.error('Error adding location:', error);
        showNotification("Couldn't add the gym — try again", 'error');
    }
}

/**
 * One gym's details: name, map, size, what's there, its machines.
 */
export function showLocationDetail(locationId) {
    const location = cachedLocations.find(loc => loc.id === locationId);
    if (!location) return;

    const container = document.getElementById('location-management-list');
    const section = document.getElementById('location-management-section');
    const title = section?.querySelector('.page-header__title');
    if (title) title.textContent = location.name;

    const hasGPS = location.latitude && location.longitude;
    const onMap = hasGPS || !!location.placeId;
    const address = location.cityState || location.address || (onMap ? 'On the map' : 'Not on the map yet');

    // Find equipment at this location
    const locationEquip = machinesAtGym(AppState._cachedEquipment || [], location);

    container.innerHTML = `
        <!-- Name -->
        <div class="field">
            <div class="field-label">Name</div>
            <input class="field-input" id="loc-detail-name" value="${escapeAttr(location.name)}">
        </div>

        <!-- Map card -->
        <div class="gym-place">
            <div class="gym-place__map" id="gym-place-map"><i class="fas fa-map-marker-alt" aria-hidden="true"></i></div>
            <div class="gym-place__foot">
                <p class="gym-place__town">${escapeHtml(address)}</p>
                <div class="gym-place__do">
                    ${onMap ? `<a class="btn btn-text" href="${escapeAttr(directionsTo(location))}" target="_blank" rel="noopener">Directions</a>` : ''}
                    <button type="button" class="btn btn-text" onclick="moveGymPin('${escapeJsArg(locationId)}')">${onMap ? 'Move the pin' : 'Put it on the map'}</button>
                </div>
            </div>
        </div>

        <!-- TP-7 b — what kind of gym: the plan assumes its basic gear without mapping it -->
        <div class="field">
            <div class="field-label">Size of this gym</div>
            <div class="loc-radius-chips">
                ${EQUIPMENT_LEVELS.map(lv => `<div class="chip ${gymLevel(location, locationEquip.length) === lv ? 'active' : ''}" onclick="updateLocationLevel('${escapeJsArg(locationId)}', '${lv}')">${escapeHtml(LEVEL_LABELS[lv])}</div>`).join('')}
            </div>
            <p class="loc-level-hint">Dumbbells, cables and the usual machines count as here without adding them. Your plan suggests exercises on them and you pick the machine when you get there.</p>
            ${isHomeGym(location) ? '<p class="loc-level-hint">Home gyms stay private. Only you can see this one.</p>' : ''}
        </div>
        <div class="field">
            <div class="field-label">What's here (optional)</div>
            <input class="field-input" id="loc-detail-note" maxlength="200" placeholder="Two cable stacks, a full rack, no leg curl…" value="${escapeAttr(location.equipmentNote || '')}">
        </div>

        ${sharingHTML(location)}

        <!-- Equipment at this location -->
        <div id="loc-machines">${machinesHereHTML(location, locationEquip)}</div>

        <!-- Delete -->
        <div class="danger-action-row">
            <button class="btn btn-danger" onclick="deleteLocation('${escapeJsArg(locationId)}')">
                <i class="fas fa-trash"></i> Delete gym
            </button>
        </div>
    `;

    showSharedMachines(location, locationEquip);

    // TP-7 b — the note the coach reads when it plans for this gym
    const noteInput = document.getElementById('loc-detail-note');
    noteInput?.addEventListener('change', async () => {
        const note = noteInput.value.trim().slice(0, 200);
        try {
            await getWorkoutManager().updateLocation(locationId, { equipmentNote: note });
            location.equipmentNote = note;
            showNotification('Saved', 'success', 1000);
        } catch (e) {
            console.error('❌ Gym note save failed:', e);
            showNotification("Couldn't save the note — try again", 'error');
        }
    });

    // Save name on change
    const nameInput = document.getElementById('loc-detail-name');
    if (nameInput) {
        nameInput.addEventListener('change', async () => {
            const newName = nameInput.value.trim();
            if (newName && newName !== location.name) {
                try {
                    const manager = getWorkoutManager();
                    await manager.updateLocation(locationId, { name: newName });
                    if (currentLocationName === location.name) {
                        setSessionLocation(newName);
                        currentLocationName = newName;
                    }
                    await loadLocations();
                    showNotification(`Renamed to ${newName}`, 'success', 1500);
                } catch (e) {
                    console.error('Error renaming location:', e);
                }
            }
        });
    }

    // Two fingers zoom it, a tap opens the big one. The circle is the area where the
    // app takes you to be at this gym.
    if (onMap) {
        const host = document.getElementById('gym-place-map');
        const span = 0.0055;
        const at = hasGPS ? { latitude: location.latitude, longitude: location.longitude, span } : null;
        const map = gymMap(host, { ...(at || { span }), still: true, ...(at ? { radius: location.radius || 150 } : {}), place: location.placeId || null, address: !isHomeGym(location) }, {
            // Looked up each time: Apple's address may be shown here, not saved.
            onPlace(place) {
                if (place.address && document.contains(host)) container.querySelector('.gym-place__town').textContent = place.address;
                if (!at) pinchToZoom(host, map, { latitude: place.latitude, longitude: place.longitude, span });
            },
        });
        if (at) pinchToZoom(host, map, at);
        host.addEventListener('click', () => openGymOnMap(locationId, at ? 'look' : 'place'));
    }
}

/** Opens Apple Maps: the app on an iPhone, its website elsewhere. */
const directionsTo = (gym) => `https://maps.apple.com/directions?${new URLSearchParams({
    destination: gym.latitude ? `${gym.latitude},${gym.longitude}` : gym.name,
    ...(gym.placeId ? { 'destination-place-id': gym.placeId } : {}),
})}`;

/** Who can see this gym, and the way to change it. */
const onSharedList = (gym) => Config.SHARED_GYMS_ENABLED && !!gym.sharedGymId;

/** What each of your machines that others don't see is waiting for. */
const ONLY_YOU = {
    copied: "Copied from another gym. It goes on the list once you use it here",
    unnamed: "It needs a maker and a name others would know",
    waiting: "It isn't on the list yet",
};

const machineRowHTML = (eq, note = '') => `
    <div class="row-card row-card--static link-row">
        <div class="link-row-info">${escapeHtml(eq.name)}${note ? `<div class="srow-desc">${escapeHtml(note)}</div>` : ''}</div>
        <button class="link-row-action" onclick="viewGymMachine('${escapeJsArg(eq.id)}')">View</button>
    </div>`;

/** Its page is part of Gyms & machines, so that has to open first. */
export async function viewGymMachine(equipmentId) {
    (await import('../ui/equipment-library-ui.js')).setPendingEquipmentDetail(equipmentId);
    window.navigateTo('equipment-library', { forward: true });
}
if (typeof window !== 'undefined') window.viewGymMachine = viewGymMachine;

const machineListHTML = (rows) => (rows.length ? `<div class="group">${rows.join('')}</div>` : '');

/**
 * The machines on a gym's details. At a shared gym that's what others listed too,
 * the same number as on its own page, and a way there.
 * @param {object[]|null} listings - the shared list, null until it's read
 */
function machinesHereHTML(gym, mine, listings = null, failed = false) {
    const head = (n) => `<div class="sec-head"><h4>Machines here <span class="count">${n}</span></h4></div>`;
    if (!onSharedList(gym)) {
        return head(mine.length) + (machineListHTML(mine.map((eq) => machineRowHTML(eq)))
            || '<div class="loc-equip-empty">No machines saved here yet — they\'re added as you log sets at this gym.</div>');
    }
    if (!listings) return head(mine.length || '') + `<div class="loc-equip-empty">${failed ? "Couldn't load the list others see. Open this page again to try." : 'Getting its machines…'}</div>`;

    const n = machinesListed(mine, listings, { hidden: gym.hiddenMachines, exercisesOf: () => [] }).length;
    const alone = gym.shared === true ? onlyYouSee(mine, listings, gym.id) : [];
    const ready = alone.filter((a) => a.why === 'waiting').length;
    return head(n) + `
        ${n ? `<button type="button" class="btn btn-secondary btn-full" onclick="openGymMachines('${escapeJsArg(gym.id)}')">See ${n === 1 ? 'the machine' : `all ${n} machines`}</button>`
        : '<div class="loc-equip-empty">Nobody has added a machine here yet. The ones you log sets on join the list.</div>'}
        ${alone.length ? `
        <p class="loc-level-hint">Others see ${mine.length - alone.length} of your ${mine.length} machine${mine.length === 1 ? '' : 's'} here.</p>
        ${ready ? `<button type="button" class="btn btn-secondary btn-small loc-share" onclick="addGymMachines('${escapeJsArg(gym.id)}')">Add ${ready} to the shared list</button>` : ''}
        <details class="block-rationale__more"><summary>The ${alone.length} only you see</summary>
            ${machineListHTML(alone.map(({ machine, why }) => machineRowHTML(machine, ONLY_YOU[why])))}
        </details>` : ''}`;
}

/** The shared list arrives after the page. */
async function showSharedMachines(gym, mine) {
    if (!onSharedList(gym)) return;
    const listings = await sharedMachinesAt(gym.sharedGymId).catch((error) => {
        console.error('❌ Shared list failed to load:', error);
        return null;
    });
    const place = document.getElementById('loc-machines');
    if (place && detailsId === gym.id) place.innerHTML = machinesHereHTML(gym, mine, listings, !listings);
}

export async function addGymMachines(locationId) {
    const gym = cachedLocations.find((l) => l.id === locationId);
    if (gym && await addTheRest(gym)) showLocationDetail(locationId);
}

function sharingHTML(gym) {
    const status = sharingStatus(gym);
    if (!status) return '';
    const button = { share: 'Share its machines', stop: 'Stop sharing' }[status.action];
    return `
        <div class="field">
            <div class="field-label">Who can see it</div>
            <p class="loc-level-hint">${escapeHtml(status.text)}</p>
            ${button ? `<button type="button" class="btn btn-secondary btn-small loc-share" onclick="changeGymSharing('${escapeJsArg(gym.id)}')">${button}</button>` : ''}
        </div>`;
}

export async function changeGymSharing(locationId) {
    const gym = cachedLocations.find((l) => l.id === locationId);
    if (!gym) return;
    const repaint = () => {
        // The list may have been read again meanwhile: keep what was just chosen.
        const now = cachedLocations.find((l) => l.id === locationId);
        if (now && now !== gym) for (const k of ['shared', 'sharedGymId', 'shareState', 'leaving']) now[k] = gym[k];
        if (now && detailsId === locationId) showLocationDetail(locationId);
    };
    if (sharingStatus(gym)?.action === 'stop') {
        const stopping = stopSharing(gym);
        repaint(); // says it's working, with nothing to tap twice
        await stopping;
        repaint();
    } else {
        await askToShare(gym, { onDone: repaint });
    }
}
if (typeof window !== 'undefined') window.changeGymSharing = changeGymSharing;

/** TP-7 b — set what kind of gym this is (big / regular / hotel / home). */
export async function updateLocationLevel(locationId, level) {
    if (!EQUIPMENT_LEVELS.includes(level)) return;
    try {
        // A gym that turns out to be a home comes off the shared lists.
        const gym = cachedLocations.find((l) => l.id === locationId);
        if (level === 'home' && isShared(gym) && !(await stopSharing(gym))) return;
        const changes = { equipmentLevel: level };
        await getWorkoutManager().updateLocation(locationId, changes);
        for (const list of [cachedLocations, AppState._cachedLocations || []]) {
            const loc = list.find(l => l.id === locationId);
            if (loc) Object.assign(loc, changes);
        }
        showLocationDetail(locationId);
    } catch (error) {
        console.error('❌ Gym size save failed:', error);
        showNotification("Couldn't save that — try again", 'error');
    }
}
if (typeof window !== 'undefined') window.updateLocationLevel = updateLocationLevel;

/**
 * Delete a location
 */
export async function deleteLocation(locationId) {
    const location = cachedLocations.find((loc) => loc.id === locationId);
    if (!location) return;

    if (location.name === currentLocationName) {
        showNotification("You're at this gym now — pick another first, then delete this one", 'warning');
        return;
    }

    const confirmed = await confirmSheet({
        title: `Delete "${location.name}"?`,
        message: `${isShared(location) ? 'This also stops sharing it. It comes off the shared list, unless others have added to it. ' : ''}Its machines stay in your list, and your past workouts don’t change.`,
        confirmLabel: 'Delete gym',
        cancelLabel: 'Keep gym',
        destructive: true,
    });
    if (!confirmed) {
        return;
    }

    // Soft-delete: hide locally + offer Undo while the toast is up, before
    // hitting Firestore. Accidental deletes (the Bellagio incident) are
    // recoverable with one tap. We re-render immediately so the row
    // disappears from the list while the timer runs.
    const removedSnapshot = { ...location };
    const removedIndex = cachedLocations.findIndex((l) => l.id === locationId);
    cachedLocations = cachedLocations.filter((l) => l.id !== locationId);
    deleteWithUndo(removedSnapshot, removedIndex);
    navigateBack();
}

// Track the pending delete so the undo button can intercept before the
// Firestore write fires.
let _pendingLocationDelete = null;
const UNDO_MS = 8500; // the toast with its Undo is up for 8 s, plus its fade

/** Signing out: a deleted gym that still has its Undo is deleted now. */
export async function finishGymDelete() {
    if (!_pendingLocationDelete) return;
    clearTimeout(_pendingLocationDelete.timeoutId);
    await _pendingLocationDelete.commit();
}

function deleteWithUndo(location, originalIndex) {
    // Only the most recent delete can be undone. The EARLIER
    // pending delete must still happen: flush it now (fire-and-forget),
    // otherwise deleting gym A then gym B right after silently dropped A's
    // Firestore delete and A reappeared on next load.
    if (_pendingLocationDelete) {
        clearTimeout(_pendingLocationDelete.timeoutId);
        _pendingLocationDelete.commit();
    }

    // Settled-flag lifecycle: exactly one of commit (Firestore delete) or
    // cancel (undo) runs, no matter how timers and taps interleave.
    const pending = {
        id: location.id,
        name: location.name,
        settled: false,
        timeoutId: null,
        commit: async () => {
            if (pending.settled) return;
            pending.settled = true;
            let sharedStill = isShared(location);
            try {
                const manager = getWorkoutManager();
                // First: once the gym is gone there is nothing left to stop sharing with.
                if (sharedStill) await takeOffLists(location);
                sharedStill = false;
                await manager.deleteLocation(location.id);
                if (_pendingLocationDelete === pending) _pendingLocationDelete = null;
                gymsChanged();
            } catch (err) {
                console.error('Error deleting location after undo window:', err);
                // Restore on failure so the user doesn't lose data silently.
                // (deleteLocation strips equipment BEFORE deleting the doc, so
                // a failure here means the gym doc still exists — honest.)
                const restore = { ...location };
                const insertAt = Math.min(originalIndex, cachedLocations.length);
                cachedLocations.splice(insertAt, 0, restore);
                if (_pendingLocationDelete === pending) _pendingLocationDelete = null;
                gymsChanged();
                showNotification(sharedStill ? "Couldn't stop sharing the gym, so it's back. Try again with a signal" : "Couldn't delete the gym — it's back", 'error');
            }
        },
        cancel: () => {
            if (pending.settled) return false; // commit already ran — undo is too late
            pending.settled = true;
            clearTimeout(pending.timeoutId);
            if (_pendingLocationDelete === pending) _pendingLocationDelete = null;
            return true;
        },
    };
    pending.timeoutId = setTimeout(pending.commit, UNDO_MS);
    _pendingLocationDelete = pending;

    showNotification(`${location.name} deleted`, 'success', null, {
        label: 'Undo',
        onClick: () => {
            // The delete already went out: don't pretend it was undone.
            if (!pending.cancel()) return;
            cachedLocations.splice(Math.min(originalIndex, cachedLocations.length), 0, location);
            gymsChanged();
        },
    });
}

// Location UI Module - core/location-ui.js
// Handles location management UI - uses Firebase locations

import { hasPlace, isHomeGym } from './shared-gyms.js';
import { machinesListed, onlyYouSee } from './gym-list.js';
import { exerciseSorter, groupMachines, machinesAtGym } from './machines-list.js';
import { exercisesOfListing, refOf } from '../data/machine-add.js';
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
import { addTheRest, askIfListed, askToShare, askWhichPrivate, isShared, leaveListed, linkToListed, nameForListed, sharingStatus, stopSharing, tellPlace } from '../ui/shared-gym-ui.js';

let workoutManager = null;
let cachedLocations = [];
let currentLocationName = null;

const MOVE_PIN = 'move-pin-sheet';
const SAVE = 'saveNewLocationFromModal()';

// Initialize workout manager
function getWorkoutManager() {
    if (!workoutManager) {
        workoutManager = new FirebaseWorkoutManager(AppState);
    }
    return workoutManager;
}

// ===================================================================
// GYM DETAILS (a gym's name, place and size; the list is the Gyms tab)
// ===================================================================

// Which gym's details the page shows. Kept, so Back from one of its machines
// comes back to it.
let detailsId = null;

/** A gym's own page, from the Gyms tab. */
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
    else window.navigateTo('gyms', { replace: true });
}

/** The gym list shows a change made here. */
const gymsChanged = () => { window.drawGymsPage?.(); return window.refreshGymsPage?.(); };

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

const nameAndAdd = (name = '', add = 'Add gym', save = SAVE) => `
    <div class="field">
        <label class="field-label" for="add-location-name-input">Your name for it</label>
        <input type="text" id="add-location-name-input" class="field-input" autocomplete="off" maxlength="80" value="${escapeAttr(name)}">
    </div>
    <button type="button" class="btn btn-primary btn-full" onclick="${save}">${add}</button>`;

const stepButton = (step, text, kind = 'btn-text') => `<button type="button" class="btn ${kind} btn-full" data-step="${step}">${text}</button>`;

/**
 * What's under the map on the Gyms tab once they picked a gym there, or are putting a pin down for one that isn't on it.
 * @param {{atIt?: boolean}} [o] - atIt: a workout there has started, and this is where they say which gym it is
 * @returns {(step: string, about: object) => string} for placeMap(), in gym-place.js. It keeps the name they typed from step to step.
 */
export function addGymFooter({ atIt = false } = {}) {
    const save = atIt ? 'awSaveGymHere()' : SAVE;
    const nameTyped = () => document.getElementById('add-location-name-input')?.value.trim() || '';
    let typed = '';
    return (step, { gym, searched, failed }) => {
        typed = nameTyped() || typed;
        const back = stepButton('look', atIt ? 'Another gym' : 'Back to your gyms');
        if (step === 'place') return `<p class="place-hint">Move the map until the pin is on the gym.</p>${stepButton('spot', 'Put the pin here', 'btn-primary')}${back}`;
        if (step === 'spot') return nameAndAdd(typed, 'Add gym', save) + (failed ? atIt ? '' : back : stepButton('place', 'Move the pin'));
        if (gym.listed) {
            return `${pickedHTML(gym)}<button type="button" class="btn btn-primary btn-full" onclick="${save}">${atIt ? "Yes, I'm here" : 'Add to my gyms'}</button>
                ${gym.listed.count && !atIt ? '<button type="button" class="btn btn-secondary btn-full" onclick="peekAtGym()">See its machines</button>' : ''}${back}`;
        }
        // Their own words, not Apple's: its names may be shown, not saved.
        return pickedHTML(gym) + nameAndAdd(typed || searched, atIt ? "Yes, I'm here" : 'Add this gym', save) + back;
    };
}

/** Where to start the map when the phone can't say where it is. */
export const gymToStartAt = () => [...(cachedLocations.length ? cachedLocations : AppState._cachedLocations || [])].filter((l) => l.latitude && l.longitude)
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
        near: gymToStartAt(),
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
    const place = { latitude: spot.latitude, longitude: spot.longitude, radius: null, placeChecked: null };
    const apart = gym.latitude ? calculateDistance(gym.latitude, gym.longitude, spot.latitude, spot.longitude) : null;
    if (apart === null || apart > 3000) Object.assign(place, { address: null, cityState: null });
    if (apart > 500) place.placeId = null; // another building than the one they found by name
    try {
        await getWorkoutManager().updateLocation(locationId, place);
        Object.assign(gym, place);
        closeSheet(MOVE_PIN);
        showNotification('Pin saved', 'success');
        tellPlace(gym);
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

/** One from the shared list becomes one of theirs. spot: where the phone is there, for one that has no position yet. @returns {Promise<object>} the saved gym */
export async function addListedGym(listed, { placeId = null, name = null, spot = null } = {}) {
    await loadLocations();
    const had = cachedLocations.find((l) => l.sharedGymId === listed.id);
    if (had) return had;
    const at = hasPlace(listed) ? listed : spot;
    const saved = await getWorkoutManager().saveLocation({
        name: name || nameForListed(listed, cachedLocations.map((l) => l.name)) || listed.name,
        latitude: at?.latitude, longitude: at?.longitude, placeId: placeId || listed.placeId, radius: 150, visitCount: 0,
    });
    await loadLocations();
    const gym = cachedLocations.find((l) => l.id === (saved?.id || saved));
    if (!gym) throw new Error('The gym was not saved');
    // Not linked is fine: it's saved, private, and can be shared from its details.
    await linkToListed(gym, listed).catch((error) => console.error('❌ Linking a gym failed:', error));
    if (!hasPlace(listed)) tellPlace(gym);
    return gym;
}

/** onSaved: what to do with the gym, new or found. here: where they said they are, when the phone can't say better now. */
async function saveNewLocationFromModalNow({ here = null, onSaved = (gym) => openGymDetails(gym.id) } = {}) {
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
    const isHere = here && (!found || calculateDistance(here.latitude, here.longitude, found.latitude, found.longitude) <= 1000);
    const coords = (hasPlace(found?.listed) && found.listed) || pickedPlace() || (found ? await phoneAt(found) : await placeFound()) || (isHere ? here : null);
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
            await onSaved(nearby);
            return;
        }
    }

    // One that other people already listed here? Asked before anything is saved.
    const listed = found?.listed ? { gym: found.listed, asked: true } : await askIfListed({ name: locationName, latitude: spot?.latitude, longitude: spot?.longitude, placeId: found?.placeId });
    if (!listed) return; // closed without choosing: back to what they typed
    const name = (listed.gym && nameForListed(listed.gym, cachedLocations.map((l) => l.name))) || locationName;

    try {
        if (listed.gym) {
            await onSaved(await addListedGym(listed.gym, { placeId: found?.placeId, name, spot: coords }));
            showNotification(`Added ${name}`, 'success');
            return;
        }
        // Save location with or without GPS
        const manager = getWorkoutManager();
        const saved = await manager.saveLocation({
            name,
            latitude: coords?.latitude || null,
            longitude: coords?.longitude || null,
            placeId: found?.placeId || null,
            radius: 150,
            visitCount: 0,
        });

        await loadLocations();
        const gym = cachedLocations.find((l) => l.id === (saved?.id || saved));
        // By default its own page: its machines are one tap from there.
        if (gym) await onSaved(gym);
        showNotification(!coords && found ? `Added ${name}. Pick it at your first workout there, and Big Surf knows it from then on` : listed.asked ? `Added ${name}. Only you can see it` : `Added ${name}`, 'success', !coords && found ? 5000 : undefined);
        if (gym && (coords || gym.placeId) && !listed.asked) askToShare(gym, { at: found, onDone: () => { if (detailsId === gym.id && document.getElementById('gym-place-map')) showGymDetails(); } });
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

    const level = gymLevel(location, locationEquip.length);
    container.innerHTML = `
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

        <div id="loc-machines">${machinesHereHTML(location, locationEquip)}</div>

        <h2 class="group-label">About this gym</h2>
        <div class="group">
            ${aboutRow('Name', location.name, `<input class="field-input" id="loc-detail-name" aria-label="Name" value="${escapeAttr(location.name)}">`)}
            ${aboutRow('Size', LEVEL_LABELS[level] || 'Not set', `
                <div class="loc-radius-chips">
                    ${EQUIPMENT_LEVELS.map(lv => `<button type="button" class="chip ${level === lv ? 'active' : ''}" aria-pressed="${level === lv}" onclick="updateLocationLevel('${escapeJsArg(locationId)}', '${lv}')">${escapeHtml(LEVEL_LABELS[lv])}</button>`).join('')}
                </div>
                <p class="loc-level-hint">Dumbbells, cables and the usual machines count as here without adding them. Your plan suggests exercises on them and you pick the machine when you get there.</p>`)}
            ${aboutRow("What's here", location.equipmentNote || 'Optional', `<input class="field-input" id="loc-detail-note" aria-label="What's here" maxlength="200" placeholder="Two cable stacks, a full rack, no leg curl…" value="${escapeAttr(location.equipmentNote || '')}">`)}
            ${sharingHTML(location)}
        </div>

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
            noteInput.closest('.machine-fold').querySelector('.srow-value').textContent = note || 'Optional';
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
                    nameInput.closest('.machine-fold').querySelector('.srow-value').textContent = newName;
                    if (title) title.textContent = newName;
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

/** "Chest 9 · Back 11 · Legs 14", the most first. */
const partsOf = (machines) => groupMachines(machines, { sortOf: exerciseSorter(AppState.exerciseDatabase || []) }).groups
    .sort((a, b) => b.rows.length - a.rows.length).slice(0, 4).map(({ title, rows }) => `${title} ${rows.length}`).join(' · ');

/**
 * The machines on a gym's details. At a shared gym that's what others listed too,
 * the same number as on its own page, and a way there.
 * @param {object[]|null} listings - the shared list, null until it's read
 */
function machinesHereHTML(gym, mine, listings = null, failed = false) {
    const shared = onSharedList(gym);
    const all = shared && listings ? machinesListed(mine, listings, { hidden: gym.hiddenMachines, exercisesOf: exercisesOfListing, refOf }) : mine;
    const n = all.length;
    const alone = shared && listings && gym.shared === true ? onlyYouSee(mine, listings, gym.id, refOf) : [];
    const ready = alone.filter((a) => a.why === 'waiting').length;
    const unnamed = alone.filter((a) => a.why === 'unnamed').length;
    const about = shared && !listings ? (failed ? "Couldn't load the list others see" : 'Getting its machines…') : n ? partsOf(all) : 'Add its first one';
    return `<div class="group"><button type="button" class="srow srow--button srow--clickable" onclick="openGymMachines('${escapeJsArg(gym.id)}')">
            <span class="srow-info"><span class="srow-name">Machines</span><span class="srow-desc">${escapeHtml(about)}</span></span>
            <span class="srow-right"><span class="gym-count">${shared && !listings && !n ? '' : n}</span><i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i></span>
        </button></div>
        ${alone.length ? `<p class="loc-level-hint">Others see ${mine.length - alone.length} of your ${mine.length} machine${mine.length === 1 ? '' : 's'} here.${unnamed ? ` ${unnamed === 1 ? 'One still needs' : `${unnamed} still need`} a maker and a name others would know.` : ''}</p>` : ''}
        ${ready ? `<button type="button" class="btn btn-secondary btn-small loc-share" onclick="addGymMachines('${escapeJsArg(gym.id)}')">Add ${ready} to the shared list</button>` : ''}`;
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
    if (isHomeGym(gym)) return aboutRow('Who sees it', 'Only you', '<p class="loc-level-hint">Home gyms stay private. Only you can see this one.</p>');
    const status = sharingStatus(gym);
    if (!status) return '';
    const button = { share: "It's a public gym", stop: gym.leaving ? 'Try again' : "It's a home or private gym" }[status.action];
    return aboutRow('Who sees it', gym.shared === true && gym.sharedGymId ? 'Everyone' : 'Only you', `
        <p class="loc-level-hint">${escapeHtml(status.text)}</p>
        ${button ? `<button type="button" class="btn btn-secondary btn-small loc-share" onclick="changeGymSharing('${escapeJsArg(gym.id)}')">${button}</button>` : ''}`);
}

/** One line about the gym: what it is now, and a tap opens the way to change it. */
const aboutRow = (label, value, inside) => `<details class="machine-fold">
    <summary class="srow srow--clickable"><span class="srow-info"><span class="srow-name">${label}</span></span><span class="srow-value">${escapeHtml(value)}</span><i class="fas fa-chevron-down srow-chev" aria-hidden="true"></i></summary>
    <div class="machine-fold__in">${inside}</div>
</details>`;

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
        const kind = gym.leaving ? 'private' : await askWhichPrivate(gym);
        if (!kind) return;
        const stopping = kind === 'home' ? updateLocationLevel(gym.id, 'home') : stopSharing(gym);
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
        message: `${isShared(location) && !location.leaving ? "It's a public gym, so its list and photos stay for others, without your name. If it's really a home or private gym, change that in its details first. " : ''}Its machines stay in your list, and your past workouts don’t change.`,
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
                // First: once the gym is gone, the server can't tell which list it was on.
                if (sharedStill) await leaveListed(location);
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
                showNotification(sharedStill ? "Couldn't delete the gym, so it's back. Try again with a signal" : "Couldn't delete the gym — it's back", 'error');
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

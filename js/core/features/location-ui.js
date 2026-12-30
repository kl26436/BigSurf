// Location UI Module - core/location-ui.js
// Handles location management UI - uses Firebase locations

import { isHomeGym } from './shared-gyms.js';
import { machinesListed, onlyYouSee } from './gym-list.js';
import { machinesAtGym } from './machines-list.js';
import { sharedMachinesAt } from '../data/shared-gyms-data.js';
import { Config } from '../utils/config.js';
import { mapTiles } from '../ui/map-tiles.js';
import { showNotification, escapeHtml, escapeAttr, openModal, closeModal, escapeJsArg } from '../ui/ui-helpers.js';
import { confirmSheet } from '../ui/confirm-sheet.js';
import { AppState } from '../utils/app-state.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { getSessionLocation, setSessionLocation, getCurrentPosition, findNearbyLocation } from './location-service.js';
import { functions, httpsCallable } from '../data/firebase-config.js';
import { once } from '../ui/busy.js';
import { navigateBack } from '../ui/navigation.js';
import { EQUIPMENT_LEVELS, LEVEL_LABELS, gymLevel } from './gym-profile.js';
import { addTheRest, askIfListed, askToShare, isShared, linkToListed, nameForListed, sharingStatus, stopSharing, takeOffLists } from '../ui/shared-gym-ui.js';

let workoutManager = null;
let cachedLocations = [];
let currentLocationName = null;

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

// State for add location modal
let selectedLocationCoords = null;
let currentLocationMethod = 'gps';
let addLocationMap = null;
let addLocationMarker = null;

/**
 * Open the Add Location modal
 */
export function detectAndAddLocation() {
    const modal = document.getElementById('add-location-modal');
    const input = document.getElementById('add-location-name-input');

    if (modal) {
        openModal(modal);
        if (input) {
            input.value = '';
            setTimeout(() => input.focus(), 100);
        }

        // Reset state
        selectedLocationCoords = null;
        currentLocationMethod = 'gps';

        // Reset method tabs
        switchLocationMethod('gps');

        // Start GPS detection
        detectGPSForModal();
    }
}

/**
 * Switch between location input methods
 */
export function switchLocationMethod(method) {
    currentLocationMethod = method;

    // Update tab states
    document.querySelectorAll('.method-tab').forEach((tab) => tab.classList.remove('active'));
    const activeTab = document.getElementById(`method-${method}-tab`);
    if (activeTab) activeTab.classList.add('active');

    // Show/hide content
    document.querySelectorAll('.location-method-content').forEach((el) => el.classList.add('hidden'));
    const content = document.getElementById(`location-method-${method}`);
    if (content) content.classList.remove('hidden');

    // Initialize map if switching to map method
    if (method === 'map') {
        initAddLocationMap();
    }

    // Clear address results when switching
    if (method !== 'address') {
        const results = document.getElementById('address-search-results');
        if (results) results.innerHTML = '';
    }
}

/**
 * Detect GPS for the add location modal
 */
async function detectGPSForModal() {
    const statusBox = document.getElementById('add-location-gps-status');
    if (!statusBox) return;

    statusBox.className = 'gps-status-box';
    statusBox.innerHTML = '<i class="fas fa-spinner fa-spin"></i><span>Detecting your location…</span>';

    try {
        const coords = await getCurrentPosition();
        if (coords) {
            selectedLocationCoords = coords;
            statusBox.className = 'gps-status-box success';
            statusBox.innerHTML = `<i class="fas fa-check-circle"></i><span>Found you (${coords.latitude.toFixed(5)}, ${coords.longitude.toFixed(5)})</span>`;
            updateSelectedCoordsDisplay();
        } else {
            statusBox.className = 'gps-status-box error';
            statusBox.innerHTML =
                `<i class="fas fa-exclamation-circle"></i><span>Couldn't find your position — try another method.</span>`;
        }
    } catch {
        statusBox.className = 'gps-status-box error';
        statusBox.innerHTML =
            '<i class="fas fa-exclamation-circle"></i><span>Location access denied. Try another method.</span>';
    }
}

/**
 * Search for an address using geocoding
 */
export async function searchLocationAddress() {
    const input = document.getElementById('location-address-search');
    const resultsContainer = document.getElementById('address-search-results');
    const query = input?.value?.trim();

    if (!query) {
        showNotification('Enter an address to search', 'warning');
        return;
    }

    resultsContainer.innerHTML =
        '<div class="empty-state"><i class="fas fa-spinner fa-spin"></i> Searching…</div>';

    try {
        // Use Firebase Cloud Function to bypass CORS restrictions
        const geocodeFunc = httpsCallable(functions, 'geocodeAddress');
        const response = await geocodeFunc({ query: query });
        const results = response.data.results || [];

        if (!Array.isArray(results) || results.length === 0) {
            resultsContainer.innerHTML =
                '<div class="empty-state"><div class="empty-state-title">No addresses match</div><div class="empty-state-description">Try the street and the town.</div></div>';
            return;
        }

        resultsContainer.innerHTML = results
            .map(
                (result, idx) => `
            <div class="address-result-item" data-action="selectAddress" data-idx="${idx}" data-lat="${result.lat}" data-lon="${result.lon}" data-display-name="${escapeAttr(result.display_name)}">
                <div class="address-result-name">${escapeHtml(result.display_name.split(',')[0])}</div>
                <div class="address-result-address">${escapeHtml(result.display_name)}</div>
            </div>
        `
            )
            .join('');

        // Event delegation for address results
        resultsContainer.addEventListener('click', (e) => {
            const item = e.target.closest('[data-action="selectAddress"]');
            if (!item) return;
            const { idx: i, lat, lon, displayName } = item.dataset;
            selectAddressResult(parseInt(i), parseFloat(lat), parseFloat(lon), displayName);
        });
    } catch (error) {
        console.error('Address search error:', error);
        resultsContainer.innerHTML = `<div class="loc-search-error">
            <p>Search failed — try again.</p>
            <p class="loc-search-error__hint">Tip: Try a more specific address or city name</p>
        </div>`;
    }
}

/**
 * Select an address from search results
 */
export function selectAddressResult(idx, lat, lon, displayName) {
    selectedLocationCoords = { latitude: parseFloat(lat), longitude: parseFloat(lon) };

    // Update visual selection
    document.querySelectorAll('.address-result-item').forEach((el, i) => {
        el.classList.toggle('selected', i === idx);
    });

    updateSelectedCoordsDisplay();
}

/**
 * Initialize the map for pin drop
 */
function initAddLocationMap() {
    const container = document.getElementById('add-location-map-container');
    if (!container) return;

    // Use Leaflet if available, otherwise show a simpler interface
    if (typeof L !== 'undefined') {
        // Initialize Leaflet map
        if (addLocationMap) {
            addLocationMap.remove();
        }

        // Default to user's GPS or a default location
        const defaultLat = selectedLocationCoords?.latitude || 34.0522;
        const defaultLon = selectedLocationCoords?.longitude || -118.2437;

        container.innerHTML = '';
        addLocationMap = L.map(container).setView([defaultLat, defaultLon], 15);

        mapTiles(L, { attribution: '&copy; OpenStreetMap' }).addTo(addLocationMap);

        // Add draggable marker
        addLocationMarker = L.marker([defaultLat, defaultLon], { draggable: true }).addTo(addLocationMap);

        addLocationMarker.on('dragend', function (e) {
            const pos = e.target.getLatLng();
            selectedLocationCoords = { latitude: pos.lat, longitude: pos.lng };
            updateSelectedCoordsDisplay();
            updatePinCoords(pos.lat, pos.lng);
        });

        // Click on map to move marker
        addLocationMap.on('click', function (e) {
            addLocationMarker.setLatLng(e.latlng);
            selectedLocationCoords = { latitude: e.latlng.lat, longitude: e.latlng.lng };
            updateSelectedCoordsDisplay();
            updatePinCoords(e.latlng.lat, e.latlng.lng);
        });

        updatePinCoords(defaultLat, defaultLon);
        if (!selectedLocationCoords) {
            selectedLocationCoords = { latitude: defaultLat, longitude: defaultLon };
            updateSelectedCoordsDisplay();
        }
    } else {
        // Fallback: Show coordinate input fields
        container.innerHTML = `
            <div class="loc-manual-coords">
                <p class="loc-manual-coords__prompt">Enter coordinates manually:</p>
                <div class="loc-manual-coords__inputs">
                    <input type="number" id="manual-lat" placeholder="Latitude" step="0.00001" inputmode="decimal" class="loc-manual-coords__input">
                    <input type="number" id="manual-lon" placeholder="Longitude" step="0.00001" inputmode="decimal" class="loc-manual-coords__input">
                    <button onclick="applyManualCoords()" class="btn btn-secondary loc-manual-coords__btn">Set</button>
                </div>
            </div>
        `;
    }
}

/**
 * Apply manually entered coordinates
 */
export function applyManualCoords() {
    const lat = parseFloat(document.getElementById('manual-lat')?.value);
    const lon = parseFloat(document.getElementById('manual-lon')?.value);

    if (!isNaN(lat) && !isNaN(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        selectedLocationCoords = { latitude: lat, longitude: lon };
        updateSelectedCoordsDisplay();
        showNotification('Coordinates set', 'success');
    } else {
        showNotification('Invalid coordinates', 'warning');
    }
}

/**
 * Update pin coordinates display
 */
function updatePinCoords(lat, lon) {
    const el = document.getElementById('pin-coordinates');
    if (el) {
        el.textContent = `${lat.toFixed(5)}, ${lon.toFixed(5)}`;
    }
}

/**
 * Update the selected coordinates display
 */
function updateSelectedCoordsDisplay() {
    const display = document.getElementById('selected-coords-display');
    const text = document.getElementById('selected-coords-text');

    if (display && text && selectedLocationCoords) {
        display.classList.remove('hidden');
        text.textContent = `${selectedLocationCoords.latitude.toFixed(5)}, ${selectedLocationCoords.longitude.toFixed(5)}`;
    }
}

/**
 * Close the Add Location modal
 */
export function closeAddLocationModal() {
    const modal = document.getElementById('add-location-modal');
    if (modal) {
        closeModal(modal);
    }

    // Clean up map
    if (addLocationMap) {
        addLocationMap.remove();
        addLocationMap = null;
        addLocationMarker = null;
    }

    selectedLocationCoords = null;
}

/**
 * Save new location from modal
 */
/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function saveNewLocationFromModal(...args) {
    return once('gym-save', () => saveNewLocationFromModalNow(...args));
}

async function saveNewLocationFromModalNow() {
    const input = document.getElementById('add-location-name-input');
    const locationName = input?.value?.trim();

    if (!locationName) {
        showNotification('Add a gym name', 'warning');
        return;
    }

    // Check if name already exists
    await loadLocations();
    if (cachedLocations.some((loc) => loc.name.toLowerCase() === locationName.toLowerCase())) {
        showNotification('You already have a gym with that name', 'warning');
        return;
    }

    // Use selected coords from any method, or try GPS as fallback
    let coords = selectedLocationCoords;
    if (!coords && currentLocationMethod === 'gps') {
        coords = await getCurrentPosition();
    }

    // Same-spot guard: creating a second gym
    // inside an existing gym's radius splits equipment and history.
    const nearby = findNearbyLocation(cachedLocations, coords);
    if (nearby) {
        const useExisting = await confirmSheet({
            title: `You already saved ${nearby.name} here`,
            message: 'A second gym at the same place splits your machines and history between the two.',
            confirmLabel: `Use ${nearby.name}`,
            cancelLabel: 'Add another',
        });
        if (useExisting) {
            closeAddLocationModal();
            showNotification(`Using ${nearby.name}`, 'success');
            return;
        }
    }

    // One that other people already listed here? Asked before anything is saved.
    // The add-gym window is on the browser's top layer, so it steps aside meanwhile.
    const modal = document.getElementById('add-location-modal');
    const listed = await askIfListed({ name: locationName, latitude: coords?.latitude, longitude: coords?.longitude }, { before: () => closeModal(modal) });
    if (!listed) {
        openModal(modal); // closed without choosing: back to what they typed
        return;
    }
    const name = (listed.gym && nameForListed(listed.gym, cachedLocations.map((l) => l.name))) || locationName;

    try {
        // Save location with or without GPS
        const manager = getWorkoutManager();
        const saved = await manager.saveLocation({
            name,
            latitude: coords?.latitude || null,
            longitude: coords?.longitude || null,
            radius: 150,
            visitCount: 0,
        });

        // Close modal and refresh list
        closeAddLocationModal();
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
        showNotification(listed.asked ? `Added ${name}. Only you can see it` : `Added ${name}`, 'success');
        if (gym && !listed.asked) askToShare(gym, { onDone: gymsChanged });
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
    const address = location.cityState || location.address || (hasGPS ? 'On the map' : 'Not on the map yet');

    // Find equipment at this location
    const locationEquip = machinesAtGym(AppState._cachedEquipment || [], location);

    container.innerHTML = `
        <!-- Name -->
        <div class="field">
            <div class="field-label">Name</div>
            <input class="field-input" id="loc-detail-name" value="${escapeAttr(location.name)}">
        </div>

        <!-- Map card -->
        <div class="loc-map-card">
            <div class="loc-map-card__canvas">
                <i class="fas fa-map-marker-alt loc-map-card__pin"></i>
            </div>
            <div class="loc-map-card__info-row">
                <div>
                    <div class="loc-map-card__address">${escapeHtml(address)}</div>
                </div>
                <button class="loc-map-card__use-current" onclick="repinGymHere('${escapeJsArg(locationId)}')">
                    <i class="fas fa-crosshairs"></i> Set to where I am now
                </button>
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

    // Initialise a non-interactive Leaflet mini-map over the .loc-map-card__canvas
    // placeholder. Non-interactive = no drag/zoom/scroll — matches the spec's
    // "mini map card" intent (preview only; 'Use current' is the edit path).
    if (hasGPS) {
        setTimeout(() => initLocationDetailMiniMap(location.latitude, location.longitude), 0);
    }
}

/**
 * "Set to where I am now" on a gym's page: move THIS gym's pin to where the phone is
 * now (a fresh fix — a cached one may be from another gym), then repaint the
 * page. Matching uses the default radius again.
 */
export async function repinGymHere(locationId) {
    const location = cachedLocations.find((loc) => loc.id === locationId);
    if (!location) return;
    showNotification('Getting GPS…', 'info');
    const coords = await getCurrentPosition();
    if (!coords) {
        showNotification("Couldn't get your position — check location access", 'error');
        return;
    }
    try {
        await getWorkoutManager().updateLocation(locationId, {
            latitude: coords.latitude,
            longitude: coords.longitude,
            radius: null,
        });
        Object.assign(location, { latitude: coords.latitude, longitude: coords.longitude, radius: null });
        showNotification(`${location.name} is set to where you are`, 'success');
        showLocationDetail(locationId);
    } catch (error) {
        console.error('❌ Re-pin failed:', error);
        showNotification("Couldn't move the pin — try again", 'error');
    }
}
if (typeof window !== 'undefined') window.repinGymHere = repinGymHere;

/** One-shot init for the read-only Leaflet preview inside .loc-map-card__canvas. */
function initLocationDetailMiniMap(lat, lon) {
    if (typeof window.L === 'undefined') return; // Leaflet not yet loaded
    const canvas = document.querySelector('.loc-map-card__canvas');
    if (!canvas) return;

    // Clear the placeholder pin before mounting the Leaflet container so the
    // map renders into a clean node.
    canvas.innerHTML = '';

    const map = window.L.map(canvas, {
        zoomControl: false,
        dragging: false,
        scrollWheelZoom: false,
        doubleClickZoom: false,
        touchZoom: false,
        boxZoom: false,
        keyboard: false,
        tap: false,
        attributionControl: false,
    }).setView([lat, lon], 15);

    mapTiles(window.L, { maxZoom: 19 }).addTo(map);

    window.L.marker([lat, lon]).addTo(map);
}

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
        <button class="link-row-action" onclick="openEquipmentDetail('${escapeJsArg(eq.id)}')">View</button>
    </div>`;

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

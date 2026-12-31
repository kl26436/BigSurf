// The Machines page: one gym's machines in one list, with your gyms behind its name. The page, its header and one machine's own page are ui/equipment-library-ui.js - core/ui/machines-page-ui.js

import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { formatRelative } from '../utils/date-helpers.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { addFromGymList, catalogNow, exercisesOfListing, undoAdded, refOf } from '../data/machine-add.js';
import { gymPhotos, gymPhotosNow, sendWaiting, sharedMachinesAt } from '../data/shared-gyms-data.js';
import { exerciseSorter, groupMachines, machineName, machinesAtGym, musclesHere, nextSort, SORTS } from '../features/machines-list.js';
import { unmappedEquipment } from '../features/equipment-discovery.js';
import { guidesLoaded, loadGuideIndex } from '../features/exercise-guides.js';
import { hasQuestion } from '../features/find-machine.js';
import { reverseGeocode } from '../features/geocoding.js';
import { machinesListed } from '../features/gym-list.js';
import { getSessionGym, locateGym } from '../features/gym-session-context.js';
import { geoErrorText } from '../features/location-service.js';
import { isGymBeingDeleted } from '../features/location-ui.js';
import { muscleName } from '../features/muscle-map.js';
import { gymsWithEquipment, setPendingEquipmentDetail } from './equipment-library-ui.js';
import { machineRowHTML, ownRow } from './machine-row.js';
import { drawMuscleStrip, pickMuscle, pickPart } from './muscle-pictures.js';
import { openListedPage } from './listed-machine-ui.js';
import { askToShare, canOfferSharing } from './shared-gym-ui.js';
import { closeSheet, openSheet, sheetById } from './sheet.js';
import { escapeHtml, escapeJsArg, showNotification } from './ui-helpers.js';

const CONTENT = 'equipment-library-content';
const GYMS = 'gyms-sheet';
const NO_PICK = { part: '', muscle: '' };

let page = null;        // {id, name} of the gym on show; null is every gym
let chosen = false;     // they picked it, so where the phone is doesn't change it
let pick = NO_PICK;
let onlyAsked = false;  // just the machines with a question
let listings = [];      // what others have added at this gym, when it's shared
let listingsAre = '';   // '', 'loading' or 'failed'
const listedAt = new Map(); // gym id → its shared list, for the number beside a gym that isn't on show
let oldNames = 0;       // names in the history that aren't in the library

const content = () => document.getElementById(CONTENT);
const showing = () => !!document.querySelector(`#${CONTENT} .gym-switch`);
const equipment = () => AppState._cachedEquipment || [];
const gyms = () => (AppState._cachedLocations || []).filter((l) => !isGymBeingDeleted(l.name));
const manager = () => new FirebaseWorkoutManager(AppState);
const savedGym = () => gyms().find((l) => l.id === page?.id) || null;

// ── Which gym ────────────────────────────────────────────────────────

/** Every gym by name: the saved ones, and names only a machine still has. */
export function allGyms() {
    const here = getSessionGym();
    const saved = gyms();
    const known = new Set(saved.map((l) => l.name));
    const loose = [...new Set(equipment().flatMap((e) => e.locations || []))].filter((n) => n && !known.has(n) && !isGymBeingDeleted(n));
    return [...saved, ...loose.map((name) => ({ id: null, name }))]
        .map((l) => ({ id: l.id, name: l.name, lastVisit: l.lastVisit || '', address: l.address || '', isHere: l.name === here, count: gymMachines(l.name).length }))
        .sort((a, b) => b.isHere - a.isHere || String(b.lastVisit).localeCompare(String(a.lastVisit)) || b.count - a.count || a.name.localeCompare(b.name));
}

function show(gym, { picked = false } = {}) {
    const same = !!gym && !!page && (gym.id ? gym.id === page.id : gym.name === page.name);
    page = gym ? { id: gym.id || null, name: gym.name } : null;
    chosen = chosen || picked;
    if (same) return;
    pick = NO_PICK;
    onlyAsked = false;
    listings = [];
    listingsAre = '';
}

/** The machines and gyms were read: still the right gym? */
export function settleGym() {
    if (page?.id) {
        const gym = savedGym();
        if (gym) page.name = gym.name; // it may have a new name
        else chosen = false;           // or be gone
    }
    if (!chosen) show(allGyms()[0] || null);
}

/** More → Machines: the gym you're at, whatever was open last time. */
export function openMachinesPage() {
    chosen = false;
    show(null);
    window.navigateTo('equipment');
}

/** From a gym's page or the Gyms tab: its machines. A name alone is a gym only a machine still names. */
export function openGymMachines(locationId, name = '') {
    const gym = gyms().find((l) => l.id === locationId) || (name ? { id: null, name } : null);
    show(gym, { picked: true });
    window.navigateTo('equipment');
}

/** Pick a gym on the page. No gym: every machine. */
export function openGymDetail(locationId, name = '') {
    const gym = locationId ? gyms().find((l) => l.id === locationId) : name ? { id: null, name } : null;
    closeSheet(GYMS);
    show(gym, { picked: true });
    draw();
    loadListings();
    sendWaiting();
    const box = content();
    if (box) box.scrollTop = 0;
}
export const showAllMachines = () => openGymDetail(null);

/** A gym was added, linked, deleted or brought back: read again. @returns {Promise<boolean>} is the page showing? */
export async function refreshGymsPage() {
    if (!showing()) return false;
    const [machines] = await Promise.all([manager().getUserEquipment(), manager().getUserLocations()]);
    AppState._cachedEquipment = machines;
    if (!showing()) return false;
    settleGym();
    draw();
    drawGyms();
    loadListings();
    return true;
}

// ── Where you are ────────────────────────────────────────────────────

let where = null; // what the phone said last: {state, gym?, error?}

/** `asked`: they tapped for it. */
export async function findMyGym({ asked = false } = {}) {
    if (where?.state === 'looking') return;
    if (!asked && AppState.settings?.autoDetectLocation === false) { where = { state: 'off' }; drawGyms(); return; }
    where = { state: 'looking' };
    drawGyms();
    where = await locateGym(gyms());
    const gym = !chosen && where.state === 'matched' && gyms().find((l) => l.name === getSessionGym());
    if (gym && showing() && page?.id !== gym.id) {
        show(gym);
        draw();
        loadListings();
    }
    drawGyms();
}
export const retryFindMyGym = () => findMyGym({ asked: true });

function whereHTML() {
    const { state, gym, error } = where || {};
    const line = (kind, icon, text, button = '') => `
        <div class="location-gps-status location-gps-status--${kind}">
            <i class="fas ${icon}" aria-hidden="true"></i><span>${escapeHtml(text)}</span>
            ${button ? `<button type="button" class="location-gps-status__retry" onclick="retryFindMyGym()">${button}</button>` : ''}
        </div>`;
    if (state === 'looking') return line('detecting', 'fa-spinner fa-spin', 'Finding where you are…');
    if (state === 'off') return line('detecting', 'fa-location-crosshairs', 'Auto-detect gym is off', 'Find me');
    if (state === 'failed') return line('err', 'fa-exclamation-triangle', geoErrorText(error), 'Try again');
    if (state === 'unmatched') return line('detecting', 'fa-location-crosshairs', 'Not near a saved gym', 'Try again');
    // The list already says "You're here" for the gym you're at.
    if (state === 'matched' && gym !== getSessionGym()) return line('ok', 'fa-check-circle', `You're near ${gym}`);
    return '';
}

// ── Your gyms ────────────────────────────────────────────────────────

const machines = (n) => `${n} machine${n === 1 ? '' : 's'}`;
export const lastThere = (g) => (g.isHere ? "You're here" : g.lastVisit ? `Last there ${formatRelative(g.lastVisit)}` : '');

function gymsHTML() {
    const isOn = (g) => !!page && (g.id ? g.id === page.id : g.name === page.name);
    const check = '<i class="fas fa-check machine-line__add" aria-hidden="true"></i>';
    const row = (g) => `
        <button type="button" class="srow srow--button srow--clickable gym-row" onclick="openGymDetail(${g.id ? `'${escapeJsArg(g.id)}'` : `null, '${escapeJsArg(g.name)}'`})" aria-pressed="${isOn(g)}">
            <span class="srow-info"><span class="srow-name">${escapeHtml(g.name)}</span>
            <span class="srow-desc">${escapeHtml([lastThere(g), machines(g.count), g.address].filter(Boolean).join(' · '))}</span></span>
            ${isOn(g) ? check : ''}
        </button>`;
    return `<div id="gym-status" role="status">${whereHTML()}</div>
        <div class="group">${allGyms().map(row).join('')}
            <button type="button" class="srow srow--button srow--clickable" onclick="showAllMachines()" aria-pressed="${!page}">
                <span class="srow-info"><span class="srow-name">All my machines</span><span class="srow-desc">Every gym · ${machines(equipment().length)}</span></span>${page ? '' : check}
            </button>
        </div>
        <button type="button" class="btn btn-text btn-full" onclick="navigateTo('gyms', { replace: true })">Find or add a gym</button>`;
}

export function openGymsSheet() {
    openSheet({ id: GYMS, title: 'Your gyms', bodyHTML: gymsHTML() });
    lookAround();
}

/** For a list of gyms that just opened: which one is this, and what town is each in? */
export function lookAround() {
    if (!where || where.state === 'failed') findMyGym();
    fillInTowns();
    countShared();
}

/** A public gym has the machines others listed too: the same number everywhere it's named. */
async function countShared() {
    if (!Config.SHARED_GYMS_ENABLED) return;
    const found = await Promise.all(gyms().filter((g) => g.sharedGymId).map(async (g) => [g.id, await sharedMachinesAt(g.sharedGymId).catch(() => null)]));
    for (const [id, list] of found) if (list) listedAt.set(id, list);
    if (found.length) drawGyms();
}
const drawGyms = () => {
    sheetById(GYMS)?.setBody(gymsHTML());
    window.drawGymsPage?.();
};

/** The town of a gym that has a place and no address, looked up one at a time and kept. */
function fillInTowns() {
    for (const gym of gyms()) {
        if (gym.address || gym._geocodeAttempted || gym.latitude == null || gym.longitude == null) continue;
        gym._geocodeAttempted = true;
        reverseGeocode(gym.latitude, gym.longitude).then(async (found) => {
            if (!found?.displayString) return;
            await manager().updateLocation(gym.id, { address: found.displayString });
            gym.address = found.displayString;
            drawGyms();
        }).catch((error) => console.warn('Gym town lookup failed:', error));
    }
}

// ── The machines ─────────────────────────────────────────────────────

/** Your machines at a gym, then the ones others have added. No gym: all of yours. */
export function gymMachines(name = page?.name) {
    if (!name) return equipment();
    const gym = gyms().find((l) => l.name === name) || { id: null, name };
    const mine = machinesAtGym(equipment(), gym);
    const theirs = page?.name === name && listings.length ? listings : (gym.sharedGymId && listedAt.get(gym.id)) || [];
    return theirs.length
        ? machinesListed(mine, theirs, { hidden: gym.hiddenMachines, exercisesOf: exercisesOfListing, refOf }) : mine;
}

/** The shared list arrives after the page: your own machines never wait for it. */
export async function loadListings() {
    const gym = savedGym();
    if (!Config.SHARED_GYMS_ENABLED || !gym?.sharedGymId) return;
    const still = () => page?.id === gym.id;
    listingsAre = listings.length ? '' : 'loading';
    if (listingsAre && !gymMachines().length) draw();
    try {
        const [found] = await Promise.all([sharedMachinesAt(gym.sharedGymId), gymPhotos(gym.sharedGymId).catch(() => null)]);
        if (!still()) return;
        listings = found;
        listingsAre = '';
    } catch (error) {
        console.error('❌ Shared list failed to load:', error);
        if (!still()) return;
        listingsAre = 'failed';
    }
    draw();
}

const sortBy = () => (SORTS.some((s) => s.key === AppState.settings?.machineSort) ? AppState.settings.machineSort : 'part');

/** Body part, maker, exercise type, and round again. */
export function sortMachines() {
    import('./settings-ui.js').then((m) => m.updateSetting('machineSort', nextSort(sortBy()))).then(drawList).catch(() => {});
}

export function pickMachinePart(part) {
    pick = pickPart(pick, part);
    drawList();
}
export function pickMachineMuscle(muscle) {
    pick = pickMuscle(pick, muscle);
    drawList();
}
export function showAskedMachines() {
    const asked = gymMachines().filter((m) => !m.listing && hasQuestion(m, catalogNow()));
    if (asked.length === 1 && !onlyAsked) { window.openEquipmentDetail(asked[0].id); return; }
    onlyAsked = !onlyAsked;
    pick = NO_PICK;
    drawList();
}

/** `names`: how many old names in the history wait for a look. */
export function drawMachines({ names = oldNames } = {}) {
    oldNames = names;
    paint();
}

/** Again, if it's still what's showing: a machine's own page may be by now. */
const draw = () => { if (showing()) paint(); };

function paint() {
    const box = content();
    if (!box) return;
    if (!guidesLoaded()) loadGuideIndex().then((there) => { if (there && showing()) drawList(); });
    const all = gymMachines();
    const gym = savedGym();
    const finder = `<button type="button" class="find-door" onclick="openMachineSearch()"><i class="fas fa-search" aria-hidden="true"></i> Find or add a machine</button>`;
    const head = `
        <button type="button" class="gym-switch" onclick="openGymsSheet()" aria-haspopup="dialog">
            <i class="fas ${page ? 'fa-location-dot' : 'fa-layer-group'}" aria-hidden="true"></i>
            <span class="gym-switch__words">
                <span class="gym-switch__name">${escapeHtml(page?.name || (allGyms().length ? 'All my machines' : 'Your machines'))}<i class="fas fa-chevron-down" aria-hidden="true"></i></span>
                <span class="gym-switch__count">${machines(all.length)}</span>
            </span>
        </button>
        ${finder}
        ${oldNames ? `<button type="button" class="scan-banner" onclick="reviewDiscoveredEquipment()">
            <i class="fas fa-circle-exclamation scan-banner__icon" aria-hidden="true"></i>
            <span class="scan-banner__text">${oldNames} name${oldNames === 1 ? '' : 's'} from your history ${oldNames === 1 ? "isn't" : "aren't"} in your machines</span>
            <span class="scan-banner__link">Review</span>
        </button>` : ''}`;
    if (!all.length) {
        box.innerHTML = head + emptyHTML(gym);
        return;
    }
    box.innerHTML = `${head}
        <div data-machines="ask"></div>
        <div class="muscle-row machine-muscles" role="group" aria-label="Muscle"></div>
        <button type="button" class="sort-link" onclick="sortMachines()" aria-label="Change the sorting"><i class="fas fa-arrow-down-wide-short" aria-hidden="true"></i> <span></span></button>
        <div class="machine-list" data-machines="list"></div>`;
    drawList();
}

function emptyHTML(gym) {
    const said = (title, hint = '', buttons = '') => `<div class="empty-state-compact"><p>${title}</p>${hint ? `<p class="empty-state-hint">${hint}</p>` : ''}${buttons ? `<div class="empty-state-actions">${buttons}</div>` : ''}</div>`;
    if (listingsAre === 'loading') return said('Getting its machines…');
    if (listingsAre === 'failed') return said("Couldn't load this gym's machines", '', '<button type="button" class="btn btn-secondary btn-small" onclick="retryGymListings()">Try again</button>');
    if (!allGyms().length) return said('No gyms yet', 'Add the gym you train at, and its machines go on its list.', '<button type="button" class="btn btn-primary btn-small" onclick="navigateTo(&quot;gyms&quot;, { replace: true })">Find your gym</button>');
    if (!page) return said('No machines yet', 'Search for one to add it. The ones you log sets on are added by themselves.');
    // Not at a shared gym: its list is what's really there.
    const copy = !gym?.sharedGymId && gymsWithEquipment(page.name).length
        ? `<button type="button" class="btn btn-secondary btn-small" onclick="openCopyFromGymSheet('${escapeJsArg(page.name)}')">Copy from another gym</button>` : '';
    return said('No machines here yet', 'Search for one to add it. The ones you log sets on are added by themselves.', copy + hiddenButton()) + shareHTML(gym);
}

const shareHTML = (gym) => (canOfferSharing(gym) ? `
    <div class="group"><button type="button" class="row-card" onclick="shareThisGym()">
        <span class="row-card__content"><span class="row-card__title">Is this a public gym?</span>
        <span class="row-card__subtitle">Then you see what others found here, and they see yours</span></span>
        <i class="fas fa-chevron-right" aria-hidden="true"></i>
    </button></div>` : '');

function hiddenButton() {
    const n = listings.filter((l) => savedGym()?.hiddenMachines?.includes(l.id)).length;
    return n ? `<button type="button" class="btn-text" onclick="showHiddenMachines()">Show the ${n === 1 ? 'one' : n} you hid</button>` : '';
}

function rowOf({ machine: m, where: at }) {
    const by = sortBy();
    const photos = gymPhotosNow(savedGym()?.sharedGymId);
    const photoOf = ({ listedIds = [] }) => listedIds.map((id) => photos.get(id)).find(Boolean);
    if (m.listing) {
        return machineRowHTML({
            name: m.function, maker: by === 'maker' ? null : m.brand, about: at, photo: photoOf(m), exercise: m.exerciseTypes?.[0], type: m.equipmentType,
            note: m.note, doubted: m.doubted, onclick: `openListedMachine('${escapeJsArg(m.id)}')`,
        });
    }
    const maker = by === 'maker' ? { maker: null } : {};
    return ownRow(m, {
        ...maker, line: null, where: at, // `at` says the line where it matters
        ask: hasQuestion(m, catalogNow()), note: m.note, doubted: m.doubted,
        photo: photoOf(m), onclick: `openEquipmentDetail('${escapeJsArg(m.id)}')`,
    });
}

/** The pictures and the list, without touching what's above them. */
function drawList() {
    const list = document.querySelector('[data-machines="list"]');
    if (!list) return;
    const all = gymMachines();
    const sortOf = exerciseSorter(AppState.exerciseDatabase || []);
    const asked = all.filter((m) => !m.listing && hasQuestion(m, catalogNow()));
    if (!asked.length) onlyAsked = false;

    const { parts, muscles } = musclesHere(all, sortOf);
    if (pick.part && !parts.includes(pick.part)) pick = NO_PICK;
    if (pick.muscle && !muscles.has(pick.muscle)) pick = { part: pick.part, muscle: '' };
    const strip = document.querySelector('.machine-muscles');
    strip.classList.toggle('hidden', !parts.length || onlyAsked);
    drawMuscleStrip(strip, { pick, parts, has: (m) => muscles.has(m), onPart: 'pickMachinePart', onMuscle: 'pickMachineMuscle' });
    document.querySelector('.sort-link span').textContent = SORTS.find((s) => s.key === sortBy()).label;
    document.querySelector('[data-machines="ask"]').innerHTML = asked.length && !pick.part ? `
        <button type="button" class="which-ask" onclick="showAskedMachines()">
            <span>${onlyAsked ? 'Show every machine' : asked.length === 1 ? `Which ${escapeHtml(machineName(asked[0]))} is it?` : `${asked.length} machines have a question`}</span>
            <i class="fas fa-chevron-${onlyAsked ? 'up' : 'right'}" aria-hidden="true"></i>
        </button>` : '';

    // On every gym's list, the ones without an exercise are under Tidy up at the end.
    const everything = !page && !pick.part && !onlyAsked;
    const loose = everything ? unmappedEquipment(all) : [];
    const { groups, count } = groupMachines(onlyAsked ? asked : everything ? all.filter((m) => m.exerciseTypes?.length) : all, { sortOf, by: sortBy(), pick, atGym: !!page });
    const what = (pick.muscle ? muscleName(pick.muscle) : pick.part).toLowerCase();
    list.innerHTML = (pick.part ? `<div class="machine-list__top">${count} ${what} machine${count === 1 ? '' : 's'}</div>` : '')
        + groups.map(({ title, rows }) => `
        <details class="machine-group" open>
        <summary class="group-label"><span class="group-label__name">${escapeHtml(title)}</span><span class="group-label__count">${rows.length}</span><i class="fas fa-chevron-down" aria-hidden="true"></i></summary>
        <div class="group">${rows.map(rowOf).join('')}</div>
        </details>`).join('')
        + (loose.length ? tidyHTML(loose) : '')
        + (listings.length ? `<p class="machine-list__foot">Everyone who uses this gym adds to this list.</p>${hiddenButton()}` : '')
        + shareHTML(savedGym());
}

/** They can't be offered in a workout, but nothing is wrong with leaving them. */
const tidyHTML = (loose) => `
    <details class="eq-tidy">
        <summary>Tidy up (${loose.length})</summary>
        <p class="eq-tidy__hint">${loose.length === 1 ? 'This machine has' : 'These machines have'} no exercise yet, so workouts can't offer ${loose.length === 1 ? 'it' : 'them'}. Tap one to link an exercise.</p>
        <div class="group">${loose.map((u) => `
            <button type="button" class="row-card" onclick="openEquipmentDetail('${escapeJsArg(u.id)}')">
                <span class="row-card__content"><span class="row-card__title">${escapeHtml(u.name || 'Unnamed machine')}</span>
                <span class="row-card__subtitle">${u.reason === 'no name' ? 'No name' : 'No exercise yet'}</span></span>
                <i class="fas fa-chevron-right" aria-hidden="true"></i>
            </button>`).join('')}</div>
    </details>`;

// ── From the page ────────────────────────────────────────────────────

/** The search, for the gym on show. */
export const openMachineSearch = () => window.openFindMachine({ gym: page?.name || null });

/** The name of the gym whose machines are on show, or null for all of them. */
export const gymOnShow = () => page?.name || null;

/** One of your machines, from the search: Back returns there. */
export function openGymMachine(id) {
    setPendingEquipmentDetail(id, { gym: gymOnShow() });
    window.navigateTo('equipment', { forward: true });
}

/** "Not here" hides a machine for you. This shows them all again, and what you told the others stays. */
export async function showHiddenMachines() {
    const gym = savedGym();
    if (!gym) return;
    try {
        await manager().updateLocation(gym.id, { hiddenMachines: [] });
        gym.hiddenMachines = [];
        draw();
    } catch (error) {
        console.error('❌ Showing hidden machines failed:', error);
        showNotification("Couldn't save that — try again", 'error');
    }
}

export function shareThisGym() {
    const gym = savedGym();
    return gym && askToShare(gym, { onDone: () => {
        // The list may have been read again meanwhile: keep what was just chosen.
        const now = savedGym();
        if (now && now !== gym && now.id === gym.id) Object.assign(now, gym);
        if (page?.id !== gym.id) return;
        draw();
        loadListings();
    } });
}

/** A machine others added opens like one of yours, and nothing is saved until you do something with it. */
export function openListedMachine(listingId) {
    const m = gymMachines().find((x) => x.listing?.id === listingId);
    const gym = savedGym();
    if (!m || !gym) return;
    const l = { ...m.listing, listedIds: m.listedIds };
    const open = () => openListedPage(l, {
        gym,
        exercises: exercisesOfListing(l),
        onUse: async () => {
            const added = await addFromGymList(l, gym.name, exercisesOfListing(l)).catch((error) => { console.error('❌ Using a listed machine failed:', error); return null; });
            return added && { ...added.equipment, isNew: added.isNew, undo: () => undoAdded(added) };
        },
        onChange: () => manager().getUserEquipment().then((list) => { AppState._cachedEquipment = list; }).catch(() => {}).then(loadListings),
    });
    if (showing() && !document.getElementById('equipment-library-section').classList.contains('hidden')) { open(); return; }
    setPendingEquipmentDetail(open); // from the search: Back returns there
    window.navigateTo('equipment', { forward: true });
}

if (typeof window !== 'undefined') {
    window.openMachinesPage = openMachinesPage;
    window.openGymMachines = openGymMachines;
    window.openGymDetail = openGymDetail;
    window.showAllMachines = showAllMachines;
    window.refreshGymsPage = refreshGymsPage;
    window.retryFindMyGym = retryFindMyGym;
    window.retryGymListings = loadListings;
    window.openGymsSheet = openGymsSheet;
    window.sortMachines = sortMachines;
    window.pickMachinePart = pickMachinePart;
    window.pickMachineMuscle = pickMachineMuscle;
    window.showAskedMachines = showAskedMachines;
    window.openMachineSearch = openMachineSearch;
    window.showHiddenMachines = showHiddenMachines;
    window.shareThisGym = shareThisGym;
    window.openListedMachine = openListedMachine;
}

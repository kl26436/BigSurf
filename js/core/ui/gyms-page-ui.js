// The Gyms tab of the library: a map of gyms, one search to find or add one, and your own gyms in a list - core/ui/gyms-page-ui.js

import { AppState } from '../utils/app-state.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { exercisesOfListing, refOf } from '../data/machine-add.js';
import { gymPhotos, sharedMachinesAt } from '../data/shared-gyms-data.js';
import { exerciseSorter, groupMachines } from '../features/machines-list.js';
import { machinesListed } from '../features/gym-list.js';
import { addGymFooter, gymToStartAt } from '../features/location-ui.js';
import { isHomeGym } from '../features/shared-gyms.js';
import { pickedGym, placeMap } from './gym-place.js';
import { machineRowHTML } from './machine-row.js';
import { allGyms, findMyGym, lastThere, lookAround } from './machines-page-ui.js';
import { openSharedMachine } from './shared-gym-ui.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeHtml, escapeJsArg } from './ui-helpers.js';

const PEEK = 'gym-machines-sheet';

let map = null;    // from placeMap(), while the page is in the document
let under = '';    // which step is showing under the map
let peeked = null; // the public gym whose machines are being looked at: { gym, listings }

const content = () => document.getElementById('gyms-content');
const showing = () => !!map && !document.getElementById('gyms-section')?.classList.contains('hidden');
const saved = (id) => (AppState._cachedLocations || []).find((l) => l.id === id);

// ── Your gyms ────────────────────────────────────────────────────────

function rowHTML(g) {
    const about = [lastThere(g), g.id && isHomeGym(saved(g.id)) ? 'Home gym, only you see it' : g.address].filter(Boolean).join(' · ');
    const open = g.id ? `openGymDetails('${escapeJsArg(g.id)}')` : `openGymMachines(null, '${escapeJsArg(g.name)}')`;
    return `<button type="button" class="srow srow--button srow--clickable" onclick="${open}">
        <span class="srow-info"><span class="srow-name">${escapeHtml(g.name)}</span>${about ? `<span class="srow-desc">${escapeHtml(about)}</span>` : ''}</span>
        <span class="srow-right"><span class="gym-count">${g.count} machine${g.count === 1 ? '' : 's'}</span><i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i></span>
    </button>`;
}

function yoursHTML() {
    const gyms = allGyms();
    const add = `<button type="button" class="btn btn-secondary btn-full" data-step="place">My gym isn't on the map</button>`;
    if (!gyms.length) return `<p class="place-hint">Tap your gym on the map, or search for it.</p>${add}`;
    return `<h2 class="group-label">Your gyms</h2><div class="group">${gyms.map(rowHTML).join('')}</div>${add}`;
}

/** Their own gyms, for the map. */
export const gymsForMap = () => allGyms().filter((g) => g.id).map((g) => {
    const { latitude, longitude, placeId, sharedGymId } = saved(g.id) || {};
    return { id: g.id, name: g.name, count: g.count, latitude, longitude, placeId, sharedGymId };
});

// ── The page ─────────────────────────────────────────────────────────

export async function showGymsPage() {
    const box = content();
    if (!box) return;
    if (map?.isOn() && box.querySelector('.map-frame')) map.back();
    else start(box);
    const manager = new FirebaseWorkoutManager(AppState);
    const [machines] = await Promise.all([manager.getUserEquipment(), manager.getUserLocations()]);
    AppState._cachedEquipment = machines;
    drawGymsPage();
    if (!showing()) return;
    findMyGym();
    lookAround();
}

function start(box) {
    // Another map took this one's place meanwhile, as when they moved a pin: back to where it was.
    const before = box.querySelector('.place-map') ? map?.view() : null;
    map?.remove();
    box.innerHTML = '<div class="place-map gyms-page__map"></div><div class="gyms-page__under"></div>';
    const add = addGymFooter();
    map = placeMap({
        el: box,
        box: box.querySelector('.place-map'),
        setFooter: (html) => { box.querySelector('.gyms-page__under').innerHTML = html; },
    }, {
        add: true, stays: true, mine: gymsForMap,
        onMine: (id) => window.openGymDetails(id),
        near: before || gymToStartAt(),
        still: !!before,
        locate: AppState.settings?.autoDetectLocation !== false,
        footer(step, about) {
            under = step;
            return step === 'look' ? yoursHTML() : add(step, about);
        },
    });
}

/** The gyms or their machines changed. What they're typing under the map stays. */
export function drawGymsPage() {
    if (!showing()) return;
    if (under === 'look') content().querySelector('.gyms-page__under').innerHTML = yoursHTML();
    map.mark();
}

// ── A public gym's machines, before it's one of theirs ───────────────

export async function peekAtGym() {
    const gym = pickedGym()?.listed;
    if (!gym) return;
    peeked = { gym, listings: [] };
    const sheet = openSheet({
        id: PEEK, title: gym.name, subtitle: gym.town || '', size: 'tall', bodyHTML: '<p class="place-hint">Getting its machines…</p>',
        actions: [{ label: 'Close', onClick: 'closeGymPeek()' }, { label: 'Add to my gyms', onClick: 'addPeekedGym()', primary: true }],
    });
    try {
        const [listings, photos] = await Promise.all([sharedMachinesAt(gym.id), gymPhotos(gym.id).catch(() => new Map())]);
        if (peeked?.gym !== gym) return;
        peeked.listings = listings;
        const { groups } = groupMachines(machinesListed([], listings, { exercisesOf: exercisesOfListing, refOf }), { sortOf: exerciseSorter(AppState.exerciseDatabase || []), atGym: true });
        sheet.setBody(groups.map(({ title, rows }) => `<h3 class="group-label">${escapeHtml(title)}</h3><div class="group">${rows.map(({ machine: m, where }) => machineRowHTML({
            name: m.function, maker: m.brand, about: where, photo: m.listedIds.map((id) => photos?.get(id)).find(Boolean), exercise: m.exerciseTypes?.[0], type: m.equipmentType,
            note: m.note, doubted: m.doubted, onclick: `lookAtPeeked('${escapeJsArg(m.id)}')`,
        })).join('')}</div>`).join('') || '<p class="place-hint">Nobody has listed its machines yet.</p>');
    } catch (error) {
        console.error('❌ Shared list failed to load:', error);
        sheet.setBody('<p class="place-hint">Couldn\'t load its machines. Close this and try again.</p>');
    }
}

const closeGymPeek = () => { peeked = null; closeSheet(PEEK); };
const addPeekedGym = () => { closeGymPeek(); return window.saveNewLocationFromModal(); };

/** Only to look: it can be used once the gym is theirs. */
function lookAtPeeked(id) {
    const l = peeked?.listings.find((x) => x.id === id);
    if (l) openSharedMachine(l, { gym: { id: null, name: peeked.gym.name, sharedGymId: peeked.gym.id }, exercises: exercisesOfListing(l) });
}

if (typeof window !== 'undefined') {
    window.drawGymsPage = drawGymsPage;
    window.peekAtGym = peekAtGym;
    window.closeGymPeek = closeGymPeek;
    window.addPeekedGym = addPeekedGym;
    window.lookAtPeeked = lookAtPeeked;
}

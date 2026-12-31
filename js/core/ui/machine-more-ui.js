// The photo on a machine's page, and what's behind its "…": a new photo, reporting one, "Listed twice", its gyms, deleting it - core/ui/machine-more-ui.js

import { AppState } from '../utils/app-state.js';
import { makerKey } from '../data/catalog-search.js';
import { refOf } from '../data/machine-add.js';
import { NOT_SHARED, loadPhoto, othersWillSee, photoIsForAll, photoWaitsFor, photoWaitsText, samePlace, whyOnlyYou, removePhoto, savePhoto } from '../data/machine-photos-data.js';
import { gymPhoto, gymPhotos, gymPhotosNow, sharedMachinesAt, sharedMachinesNow, photosLoaded, reportPhoto, sayTheyAreOne, sharesAt } from '../data/shared-gyms-data.js';
import { idsOf, linesOf } from '../features/gym-list.js';
import { gymNow, lookForGym } from '../features/gym-session-context.js';
import { once } from './busy.js';
import { confirmSheet } from './confirm-sheet.js';
import { isPhoto, ownRow, rowsHTML } from './machine-row.js';
import { takePhoto } from './machine-photo.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr, escapeHtml, escapeJsArg, showNotification } from './ui-helpers.js';

const MORE = 'machine-more';
const TWICE = 'machine-twice';

const machine = (id) => (AppState._cachedEquipment || []).find((e) => e.id === id);
const gyms = () => AppState._cachedLocations || [];
const itsGyms = (m) => gyms().filter((l) => (m.locationIds || []).includes(l.id) || (m.locations || []).includes(l.name));
const redraw = (id) => { if (document.querySelector('.equipment-detail')?.dataset.equipmentId === id) window.openEquipmentDetail(id); };
const box = (id) => [...document.querySelectorAll('[data-machine-photo]')].find((el) => el.dataset.machinePhoto === id);

/** Every id it has on a shared gym's list: somebody else may have listed it another way. */
const idsAt = (m, gym) => m.listing?.listedIds || [...new Set([...idsOf(m), ...(m.listing ? [] : linesOf(m, sharedMachinesNow(gym.sharedGymId), refOf).map((l) => l.id))])];

/** A photo somebody took of it at a gym you share, when you have none: {gym, machineId, thumb} */
function othersPhoto(m) {
    if (isPhoto(m.photo)) return null;
    for (const gym of itsGyms(m).filter((l) => l.sharedGymId)) {
        const there = gymPhotosNow(gym.sharedGymId);
        const machineId = there.size ? idsAt(m, gym).find((id) => there.has(id)) : null;
        if (machineId) return { gym, machineId, thumb: there.get(machineId) };
    }
    return null;
}

/** The shared gym they're standing in with this machine, or null: only a photo from there is for others. */
function gymForAll(m) {
    const here = gymNow();
    const there = itsGyms(m).filter((l) => samePlace(l.name, here));
    const gym = there.find((l) => l.name === (m.listing ? here : from || here)) || there[0];
    return gym && photoIsForAll(gym, here) ? gym : null;
}

/** Where they have to be before they can take a photo of it, or null. */
export const waitsFor = (m) => photoWaitsFor(from && !m.listing ? [from] : [...new Set([...itsGyms(m).map((g) => g.name), ...(m.locations || [])])], gymNow());

let from = null;
/** The gym whose list its page was opened from: a photo is of the one there, though it's at another gym of theirs too. null: from somewhere else. */
export const openedFrom = (gymName) => { from = gymName || null; };

// The server leaves a photo's notes out, which are at its start: the same picture still ends the same.
const endOf = (url) => (isPhoto(url) ? window.atob(url.split(',')[1]).slice(-200) : '');

/** Under their own photo: who sees it. '' while that's still loading. */
function whoSeesIt(m) {
    if (NOT_SHARED[m.photoNo]) return NOT_SHARED[m.photoNo];
    const gym = m.photoAt && itsGyms(m).find((l) => l.id === m.photoAt && l.sharedGymId);
    if (!gym) {
        const near = itsGyms(m).find(sharesAt);
        if (!near) return whyOnlyYou(itsGyms(m), gymNow());
        return `Only you see this photo. ${samePlace(near.name, gymNow()) ? 'Take a new one here' : `Take a new one while you're at ${near.name}`} to share it`;
    }
    const up = photosLoaded(gym.sharedGymId) && idsAt(m, gym).map((id) => gymPhotosNow(gym.sharedGymId).get(id)).find(Boolean);
    if (up === false) return '';
    if (!up) return `People at ${gym.name} see it once we've checked it`;
    return endOf(up) === endOf(m.photo) ? `People at ${gym.name} see this photo` : `People at ${gym.name} see someone else's photo of it`;
}

function shotHTML(m) {
    const thumb = isPhoto(m.photo) ? m.photo : othersPhoto(m)?.thumb;
    if (isPhoto(thumb)) return `<img class="machine-shot" src="${escapeAttr(thumb)}" alt="Photo of this machine">${isPhoto(m.photo) ? `<p class="field-helper machine-shot__who">${escapeHtml(whoSeesIt(m))}</p>` : ''}`;
    if (waitsFor(m)) return `<p class="field-helper machine-shot__who">${escapeHtml(photoWaitsText(waitsFor(m)))}</p>`;
    return `
        <button type="button" class="group srow srow--button srow--clickable machine-shoot" onclick="${m.listing ? 'takeListedPhoto()' : `takeMachinePhoto('${escapeJsArg(m.id)}')`}">
            <i class="fas fa-camera" aria-hidden="true"></i>
            <span class="srow-info"><span class="srow-name">Take a photo</span>
            <span class="srow-desc">${gymForAll(m) ? othersWillSee() : escapeHtml(whyOnlyYou(itsGyms(m), gymNow()))}</span></span>
        </button>`;
}

export const machineShotHTML = (m) => `<div data-machine-photo="${escapeAttr(m.id)}">${shotHTML(m)}</div>`;

/** The photos, and the list that says which of them are of this machine: somebody else may have listed it under another id. */
const readPhotos = (gymId) => Promise.all([gymPhotos(gymId), sharedMachinesAt(gymId)].map((p) => p.catch(() => null)));

/** The small one shows at once; the large one, and other people's, arrive after the page. */
export async function fillMachineShot(m) {
    // The camera is only there when they are: they may have walked in, or out, since the app opened.
    if (from || m.locations?.length || itsGyms(m).length) {
        const before = waitsFor(m);
        lookForGym(gyms()).then(() => { const place = box(m.id); if (place && !place.querySelector('img') && waitsFor(m) !== before) place.innerHTML = shotHTML(m); });
    }
    try {
        if (!isPhoto(m.photo)) {
            await Promise.all(itsGyms(m).filter((l) => l.sharedGymId).map((l) => readPhotos(l.sharedGymId)));
            const place = box(m.id);
            if (place && !place.querySelector('img') && othersPhoto(m)) place.innerHTML = shotHTML(m);
        }
        const at = isPhoto(m.photo) && m.photoAt && itsGyms(m).find((l) => l.id === m.photoAt)?.sharedGymId;
        if (at) {
            await readPhotos(at);
            const who = box(m.id)?.querySelector('.machine-shot__who');
            if (who) who.textContent = whoSeesIt(m);
        }
        const others = othersPhoto(m);
        const large = isPhoto(m.photo) ? await loadPhoto(m.id) : others ? await gymPhoto(others.gym.sharedGymId, others.machineId) : null;
        const img = box(m.id)?.querySelector('img');
        if (img && isPhoto(large)) img.src = large;
    } catch (error) {
        console.warn('A machine photo did not load:', error); // the small one stays
    }
}

/** Called from the tap: iOS only opens the camera then. */
export function takeMachinePhoto(id) {
    closeSheet(MORE);
    const m = machine(id);
    if (m && !waitsFor(m)) takePhotoOf(m, () => m);
}

/** @param {object} m @param {() => object|Promise<object|null>} theirs - the machine of theirs to keep it on, once there is a photo. null: it couldn't be added */
export function takePhotoOf(m, theirs) {
    const gym = gymForAll(m);
    takePhoto((photo) => once(`machine-photo-${m.id}`, async () => {
        if (!photo) { showNotification("Couldn't read that photo. Try again", 'error'); return; }
        const own = await theirs();
        if (!own) return;
        try {
            const { answer } = await savePhoto(own, photo, gym);
            if (!gym || !photo.nobody) showNotification(`Saved. ${whyOnlyYou(itsGyms(m), gymNow())}`, 'success');
            // The page shows the photo at once. Whether others get to see it is for the server to say.
            else answer.then((state) => {
                if (NOT_SHARED[state]) showNotification(NOT_SHARED[state], 'info', 6000);
                else showNotification(state === 'shared' ? `Saved. People at ${gym.name} see it` : `Saved. People at ${gym.name} see it once we've checked it`, 'success');
                redraw(own.id); // the owner's own is up by now, and the line under it says so
            });
        } catch (error) {
            console.error('❌ Saving a machine photo failed:', error);
            showNotification("Couldn't save the photo. Try again", 'error');
        }
        redraw(own.id);
    }), { gymName: gym?.name || '' });
}

const removeShot = async (m) => {
    closeSheet(MORE, { immediate: true });
    if (m.photoAt && !(await confirmSheet({
        title: 'Take this photo down for everyone?',
        message: "It helps others at the gym find the machine. Take it down if it's a mistake or somebody is in it.",
        confirmLabel: 'Take it down',
        cancelLabel: 'Leave it up',
        destructive: true,
    }))) return undefined;
    return once(`machine-photo-${m.id}`, () => removeNow(m));
};

async function removeNow(m) {
    try {
        await removePhoto(m);
        showNotification('Photo removed', 'success');
    } catch (error) {
        console.error('❌ Removing a machine photo failed:', error);
        showNotification("Couldn't remove the photo. Try again", 'error');
    }
    redraw(m.id);
}

/** Hidden for everyone until the owner has looked. */
export const reportPhotoOf = ({ gym, machineId }, after = () => {}) => once('report-photo', async () => {
    try {
        const { state } = await reportPhoto({ locationId: gym.id, machineId });
        if (state === 'deleted') showNotification("That was your own photo, so it's deleted for everyone", 'success', 4000);
        else if (state === 'enough') showNotification("That's all you can report today. Tell us with Report a problem in Settings", 'warning', 6000);
        else showNotification("Thanks. Nobody sees it until we've looked", 'success', 6000, { label: 'Undo', onClick: () => reportPhoto({ locationId: gym.id, machineId, undo: true })
            .then(() => gymPhotos(gym.sharedGymId, { fresh: true })).then(after)
            .catch((error) => { console.error('❌ Taking back a photo report failed:', error); showNotification("Couldn't undo that. Try again", 'error'); }) });
    } catch (error) {
        console.error('❌ Reporting a photo failed:', error);
        showNotification("Couldn't report it. Try again", 'error');
    }
    after();
});

// ── "…" ──────────────────────────────────────────────────────────────

/** @param {object} m @param {string} word - "machine", or "equipment" for a bar */
function choices(m, word) {
    const own = isPhoto(m.photo);
    return [
        ...(waitsFor(m) ? [] : [['photo', own ? 'Take a new photo' : 'Take a photo']]),
        ...(own ? [['noPhoto', 'Remove the photo']] : othersPhoto(m) ? [['report', 'Report this photo']] : []),
        ['edit', 'Change its name or brand'],
        ['gyms', "Gyms it's at"],
        ...(itsGyms(m).some(sharesAt) ? [['twice', 'Listed twice? Tell us']] : []),
        ...(m.exerciseTypes?.length ? [['move', 'Move my sets to another exercise']] : []),
        ['delete', `Delete ${word}`],
    ];
}

export function openMachineMore(id, word = 'machine') {
    const m = machine(id);
    if (!m) return;
    openSheet({
        id: MORE,
        title: m.function || m.name,
        bodyHTML: `<div class="group">${choices(m, word).map(([what, label]) => `
            <button type="button" class="srow srow--button srow--clickable${what === 'delete' ? ' machine-more__delete' : ''}" onclick="chooseMachineMore('${escapeJsArg(id)}', '${what}')">
                <span class="srow-info"><span class="srow-name">${label}</span></span>
            </button>`).join('')}</div>`,
        actions: [{ label: 'Close', onClick: 'closeMachineMore()' }],
    });
}

export function chooseMachineMore(id, what) {
    const m = machine(id);
    if (!m) return undefined;
    if (what === 'photo') return takeMachinePhoto(id);
    if (what === 'noPhoto') return removeShot(m);
    const others = othersPhoto(m);
    closeSheet(MORE, { immediate: true });
    if (what === 'report') return others && reportPhotoOf(others, () => redraw(id));
    if (what === 'twice') return openTwice(m);
    return { edit: window.openEquipmentIdentitySheet, gyms: window.openMachineGyms, move: window.moveMachineToExercise, delete: window.deleteEquipmentFromLibrary }[what]?.(id);
}

// ── Listed twice ─────────────────────────────────────────────────────

function openTwice(m) {
    const others = (AppState._cachedEquipment || []).filter((e) => e.id !== m.id && e.brand && e.brand !== 'Unknown')
        .sort((a, b) => (makerKey(b.brand) === makerKey(m.brand)) - (makerKey(a.brand) === makerKey(m.brand)) || String(a.function || a.name).localeCompare(String(b.function || b.name)));
    const rows = (typed = '') => {
        const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
        const fit = others.filter((e) => words.every((w) => `${e.brand} ${e.name}`.toLowerCase().includes(w)));
        return fit.length ? rowsHTML(fit.map((e) => ownRow(e, { onclick: `sayListedTwice('${escapeJsArg(m.id)}', '${escapeJsArg(e.id)}')` }))) : '<p class="field-helper">No other machine of yours has that name.</p>';
    };
    const sheet = openSheet({
        id: TWICE,
        title: 'Which one is the same?',
        subtitle: `As ${m.function || m.name}`,
        size: 'tall',
        bodyHTML: rows(),
        search: { placeholder: 'Search your machines…', onInput: (value) => sheet.setBody(rows(value)) },
        actions: [{ label: 'Close', onClick: 'closeMachineMore()' }],
    });
}

const SAID = {
    noted: ["Thanks. We'll look at it", 'success'],
    one: ['Others already see them as one machine', 'info'],
    enough: ["Thanks, that's enough for today", 'info'],
    private: ['Only you see one of them, so you can delete the one you don\'t need', 'info'],
};
export const sayListedTwice = (id, otherId) => once('listed-twice', async () => {
    closeSheet(TWICE);
    try {
        const { state } = await sayTheyAreOne(id, otherId);
        showNotification(...(SAID[state] || SAID.noted), 5000);
    } catch (error) {
        console.error('❌ Saying a machine is listed twice failed:', error);
        showNotification("Couldn't send that. Try again", 'error');
    }
});

if (typeof window !== 'undefined') {
    window.takeMachinePhoto = takeMachinePhoto;
    window.openMachineMore = openMachineMore;
    window.chooseMachineMore = chooseMachineMore;
    window.sayListedTwice = sayListedTwice;
    window.closeMachineMore = () => { closeSheet(MORE); closeSheet(TWICE); };
}

// The photo on a machine's page, and what's behind its "…": a new photo, reporting one, "Listed twice", its gyms, deleting it - core/ui/machine-more-ui.js

import { AppState } from '../utils/app-state.js';
import { makerKey } from '../data/catalog-search.js';
import { loadPhoto, photoIsForAll, whyOnlyYou, removePhoto, savePhoto } from '../data/machine-photos-data.js';
import { gymPhoto, gymPhotos, gymPhotosNow, reportPhoto, sayTheyAreOne, sharesAt } from '../data/shared-gyms-data.js';
import { idsOf } from '../features/gym-list.js';
import { getSessionGym } from '../features/gym-session-context.js';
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

/** A photo somebody took of it at a gym you share, when you have none: {gym, machineId, thumb} */
function othersPhoto(m) {
    if (isPhoto(m.photo)) return null;
    for (const gym of itsGyms(m).filter((l) => l.sharedGymId)) {
        const there = gymPhotosNow(gym.sharedGymId);
        const machineId = idsOf(m).find((id) => there.has(id));
        if (machineId) return { gym, machineId, thumb: there.get(machineId) };
    }
    return null;
}

/** The shared gym they're standing in with this machine, or null: only a photo from there is for others. */
function gymForAll(m) {
    const here = getSessionGym();
    const gym = itsGyms(m).find((l) => l.name === here);
    return gym && photoIsForAll(gym, here) ? gym : null;
}

function shotHTML(m) {
    const thumb = isPhoto(m.photo) ? m.photo : othersPhoto(m)?.thumb;
    if (isPhoto(thumb)) return `<img class="machine-shot" src="${escapeAttr(thumb)}" alt="Photo of this machine">`;
    return `
        <button type="button" class="group srow srow--button srow--clickable machine-shoot" onclick="takeMachinePhoto('${escapeJsArg(m.id)}')">
            <i class="fas fa-camera" aria-hidden="true"></i>
            <span class="srow-info"><span class="srow-name">Take a photo</span>
            <span class="srow-desc">${gymForAll(m) ? 'People at this gym see it too' : escapeHtml(whyOnlyYou(itsGyms(m), getSessionGym()))}</span></span>
        </button>`;
}

export const machineShotHTML = (m) => `<div data-machine-photo="${escapeAttr(m.id)}">${shotHTML(m)}</div>`;

/** The small one shows at once; the large one, and other people's, arrive after the page. */
export async function fillMachineShot(m) {
    try {
        if (!isPhoto(m.photo)) {
            const lists = itsGyms(m).filter((l) => l.sharedGymId && !gymPhotosNow(l.sharedGymId).size);
            await Promise.all(lists.map((l) => gymPhotos(l.sharedGymId).catch(() => null)));
            const place = box(m.id);
            if (place && !place.querySelector('img') && othersPhoto(m)) place.innerHTML = shotHTML(m);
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
    if (!m) return;
    const gym = gymForAll(m);
    takePhoto((photo) => once(`machine-photo-${id}`, async () => {
        if (!photo) { showNotification("Couldn't read that photo. Try again", 'error'); return; }
        try {
            await savePhoto(m, photo, gym);
            showNotification(gym && photo.nobody ? `Saved. People at ${gym.name} see it too` : `Saved. ${whyOnlyYou(itsGyms(m), getSessionGym())}`, 'success');
        } catch (error) {
            console.error('❌ Saving a machine photo failed:', error);
            showNotification("Couldn't save the photo. Try again", 'error');
        }
        redraw(id);
    }), { gymName: gym?.name || '' });
}

const removeShot = async (m) => {
    closeSheet(MORE, { immediate: true });
    if (m.photoAt && !(await confirmSheet({
        title: 'Take this photo down for everyone?',
        message: "It's on the gym's list, where it helps others find the machine. Take it down if it's a mistake or somebody is in it.",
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
        ['photo', own ? 'Take a new photo' : 'Take a photo'],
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

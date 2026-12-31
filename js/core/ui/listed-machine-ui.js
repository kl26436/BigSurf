// A machine others put on a gym's list that isn't in their library yet: the same page as one of their own. Looking saves nothing; a photo, a weight, a note or "Add to my machines" puts it in their machines first - core/ui/listed-machine-ui.js

import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { catalogNow } from '../data/machine-add.js';
import { resolveCatalogRef } from '../data/equipment-catalog-helpers.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { isOfflineError } from '../data/offline.js';
import { gymPhotosNow, helpsFillLists, reportMachine } from '../data/shared-gyms-data.js';
import { loadLabel } from '../features/find-machine.js';
import { isDoubted, listingNote } from '../features/gym-list.js';
import { listedRef, MACHINE_TYPES } from '../features/machine-finds.js';
import { once } from './busy.js';
import { backToEquipmentList, BASE_WEIGHT_TYPES, openMachineAfterAdding, showMachinePage } from './equipment-library-ui.js';
import { guideThumbHtml } from './exercise-guide-ui.js';
import { lookHTML } from './machine-look.js';
import { fillMachineShot, machineShotHTML, reportPhotoOf, takePhotoOf, waitsFor } from './machine-more-ui.js';
import { isPhoto, makerTagHTML, startsAt } from './machine-row.js';
import { offerStartingWeight } from './shared-gym-ui.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr, escapeHtml, showNotification } from './ui-helpers.js';

const MORE = 'listed-machine-more';
let on = null; // the one on show: {l, gym, exercises, onUse, onChange, m, said}

const nameOf = (l) => `${l.maker} ${l.name}`;
const showing = (l) => on?.l === l && document.querySelector('.equipment-detail')?.dataset.equipmentId === l.id;

/**
 * @param {object} l - its line on the shared list
 * @param {{gym: object, exercises: string[], onUse: Function, onChange: Function}} o
 *   onUse: puts it in their library and returns it with `isNew` and `undo`, or null · onChange: the list changed
 */
export function openListedPage(l, { gym, exercises, onUse, onChange }) {
    // The way the photo box reads a machine of theirs at this gym.
    const m = { id: l.id, listing: l, brand: l.maker, function: l.name, equipmentType: l.loads, locations: [gym.name], locationIds: [gym.id] };
    on = { l, gym, exercises, onUse, onChange, m, said: '' };
    draw();
}

const row = (label, value, does) => `
    <button type="button" class="srow srow--button srow--clickable" onclick="${does}">
        <span class="srow-info"><span class="srow-name">${label}</span></span>
        <span class="srow-right"><span class="srow-value">${escapeHtml(value)}</span> <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i></span>
    </button>`;
const fact = (label, value) => (value ? `<div class="srow"><span class="srow-info"><span class="srow-name">${label}</span></span><span class="srow-right"><span class="srow-value">${escapeHtml(value)}</span></span></div>` : '');

function weightSaid(l, known) {
    const offers = l.weight?.offers || [];
    if (offers.length > 1) return `${offers.length} different numbers`;
    return startsAt(offers[0]?.lb || known?.startingWeight?.lb).replace('Starts at ', '') || 'Not set';
}

/** Is it still there? Small, and only for a gym they share. */
function answersHTML({ l, gym, said }) {
    if (!helpsFillLists() || gym.shared !== true) return '';
    const note = listingNote(l);
    if (said) return '<p class="field-helper">You said it\'s here. Thanks.</p>';
    return `
        <div class="group"><div class="srow listed-here">
            <span class="srow-info"><span class="srow-name">${note || 'Is it here?'}</span>${note ? `
            <span class="srow-desc">${isDoubted(l) ? 'Do you see it?' : 'Is it here?'}</span>` : ''}</span>
            <span class="srow-right">
                <button type="button" class="btn btn-secondary btn-sm" onclick="sayListedMachine('here')">It's here</button>
                <button type="button" class="btn btn-secondary btn-sm" onclick="sayListedMachine('gone')">Not here</button>
            </span>
        </div></div>`;
}

function draw() {
    const { l, exercises, m } = on;
    const known = resolveCatalogRef(l.catalogRef || listedRef({ ...m, name: nameOf(l), line: l.line }, catalogNow()), catalogNow())?.machine;
    showMachinePage({
        id: l.id,
        title: l.name,
        more: 'openListedMore()',
        html: (fold) => `
            <p class="machine-by">${makerTagHTML(l.maker)}${l.line && l.line !== l.name ? ` <span>${escapeHtml(l.line)}</span>` : ''}</p>
            ${lookHTML({ video: known?.videos?.[0], brand: l.maker, page: known?.page })}
            ${machineShotHTML(m)}
            <div class="group">
                ${BASE_WEIGHT_TYPES.includes(l.loads) ? row('Starting weight', weightSaid(l, known), "useListedMachine('weight')") : ''}
                ${fact(MACHINE_TYPES.includes(l.loads) ? 'How it loads' : 'Type', loadLabel(l.loads))}
                ${fact('Model', l.model)}
                ${exercises.length ? fold('uses', 'Used for', exercises.length > 1 ? `${exercises.length} exercises` : exercises[0], `<div class="group">${exercises.map((name) => `
                    <div class="row-card row-card--static">
                        <span class="equip-uf-pic" data-guide-pic="${escapeAttr(name)}">${guideThumbHtml(name)}</span>
                        <div class="row-card__content"><div class="row-card__title">${escapeHtml(name)}</div></div>
                    </div>`).join('')}</div>`) : ''}
                ${row('My notes', '', "useListedMachine('notes')")}
            </div>
            <button type="button" class="btn btn-primary btn-full listed-add" onclick="useListedMachine()">Add to my machines</button>
            ${answersHTML(on)}`,
    });
    fillMachineShot(m);
}

// ── Making it theirs ─────────────────────────────────────────────────

/** In their machines from here on, or null when that failed. */
async function makeItTheirs({ l, onUse, onChange }, { undoable = true } = {}) {
    const machine = await onUse();
    if (!machine) showNotification("Couldn't add that machine. Try again", 'error');
    else {
        onChange();
        const undo = undoable && machine.isNew && machine.undo && { label: 'Undo', onClick: () => once('shared-machine', async () => {
            try {
                await machine.undo();
                showNotification(`${nameOf(l)} is out of your machines`, 'success');
            } catch (error) {
                console.error('❌ Taking a machine back out failed:', error);
                showNotification("Couldn't undo that. Try again", 'error');
            }
            onChange();
            if (document.querySelector('.equipment-detail')?.dataset.equipmentId === machine.id) backToEquipmentList();
        }) };
        showNotification(`${nameOf(l)} is in your machines`, 'success', 5000, undo || null);
    }
    return machine;
}

/** @param {''|'weight'|'notes'} then - what they tapped: it opens on their own page */
export const useListedMachine = (then = '') => once('shared-machine', async () => {
    const it = on;
    if (!it) return;
    const machine = await makeItTheirs(it);
    if (!machine || !showing(it.l)) return;
    const { l, gym, onChange } = it;
    const unweighed = machine.isNew && !(machine.baseWeight > 0) && l.weight?.offers?.length;
    await openMachineAfterAdding(machine.id, unweighed ? '' : then);
    if (unweighed) offerStartingWeight(l, { gym, machine, onChange: () => { onChange(); openMachineAfterAdding(machine.id); } });
});

/** Called from the tap: iOS only opens the camera then. It's theirs once there is a photo to keep. */
export function takeListedPhoto() {
    closeSheet(MORE);
    const it = on;
    if (!it || waitsFor(it.m)) return;
    takePhotoOf(it.m, async () => {
        const machine = await makeItTheirs(it, { undoable: false }); // the photo has its own way out, in "…"
        if (machine && showing(it.l)) await openMachineAfterAdding(machine.id);
        return machine && ((AppState._cachedEquipment || []).find((e) => e.id === machine.id) || machine);
    });
}

// ── "It's here" and "Not here" ───────────────────────────────────────

const setHidden = (gym, hiddenMachines) => new FirebaseWorkoutManager(AppState).updateLocation(gym.id, { hiddenMachines }).then(() => Object.assign(gym, { hiddenMachines }));

const takeBack = ({ l, gym, onChange }) => once('shared-machine', async () => {
    try {
        await setHidden(gym, (gym.hiddenMachines || []).filter((id) => id !== l.id));
        onChange();
        await reportMachine({ locationId: gym.id, machineId: l.id, said: 'undo' });
        showNotification(`${nameOf(l)} is back`, 'success');
    } catch (error) {
        if (!isOfflineError(error)) console.error('❌ Taking back an answer failed:', error);
        showNotification("You see it again. We couldn't tell the others", 'info');
    }
    onChange();
});

/** @param {'here'|'gone'} said - "gone" hides it for them right away, also when the others can't be told */
export const sayListedMachine = (said) => once('shared-machine', async () => {
    const it = on;
    if (!it) return;
    const { l, gym, onChange } = it;
    const gone = said === 'gone';
    const undo = gone ? { label: 'Undo', onClick: () => takeBack(it) } : null;
    if (gone) backToEquipmentList();
    try {
        if (gone) await setHidden(gym, [...new Set([...(gym.hiddenMachines || []), l.id])]);
        else if (gym.hiddenMachines?.includes(l.id)) await setHidden(gym, gym.hiddenMachines.filter((id) => id !== l.id));
        const { state } = await reportMachine({ locationId: gym.id, machineId: l.id, said });
        it.said = said;
        if (!gone && showing(l)) draw();
        showNotification(state === 'gone' ? `${nameOf(l)} is off the list` : gone ? 'Hidden for you' : "Thanks, that's noted", 'success', 4000, undo);
    } catch (error) {
        const offline = isOfflineError(error);
        if (!offline) console.error('❌ Answer about a machine failed:', error);
        showNotification(gone ? "Hidden for you. We couldn't tell the others" : "Couldn't save that. Try again", offline || gone ? 'info' : 'error', 4000, undo);
    }
    onChange();
});

// ── "…" ──────────────────────────────────────────────────────────────

export function openListedMore() {
    if (!on) return;
    const { l, gym, m } = on;
    const choices = [
        ...(waitsFor(m) ? [] : [['takeListedPhoto()', 'Take a photo']]),
        ...(isPhoto(gymPhotosNow(gym.sharedGymId).get(l.id)) ? [['reportListedPhoto()', 'Report this photo']] : []),
        ...(Config.PROBLEM_REPORTS_ENABLED ? [['reportListedMachine()', "Something's wrong with this"]] : []),
    ];
    openSheet({
        id: MORE,
        title: l.name,
        bodyHTML: `<div class="group">${choices.map(([does, label]) => `
            <button type="button" class="srow srow--button srow--clickable" onclick="${does}"><span class="srow-info"><span class="srow-name">${label}</span></span></button>`).join('')}</div>`,
        actions: [{ label: 'Close', onClick: 'closeListedMore()' }],
    });
}

function reportListedPhoto() {
    closeSheet(MORE);
    const it = on;
    return reportPhotoOf({ gym: it.gym, machineId: it.l.id }, () => { it.onChange(); if (showing(it.l)) draw(); });
}

function reportListedMachine() {
    closeSheet(MORE);
    window.openProblemReport?.(`${nameOf(on.l)} at ${on.gym.name}: `);
}

if (typeof window !== 'undefined') {
    window.useListedMachine = useListedMachine;
    window.takeListedPhoto = takeListedPhoto;
    window.sayListedMachine = sayListedMachine;
    window.openListedMore = openListedMore;
    window.reportListedPhoto = reportListedPhoto;
    window.reportListedMachine = reportListedMachine;
    window.closeListedMore = () => closeSheet(MORE);
}

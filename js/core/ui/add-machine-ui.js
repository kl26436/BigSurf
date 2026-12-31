// The one form to add a machine, opened from every place that adds one: its name, its maker, "Is it one of these?", a photo, and what the label says - core/ui/add-machine-ui.js

import { AppState } from '../utils/app-state.js';
import { equipNameKey, makerKey } from '../data/catalog-search.js';
import { photoIsForAll, photoWaitsFor, photoWaitsText, savePhoto, whyOnlyYou } from '../data/machine-photos-data.js';
import { addFromList, addTyped, catalogNow, undoAdded } from '../data/machine-add.js';
import { resolveCatalogRef } from '../data/equipment-catalog-firestore.js';
import { findMakers, LOAD_CHOICES, makersIn, makersOf, splitTyped } from '../features/find-machine.js';
import { gymNow, lookForGym } from '../features/gym-session-context.js';
import { listMatches, MACHINE_TYPES } from '../features/machine-finds.js';
import { machinesAtGym } from '../features/machines-list.js';
import { once } from './busy.js';
import { lookHTML } from './machine-look.js';
import { machinePicHTML, startsAt, whichOneHTML } from './machine-row.js';
import { takePhoto } from './machine-photo.js';
import { closeSheet, openSheet } from './sheet.js';
import { displayWeight, escapeAttr, escapeHtml, escapeJsArg, showNotification, unitLabel } from './ui-helpers.js';

const ID = 'add-machine-sheet';
const CHIPS = 6;
const NOTHING = { sure: null, ask: [], askMore: 0 };
let form = null;

const owned = () => AppState._cachedEquipment || [];
const myUnit = () => (AppState.globalUnit === 'kg' ? 'kg' : 'lbs');
const savedGym = (name) => (AppState._cachedLocations || []).find((l) => l.name === name) || null;
const slot = (name) => document.querySelector(`#${ID} [data-slot="${name}"]`);

/** The machines in the list it could be, while they type. `sure`: the name says which one, word for word. */
function matches() {
    if (!form.maker || form.name.trim().length < 2) return NOTHING;
    // A type they tapped rules others out. One that came with a picked machine doesn't: the rows stay where they are.
    const type = form.saidType || 'Machine';
    if (!MACHINE_TYPES.includes(type)) return NOTHING;
    return listMatches({ brand: form.maker, function: form.name, name: form.name, equipmentType: type }, catalogNow());
}

const alreadyMine = () => {
    const key = equipNameKey(form.name);
    return key && owned().find((e) => makerKey(e.brand === 'Unknown' ? '' : e.brand) === makerKey(form.maker) && equipNameKey(e.function || e.name) === key);
};

function makerHTML() {
    if (form.maker) {
        return `<button type="button" class="field-input add-machine__maker" onclick="addMachineTap('noMaker')">
            <span>${escapeHtml(form.maker)}</span><span>Change</span></button>`;
    }
    return `<input type="text" class="field-input" aria-label="Brand" placeholder="Type it, or tap one" autocomplete="off" enterkeyhint="done"
            value="${escapeAttr(form.makerTyped)}" oninput="addMachineTyped('maker', this.value)">
        <div class="chips chips--wrap" data-slot="makers">${makerChipsHTML()}</div>`;
}

function makerChipsHTML() {
    const typed = form.makerTyped.trim();
    const all = makersIn(catalogNow());
    const names = typed ? findMakers(typed, all).map((m) => m.name) : form.near.slice(0, CHIPS);
    const chip = (name, label = name) => `<button type="button" class="chip" onclick="addMachineTap('maker', '${escapeJsArg(name)}')">${escapeHtml(label)}</button>`;
    const isOne = names.some((n) => makerKey(n) === makerKey(typed));
    return names.map((n) => chip(n)).join('') + (typed && !isOne ? chip(typed, `Use “${typed}”`) : '');
}

/** The name says which one it is, so there's nothing to ask: what it is, and what gets filled in. */
function knownHTML({ machine, line }) {
    return `<div class="add-machine__known">
        <div class="row-card row-card--static">
            ${machinePicHTML({ exercise: machine.uses?.[0]?.exercise, type: machine.type || line.type })}
            <span class="row-card__content"><span class="row-card__title">${escapeHtml(machine.name)}</span>
                <span class="row-card__subtitle">${escapeHtml([line.name, startsAt(machine.startingWeight?.lb), 'In the machine list'].filter(Boolean).join(' · '))}</span></span>
        </div>
        ${lookHTML({ video: machine.videos?.[0], brand: form.maker, page: machine.page })}
        <button type="button" class="btn-text find-more" onclick="addMachineTap('unsure')">It's another one</button>
    </div>`;
}

function askHTML() {
    const { sure, ask, askMore } = matches();
    if (sure && !form.unsure) return knownHTML(sure);
    if (form.unsure || !ask.length) {
        return form.unsure && (sure || ask.length)
            ? '<p class="field-helper">That\'s fine. It gets a “Which one?” mark in your list, for when you find out.</p>' : '';
    }
    return whichOneHTML({
        fits: ask, brand: form.maker, more: askMore, picked: form.ref, has: new Set(owned().map((e) => e.catalogRef).filter(Boolean)),
        onPick: (ref) => `addMachineTap('pick', '${escapeJsArg(ref)}')`,
        last: 'None of these, or not sure', onLast: "addMachineTap('unsure')",
    });
}

function photoHTML() {
    const waits = photoWaitsFor([form.gym].filter(Boolean), gymNow());
    if (waits && !form.photo) return `<p class="field-helper">${escapeHtml(photoWaitsText(waits))}</p>`;
    const all = form.photo ? form.photoFor : photoIsForAll(savedGym(form.gym), gymNow());
    return `<div class="group"><button type="button" class="row-card" onclick="addMachineTap('photo')">
        ${form.photo ? machinePicHTML({ photo: form.photo.thumb }) : '<span class="machine-pic" aria-hidden="true"><i class="fas fa-camera"></i></span>'}
        <span class="row-card__content">
            <span class="row-card__title">${form.photo ? 'Photo added' : 'Take a photo'}</span>
            <span class="row-card__subtitle">${form.photo ? `${all && form.photo.nobody ? 'People at this gym will see it' : 'Only you see it'}. Tap to take it out` : all ? 'Optional. People at this gym see it too, so only the machine, no people.' : `Optional. ${escapeHtml(whyOnlyYou([savedGym(form.gym)].filter(Boolean), gymNow()))}.`}</span>
        </span>
    </button></div>`;
}

const loadsHTML = () => LOAD_CHOICES.map(({ label, type }) => `
    <button type="button" class="${form.type === type ? 'active' : ''}" aria-pressed="${form.type === type}" onclick="addMachineTap('type', '${type}')">${label}</button>`).join('');

function mineHTML() {
    const had = form.ref ? owned().find((e) => e.catalogRef === form.ref) : alreadyMine();
    if (!had) return '';
    const here = !form.gym || (had.locations || []).includes(form.gym);
    return `<p class="field-helper">You already have this one${here ? '' : `. This puts it at ${escapeHtml(form.gym)} too`}.</p>`;
}

const buttonText = () => (form.ref ? `${form.confirm} ${resolveCatalogRef(form.ref, catalogNow())?.machine.name || 'it'}` : `${form.confirm} it`);

function draw(...names) {
    const how = { maker: makerHTML, makers: makerChipsHTML, ask: askHTML, photo: photoHTML, loads: loadsHTML, mine: mineHTML, go: () => escapeHtml(buttonText()) };
    for (const name of names) {
        const el = slot(name);
        if (el) el.innerHTML = how[name]();
    }
}

/**
 * @param {{typed?: string, maker?: string, gym?: string|null, unit?: string, exerciseTypes?: string[], confirm?: string,
 *   onAdded?: (added: object) => void, onClose?: Function}} [o]
 *   typed: what's in the search, maker and all · confirm: the word on the button ("Add") ·
 *   onAdded: says it was added; without it a toast does
 */
export function openAddMachine({ typed = '', maker = '', gym = null, unit = myUnit(), exerciseTypes = [], confirm = 'Add', onAdded = sayAdded, onClose = () => {} } = {}) {
    const makers = makersIn(catalogNow());
    const own = makersOf(owned()).map((name) => ({ name }));
    const said = splitTyped(typed, { maker, makers: [...makers, ...own.filter((o) => !makers.some((m) => makerKey(m.name) === makerKey(o.name)))], catalog: catalogNow() });
    const near = makersOf(gym ? machinesAtGym(owned(), { name: gym }) : owned());
    form = {
        name: said.name, maker: said.maker, makerTyped: '', near: near.length ? near : makers.map((m) => m.name),
        type: null, saidType: null, lb: '', ref: null, unsure: false, photo: null, gym, unit, exerciseTypes, confirm, onAdded, done: false,
    };
    // "Cable row" loads by cable. Any other guess waits for a tap.
    if (/\b(cable|pulley|crossover)\b/i.test(form.name)) form.type = form.saidType = 'Cable';
    const mine = form;
    openSheet({
        id: ID,
        title: 'Add a machine',
        subtitle: gym ? `At ${gym}` : '',
        size: 'tall',
        bodyHTML: `
            <div class="field"><label class="field-label" for="add-machine-name">Name</label>
                <input type="text" id="add-machine-name" class="field-input" autocomplete="off" enterkeyhint="done" placeholder="What the label says"
                    value="${escapeAttr(form.name)}" oninput="addMachineTyped('name', this.value)"></div>
            <div class="field"><div class="field-label">Brand</div><div data-slot="maker">${makerHTML()}</div></div>
            <div data-slot="ask">${askHTML()}</div>
            <div data-slot="photo">${photoHTML()}</div>
            <div class="field"><div class="field-label">How it loads</div><div class="segmented" role="group" aria-label="How it loads" data-slot="loads">${loadsHTML()}</div></div>
            <div class="field"><label class="field-label" for="add-machine-lb">Starting weight, if the label says</label>
                <div class="add-machine__weight"><input type="text" id="add-machine-lb" class="field-input" inputmode="decimal" autocomplete="off" value=""
                    oninput="addMachineTyped('lb', this.value)"><span>${unitLabel(unit)}</span></div></div>
            <div data-slot="mine">${mineHTML()}</div>`,
        footerHTML: `<button type="button" class="sheet__action sheet__action--primary" data-slot="go" onclick="addMachineTap('add', '', this)">${escapeHtml(buttonText())}</button>`,
        onClose: ({ leaving = false } = {}) => {
            if (form === mine) form = null;
            if (!mine.done && !leaving) onClose();
        },
    });
    // They may have walked in since the app opened.
    if (photoWaitsFor([gym].filter(Boolean), gymNow())) lookForGym(AppState._cachedLocations || []).then(() => { if (form === mine) draw('photo'); });
    if (!form.name) document.getElementById('add-machine-name')?.focus({ preventScroll: true });
}

/** Typing never redraws the field it's in. */
export function addMachineTyped(field, value) {
    if (!form) return;
    if (field === 'lb') { form.lb = value; return; }
    if (field === 'maker') { form.makerTyped = value; draw('makers'); return; }
    form.name = value;
    form.ref = null;
    form.unsure = false;
    draw('ask', 'mine', 'go');
}

function pick(ref) {
    const hit = form.ref === ref ? null : resolveCatalogRef(ref, catalogNow());
    form.ref = hit ? ref : null;
    const lb = hit?.machine.startingWeight?.lb;
    form.lb = lb ? String(displayWeight(lb, 'lbs', form.unit).value) : '';
    form.fromList = form.lb;
    const type = hit && (hit.machine.type || hit.line.type);
    form.type = !hit ? form.saidType : LOAD_CHOICES.some((c) => c.type === type) ? type : 'Other';
    document.getElementById('add-machine-lb').value = form.lb;
    draw('ask', 'loads', 'mine', 'go');
}

/** Everything that's tapped in the form. */
export function addMachineTap(what, value = '', button = null) {
    if (!form) return undefined;
    if (what === 'add') return addNow(button);
    if (what === 'pick') pick(value);
    if (what === 'unsure') { Object.assign(form, { unsure: true, ref: null }); draw('ask', 'mine', 'go'); }
    if (what === 'maker') { Object.assign(form, { maker: value, makerTyped: '', ref: null, unsure: false }); draw('maker', 'ask', 'mine', 'go'); }
    if (what === 'noMaker') {
        Object.assign(form, { maker: '', makerTyped: '', ref: null, unsure: false });
        draw('maker', 'ask', 'mine', 'go');
        slot('maker').querySelector('input').focus({ preventScroll: true });
    }
    if (what === 'type') {
        form.type = form.type === value ? null : value;
        form.saidType = form.ref ? null : form.type;
        draw('loads', ...(form.ref ? [] : ['ask']));
    }
    if (what === 'photo') {
        if (form.photo) { form.photo = null; draw('photo'); return undefined; }
        const mine = form;
        const all = photoIsForAll(savedGym(form.gym), gymNow()); // as they stood there, though adding it takes a while
        takePhoto((photo) => {
            if (form !== mine) return;
            if (!photo) { showNotification("Couldn't read that photo. Try again", 'error'); return; }
            form.photo = photo;
            form.photoFor = all;
            draw('photo');
        }, { gymName: all ? form.gym : '' });
    }
    return undefined;
}

function addNow(button) {
    // A maker typed but not tapped counts too.
    const f = { ...form, maker: form.maker || form.makerTyped.trim() };
    const name = f.name.trim();
    if (name.length < 2) {
        showNotification('Type its name first', 'warning');
        document.getElementById('add-machine-name')?.focus();
        return undefined;
    }
    return once('add-machine', async () => {
        const mine = form;
        const lb = parseFloat(String(f.lb).replace(',', '.')) || null;
        const common = { gym: f.gym, exerciseTypes: f.exerciseTypes, unit: f.unit };
        const added = await (f.ref
            // The list's own number isn't something they said.
            ? addFromList(f.ref, { ...common, lb: String(f.lb) === f.fromList ? null : lb })
            : addTyped({ ...common, name, maker: f.maker, type: f.type, lb, unsure: f.unsure }))
            .catch((error) => { console.error('❌ Adding a machine failed:', error); return null; });
        if (!added) { showNotification("Couldn't add that machine — try again", 'error'); return; }
        mine.done = true;
        closeSheet(ID);
        if (f.photo) {
            const gym = savedGym(f.gym);
            added.photoSaved = savePhoto(added.equipment, f.photo, f.photoFor ? gym : null)
                .then(() => true, (error) => { console.error('❌ Saving a machine photo failed:', error); showNotification("The machine is added, but its photo couldn't be saved", 'error'); return false; });
            added.equipment.photo = f.photo.thumb; // the list has it at once
        }
        await f.onAdded(added);
    }, { button, label: 'Adding…' });
}

/** "Added High Row", with Undo. `after` draws the page again, once it's added and once it's taken back. */
export function sayAdded(added, after = () => {}) {
    const name = added.equipment.function || added.equipment.name;
    if (!added.isNew && !added.newHere) { showNotification(`You already have ${name}${added.gym ? ' here' : ''}`, 'info'); return; }
    showNotification(`Added ${name}`, 'success', 8000, {
        label: 'Undo',
        onClick: () => once(`undo-add-${added.equipment.id}`, () => undoAdded(added)
            .then(() => { showNotification(`${name} is gone again`, 'info'); after(); })
            .catch((error) => { console.error('❌ Taking a machine back failed:', error); showNotification("Couldn't undo that — try again", 'error'); })),
    });
}

if (typeof window !== 'undefined') {
    window.addMachineTap = addMachineTap;
    window.addMachineTyped = addMachineTyped;
}

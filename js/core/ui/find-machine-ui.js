// Find or add a machine: one search over this gym's machines and the big list, where a maker becomes a tag - core/ui/find-machine-ui.js

import { coachIsForMe } from '../data/agreements.js';
import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { addFromList, addOwned, catalogNow } from '../data/machine-add.js';
import { equipNameKey } from '../data/catalog-search.js';
import { allListed, findListed, findMakers, findOwn, hasQuestion, makersIn, makersOf, onlyAMaker } from '../features/find-machine.js';
import { BODY_PARTS } from '../features/exercise-taxonomy.js';
import { guidesLoaded, loadGuideIndex } from '../features/exercise-guides.js';
import { muscleKey } from '../features/muscle-map.js';
import { openAddMachine, sayAdded } from './add-machine-ui.js';
import { once } from './busy.js';
import { closeMachineLook, openMachineLook } from './machine-look.js';
import { machineRowHTML, ownRow, startsAt } from './machine-row.js';
import { drawMuscleStrip, pickMuscle, pickPart } from './muscle-pictures.js';
import { gymMachines, openGymMachine } from './machines-page-ui.js';
import { escapeAttr, escapeHtml, escapeJsArg, showNotification } from './ui-helpers.js';

const MOST = 30;  // rows at a time: a word more is quicker than a longer list
const PEEK = 3;   // of each muscle, inside a maker
const NO_PICK = { part: '', muscle: '' };
const fresh = () => ({ gym: null, typed: '', maker: '', pick: NO_PICK, open: new Set(), just: [] });
let s = fresh();

const owned = () => AppState._cachedEquipment || [];
const body = () => document.getElementById('find-machine-content');
const makers = () => makersIn(catalogNow());

/** @param {{gym?: string|null, maker?: string}} [o] - gym: where what's added goes */
export function openFindMachine({ gym = null, maker = '' } = {}) {
    s = { ...fresh(), gym, maker };
    window.navigateTo('find-machine', { forward: true });
}

/** The page, by route. Back from a machine finds the search as it was. */
export function showFindMachine({ back = false } = {}) {
    const section = document.getElementById('find-machine-section');
    if (!section) return;
    section.classList.remove('hidden');
    drawHead();
    drawBody();
    if (!guidesLoaded()) loadGuideIndex().then((there) => { if (there && body()?.isConnected) drawBody(); });
    if (!back && !s.maker) document.getElementById('find-machine-input')?.focus({ preventScroll: true });
}

function drawHead() {
    const slot = document.getElementById('find-machine-field');
    if (!slot) return;
    const words = s.maker ? 'Find a machine' : 'Brand or machine';
    slot.innerHTML = `
        ${s.maker ? `<button type="button" class="find-field__maker" onclick="findMachineMaker('')" aria-label="Search every brand again">
            <span>${escapeHtml(s.maker)}</span><i class="fas fa-times" aria-hidden="true"></i></button>` : '<i class="fas fa-search" aria-hidden="true"></i>'}
        <div class="field-search"><input type="search" id="find-machine-input" aria-label="${words}" placeholder="${words}…" autocomplete="off" autocorrect="off" enterkeyhint="search"
            value="${escapeAttr(s.typed)}" oninput="findMachineTyped(this.value)"></div>
        <button type="button" class="btn-icon ${s.typed ? '' : 'hidden'}" id="find-machine-clear" onclick="findMachineClear()" aria-label="Clear">
            <i class="fas fa-times" aria-hidden="true"></i></button>`;
}

const block = (title, rows, count = '') => (rows.length ? `
    <div class="group-label"><span class="group-label__name">${escapeHtml(title)}</span>${count ? `<span class="group-label__count">${count}</span>` : ''}</div>
    <div class="group">${rows.join('')}</div>` : '');

const makerRow = ({ name, machines }) => `
    <button type="button" class="row-card" onclick="findMachineMaker('${escapeJsArg(name)}')">
        <span class="row-card__content"><span class="row-card__title">${escapeHtml(name)}</span></span>
        <span class="maker-line__count">${machines ? `${machines} machine${machines === 1 ? '' : 's'}` : ''}</span>
        <i class="fas fa-chevron-right" aria-hidden="true"></i>
    </button>`;

const hereRow = (m) => (m.listing
    ? machineRowHTML({ name: m.function, maker: m.brand, line: m.line, exercise: m.exerciseTypes?.[0], type: m.equipmentType, note: m.note, doubted: m.doubted, onclick: `openListedMachine('${escapeJsArg(m.id)}')` })
    : ownRow(m, { ask: hasQuestion(m, catalogNow()), note: m.note, doubted: m.doubted, onclick: `findMachineOpen('${escapeJsArg(m.id)}')` }));

/** One from the big list: a tap shows what it is and "+" adds it. One that's here already opens. */
function listRow(m, here) {
    const mine = here.get(m.id);
    const named = `${m.name} by ${m.maker}${m.line ? `, ${m.line}` : ''}`;
    return machineRowHTML({
        name: m.name, maker: s.maker ? null : m.maker, line: m.line, about: startsAt(m.lb),
        exercise: m.machine.uses?.[0]?.exercise, type: m.type, ...(mine ? { end: 'here' } : { add: `findMachineAdd('${escapeJsArg(m.id)}')` }),
        onclick: mine ? `findMachineOpen('${escapeJsArg(mine)}')` : `findMachineLook('${escapeJsArg(m.id)}')`,
        label: mine ? `${named}, already here` : `Look at ${named}`,
    });
}

/** List id → their machine, for the ones at this gym already. */
const hereByRef = (here) => new Map(here.filter((m) => m.catalogRef && !m.listing).map((m) => [m.catalogRef, m.id]));

function startHTML(here) {
    const just = s.just.map((id) => owned().find((e) => e.id === id)).filter(Boolean);
    const known = new Map(makers().map((m) => [m.name, m]));
    return block('Added just now', just.map(hereRow))
        + block(s.gym ? 'Brands at this gym' : 'Your brands', makersOf(here).map((name) => makerRow(known.get(name) || { name, machines: 0 })))
        + block('Every brand', makers().map(makerRow))
        + (Config.MACHINE_ID_ENABLED && coachIsForMe() ? '<button type="button" class="btn-text find-more" onclick="openMachineIdCamera()"><i class="fas fa-camera" aria-hidden="true"></i> No label? Name it from a photo</button>' : '');
}

/** Inside a maker with nothing typed: its machines by muscle, a few of each. */
function makerHTML(here) {
    const { part: only, muscle } = s.pick;
    const rows = ofMaker().filter((m) => (!only || m.part === only) && (!muscle || muscleOf(m) === muscle));
    const own = findOwnOfMaker(here);
    if (!rows.length) return block(s.gym ? 'At this gym' : 'Yours', own.map(hereRow)) || '<div class="empty-state-compact"><p>None of its machines are in the list yet</p><p class="empty-state-hint">Type a name to add one.</p></div>';
    const parts = [...new Set([...BODY_PARTS, ...rows.map((m) => m.part)])];
    return parts.map((part) => {
        const of = rows.filter((m) => m.part === part);
        const all = only || s.open.has(part) || of.length <= PEEK + 1;
        return block(part, (all ? of : of.slice(0, PEEK)).map((m) => listRow(m, hereByRef(here))), String(of.length))
            + (all ? '' : `<button type="button" class="btn-text find-more" onclick="findMachineAll('${escapeJsArg(part)}')">Show all ${of.length}</button>`);
    }).join('');
}
const ofMaker = () => allListed(catalogNow()).filter((m) => m.maker === s.maker);
const muscleOf = (m) => muscleKey(m.name, m.part);
const findOwnOfMaker = (here) => here.filter((m) => equipNameKey(m.brand) === equipNameKey(s.maker));

function typedHTML(here) {
    const typed = s.typed.trim();
    const brands = s.maker ? [] : findMakers(typed, makers());
    const mine = findOwn(typed, here, { maker: s.maker });
    const hereIds = new Set(here.map((m) => m.id));
    const elsewhere = s.gym ? findOwn(typed, owned(), { maker: s.maker }).filter((m) => !hereIds.has(m.id)) : [];
    const refs = new Set([...here, ...elsewhere].map((m) => m.catalogRef).filter(Boolean));
    const justMaker = !s.maker && onlyAMaker(typed, makers());
    const hits = justMaker ? [] : findListed(typed, catalogNow(), { maker: s.maker }).filter((m) => !refs.has(m.id));
    const more = hits.length > MOST ? `<p class="machine-list__foot">The first ${MOST} of ${hits.length}. Add a word to narrow it down.</p>` : '';
    const html = block('Brand', brands.map(makerRow))
        + block(s.gym ? 'At this gym' : 'Your machines', mine.map(hereRow))
        + block('Your other machines', elsewhere.slice(0, MOST).map((m) => ownRow(m, { where: (m.locations || [])[0] || '', add: `findMachineAddMine('${escapeJsArg(m.id)}')`, onclick: `findMachineOpen('${escapeJsArg(m.id)}')` })))
        + block('Tap to look, + to add', hits.slice(0, MOST).map((m) => listRow(m, hereByRef(here)))) + more;
    return html || '<div class="empty-state-compact"><p>Nothing with that name</p><p class="empty-state-hint">Add it below. The brand and weight can wait.</p></div>';
}

function drawBody() {
    const place = body();
    if (!place) return;
    const here = gymMachines(s.gym);
    const typed = s.typed.trim();
    place.innerHTML = (s.maker && !typed ? '<div class="muscle-row" id="find-machine-parts" role="group" aria-label="Muscle"></div>' : '')
        + (typed ? typedHTML(here) : s.maker ? makerHTML(here) : startHTML(here));
    const strip = document.getElementById('find-machine-parts');
    if (strip) {
        const rows = ofMaker();
        const muscles = new Set(rows.map(muscleOf));
        const parts = BODY_PARTS.filter((p) => rows.some((m) => m.part === p));
        strip.classList.toggle('hidden', parts.length < 2);
        drawMuscleStrip(strip, { pick: s.pick, parts, has: (m) => muscles.has(m), onPart: 'findMachinePart', onMuscle: 'findMachineMuscle' });
    }
    const add = document.getElementById('find-machine-add');
    if (add) {
        add.classList.toggle('hidden', typed.length < 2);
        add.innerHTML = `<button type="button" class="btn btn-secondary btn-full" onclick="findMachineNew()"><i class="fas fa-plus" aria-hidden="true"></i> Add “${escapeHtml(typed)}” as a new machine</button>`;
    }
}

function top() {
    const place = body();
    if (place) place.scrollTop = 0;
}

export function findMachineTyped(value) {
    s.typed = value;
    s.pick = NO_PICK;
    document.getElementById('find-machine-clear')?.classList.toggle('hidden', !value);
    drawBody();
    top();
}

export function findMachineClear() {
    s.typed = '';
    drawHead();
    drawBody();
    document.getElementById('find-machine-input')?.focus({ preventScroll: true });
}

/** A maker becomes a tag in the search, and what named it is gone from the words. '' takes it off. */
export function findMachineMaker(name) {
    Object.assign(s, { maker: name, typed: '', pick: NO_PICK, open: new Set() });
    drawHead();
    drawBody();
    top();
}

export function findMachinePart(part) {
    s.pick = pickPart(s.pick, part);
    drawBody();
}
export function findMachineMuscle(muscle) {
    s.pick = pickMuscle(s.pick, muscle);
    drawBody();
}

export function findMachineAll(part) {
    s.open.add(part);
    drawBody();
}

/** It's in: said, on top of the page, and the words make room for the next one. */
function done(added) {
    closeMachineLook();
    if (added.isNew || added.newHere) s.just = [added.equipment.id, ...s.just.filter((id) => id !== added.equipment.id)];
    s.typed = '';
    drawHead();
    drawBody();
    top();
    sayAdded(added, () => { s.just = s.just.filter((id) => id !== added.equipment.id); drawBody(); });
}

const adding = (what) => once('find-machine-add', async () => {
    const added = await what().catch((error) => { console.error('❌ Adding a machine failed:', error); return null; });
    if (added) done(added);
    else showNotification("Couldn't add that machine — try again", 'error');
});
export const findMachineLook = (ref) => openMachineLook(ref, { gym: s.gym, onAdd: `findMachineAdd('${escapeJsArg(ref)}')` });
export const findMachineAdd = (ref) => adding(() => addFromList(ref, { gym: s.gym, unit: AppState.globalUnit === 'kg' ? 'kg' : 'lbs' }));
export const findMachineAddMine = (id) => adding(async () => addOwned(owned().find((e) => e.id === id), s.gym));

export const findMachineNew = () => openAddMachine({ typed: s.typed, maker: s.maker, gym: s.gym, onAdded: done });
export const findMachineOpen = (id) => openGymMachine(id);

if (typeof window !== 'undefined') {
    window.openFindMachine = openFindMachine;
    window.showFindMachine = showFindMachine;
    window.findMachineMuscle = findMachineMuscle;
    window.findMachineTyped = findMachineTyped;
    window.findMachineClear = findMachineClear;
    window.findMachineMaker = findMachineMaker;
    window.findMachinePart = findMachinePart;
    window.findMachineAll = findMachineAll;
    window.findMachineLook = findMachineLook;
    window.findMachineAdd = findMachineAdd;
    window.findMachineAddMine = findMachineAddMine;
    window.findMachineNew = findMachineNew;
    window.findMachineOpen = findMachineOpen;
}

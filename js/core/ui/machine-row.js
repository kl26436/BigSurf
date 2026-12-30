// One machine in a list, the same on every page: its picture, its name, its maker as a tag, and what it starts at - core/ui/machine-row.js

import { AppState } from '../utils/app-state.js';
import { guideFor } from '../features/exercise-guides.js';
import { escapeAttr, escapeHtml, displayWeight, unitLabel } from './ui-helpers.js';

const LOOK = { 'Plate-Loaded': 'fa-weight-hanging', Selectorized: 'fa-layer-group', Cable: 'fa-link', Bench: 'fa-couch', Rack: 'fa-border-all', Cardio: 'fa-heart-pulse', Bodyweight: 'fa-child' };
/** Only pictures of our own making go straight into a page. */
export const isPhoto = (url) => /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(url || '');

/** Its photo, else the picture of what it's for, else how it loads. */
export function machinePicHTML({ photo = '', exercise = '', type = '' }) {
    const guide = isPhoto(photo) || !exercise ? null : guideFor(exercise);
    const src = isPhoto(photo) ? photo : guide?.thumb || guide?.still;
    return `<span class="machine-pic" aria-hidden="true">${src
        ? `<img src="${escapeAttr(src)}" alt="" loading="lazy" decoding="async" width="56" height="56">`
        : `<i class="fas ${LOOK[type] || 'fa-dumbbell'}"></i>`}</span>`;
}

/** "Starts at 45 lb", in their unit, or ''. */
export function startsAt(weight, unit = 'lbs') {
    if (!(weight > 0)) return '';
    const w = displayWeight(weight, unit, AppState.globalUnit || 'lbs');
    return `Starts at ${w.value} ${unitLabel(w.label)}`;
}

export const makerTagHTML = (maker) => `<span class="maker-tag${maker ? '' : ' maker-tag--none'}">${escapeHtml(maker || 'No maker yet')}</span>`;

/** Rows go in one box. */
export const rowsHTML = (rows) => `<div class="group">${rows.join('')}</div>`;

/** Fixed words of ours, never a class name from outside. */
const END = {
    open: '<i class="fas fa-chevron-right" aria-hidden="true"></i>',
    add: '<i class="fas fa-plus machine-line__add" aria-hidden="true"></i>',
    here: '<span class="machine-line__here"><i class="fas fa-check" aria-hidden="true"></i> Here</span>',
};

/**
 * @param {{name: string, maker?: string|null, about?: string, photo?: string, exercise?: string, type?: string,
 *   ask?: boolean, note?: string, doubted?: boolean, end?: 'open'|'add'|'here', onclick: string, label?: string}} m
 *   maker: null leaves the tag out (a page about one maker) · ask: nobody has said which machine it is
 */
export function machineRowHTML(m) {
    return `
        <button type="button" class="row-card machine-line" onclick="${m.onclick}"${m.label ? ` aria-label="${escapeAttr(m.label)}"` : ''}>
            ${machinePicHTML(m)}
            <span class="row-card__content">
                <span class="row-card__title">${escapeHtml(m.name)}</span>
                <span class="row-card__subtitle">${m.maker === null ? '' : makerTagHTML(m.maker)}${m.about ? `<span>${escapeHtml(m.about)}</span>` : ''}</span>
                ${m.note ? `<span class="machine-line__note${m.doubted ? ' machine-line__note--doubt' : ''}">${escapeHtml(m.note)}</span>` : ''}
            </span>
            ${m.ask ? '<span class="which-one">Which one?</span>' : ''}
            ${END[m.end || 'open']}
        </button>`;
}

/** One of their own machines, or one others listed, as a row. */
export function ownRow(machine, { onclick, ask = false, maker, where = '', note = '', doubted = false, photo = '' }) {
    return machineRowHTML({
        name: machine.function || machine.name || 'Unnamed machine',
        maker: maker !== undefined ? maker : machine.brand && machine.brand !== 'Unknown' ? machine.brand : '',
        about: [where, startsAt(Number(machine.baseWeight), machine.baseWeightUnit || 'lbs')].filter(Boolean).join(' · '),
        photo: machine.photo || photo, exercise: machine.exerciseTypes?.[0], type: machine.equipmentType,
        ask, note, doubted, onclick,
    });
}

/** The warm box: "Is it one of these?" Rows say how to tell them apart. */
export function whichOneHTML({ fits, picked = null, onPick, last, onLast, has = new Set(), more = 0 }) {
    return `
        <section class="which-box" aria-label="Which machine it is">
            <h4 class="which-box__title">${fits.length > 1 ? 'Is it one of these?' : 'Is it this one?'}</h4>
            ${fits.map(({ catalogRef, machine, line }) => `
            <button type="button" class="which-box__pick" aria-pressed="${picked === catalogRef}" onclick="${onPick(catalogRef)}">
                <span class="which-box__dot" aria-hidden="true"></span>
                <span class="which-box__words">
                    <span class="which-box__name">${escapeHtml(machine.name)}</span>
                    <span class="which-box__about">${escapeHtml([has.has(catalogRef) ? 'You already have this one' : '', machine.tell || line.name, startsAt(machine.startingWeight?.lb)].filter(Boolean).join(' · '))}</span>
                </span>
            </button>`).join('')}
            ${more ? `<p class="which-box__more">${more} more fit${more === 1 ? 's' : ''}. Add a word from the label to see yours.</p>` : ''}
            <button type="button" class="which-box__pick which-box__pick--last" onclick="${onLast}">${last}</button>
        </section>`;
}

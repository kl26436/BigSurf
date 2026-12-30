// Seeing what a machine is: its how-to video and its brand's page side by side, and the sheet to look at one before adding it - core/ui/machine-look.js

import { AppState } from '../utils/app-state.js';
import { resolveCatalogRef } from '../data/equipment-catalog-helpers.js';
import { guideFor } from '../features/exercise-guides.js';
import { loadLabel } from '../features/find-machine.js';
import { videoPlayerHtml } from '../workout/form-video.js';
import { makerTagHTML, startsAt } from './machine-row.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr, escapeHtml, escapeJsArg } from './ui-helpers.js';

const ID = 'machine-look-sheet';
const isWeb = (url) => String(url || '').startsWith('https:');

/** "View on Life Fitness": its page, over the app. '' without one. */
export const viewOnHTML = (brand, page) => (isWeb(page) ? `
    <a class="btn btn-secondary" href="${escapeAttr(page)}" target="_blank" rel="noopener noreferrer" onclick="openOver(event, this)">View on ${escapeHtml(brand || 'its website')}</a>` : '');

/** The two ways to see what a machine is, next to each other. `watch` is what a tap on the video does. */
export function lookHTML({ video = '', brand = '', page = '', watch = '' }) {
    const both = `${isWeb(video) ? `
    <button type="button" class="btn btn-secondary" onclick="${watch || `watchHere(this, '${escapeJsArg(video)}')`}"><i class="fas fa-play" aria-hidden="true"></i> How-to video</button>` : ''}${viewOnHTML(brand, page)}`;
    return both ? `<div class="machine-look">${both}</div>` : '';
}

/** Plays under the button that was tapped, so the question stays on the screen. A second tap closes it. */
export function watchHere(button, url) {
    const row = button.closest('.machine-look');
    const open = row.nextElementSibling?.classList.contains('machine-look__player');
    document.querySelectorAll('.machine-look__player').forEach((el) => el.remove()); // one at a time
    if (!open) row.insertAdjacentHTML('afterend', `<div class="machine-look__player">${videoPlayerHtml(url, 'How-to video')}</div>`);
}

const fact = (label, value) => (value ? `<div class="srow"><span class="srow-info"><span class="srow-name">${label}</span></span><span class="srow-right"><span class="srow-value">${escapeHtml(value)}</span></span></div>` : '');

/**
 * One from the machine list, to look at. Nothing is added until they say so.
 * @param {string} ref
 * @param {{gym?: string|null, onAdd: string}} o - onAdd: what the Add button does
 */
export function openMachineLook(ref, { gym = null, onAdd }) {
    const hit = resolveCatalogRef(ref, AppState.equipmentCatalog);
    if (!hit) return;
    const { brand, line, machine } = hit;
    const [video] = machine.videos || [];
    const exercise = machine.uses?.[0]?.exercise;
    const guide = !video && exercise ? guideFor(exercise) : null;
    const picture = guide?.still || guide?.thumb;
    openSheet({
        id: ID,
        title: machine.name,
        size: 'tall',
        bodyHTML: `
            <p class="machine-by">${makerTagHTML(brand.name)}${line.name ? ` <span>${escapeHtml(line.name)}</span>` : ''}</p>
            ${video ? `<div class="machine-look__player">${videoPlayerHtml(video, machine.name)}</div>` : ''}
            ${picture ? `<img class="machine-look__picture" src="${escapeAttr(picture)}" alt=""><p class="field-helper">This shows the exercise, not this exact machine.</p>` : ''}
            ${lookHTML({ brand: brand.name, page: machine.page })}
            ${machine.tell ? `<p class="field-helper">How to tell: ${escapeHtml(machine.tell)}</p>` : ''}
            <div class="group">
                ${fact('Used for', (machine.uses || []).map((u) => u.exercise).slice(0, 3).join(', '))}
                ${fact('How it loads', loadLabel(machine.type || line.type))}
                ${fact('Starting weight', startsAt(machine.startingWeight?.lb).replace('Starts at ', ''))}
            </div>`,
        actions: [
            { label: 'Close', onClick: 'closeMachineLook()' },
            { label: gym ? `Add to ${gym}` : 'Add it', onClick: onAdd, primary: true },
        ],
    });
}
export const closeMachineLook = () => closeSheet(ID);

if (typeof window !== 'undefined') Object.assign(window, { watchHere, closeMachineLook });

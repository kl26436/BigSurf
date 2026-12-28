// A workout in a list: its name and one line, no picture. The whole row is one
// button. Used by the Workouts page and the ready-made ones; anything else that
// lists workouts should use it too, so they look the same everywhere.

import { escapeAttr, escapeHtml } from './ui-helpers.js';

const attrsHTML = (data) => Object.entries(data)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => ` data-${k}="${escapeAttr(String(v))}"`).join('');

/**
 * @param {string} name
 * @param {string} line
 * @param {{right?: string, note?: string, nested?: boolean, data?: object, onclick?: string}} [opts]
 *   right: beside the name, such as "45 min" · note: a second line worth noticing
 *   data: { action: 'openWorkoutEditor' } becomes data-action="openWorkoutEditor"
 */
export function workoutCardHTML(name, line, { right = '', note = '', nested = false, data = {}, onclick = '' } = {}) {
    return `
        <button type="button" class="row-card row-card--flat template-row workout-card${nested ? ' template-row--variation' : ''}"${attrsHTML(data)}${onclick ? ` onclick="${onclick}"` : ''}>
            <span class="row-card__content">
                <span class="row-card__title">${escapeHtml(name)}</span>
                ${line ? `<span class="row-card__subtitle">${escapeHtml(line)}</span>` : ''}
                ${note ? `<span class="workout-card__note">${escapeHtml(note)}</span>` : ''}
            </span>
            ${right ? `<span class="workout-card__right">${escapeHtml(right)}</span>` : ''}
        </button>`;
}

export function workoutGroupHTML(title, rows) {
    if (!rows.length) return '';
    return `${title ? `<div class="sec-head"><h3>${escapeHtml(title)}</h3></div>` : ''}<div class="group">${rows.join('')}</div>`;
}

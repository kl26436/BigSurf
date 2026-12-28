// What the lift screen says after a change of machine changed the exercise or
// left sets behind, until the next set is done. The switch itself is in
// machine-switch-ui.js; this is only its card.

import { escapeHtml } from '../ui/ui-helpers.js';

/** { row, title, text, keep, move, stays } for the switch just made; gone after a reload. */
let _note = null;
export const setSwitchNote = (note) => { _note = note; };
export const switchNote = () => _note;

/** @param {boolean} started - a set is done, so there's nothing left to put right unless the sets came along */
export function switchNoteHTML(exercise, started) {
    const n = _note;
    if (!n || n.row !== exercise || (started && !n.stays)) return '';
    return `
        <div class="aw-switch-note" role="status">
            <div class="aw-switch-note__title">${escapeHtml(n.title)}</div>
            ${n.text ? `<div class="aw-switch-note__text">${escapeHtml(n.text)}</div>` : ''}
            <div class="aw-switch-note__actions">
                ${n.keep ? `<button type="button" class="btn btn-sm btn-secondary" onclick="awSwitchKeep()">Keep ${escapeHtml(n.keep)}</button>` : ''}
                ${n.move ? `<button type="button" class="btn btn-sm btn-secondary" onclick="awSwitchMoveSets()">${escapeHtml(n.move)}</button>` : ''}
                <button type="button" class="btn btn-sm btn-ghost" onclick="awSwitchUndo()">Undo</button>
            </div>
        </div>`;
}

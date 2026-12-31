// What the lift screen says after a change of machine changed the exercise or
// left sets behind, until the next set is done. The switch itself is in
// machine-switch-ui.js; this is only its card.

import { escapeHtml } from '../ui/ui-helpers.js';

/** { row, title, was, now, text, keep, move, stays } for the switch just made; gone after Got it, the next set or a reload. */
let _note = null;
export const setSwitchNote = (note) => { _note = note; };
export const switchNote = () => _note;

/** @param {boolean} started - a set is done, so there's nothing left to put right unless the sets came along */
export function switchNoteHTML(exercise, started) {
    const n = _note;
    if (!n || n.row !== exercise || (started && !n.stays)) return '';
    return `
        <div class="aw-switch-note" role="status">
            <div class="aw-switch-note__title"><i class="fas fa-exchange-alt" aria-hidden="true"></i> ${escapeHtml(n.title)}</div>
            <div class="aw-switch-note__was"><span class="aw-switch-note__when">Was</span> ${escapeHtml(n.was)}</div>
            <div class="aw-switch-note__now"><span class="aw-switch-note__when">Now</span> ${escapeHtml(n.now)}</div>
            ${n.text ? `<div class="aw-switch-note__text">${escapeHtml(n.text)}</div>` : ''}
            <div class="aw-switch-note__actions">
                <button type="button" class="btn btn-secondary btn-sm" onclick="awSwitchOk()">Got it</button>
                <button type="button" class="btn btn-secondary btn-sm" onclick="awSwitchUndo()">Go back</button>
            </div>
            ${n.keep ? `<button type="button" class="btn-text aw-switch-note__more" onclick="awSwitchKeep()">I’m doing ${escapeHtml(n.keep)} on this machine</button>` : ''}
            ${n.move ? `<button type="button" class="btn-text aw-switch-note__more" onclick="awSwitchMoveSets()">${escapeHtml(n.move)}</button>` : ''}
        </div>`;
}

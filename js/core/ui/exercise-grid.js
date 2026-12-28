// Exercises as pictures, two across — core/ui/exercise-grid.js
//
// One tile for the exercise library and for every list you add an exercise
// from. The picture is a still; pressing and holding it plays the clip in
// place, and letting go stops it. A grid of moving clips would be busy and
// heavy, and a tap already has a job.

import { AppState } from '../utils/app-state.js';
import { guideFor } from '../features/exercise-guides.js';
import { updateSetting } from './settings-ui.js';
import { escapeAttr, escapeHtml, formatSet } from './ui-helpers.js';
import { likeLine } from '../features/exercise-taxonomy.js';
import { muscleLabel } from './exercise-guide-ui.js';

const HOLD_MS = 280;
const MOVED_PX = 10; // further than this is a scroll, not a hold

/**
 * @param {string} name
 * @param {{line?: string, more?: string, attrs?: string, badge?: string, corner?: string, className?: string}} [opts]
 *   line: under the name. more: HTML after the line. attrs: for the button (its onclick or data-*), already escaped.
 *   badge: HTML at the top of the picture. corner: a second button's HTML, beside the first in the markup.
 */
export function exerciseTileHtml(name, { line = '', more = '', attrs = '', badge = '', corner = '', className = '' } = {}) {
    const guide = guideFor(name);
    const src = guide?.thumb || guide?.still;
    return `
        <div class="ex-tile ${className}">
            <button type="button" class="ex-tile__open" ${attrs}>
                <span class="ex-tile__pic" ${guide?.clip ? `data-hold-clip="${escapeAttr(guide.clip)}"` : ''}>
                    ${src
        ? `<img src="${escapeAttr(src)}" alt="" loading="lazy" decoding="async" draggable="false" width="400" height="400">`
        : '<i class="fas fa-dumbbell" aria-hidden="true"></i>'}
                    ${badge}
                </span>
                <span class="ex-tile__name">${escapeHtml(name)}</span>
                ${line ? `<span class="ex-tile__line">${escapeHtml(line)}</span>` : ''}
                ${more}
            </button>
            ${corner}
        </div>`;
}

/** Just the picture, for a row in a list. */
export function exercisePicHtml(name) {
    const guide = guideFor(name);
    const src = guide?.thumb || guide?.still;
    return `<span class="ex-row__pic">${src
        ? `<img src="${escapeAttr(src)}" alt="" loading="lazy" decoding="async" width="64" height="64">`
        : '<i class="fas fa-dumbbell" aria-hidden="true"></i>'}</span>`;
}

/**
 * What's worth saying under a name: the top set of the last time, else what a
 * less common one is like, else the muscle.
 * @param {object} exercise
 * @param {Map|null} log - loggedExercises()
 */
export function exerciseLine(exercise, log) {
    const name = exercise.name || exercise.machine || '';
    const top = log?.get(name.trim().toLowerCase())?.top;
    if (top) return formatSet(top, AppState.globalUnit || 'lbs', { effort: false });
    return likeLine(exercise) || muscleLabel(name, exercise._view?.bodyPart || exercise.bodyPart);
}

export const exerciseGridHtml = (tiles) => (tiles.length ? `<div class="ex-grid">${tiles.join('')}</div>` : '');

/** Said above the pictures until someone has held one. */
export function holdHintHtml(names) {
    if (AppState.settings?.holdHintSeen || !names.some(n => guideFor(n)?.clip)) return '';
    return '<p class="ex-hold-hint">Hold a picture to see it move.</p>';
}

// ── Press and hold ───────────────────────────────────────────────────

let held = null; // { pic, x, y, timer, video }
let swallowClick = false; // the click a phone sends when a hold is let go

function startClip() {
    const { pic } = held;
    const video = document.createElement('video');
    Object.assign(video, { muted: true, loop: true, playsInline: true, src: pic.dataset.holdClip });
    video.setAttribute('playsinline', '');
    video.setAttribute('disablepictureinpicture', '');
    pic.append(video);
    pic.classList.add('is-playing');
    held.video = video;
    video.play()?.catch(() => { /* Low Power Mode or offline: the still stays up */ });
    if (!AppState.settings?.holdHintSeen) {
        updateSetting('holdHintSeen', true);
        // Hidden, not removed: taking its line away would move the picture out from under the finger.
        document.querySelectorAll('.ex-hold-hint').forEach(el => { el.style.visibility = 'hidden'; });
    }
}

function letGo() {
    if (!held) return;
    clearTimeout(held.timer);
    if (held.video) {
        held.video.pause();
        held.video.remove();
        held.pic.classList.remove('is-playing');
    }
    held = null;
}

document.addEventListener('pointerdown', (e) => {
    letGo();
    swallowClick = false;
    const pic = e.target.closest?.('[data-hold-clip]');
    if (!pic || e.button > 0 || e.isPrimary === false) return;
    held = { pic, x: e.clientX, y: e.clientY, video: null, timer: setTimeout(startClip, HOLD_MS) };
});
document.addEventListener('pointermove', (e) => {
    if (held && !held.video && Math.hypot(e.clientX - held.x, e.clientY - held.y) > MOVED_PX) letGo();
});
document.addEventListener('pointerup', () => {
    swallowClick = !!held?.video;
    letGo();
});
document.addEventListener('pointercancel', letGo);
document.addEventListener('visibilitychange', () => { if (document.hidden) letGo(); });
document.addEventListener('click', (e) => {
    if (!swallowClick) return;
    swallowClick = false;
    e.preventDefault();
    e.stopPropagation();
}, true);
// A long press opens the phone's own menu over the picture.
document.addEventListener('contextmenu', (e) => { if (e.target.closest?.('[data-hold-clip]')) e.preventDefault(); });

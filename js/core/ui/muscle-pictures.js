// The figure with one muscle lit up — core/ui/muscle-pictures.js
//
// For picking a muscle and for what each one got this week. Never for an
// exercise: two chest exercises would look the same (they show the movement).

import { groupPicture, guidesLoaded, loadGuideIndex, musclePicture } from '../features/exercise-guides.js';
import { MUSCLE_GROUPS, muscleName } from '../features/muscle-map.js';
import { escapeAttr } from './ui-helpers.js';

/** @param {string} key - a muscle ('lats') or a body part ('Back') */
export function musclePicHtml(key) {
    const src = key in MUSCLE_GROUPS ? groupPicture(key) : musclePicture(key);
    const inside = src
        ? `<img src="${escapeAttr(src)}" alt="" loading="lazy" decoding="async" draggable="false" width="256" height="256">`
        : `<i class="fas ${key === 'Cardio' ? 'fa-heart-pulse' : 'fa-person'}" aria-hidden="true"></i>`;
    return `<span class="muscle-pic">${inside}</span>`;
}

/** Does this body part open into muscles of its own? Chest is one muscle. */
export const opensUp = (part) => (MUSCLE_GROUPS[part] || []).length > 1;

/** What a tap on a body part leaves picked. One that doesn't open turns off with a second tap. */
export const pickPart = (now, part) => ({ part: part === now.part && !opensUp(part) ? '' : part || '', muscle: '' });

/** A tap on a muscle; a second tap goes back to all of its body part. */
export const pickMuscle = (now, muscle) => ({ part: now.part, muscle: now.muscle === muscle ? '' : muscle });

const drawn = new WeakMap(); // strip → what it was last drawn with

/**
 * THE way to pick a body part from a list: a row of pictures. A body part opens
 * into its own muscles (Back is lats, upper back, traps and lower back), with a
 * tile in front that goes back to all of them.
 * @param {HTMLElement} strip - a .muscle-row
 * @param {{pick: {part: string, muscle: string}, parts: string[], has: (muscle: string) => boolean,
 *   onPart: string, onMuscle: string}} o - onPart, onMuscle: window handlers, called with the key
 */
export function drawMuscleStrip(strip, o) {
    const { pick, parts, has, onPart, onMuscle } = o;
    // Not every page reads the pictures, so the strip asks for its own.
    const waiting = !guidesLoaded() && !drawn.has(strip);
    drawn.set(strip, o);
    if (waiting) loadGuideIndex().then((there) => { if (there && strip.isConnected) drawMuscleStrip(strip, drawn.get(strip)); });
    const tile = (value, label, on, handler, pic) => `
        <button type="button" class="muscle-pick${on ? ' active' : ''}" data-muscle="${value}" aria-pressed="${on}" onclick="${handler}('${value}')">${pic}${label}</button>`;
    const opened = opensUp(pick.part) ? pick.part : '';
    const wasAt = strip.dataset.opened === opened ? strip.scrollLeft : 0;
    strip.dataset.opened = opened;
    strip.innerHTML = opened
        ? tile('', 'All', false, onPart, '<span class="muscle-pic"><i class="fas fa-chevron-left" aria-hidden="true"></i></span>')
            + tile(opened, opened, !pick.muscle, onPart, musclePicHtml(opened))
            + MUSCLE_GROUPS[opened].filter(has).map(m => tile(m, muscleName(m), m === pick.muscle, onMuscle, musclePicHtml(m))).join('')
        : parts.map(g => tile(g, g, g === pick.part, onPart, musclePicHtml(g))).join('');
    strip.scrollLeft = wasAt;
}

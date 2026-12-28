// The figure with one muscle lit up — core/ui/muscle-pictures.js
//
// For picking a muscle and for what each one got this week. Never for an
// exercise: two chest exercises would look the same (they show the movement).

import { groupPicture, musclePicture } from '../features/exercise-guides.js';
import { MUSCLE_GROUPS } from '../features/muscle-map.js';
import { escapeAttr } from './ui-helpers.js';

/** @param {string} key - a muscle ('lats') or a body part ('Back') */
export function musclePicHtml(key) {
    const src = key in MUSCLE_GROUPS ? groupPicture(key) : musclePicture(key);
    const inside = src
        ? `<img src="${escapeAttr(src)}" alt="" loading="lazy" decoding="async" draggable="false" width="256" height="256">`
        : `<i class="fas ${key === 'Cardio' ? 'fa-heart-pulse' : 'fa-person'}" aria-hidden="true"></i>`;
    return `<span class="muscle-pic">${inside}</span>`;
}

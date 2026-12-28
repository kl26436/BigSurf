// Add-as-you-go workouts: what the footer offers, and which exercises belong
// to a Push or Pull focus. Pure.

import { inferPattern } from './movement-patterns.js';

const FOCUS_PATTERNS = {
    Push: ['horizontal-push', 'vertical-push', 'lateral-delt', 'elbow-ext'],
    Pull: ['horizontal-pull', 'vertical-pull', 'rear-delt', 'elbow-flex'],
};

/** Push and Pull span several body parts, so they can't be a body-part chip. */
export const isFocus = (value) => Object.hasOwn(FOCUS_PATTERNS, value ?? '');

export function matchesFocus(exercise, focus) {
    return isFocus(focus) && FOCUS_PATTERNS[focus].includes(inferPattern(exercise));
}

/**
 * What the two footer buttons offer.
 * @param {object} o
 * @param {boolean} o.isFreestyle
 * @param {boolean[]} o.setsDone - per exercise: every set ticked
 * @param {boolean[]} [o.started] - per exercise: at least one set ticked. As you
 *   go, stopping at 3 of 4 sets means you've moved on, so only an exercise you
 *   haven't touched ("Start from last") is still waiting.
 * @param {number} o.currentIdx
 * @returns {'next'|'finish'|'next-or-finish'|'add-or-finish'}
 */
export function footerMode({ isFreestyle, setsDone, started = setsDone, currentIdx }) {
    if (!isFreestyle) return setsDone.length > 0 && setsDone.every(Boolean) ? 'finish' : 'next';
    return setsDone.some((done, i) => !done && !started[i] && i !== currentIdx) ? 'next-or-finish' : 'add-or-finish';
}

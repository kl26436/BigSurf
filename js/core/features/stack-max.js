// How much a pin machine holds, and what to do at the top of the stack: more reps, or a plate pinned on - core/features/stack-max.js
//
// `stackMax` on a machine is {weight, unit, from}. from 'you': they wrote it in
// a note or pinned a plate. from 'maker': looked up, so only a guess, since one
// machine is sold with different stacks. It never blocks a weight. Pure.

import { convertToUnit } from './coach-outcomes.js';

const NEAR = 0.6; // lb and kg don't round to the same number

/** The stack in this unit, or null. A machine with its own weight takes plates, not a pin. */
export function stackOf(eq, unit) {
    const s = eq?.stackMax;
    if (!(s?.weight > 0) || eq.baseWeight > 0) return null;
    return Math.round(convertToUnit(s.weight, s.unit || 'lbs', unit) * 10) / 10;
}

/**
 * What the stack says about the next step up.
 * @param {number} top - the heaviest set last time
 * @returns {{full: boolean, inc: number}} full: there's nothing heavier on the stack. inc: the step that still fits
 */
export function stepOnStack(top, max, inc) {
    // Above it: a plate was pinned on, or the number we looked up is wrong. Either way it goes up as usual.
    if (!(max > 0) || !(top > 0) || top > max + NEAR) return { full: false, inc };
    if (top >= max - NEAR) return { full: true, inc };
    return { full: false, inc: top + inc > max + NEAR ? Math.round((max - top) * 10) / 10 : inc };
}

/** Today's target on a full stack: the same weight for more reps. */
export function fullStackTarget(session, repTarget) {
    const did = session.topReps || session.maxReps || 0;
    const reps = did ? did + (repTarget && did < repTarget ? 1 : 2) : repTarget || null;
    return { weight: session.topWeight, reps, bumped: false, stalled: false, action: 'chase-rep', fullStack: true };
}

export const fullStackLine = (target) => `That’s the whole stack. ${target.reps ? `Go for ${target.reps} reps` : 'Go for more reps'}, or pin a plate on`;

/** Plates people pin on, by unit. */
export const PINNED = { lbs: [5, 10, 25], kg: [2.5, 5, 10] };

/** "250 + 10" for a set above a stack they told us about; else the number. */
export function withPinned(weight, eq, unit) {
    const max = eq?.stackMax?.from === 'you' ? stackOf(eq, unit) : null;
    return max && weight > max + NEAR ? `${max} + ${Math.round((weight - max) * 10) / 10}` : `${weight}`;
}

/** Today's open rows at the top of the stack, with `plate` pinned on (0 takes it off). */
export function pinPlate(rows, max, plate, unit) {
    return (rows || []).map((s) => {
        if (!s || s.completed || s._userEdited || s.type === 'warmup') return s;
        const now = convertToUnit(s.weight || 0, s.originalUnit || unit, unit) - (s._pinned || 0);
        if (Math.abs(now - max) > NEAR) return s;
        const { _pinned, ...rest } = s;
        return { ...rest, weight: Math.round((max + plate) * 10) / 10, originalUnit: unit, ...(plate ? { _pinned: plate } : {}) };
    });
}

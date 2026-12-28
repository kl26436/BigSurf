// One Barbell, with a choice of bar.
//
// A barbell is the same lift at every gym; only the bar's weight changes. So
// there is one Barbell in your equipment, and each logged row says which bar
// was on it: `bar: {name, weight, unit}`. Sets store the total, so lifts on
// different bars compare fairly. Pure.

import { kindOf } from './equipment-fit.js';
import { convertToUnit } from './coach-outcomes.js';

export const BARS = [
    { name: 'Olympic bar', weight: 45, unit: 'lbs' },
    { name: 'Olympic bar (kg)', weight: 20, unit: 'kg' },
    { name: 'EZ bar', weight: 30, unit: 'lbs' },
];

export const isBarbell = (doc) => kindOf(doc) === 'Barbell';
const validBar = (bar) => (bar && Number(bar.weight) >= 0 && bar.name ? bar : null);

/** The bars to offer: your own first when one has the same name, then the usual ones. */
export function barsFor(doc) {
    const own = (doc?.bars || []).filter(validBar);
    const names = new Set(own.map((b) => b.name.toLowerCase()));
    return [...BARS.filter((b) => !names.has(b.name.toLowerCase())), ...own];
}

/**
 * The gear with the row's bar on it, so everything that reads `baseWeight`
 * gets that bar. Anything that isn't a barbell, or has no bar picked, comes
 * back as it was.
 */
export function withBar(doc, bar) {
    if (!doc || !validBar(bar) || !isBarbell(doc)) return doc;
    return { ...doc, baseWeight: Number(bar.weight), baseWeightUnit: bar.unit === 'kg' ? 'kg' : 'lbs' };
}

/** The bar's weight in `unit`. */
export const barIn = (bar, unit) => convertToUnit(bar?.weight, bar?.unit, unit);

/**
 * Last time's sets as plates for today's bar: 50 on a 30 lb bar is 35 on a 45.
 * `sets` come from getLastSessionDefaults, so `weight` is the plates when the
 * set recorded them and the total when it didn't.
 */
export function setsForBar(sets, bar) {
    if (!validBar(bar)) return sets;
    return (sets || []).map((s) => {
        if (!(s?.weight > 0) || s.isBodyweight) return s;
        const known = typeof s._plateWeight === 'number' && s._equipBaseWeight > 0;
        const total = known ? s._plateWeight + s._equipBaseWeight : s.weight;
        const own = barIn(bar, s.originalUnit);
        if (known && s._equipBaseWeight === own) return s;
        const plates = Math.max(0, Math.round((total - own) * 10) / 10);
        return { ...s, weight: plates, _plateWeight: plates, _equipBaseWeight: own };
    });
}

// The lists of your machines: All machines, and one gym's page. Each machine
// is in a list once, under the muscle it's mostly for.
//
// Pure: the page passes in the exercise library.

import { findMachines } from '../data/catalog-search.js';
import { BODY_PARTS, BODY_PART_PATTERNS, labelsFor, movementLabel } from './exercise-taxonomy.js';
import { groupOfMuscle, muscleKey, muscleName, MUSCLE_GROUPS } from './muscle-map.js';

const words = (s) => String(s || '').toLowerCase().trim().replace(/\s+/g, ' ');

/** The last groups: machines no exercise is linked to, and ones with no maker. */
export const NO_EXERCISE = 'No exercise yet';
export const NO_MAKER = 'No maker listed';
/** An exercise the app can't place in one body part. */
const SEVERAL = 'Multi-Use';

/** The ways to sort them, in the order one tap goes through. */
export const SORTS = [
    { key: 'part', label: 'By muscle' },
    { key: 'maker', label: 'By maker' },
    { key: 'type', label: 'By exercise type' },
];
export const nextSort = (key) => SORTS[(SORTS.findIndex((s) => s.key === key) + 1) % SORTS.length].key;

// One movement, two things somebody would look for: a fly isn't a press.
const APART = {
    'horizontal-push': [[/\b(fly|flye|flyes|flies|flys|flight|crossover|pec deck)\b/i, 'Chest fly'], [/\bdips?\b/i, 'Dips']],
    'knee-dominant': [[/leg extension/i, 'Leg extension']],
};
const typesOf = (pattern) => [movementLabel(pattern), ...(APART[pattern] || []).map(([, label]) => label)];
const TYPE_ORDER = [...new Set(BODY_PARTS.flatMap((part) => BODY_PART_PATTERNS[part]).flatMap(typesOf))];

/** One exercise's body part, muscle and type. */
export function exerciseSorter(library) {
    const known = new Map();
    return (name) => {
        if (!known.has(name)) {
            const { bodyPart, pattern } = labelsFor(name, { library });
            known.set(name, {
                part: bodyPart || SEVERAL,
                muscle: muscleKey(name, bodyPart || ''),
                type: APART[pattern]?.find(([re]) => re.test(name))?.[1] || movementLabel(pattern) || 'Other',
            });
        }
        return known.get(name);
    };
}

/** What to call it. The maker is on the line under it. */
export const machineName = (m) => m?.function || m?.name || 'Unnamed machine';

const makerOf = (m) => (m?.brand && m.brand !== 'Unknown' ? m.brand : '');

/**
 * The machines at a gym, by its id or its name. The same machine saved twice
 * counts once; the same name from another maker or line is another machine.
 */
export function machinesAtGym(equipment, { name, id = null }) {
    const seen = new Set();
    return (equipment || []).filter((m) => {
        if (!(m.locations || []).includes(name) && !(id && Array.isArray(m.locationIds) && m.locationIds.includes(id))) return false;
        const key = [makerOf(m), m.line, machineName(m)].map(words).join('|');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/** A search finds a machine by its name, maker, line, type, or an exercise it's for. */
export function searchMachines(equipment, term) {
    return findMachines(equipment || [], term, (m) => [m.name, m.brand, m.line, m.function, m.equipmentType, ...(m.exerciseTypes || [])]
        .filter(Boolean).join(' | '));
}

// A face pull is under Back and, as rear delts, under Shoulders: the same as in the exercise library.
export const isFor = ({ part, muscle }, pick) => (pick.muscle ? muscle === pick.muscle
    : !pick.part || part === pick.part || groupOfMuscle(muscle) === pick.part);

/** What the pictures can offer: the body parts and the muscles among these. */
export const musclesOf = (all) => ({
    parts: BODY_PARTS.filter((part) => all.some((one) => isFor(one, { part }))),
    muscles: new Set(all.map((one) => one.muscle)),
});

/** The same, for what these machines are used for. */
export const musclesHere = (machines, sortOf) => musclesOf((machines || []).flatMap((m) => (m.exerciseTypes || []).map(sortOf)));

/**
 * Machines in groups, A to Z in each. By body part or by maker a machine is
 * there once; by type of exercise it's under each type it does, and counts once.
 * With a body part or muscle picked, everything used for it, so a cable station
 * is under each of its own. A picked body part is grouped by its muscles.
 * @param {object[]} machines
 * @param {{sortOf: Function, by?: string, pick?: {part: string, muscle: string}, atGym?: boolean}} o
 *   sortOf: from exerciseSorter; by: a key of SORTS
 *   atGym: every row is at the same gym, so the line under it leaves the gym out
 * @returns {{groups: Array<{title: string, rows: Array<{id, name, maker, where, about, machine, note?, shared?}>}>, count: number}}
 */
export function groupMachines(machines, { sortOf, by = 'part', pick = { part: '', muscle: '' }, atGym = false }) {
    const groups = new Map();
    const name = (m) => [machineName(m), makerOf(m)].map(words).join('|');
    const sameName = new Map();
    for (const m of machines || []) sameName.set(name(m), (sameName.get(name(m)) || 0) + 1);

    const titlesOf = (m, exercises) => {
        if (by === 'maker') return [makerOf(m) || NO_MAKER];
        if (!exercises.length) return [NO_EXERCISE];
        if (by === 'type') return [...new Set(exercises.map((ex) => ex.type))];
        if (!pick.part) return [exercises[0].part];
        const own = pick.muscle || exercises.map((ex) => ex.muscle).find((key) => key && groupOfMuscle(key) === pick.part);
        return [muscleName(own) || pick.part];
    };

    let count = 0;
    for (const m of machines || []) {
        const exercises = (m.exerciseTypes || []).map(sortOf).filter((ex) => isFor(ex, pick));
        if (pick.part && !exercises.length) continue;
        const gyms = [...new Set(m.locations || [])];
        // Two with one name and maker: the line is what tells them apart.
        const line = atGym || sameName.get(name(m)) > 1 ? m.line : '';
        const gym = atGym ? '' : gyms.length > 1 ? `${gyms.length} gyms` : gyms[0];
        const where = [line, gym].filter(Boolean).join(', ');
        const row = { id: m.id, name: machineName(m), maker: makerOf(m), where, about: [by === 'maker' ? '' : makerOf(m), where].filter(Boolean).join(', '), machine: m, ...(m.note ? { note: m.note, doubted: !!m.doubted } : {}), ...(m.listing ? { shared: true } : {}) };
        for (const title of titlesOf(m, exercises)) groups.set(title, [...(groups.get(title) || []), row]);
        count++;
    }

    const order = by === 'type' ? TYPE_ORDER
        : by === 'maker' ? [...groups.keys()].filter((g) => g !== NO_MAKER).sort((a, b) => a.localeCompare(b))
            : pick.part ? MUSCLE_GROUPS[pick.part].map(muscleName) : [...BODY_PARTS, SEVERAL];
    const rank = (g) => (order.includes(g) ? order.indexOf(g) : g === NO_EXERCISE ? order.length + 1 : order.length);
    return {
        count,
        groups: [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([title, rows]) => ({
            title, rows: rows.sort((a, b) => a.name.localeCompare(b.name) || a.about.localeCompare(b.about)),
        })),
    };
}

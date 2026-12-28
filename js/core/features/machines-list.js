// The lists of your machines: All machines, and one gym's page. Each machine
// is in a list once, under the muscle it's mostly for.
//
// Pure: the page passes in how to tell an exercise's muscle.

import { findMachines } from '../data/catalog-search.js';

const words = (s) => String(s || '').toLowerCase().trim().replace(/\s+/g, ' ');

/** The last group: machines no exercise is linked to. */
export const NO_EXERCISE = 'No exercise yet';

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

/** Every muscle a machine is used for, the main one first. */
export function machineMuscles(machine, muscleOf) {
    return [...new Set((machine?.exerciseTypes || []).map(muscleOf))];
}

/**
 * Machines in groups by main muscle, A to Z in each. With a muscle picked,
 * one group: everything used for it, so a cable station is under each of its own.
 * @param {object[]} machines
 * @param {{muscleOf: (exercise: string) => string, order: string[], muscle?: string, atGym?: boolean}} o
 *   atGym: every row is at the same gym, so the line under it leaves the gym out
 * @returns {{groups: Array<{muscle: string, rows: Array<{id, name, about}>}>, count: number}}
 */
export function groupMachines(machines, { muscleOf, order, muscle = '', atGym = false }) {
    const groups = new Map();
    const name = (m) => [machineName(m), makerOf(m)].map(words).join('|');
    const sameName = new Map();
    for (const m of machines || []) sameName.set(name(m), (sameName.get(name(m)) || 0) + 1);

    let count = 0;
    for (const m of machines || []) {
        const muscles = machineMuscles(m, muscleOf);
        if (muscle && !muscles.includes(muscle)) continue;
        const group = muscle || muscles[0] || NO_EXERCISE;
        const gyms = [...new Set(m.locations || [])];
        // Two with one name and maker: the line is what tells them apart.
        const line = atGym || sameName.get(name(m)) > 1 ? m.line : '';
        const gym = atGym ? '' : gyms.length > 1 ? `${gyms.length} gyms` : gyms[0];
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group).push({ id: m.id, name: machineName(m), about: [makerOf(m), line, gym].filter(Boolean).join(', ') });
        count++;
    }
    const rank = (g) => (order.includes(g) ? order.indexOf(g) : order.length);
    return {
        count,
        groups: [...groups.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([g, rows]) => ({
            muscle: g, rows: rows.sort((a, b) => a.name.localeCompare(b.name) || a.about.localeCompare(b.about)),
        })),
    };
}

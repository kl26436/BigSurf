// One gym's list: your machines there, then the ones others have added. Also
// what the owner's list says. Pure: the pages pass in what they loaded.

import { asListed, canBeListed, catalogListingId, nameIsFit, newListingId } from './shared-gyms.js';

/** The ids one of your machines could have on a shared list. */
export const idsOf = (m) => [...(m.catalogRef ? [catalogListingId(m.catalogRef)] : []), newListingId(asListed(m))];

/** People said "Not here" about it. */
export const isDoubted = (l) => l?.state === 'doubted' || l?.state === 'disputed';

/** The one thing a row says about how sure the list is, the biggest doubt first. '' when there's nothing to say. */
export function listingNote(l) {
    if (isDoubted(l)) return "Someone couldn't find this";
    if (l?.proven === false) return 'Added by one person';
    return l && !l.checked ? 'Not checked yet' : '';
}

/**
 * @param {object[]} mine - your machines at this gym
 * @param {object[]} listings - the shared list
 * @param {{hidden?: string[], exercisesOf: (listing: object) => string[]}} o
 *   hidden: the ones you said aren't here
 * @returns {object[]} machines the way machines-list.js reads them; `listing` marks one that isn't yours yet
 */
export function machinesListed(mine, listings, { hidden = [], exercisesOf }) {
    const byId = new Map((listings || []).map((l) => [l.id, l]));
    const own = mine.map((m) => {
        const l = idsOf(m).map((id) => byId.get(id)).find(Boolean);
        if (l) byId.delete(l.id);
        // You know your own machine, so "Not checked yet" isn't for you.
        const note = isDoubted(l) || l?.proven === false ? listingNote(l) : '';
        return note ? { ...m, note, doubted: isDoubted(l) } : m;
    });
    const others = [...byId.values()].filter((l) => !hidden.includes(l.id)).map((l) => ({
        id: l.id, name: [l.maker, l.name].join(' '), brand: l.maker, line: l.line, function: l.name,
        equipmentType: l.loads, exerciseTypes: exercisesOf(l), note: listingNote(l), doubted: isDoubted(l), listing: l,
    }));
    return [...own, ...others];
}

/**
 * Your machines here that others don't see, and why.
 * @returns {Array<{machine: object, why: 'copied'|'unnamed'|'waiting'}>} copied: from another gym, not used
 *   here yet · unnamed: others couldn't tell what it is · waiting: it could go up now
 */
export function onlyYouSee(mine, listings, gymId) {
    const listed = new Set((listings || []).map((l) => l.id));
    const fits = (m) => {
        const l = asListed(m);
        return canBeListed(l) && [l.maker, l.name, l.line, l.model].every((t) => !t || nameIsFit(t));
    };
    return mine.filter((m) => !idsOf(m).some((id) => listed.has(id))).map((machine) => ({
        machine,
        why: (machine.copiedTo || []).includes(gymId) ? 'copied' : machine.catalogRef || fits(machine) ? 'waiting' : 'unnamed',
    }));
}

/** "Two people use it", and so on: why a machine has no mark. */
export const whyChecked = (s) => ({
    maker: `Found on ${s.facts?.maker || 'the brand'}'s page`,
    people: 'Two people use it',
}[s.checked] || '');

/**
 * The owner's list: what only they can settle, and what went in by itself lately.
 * @param {object[]} suggestions - catalogSuggestions docs with their ids
 * @param {string} since - YYYY-MM-DD
 * @returns {{disputes, gyms, lately, fresh, left, takenOff}} left: what two people
 *   took off a list lately · fresh: machines other people added that nothing has
 *   confirmed, newest first, so a bad name can go · takenOff: what they took off, to put back
 */
export function ownersList(suggestions, since) {
    // All the words others see, so none can hide in the series or the model.
    const named = (f) => [f.maker, f.line, f.name, f.model].filter(Boolean).join(' ');
    const gyms = suggestions.filter((s) => s.kind === 'gym');
    const removed = new Set(suggestions.filter((s) => s.kind === 'removed-gym').map((s) => s.id.replace('removed__', '')));
    return {
        disputes: suggestions.filter((s) => s.kind === 'dispute'),
        twice: suggestions.filter((s) => s.kind === 'same'),
        gyms: gyms.filter((s) => s.status === 'waiting'),
        lately: [
            ...suggestions.filter((s) => s.kind === 'machine' && s.status !== 'settled' && !s.hidden && ['maker', 'people'].includes(s.checked) && s.checkedOn >= since)
                .map((s) => ({ kind: 'machine', id: s.machineId, name: named(s.facts), why: whyChecked(s), page: s.makerPage || null, on: s.checkedOn })),
            ...gyms.filter((s) => s.status === 'public' && s.on >= since && !removed.has(s.gymId))
                .map((s) => ({ kind: 'gym', id: s.gymId, name: s.name, why: 'Listed as a public gym', page: null, on: s.on })),
        ].sort((a, b) => b.on.localeCompare(a.on) || a.name.localeCompare(b.name)),
        fresh: suggestions.filter((s) => s.kind === 'machine' && s.status === 'new' && !s.hidden && !s.checked && !s.byOwner)
            .map((s) => ({ kind: 'machine', id: s.machineId, name: named(s.facts), on: s.on || '' }))
            .sort((a, b) => b.on.localeCompare(a.on) || a.name.localeCompare(b.name)),
        left: suggestions.filter((s) => s.kind === 'left' && s.on >= since).sort((a, b) => b.on.localeCompare(a.on)),
        takenOff: [
            ...suggestions.filter((s) => s.kind === 'removed-gym').map((s) => ({ kind: 'gym', id: s.id.replace('removed__', ''), name: s.gym?.name || 'A gym' })),
            ...suggestions.filter((s) => s.kind === 'machine' && s.hidden).map((s) => ({ kind: 'machine', id: s.machineId, name: named(s.facts) })),
        ],
    };
}

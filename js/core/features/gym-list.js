// One gym's list: your machines there, then the ones others have added. Also
// what the owner's list says. Pure: the pages pass in what they loaded.

import { asListed, canBeListed, catalogListingId, nameIsFit, newListingId } from './shared-gyms.js';

/** The ids one of your machines could have on a shared list. */
export const idsOf = (m) => (m.listing ? [m.id] : [...(m.catalogRef ? [catalogListingId(m.catalogRef)] : []), newListingId(asListed(m))]);

/** People said "Not here" about it. */
export const isDoubted = (l) => l?.state === 'doubted' || l?.state === 'disputed';

/** The one thing a row says about how sure the list is, the biggest doubt first. '' when there's nothing to say. */
export function listingNote(l) {
    if (isDoubted(l)) return "Someone couldn't find this";
    if (l?.proven === false) return 'Added by one person';
    return l && !l.checked ? 'Not checked yet' : '';
}

const words = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const asMachine = (l) => ({ brand: l.maker, line: l.line, function: l.name, equipmentType: l.loads, catalogRef: l.catalogRef });
const refOfListing = (l, refOf) => (String(l.id).startsWith('new--') ? refOf(asMachine(l)) : l.id);

/**
 * The lines on a gym's list that are this machine. One machine can be there twice, or under
 * another id than yours: one person picked it from the machine list, another typed its name.
 * @param {object} m - one of yours, or a line's own fields the same way
 * @param {object[]} listings
 * @param {(m: object) => string} refOf - its catalog ref when that's certain, else ''
 */
export function linesOf(m, listings, refOf = (x) => x.catalogRef || '') {
    const ref = refOf(m);
    const mine = ref && catalogListingId(ref);
    const wanted = (l) => {
        const theirs = refOfListing(l, refOf);
        // Two different machines in the list are never one, however alike their names are.
        if (mine && theirs) return catalogListingId(theirs) === mine;
        if (words(l.maker) !== words(m.brand) || words(l.name) !== words(m.function || m.name)) return false;
        // Panatta makes a Chest Press in three lines: each is its own machine.
        return words(l.line) === words(m.line) && (!l.loads || !m.equipmentType || l.loads === m.equipmentType);
    };
    return listings.filter(wanted);
}

/**
 * @param {object[]} mine - your machines at this gym
 * @param {object[]} listings - the shared list
 * @param {{hidden?: string[], exercisesOf: (listing: object) => string[], refOf?: (m: object) => string}} o
 *   hidden: the ones you said aren't here · refOf: a machine's catalog ref when that's certain, else ''
 * @returns {object[]} machines the way machines-list.js reads them, each once, with `listedIds`, its ids on the
 *   list; `listing` marks one that isn't yours yet. Only what's shown: nothing is merged on the list itself
 */
export function machinesListed(mine, listings, { hidden = [], exercisesOf, refOf = (m) => m.catalogRef || '' }) {
    const left = new Map((listings || []).map((l) => [l.id, l]));
    const refs = new Map();
    const known = (m) => { // the same words give the same answer, and there can be hundreds
        const key = [m.id, m.catalogRef, m.brand, m.line, m.function, m.name, m.equipmentType].join('|');
        if (!refs.has(key)) refs.set(key, refOf(m) || '');
        return refs.get(key);
    };
    const take = (lines) => { lines.forEach((l) => left.delete(l.id)); return lines; };
    const sure = mine.map((m) => take(linesOf(m, [...left.values()], known)));
    const own = mine.map((m, i) => {
        // Else the line under its own id, once every other machine of yours has found its own.
        const lines = sure[i].length ? sure[i] : take(idsOf(m).map((id) => left.get(id)).filter(Boolean).slice(0, 1));
        if (!lines.length) return m;
        const l = lines.find((x) => !isDoubted(x) && x.proven !== false) || lines[0];
        // You know your own machine, so "Not checked yet" isn't for you.
        const note = isDoubted(l) || l.proven === false ? listingNote(l) : '';
        return { ...m, listedIds: lines.map((x) => x.id), ...(note ? { note, doubted: isDoubted(l) } : {}) };
    });
    const others = [];
    // The ones from the machine list first: a typed one joins its line.
    for (const l of [...left.values()].sort((a, b) => String(a.id).startsWith('new--') - String(b.id).startsWith('new--'))) {
        if (!left.has(l.id)) continue;
        left.delete(l.id);
        const twins = take(linesOf({ ...asMachine(l), catalogRef: l.catalogRef || refOfListing(l, known) }, [...left.values()], known));
        const listedIds = [l.id, ...twins.map((x) => x.id)];
        if (listedIds.some((id) => hidden.includes(id))) continue;
        others.push({
            id: l.id, name: [l.maker, l.name].join(' '), brand: l.maker, line: l.line, function: l.name,
            equipmentType: l.loads, exerciseTypes: exercisesOf(l), note: listingNote(l), doubted: isDoubted(l), listing: l, listedIds,
        });
    }
    return [...own, ...others];
}

/**
 * Your machines here that others don't see, and why.
 * @returns {Array<{machine: object, why: 'copied'|'unnamed'|'waiting'}>} copied: from another gym, not used
 *   here yet · unnamed: others couldn't tell what it is · waiting: it could go up now
 */
export function onlyYouSee(mine, listings, gymId, refOf) {
    const listed = new Set((listings || []).map((l) => l.id));
    const fits = (m) => {
        const l = asListed(m);
        return canBeListed(l) && [l.maker, l.name, l.line, l.model].every((t) => !t || nameIsFit(t));
    };
    return mine.filter((m) => !idsOf(m).some((id) => listed.has(id)) && !linesOf(m, listings || [], refOf).length).map((machine) => ({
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
 * The owner's list: what went in by itself lately. What needs their answer is data/needs-you.js.
 * @param {object[]} suggestions - catalogSuggestions docs with their ids
 * @param {string} since - YYYY-MM-DD
 * @returns {{lately, fresh, left, takenOff}} left: what two people
 *   took off a list lately · fresh: machines other people added that nothing has
 *   confirmed, newest first, so a bad name can go · takenOff: what they took off, to put back
 */
export function ownersList(suggestions, since) {
    // All the words others see, so none can hide in the series or the model.
    const named = (f) => [f.maker, f.line, f.name, f.model].filter(Boolean).join(' ');
    const gyms = suggestions.filter((s) => s.kind === 'gym');
    const removed = new Set(suggestions.filter((s) => s.kind === 'removed-gym').map((s) => s.id.replace('removed__', '')));
    return {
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

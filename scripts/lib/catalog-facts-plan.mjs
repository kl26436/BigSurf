// Pure planner for scripts/load-catalog-facts.mjs. No I/O.
//
// The shared catalog is read by every account, so loading facts into it only
// ever fills blanks and adds machines. Nothing that is already there is
// replaced, renamed or removed, and everything written can be taken back out.
// The one exception: exercises that are only a guess from the machine's name
// give way when the file says something else.

import { isDeepStrictEqual } from 'node:util';
import { slugify } from '../../js/core/data/equipment-catalog-helpers.js';

const isBlank = (v) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);

/** Exercises nobody looked up: every one is a guess from the machine's name. */
const isGuess = (uses) => uses.every(u => u.basis === 'name');

/** What makers say about a machine, in the shape the catalog stores. Only what is known. */
function factFields(fact) {
    const uses = (fact.exercises || []).map(e => ({
        exercise: e.exercise, pattern: e.pattern || null, basis: e.basis, ...(e.how ? { how: e.how } : {}),
    }));
    const w = fact.startingWeight;
    const src = w?.sources?.[0] || {};
    return {
        ...(uses.length ? { uses } : {}),
        // Both sides together, in lb. An unclear or disputed number stays out.
        ...(w?.status === 'published' && w.totalLb > 0 ? {
            startingWeight: {
                status: 'published', lb: w.totalLb,
                ...(src.url ? { source: src.url } : {}), ...(src.checked ? { checked: src.checked } : {}),
            },
        } : {}),
        ...(fact.videos?.length ? { videos: [...fact.videos] } : {}),
        ...(fact.page ? { page: fact.page } : {}),
    };
}

const newMachine = (fact, slug) => ({
    id: fact.ref, slug, name: fact.name,
    bodyPart: fact.bodyPart || null, pattern: fact.pattern || null, type: fact.type || null,
    variants: [], imageUrl: null, exercises: { primary: [], secondary: [] },
    ...factFields(fact),
});

const countMachines = (data) => data.lines.reduce((n, l) => n + (l.machines || []).length, 0);

/**
 * @param {object} args
 * @param {Array} args.facts - catalog-facts.json `machines`
 * @param {Array<{id, data}>} args.brands - the live equipmentCatalog docs
 * @returns {{brands: Array<{id, isNew, after}>, added: string[], filled: Array<{ref, set, was?}>,
 *   skipped: Array<{ref, why}>, undo: {brands: Array}}} brands holds only docs that change
 */
export function planCatalogFacts({ facts, brands }) {
    const docs = new Map(brands.map(b => [b.id, { id: b.id, isNew: false, after: structuredClone(b.data) }]));
    const undo = new Map();
    const added = [];
    const filled = [];
    const skipped = [];
    const undoOf = (id, isNew) => {
        if (!undo.has(id)) undo.set(id, { id, isNew, addedLines: [], added: [], filled: [] });
        return undo.get(id);
    };

    for (const fact of facts) {
        const slugs = [fact.brand, fact.line, fact.name].map(slugify);
        if (slugs.join('/') !== fact.ref) {
            skipped.push({ ref: fact.ref, why: 'its id does not match its brand, line and name' });
            continue;
        }
        const [brandSlug, lineSlug, machineSlug] = slugs;
        let doc = docs.get(brandSlug);
        // Two lines can share a name (Gymleco's plate and pin machines do).
        const sameName = (doc?.after.lines || []).filter(l => l.slug === lineSlug);
        const matches = sameName.flatMap(l => l.machines || []).filter(m => m.id === fact.ref);
        if (matches.length > 1) {
            skipped.push({ ref: fact.ref, why: 'the catalog has two machines with this id' });
            continue;
        }

        if (matches.length === 1) {
            const now = matches[0];
            const isBetter = (k, v) => k === 'uses' && isGuess(now.uses) && !isDeepStrictEqual(now.uses, v);
            const set = Object.fromEntries(Object.entries(factFields(fact)).filter(([k, v]) => isBlank(now[k]) || isBetter(k, v)));
            if (!Object.keys(set).length) continue;
            const fill = { ref: fact.ref, set, ...(set.uses && !isBlank(now.uses) ? { was: { uses: now.uses } } : {}) };
            Object.assign(now, set);
            filled.push(fill);
            undoOf(brandSlug, false).filled.push(fill);
            continue;
        }

        if (!doc) {
            doc = { id: brandSlug, isNew: true, after: { slug: brandSlug, name: fact.brand, lines: [], machineCount: 0, version: 1 } };
            docs.set(brandSlug, doc);
        }
        const back = undoOf(brandSlug, doc.isNew);
        const line = sameName.find(l => l.type === fact.type) || sameName[0];
        const target = line || { name: fact.line, slug: lineSlug, type: fact.type || null, machines: [] };
        if (!line) {
            doc.after.lines = [...(doc.after.lines || []), target];
            back.addedLines.push(lineSlug);
        }
        const machine = newMachine(fact, machineSlug);
        target.machines = [...(target.machines || []), machine];
        added.push(fact.ref);
        back.added.push(machine);
    }

    const changed = [...undo.keys()].map(id => docs.get(id));
    for (const { after } of changed) after.machineCount = countMachines(after);
    return { brands: changed, added, filled, skipped, undo: { brands: [...undo.values()] } };
}

/**
 * Take one run back out. Anything edited since stays, and is listed.
 * @param {{brands: Array}} saved - `undo` from planCatalogFacts, as saved to disk
 * @param {Array<{id, data}>} brands - the live equipmentCatalog docs
 */
export function planCatalogUndo(saved, brands) {
    const live = new Map(brands.map(b => [b.id, b.data]));
    const out = [];
    const changedSince = [];
    for (const was of saved.brands) {
        if (!live.has(was.id)) continue;
        const before = live.get(was.id);
        const after = structuredClone(before);
        const find = (ref) => after.lines.flatMap(l => l.machines || []).find(m => m.id === ref);

        for (const { ref, set, was: old = {} } of was.filled) {
            const m = find(ref);
            if (!m) continue;
            for (const [k, v] of Object.entries(set)) {
                if (isDeepStrictEqual(m[k], v)) {
                    if (k in old) m[k] = old[k];
                    else delete m[k];
                } else if (!isBlank(m[k])) changedSince.push(`${ref}: ${k}`);
            }
        }
        for (const machine of was.added) {
            const m = find(machine.id);
            if (!m) continue;
            if (!isDeepStrictEqual(m, machine)) { changedSince.push(machine.id); continue; }
            for (const l of after.lines) l.machines = (l.machines || []).filter(x => x !== m);
        }
        after.lines = after.lines.filter(l => l.machines?.length || !was.addedLines.includes(l.slug));
        after.machineCount = countMachines(after);
        if (isDeepStrictEqual(after, before)) continue;
        out.push(was.isNew && !after.lines.length ? { id: was.id, remove: true } : { id: was.id, after });
    }
    return { brands: out, changedSince };
}

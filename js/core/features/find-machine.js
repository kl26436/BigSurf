// Finding a machine in the big list, by maker or by name, and splitting what was typed into the two - core/features/find-machine.js
//
// Pure: no Firebase, no DOM. `catalog` is always the augmented list (AppState.equipmentCatalog).

import { equipNameKey, findMachines, makerKey } from '../data/catalog-search.js';
import { parseEquipmentName } from '../data/equipment-create.js';
import { MACHINE_TYPES, toAsk } from './machine-finds.js';

/** Lower case, and one way to write the words labels write three ways: "Iso-Lateral Pull Down" → "iso pulldown". */
const plain = (s) => equipNameKey(s).replace(/\biso ?lateral\b/g, 'iso').replace(/\bpull down/g, 'pulldown').replace(/\bpush down/g, 'pushdown');
const wordsOf = (s) => plain(s).split(' ').filter(Boolean);

const flat = new WeakMap(); // catalog → its machines. The list only changes by being loaded again.

/** Every machine in the list as one row: {id, name, maker, line, type, part, lb}. */
export function allListed(catalog) {
    if (!catalog) return [];
    if (!flat.has(catalog)) {
        flat.set(catalog, catalog.flatMap((brand) => (brand.lines || []).flatMap((line) => (line.machines || []).map((m) => {
            const own = `${plain(m.name)} ${plain(line.name)}`.split(' ');
            return {
                id: m.id, name: m.name, maker: brand.name, line: line.name || '', type: m.type || line.type || 'Other',
                part: m.bodyPart || 'Multi-Use', lb: m.startingWeight?.lb || null, machine: m,
                own, all: [...own, ...plain(brand.name).split(' '), makerKey(brand.name)], length: wordsOf(m.name).length,
            };
        }))));
    }
    return flat.get(catalog);
}

/** Every maker with how many machines it has in the list, A to Z. */
export function makersIn(catalog) {
    const count = new Map();
    for (const m of allListed(catalog)) count.set(m.maker, (count.get(m.maker) || 0) + 1);
    return [...count].map(([name, machines]) => ({ name, machines })).sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Machines in the list whose words start with the words typed, in any order,
 * the plainest name first. With a typo in it, the closest ones instead.
 * @param {string} typed
 * @param {{maker?: string}} [o] - only this maker's
 */
export function findListed(typed, catalog, { maker = '' } = {}) {
    const words = wordsOf(typed);
    if (!words.length) return [];
    const from = allListed(catalog).filter((m) => !maker || m.maker === maker);
    const hits = from.filter((m) => words.every((w) => (maker ? m.own : m.all).some((x) => x.startsWith(w))));
    const found = hits.length ? hits : findMachines(from, typed, (m) => (maker ? [] : [m.maker]).concat(m.name, m.line).join(' | '));
    const named = (m) => words.filter((w) => plain(m.name).split(' ').some((x) => x.startsWith(w))).length;
    return [...found].sort((a, b) => named(b) - named(a) || a.length - b.length || a.name.localeCompare(b.name) || a.maker.localeCompare(b.maker));
}

/** The makers what's typed could mean: "ham" and "hammer strength chest" both find Hammer Strength. */
export function findMakers(typed, makers) {
    const words = wordsOf(typed);
    const joined = makerKey(typed);
    if (joined.length < 2) return [];
    const starts = makers.filter((m) => makerKey(m.name).startsWith(joined) || joined.startsWith(makerKey(m.name)));
    const has = makers.filter((m) => !starts.includes(m) && words[0].length > 2 && wordsOf(m.name).some((x) => x.startsWith(words[0])));
    const found = [...starts, ...has];
    return (found.length ? found : findMachines(makers, typed, (m) => m.name)).slice(0, 3);
}

/** Nothing typed but a maker's name, or the start of one? Then its machines are one tap away, not 200 rows. */
export function onlyAMaker(typed, makers) {
    const words = wordsOf(typed);
    const joined = makerKey(typed);
    return joined.length > 1 && makers.some((m) => makerKey(m.name) === joined
        || words.every((w) => wordsOf(m.name).some((x) => x.startsWith(w))));
}

/**
 * "hammer iso press": the one maker whose name starts with that word. Not when it's a word
 * machines have too ("power rack"), and a hammer curl is an exercise.
 */
function shortMaker(text, makers, catalog) {
    const [first, ...rest] = text.split(' ');
    const word = plain(first);
    if (!rest.length || word.length < 4 || /^hammer curl/i.test(text)) return null;
    const some = makers.filter((m) => plain(m.name).split(' ')[0] === word);
    if (some.length !== 1 || allListed(catalog).some((m) => plain(m.name).split(' ').includes(word))) return null;
    return { maker: some[0].name, name: rest.join(' ') };
}

/** "hammer strength iso press" → {name: 'Iso press', maker: 'Hammer Strength'}. A maker picked before stays. */
export function splitTyped(typed, { maker = '', makers = [], catalog = null } = {}) {
    const text = String(typed || '').trim().replace(/\s+/g, ' ');
    const brands = maker ? [maker] : [...makers].map((m) => m.name).sort((a, b) => b.length - a.length);
    const { brand, function: rest } = parseEquipmentName(text, brands);
    const short = maker || brand ? null : shortMaker(text, makers, catalog);
    const name = brand ? rest || '' : short?.name || text;
    return { name: name.charAt(0).toUpperCase() + name.slice(1), maker: maker || brand || short?.maker || '' };
}

/** The makers of these machines, A to Z. */
export const makersOf = (machines) => [...new Set((machines || []).map((m) => m.brand).filter((b) => b && b !== 'Unknown'))].sort((a, b) => a.localeCompare(b));

/** Their own machines a search finds, by the start of each word. */
export function findOwn(typed, machines, { maker = '' } = {}) {
    const words = wordsOf(typed);
    if (!words.length) return [];
    return (machines || []).filter((m) => (!maker || makerKey(m.brand) === makerKey(maker))
        && words.every((w) => wordsOf([m.brand, m.line, m.function || m.name, m.name].filter(Boolean).join(' ')).some((x) => x.startsWith(w))));
}

const asked = new WeakMap(); // machine → what it said last time, for the same list

/** Is there something to ask about it: which one in the list it is, where the answer helps? */
export function hasQuestion(eq, catalog) {
    if (!catalog || !eq?.brand || eq.catalogRef || !MACHINE_TYPES.includes(eq.equipmentType) || eq.findsNo?.includes('list')) return false;
    const key = [eq.brand, eq.line, eq.function, eq.name, eq.equipmentType, eq.findsNo, eq.exerciseTypes, eq.baseWeight > 0].join('|');
    const had = asked.get(eq);
    if (had?.catalog === catalog && had.key === key) return had.is;
    const is = toAsk(eq, catalog).fits.length > 0;
    asked.set(eq, { catalog, key, is });
    return is;
}

/** How it loads, in the words on the add form. `type` is what's saved. */
export const LOAD_CHOICES = [
    { label: 'Plates', type: 'Plate-Loaded' },
    { label: 'Weight stack', type: 'Selectorized' },
    { label: 'Cable', type: 'Cable' },
    { label: 'Other', type: 'Other' },
];
export const loadLabel = (type) => LOAD_CHOICES.find((c) => c.type === type)?.label || (type === 'Machine' ? '' : type || '');

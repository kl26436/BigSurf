// What we can find out about a machine someone typed in - core/features/machine-finds.js
//
// Free, from the machine list: which of the maker's machines it is. Only a name
// that can be one machine fills itself in; anything else is asked on the
// machine's page. When nothing in the list fits, the owner's machine waits for
// an online search (functions/own-machines.js, which copies nothing over
// something a person typed or chose).
//
// Pure: no Firebase, no DOM. On a machine:
//   lookup      { state: 'list' | 'waiting' | 'done' | 'failed', on, page, weight: {lb, url, perArmStated}, askedWeight, video }
//   findsNo     what the person said no to: 'list', 'unsure', 'weight', or a twin's id

import { equipNameKey, makerKey } from '../data/catalog-search.js';
import { catalogExercises } from '../data/equipment-catalog-helpers.js';
import { parseEquipmentName, suggestedBaseWeight } from '../data/equipment-create.js';
import { exercisesForGear, suggestExercisesForMachine } from './machine-exercise-matcher.js';

/** Where a maker, a starting weight and a video of the exact machine make sense. */
export const MACHINE_TYPES = ['Plate-Loaded', 'Selectorized', 'Machine', 'Cable'];
const MOST = 4;

const SAME_WORD = { abdominal: 'ab', abductor: 'abduction', adductor: 'adduction', deltoid: 'delt', pectoral: 'pec', isolateral: 'iso', extention: 'extension' };
const NO_MEANING = new Set(['the', 'and', 'machine', 'serie', 'line', 'plate', 'loaded', 'selectorized', 'lat']);

/** A machine's name as the words that tell it apart: "Iso-Lateral Front Lat Pulldown" → iso, front, pulldown. */
export function nameWords(name) {
    const text = equipNameKey(name).replace(/\bpull down\b/g, 'pulldown').replace(/\bpush down\b/g, 'pushdown').replace(/\bkick back/g, 'kickback').replace(/\biso lateral\b/g, 'iso');
    const words = text.split(' ').map((w) => (w.length > 2 && !w.endsWith('ss') ? w.replace(/(ch|sh|ss)es$|s$/, '$1') : w)).map((w) => SAME_WORD[w] || w);
    return [...new Set(words.filter((w) => w && !NO_MEANING.has(w)))];
}

const makerOf = (eq) => (eq?.brand && eq.brand !== 'Unknown' ? makerKey(eq.brand) : '');
/** Who sells another maker's machines, so a label can carry both names. */
const SELLS = { precor: 'glutebuilder' };
/** What it is, without the maker and line in front. */
function ownWords(eq) {
    const skip = new Set([...nameWords(eq.brand), ...nameWords(eq.line)]);
    return eq.function ? nameWords(eq.function) : nameWords(eq.name).filter((w) => !skip.has(w));
}
const LOADS = ['Plate-Loaded', 'Selectorized'];
const otherLoad = (a, b) => LOADS.includes(a) && LOADS.includes(b) && a !== b;
const otherLine = (a, b) => {
    const [x, y] = [nameWords(a), nameWords(b)];
    return x.length > 0 && y.length > 0 && !x.some((w) => y.includes(w));
};
const setsApart = (values) => new Set(values).size === values.length;
const usesOf = (f) => (f.machine.uses || []).map((u) => u.exercise);
const loadOf = (f) => f.machine.type || f.line.type || '';

/**
 * The ones worth asking about: the answer changes what gets filled in, and
 * there's something to look at that tells each apart. A question nobody can
 * answer, or whose answers are all the same, only gets in the way.
 */
function worthAsking(eq, found) {
    if (!found.length || !found.every((f) => f.machine.videos?.length || usesOf(f).length)) return [];
    const noVideo = !eq.video && !Object.values(eq.exerciseVideos || {}).some(Boolean);
    if (found.length === 1) {
        const [{ machine }] = found;
        const fills = (machine.startingWeight?.lb && !(eq.baseWeight > 0)) || (usesOf(found[0]).length && !eq.exerciseTypes?.length)
            || (machine.videos?.length && noVideo);
        return fills ? found : [];
    }
    const differs = (noVideo && found.every((f) => f.machine.videos?.length)) || new Set(found.map((f) => [usesOf(f).sort(), loadOf(f), f.machine.startingWeight?.lb || ''].join('|'))).size > 1;
    const seen = found.map((f) => [f.machine.videos?.[0] || '', f.machine.tell || '', usesOf(f)[0] || '', loadOf(f)].join('|'));
    return differs && setsApart(seen) ? found : [];
}
const within = (some, all) => some.every((w) => all.includes(w));

/**
 * The machines in the list this one can be, closest name first.
 * @param {object} eq - equipment doc
 * @param {Array} catalog - augmented catalog brands
 * @returns {{sure: object|null, ask: Array, askMore: number, fits: Array<{catalogRef: string, machine: object, line: object}>, more: number, shared: string[]}}
 *   sure: its name says it, word for word, and only this one's · ask: the ones worth asking about (none when it's sure) · more: how many fit besides these · shared: exercises every one of them does
 */
export function listMatches(eq, catalog) {
    const none = { sure: null, ask: [], askMore: 0, fits: [], more: 0, shared: [] };
    const maker = makerOf(eq);
    if (!maker || eq.catalogRef || !MACHINE_TYPES.includes(eq.equipmentType)) return none;
    const said = ownWords(eq);
    if (!said.length) return none;
    const found = [];
    for (const brand of (catalog || []).filter((b) => makerKey(b.name) === maker)) {
        for (const line of brand.lines || []) {
            if (otherLine(eq.line, line.name)) continue;
            const lineWords = nameWords(line.name);
            for (const machine of line.machines || []) {
                if (otherLoad(eq.equipmentType, machine.type || line.type)) continue;
                const words = nameWords(machine.name);
                if (!said.some((w) => words.includes(w)) || !within(said, [...words, ...lineWords])) continue;
                found.push({ catalogRef: machine.id, machine, line, extra: words.filter((w) => !said.includes(w)).length });
            }
        }
    }
    if (!found.length && SELLS[maker]) {
        const { function: rest } = parseEquipmentName(eq.function || '', [SELLS[maker]]);
        return listMatches({ ...eq, brand: SELLS[maker], function: rest || eq.function }, catalog);
    }
    // A bench you bring a barbell to comes after the machines.
    const bench = (f) => (MACHINE_TYPES.includes(f.machine.type || f.line.type) ? 0 : 1);
    found.sort((a, b) => bench(a) - bench(b) || a.extra - b.extra || a.machine.name.localeCompare(b.machine.name));
    // "V-Squat" is the V-Squat, though a Reverse V-Squat fits too. Unless it
    // could load the other way, and nobody said how this one does.
    const exact = found.filter((f) => f.extra === 0);
    const sure = exact.length === 1 && (LOADS.includes(eq.equipmentType) || !found.some((f) => otherLoad(loadOf(f), loadOf(exact[0])))) ? exact[0] : null;
    const ask = sure ? [] : worthAsking(eq, exact.length > 1 ? exact : found);
    return {
        sure,
        ask: ask.slice(0, MOST),
        askMore: Math.max(0, ask.length - MOST),
        fits: found.slice(0, MOST),
        more: Math.max(0, found.length - MOST),
        shared: found.map((f) => (f.machine.uses || []).map((u) => u.exercise)).reduce((a, b) => a.filter((x) => b.includes(x)), found[0]?.machine.uses?.map((u) => u.exercise) || []),
    };
}

/** Which one in the list it is: what somebody picked, else what its name says. '' when neither does. */
export function listedRef(eq, catalog) {
    if (eq?.catalogRef || !eq || eq.findsNo?.some((no) => no === 'list' || no === 'unsure')) return eq?.catalogRef || '';
    return listMatches(eq, catalog).sure?.catalogRef || '';
}

/** The question on its page: which of these is it? Somebody who said "not sure" is still asked. */
export function toAsk(eq, catalog) {
    if (!eq || eq.catalogRef || eq.findsNo?.includes('list')) return { fits: [], more: 0 };
    const { sure, ask, askMore } = listMatches(eq, catalog);
    return sure && eq.findsNo?.includes('unsure') ? { fits: [sure], more: 0 } : { fits: ask, more: askMore };
}

/**
 * What a machine without exercises is for, as long as nobody has said which one
 * it is: what every machine it can be does, else what its name says.
 * @param {Array<object>} library - the person's exercises
 * @returns {{names: string[], from: 'list'|'name'}|null}
 */
export function likelyExercises(eq, catalog, library) {
    if (eq?.catalogRef || eq?.exerciseTypes?.length || !MACHINE_TYPES.includes(eq?.equipmentType)) return null;
    const { shared } = eq.findsNo?.includes('list') ? { shared: [] } : listMatches(eq, catalog);
    const listed = catalogExercises({ uses: shared.map((exercise) => ({ exercise })) }, (library || []).map((ex) => ex.name || ex.machine).filter(Boolean));
    if (listed.length) return { names: listed, from: 'list' };
    // "Iso" says how the arms move, not what it's for.
    const name = String(eq.function || eq.name || '').replace(/\biso([- ]?lateral)?\b/gi, ' ').trim();
    const named = suggestExercisesForMachine(name, exercisesForGear(library, { name, type: eq.equipmentType }));
    return named.length ? { names: named, from: 'name' } : null;
}

/**
 * What to do with a machine that is being added by name.
 * @param {object} eq - the new doc
 * @param {{owner?: boolean, today: string, library?: Array}} opts - owner: only the owner's machines are looked up online
 * @returns {object} fields to add to it
 */
export function newMachineFields(eq, catalog, { owner = false, today, library = [] }) {
    if (eq.catalogRef || !MACHINE_TYPES.includes(eq.equipmentType) || !makerOf(eq)) return {};
    const { sure, fits } = listMatches(eq, catalog);
    // "Not sure", said while looking at the ones it could be: then it isn't ours to say.
    if (sure && !eq.findsNo?.includes('unsure')) return { catalogRef: sure.catalogRef, line: eq.line || lineToSay(sure.line, eq), ...loadFields(eq, sure.machine.type || sure.line.type), lookup: { state: 'list', on: today } };
    const likely = likelyExercises(eq, catalog, library);
    return {
        // A guess, so the app doesn't question it (equipment-fit.js#fitProblem) and one tap takes it off.
        ...(likely ? { exerciseTypes: likely.names, listedFor: likely.names } : {}),
        ...(owner && !fits.length ? { lookup: { state: 'waiting', on: today } } : {}),
    };
}

/** The line's name, unless it only repeats the kind of machine ("Plate-Loaded"). */
export const lineToSay = (line, eq) => (line?.name && line.name !== eq.equipmentType ? line.name : null);

/**
 * The list knows how a machine loads; "pulldown" alone was taken for a cable
 * machine, with the 5 lb a cable stack starts at. Neither was said by anyone.
 */
export function loadFields(eq, type) {
    if (!LOADS.includes(type) || LOADS.includes(eq.equipmentType)) return {};
    const guess = suggestedBaseWeight(eq.equipmentType, eq.baseWeightUnit === 'kg' ? 'kg' : 'lbs');
    return { equipmentType: type, ...(guess && Number(eq.baseWeight) === guess ? { baseWeight: 0 } : {}) };
}

/** Another machine of theirs that looks like the same one, or null. Never two that are different in the list. */
export function twinOf(eq, owned) {
    const no = eq?.findsNo || [];
    const maker = makerOf(eq);
    const words = ownWords(eq).sort().join(' ');
    return (owned || []).find((o) => {
        if (!o?.id || o.id === eq.id || no.includes(o.id) || o.findsNo?.includes(eq.id)) return false;
        if (eq.catalogRef && o.catalogRef) return eq.catalogRef === o.catalogRef;
        return !!maker && !!words && MACHINE_TYPES.includes(eq.equipmentType) && makerOf(o) === maker
            && !otherLoad(eq.equipmentType, o.equipmentType) && !otherLine(eq.line, o.line) && ownWords(o).sort().join(' ') === words;
    }) || null;
}

/** A starting weight we know and the machine doesn't have: {lb, from: 'list'|'page', perArmStated}, or null. */
export function weightFor(eq, listed) {
    if (Number(eq?.baseWeight) > 0 || eq?.findsNo?.includes('weight')) return null;
    if (listed?.startingWeight?.lb > 0) return { lb: listed.startingWeight.lb, from: 'list', perArmStated: true };
    const w = eq?.lookup?.weight;
    return w?.lb > 0 ? { lb: w.lb, from: 'page', perArmStated: w.perArmStated !== false } : null;
}

/** One or two sentences on where its details came from. '' when nobody looked. */
export function findsLine(eq, listed) {
    const state = eq?.lookup?.state;
    if (state === 'waiting') return 'Looking it up online. That can take an hour.';
    if (state === 'failed') return "We couldn't look it up online. You can fill in what you know.";
    if (state === 'done') {
        const { video, weight, askedWeight } = eq.lookup;
        const hasVideo = !!eq.video || Object.values(eq.exerciseVideos || {}).some(Boolean);
        const got = [video ? 'a video' : '', weight ? 'its starting weight' : ''].filter(Boolean).join(' and ');
        const not = [hasVideo ? '' : 'video', weight || !askedWeight || eq.equipmentType !== 'Plate-Loaded' ? '' : 'starting weight'].filter(Boolean).join(' or ');
        if (got) return `Found ${got} online.${not ? ` No ${not} found.` : ''}`;
        return not ? `We looked online and found no ${not}.` : '';
    }
    if (state !== 'list' || !listed) return '';
    const missing = [listed.startingWeight?.lb > 0 || eq.equipmentType !== 'Plate-Loaded' ? '' : 'starting weight', listed.videos?.[0] ? '' : 'video'].filter(Boolean);
    return `Filled in from the machine list: ${listed.name}.${missing.length ? ` The list has no ${missing.join(' or ')} for it.` : ''}`;
}

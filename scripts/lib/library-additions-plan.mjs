// What it takes to bring the LIVE exercise library up to data/exercises.json
// without changing anything a person edited there. Pure: the script reads,
// this decides, the script writes.
//   create  exercises the live library doesn't have (matched on name, any case)
//   label   live ones missing learn / joints / setup / pattern: those fields only
//   retire  live ones folded into another exercise: marked, never deleted
//   same    already there and labelled
import { NAME_MOVES } from './exercise-name-moves.mjs';

const lc = (s) => String(s || '').trim().toLowerCase();
const LABELS = ['learn', 'joints', 'setup', 'pattern', 'aka', 'addOn'];

export function planLibraryAdditions({ clientLib, serverLib, live }) {
    if (JSON.stringify(clientLib) !== JSON.stringify(serverLib)) return { refused: 'data/exercises.json and functions/data/exercises.json differ. Run the mirror first.' };
    const byName = new Map(live.map(d => [lc(d.name || d.machine), d]));
    // The live library has some names twice, and the app lists the first copy it
    // reads: label every copy.
    const copies = (name) => live.filter(d => lc(d.name || d.machine) === lc(name) && !d.retiredInto);
    const create = [];
    const label = [];
    let same = 0;
    for (const e of clientLib) {
        if (!byName.has(lc(e.name))) { create.push(e); continue; }
        const missing = copies(e.name).map((there) => ({
            id: there.id, name: there.name || there.machine,
            patch: Object.fromEntries(LABELS.filter(k => e[k] !== undefined && (there[k] === undefined || there[k] === null)).map(k => [k, e[k]])),
        })).filter(l => Object.keys(l.patch).length);
        if (missing.length) label.push(...missing); else same += 1;
    }
    const retire = Object.entries(NAME_MOVES).flatMap(([from, to]) => {
        const there = byName.get(lc(from));
        return there && !there.retiredInto && byName.has(lc(to)) ? [{ id: there.id, name: from, into: to }] : [];
    });
    return { create, label, retire, same };
}

/**
 * Taking the less common ones out of the LIVE library again: only documents the
 * script itself added (its id, still marked `extra`). Nothing in anyone's
 * workouts points at these documents, so logged sets keep their names.
 * `only`: just the ones with these names.
 */
export function planExtrasRemoval({ clientLib, live, only = null }) {
    const some = only && new Set(only.map(lc));
    const ours = new Set(clientLib.filter(e => e.extra && (!some || some.has(lc(e.name)))).map(e => libraryId(e.name)));
    return live.filter(d => ours.has(d.id) && d.extra === true && d.isDefault === true).map(d => ({ id: d.id, name: d.name || d.machine }));
}

/** A readable id that can't collide with one Firestore made up. */
export const libraryId = (name) => `lib_${lc(name).replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '')}`;

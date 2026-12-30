// Catalog search - core/data/catalog-search.js
//
// Free-text search over EQUIPMENT_CATALOG for the equipment pickers. Pulled
// out of active-workout-ui.js so it's a pure, directly-testable unit (that
// module's import graph needs a DOM to load at all).
//
// Why it exists: the pickers used to search only equipment you already own,
// so searching for the machine you're standing in front of dead-ended on
// "No matches" and the add path was a separate sheet with its own search box.
// One query now covers owned + addable.

/** Collapse a name to a comparable key (case, separators, spacing). */
export function equipNameKey(name) {
    return (name || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/** A maker's name however it's spaced: "Glute Builder" and "Glutebuilder" are one. */
export const makerKey = (name) => equipNameKey(name).replaceAll(' ', '');

/**
 * Every word of the query appears somewhere in `hay`, in any order —
 * "hammer chest" finds "Hammer Strength — Chest Press". A contiguous-substring
 * miss here is how a machine you already own got created a second time.
 */
export function matchesAllTokens(hay, query) {
    const tokens = equipNameKey(query).split(' ').filter(Boolean);
    if (tokens.length === 0) return false;
    const h = equipNameKey(hay);
    return tokens.every((t) => h.includes(t));
}

/** Letters to add, drop, change or swap to turn one word into the other. */
function lettersOff(a, b) {
    let before = [];
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
        const row = [i];
        for (let j = 1; j <= b.length; j++) {
            row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
        }
        before = prev;
        prev = row;
    }
    return prev[b.length];
}

/**
 * A typed word that is `word` with a slip in it, finished or half typed:
 * "aresenal" and "aresena" are both Arsenal. Short words and numbers have to
 * be right ("row" is not "low"), and so does the first letter ("incline" is
 * not "decline").
 */
function isTypoOf(typed, word) {
    if (typed.length < 4 || /\d/.test(typed) || typed[0] !== word[0]) return false;
    if (lettersOff(typed, word) <= (typed.length >= 8 ? 2 : 1)) return true;
    return typed.length >= 5 && [-1, 0, 1].some((d) => {
        const start = word.slice(0, typed.length + d);
        return start.length < word.length && lettersOff(typed, start) <= 1;
    });
}

/** matchesAllTokens, but a word may be a letter or two off. */
export function matchesWithTypos(hay, query) {
    const tokens = equipNameKey(query).split(' ').filter(Boolean);
    if (tokens.length === 0) return false;
    const h = equipNameKey(hay);
    const words = h.split(' ');
    return tokens.every((t) => h.includes(t) || words.some((w) => isTypoOf(t, w)));
}

/**
 * The machines a search finds. The words as typed come first; only when they
 * find nothing, the same words in any order ("arsenal incline"), and only when
 * that finds nothing either, with typos. So a search that works never gets
 * extra rows.
 * @param {Array} machines
 * @param {string} query
 * @param {(machine: object) => string} textOf - everything to search in
 */
export function findMachines(machines, query, textOf) {
    const typed = equipNameKey(query);
    if (!typed) return machines;
    for (const found of [(text) => equipNameKey(text).includes(typed), (text) => matchesAllTokens(text, query), (text) => matchesWithTypos(text, query)]) {
        const hits = machines.filter((m) => found(textOf(m)));
        if (hits.length) return hits;
    }
    return [];
}

/**
 * Keys for equipment the user already owns — catalogRefs plus normalized
 * names, always with the maker when it's known — so a machine already in the
 * library never renders again as an "add" row underneath itself. Never what a
 * machine does on its own: one maker's Chest Press isn't every maker's.
 *
 * @param {Array} allEquipment - user equipment docs
 * @returns {{refs: Set<string>, names: Set<string>}}
 */
export function ownedEquipmentKeys(allEquipment) {
    const refs = new Set();
    const names = new Set();
    (allEquipment || []).forEach((eq) => {
        if (eq.catalogRef) refs.add(eq.catalogRef);
        const n = equipNameKey(eq.name);
        const maker = eq.brand === 'Unknown' ? '' : equipNameKey(eq.brand);
        if (!maker) {
            // A linked machine is already found by its catalogRef.
            if (n && !eq.catalogRef) names.add(n);
            return;
        }
        for (const what of [n, equipNameKey(eq.function)]) {
            if (what) names.add(what === maker || what.startsWith(`${maker} `) ? what : `${maker} ${what}`);
        }
    });
    return { refs, names };
}

/**
 * Free-text search over the equipment catalog. Ranked machine-name prefix >
 * machine-name substring > brand/line/type match; owned machines are filtered
 * out (they already render in the picker's own sections).
 *
 * Two chars minimum — a single letter matches most of the catalog and would
 * bury the user's own equipment under add-rows.
 *
 * @param {string} query
 * @param {Array} catalog - the AUGMENTED catalog shape (augmentStaticCatalog /
 *   AppState.equipmentCatalog): [{name, lines: [{name, type, machines: [{id, name, type, bodyPart}]}]}].
 *   The raw EQUIPMENT_CATALOG export uses `brand:` and has no machine ids — passing
 *   it here yields undefined catalogRefs and brand names.
 * @param {{owned?: {refs: Set, names: Set}, max?: number, typos?: boolean}} [opts] -
 *   typos: when nothing matches as typed, allow for typos
 * @returns {Array<{catalogRef, name, brandName, lineName, type, bodyPart}>}
 */
export function searchCatalogMachines(query, catalog, { owned = null, max = 6, typos = true } = {}) {
    const q = (query || '').toLowerCase().trim();
    if (q.length < 2) return [];
    const refs = owned?.refs || new Set();
    const names = owned?.names || new Set();
    const hits = [];
    const near = [];
    let foundAsTyped = false; // also when it's a machine they own, which isn't listed
    for (const brand of catalog || []) {
        const maker = equipNameKey(brand.name);
        const timesNamed = new Map(); // the same name in two lines is two machines
        for (const line of brand.lines || []) {
            for (const m of line.machines || []) {
                const key = equipNameKey(m.name);
                timesNamed.set(key, (timesNamed.get(key) || 0) + 1);
            }
        }
        for (const line of brand.lines || []) {
            for (const m of line.machines || []) {
                const mName = (m.name || '').toLowerCase();
                const ctx = `${brand.name || ''} ${line.name || ''} ${m.type || line.type || ''}`.toLowerCase();
                let rank;
                if (mName.startsWith(q)) rank = 0;
                else if (mName.includes(q)) rank = 1;
                else if (ctx.includes(q)) rank = 2;
                else if (matchesAllTokens(`${ctx} ${mName}`, q)) rank = 3;
                else if (typos && !foundAsTyped && matchesWithTypos(`${ctx} ${mName}`, q)) rank = 4;
                else continue;
                if (rank < 4) foundAsTyped = true;
                const key = equipNameKey(m.name);
                if (refs.has(m.id) || names.has(key)
                    || (timesNamed.get(key) === 1 && names.has(`${maker} ${key}`))) continue;
                (rank < 4 ? hits : near).push({
                    rank,
                    catalogRef: m.id,
                    name: m.name,
                    brandName: brand.name,
                    lineName: line.name,
                    type: m.type || line.type || 'Other',
                    bodyPart: m.bodyPart || 'Multi-Use',
                });
            }
        }
    }
    if (!foundAsTyped) hits.push(...near);
    hits.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
    return hits.slice(0, max).map((h) => ({
        catalogRef: h.catalogRef,
        name: h.name,
        brandName: h.brandName,
        lineName: h.lineName,
        type: h.type,
        bodyPart: h.bodyPart,
    }));
}

/**
 * Best-guess equipment type for a name the catalog doesn't have. A wrong
 * guess is one tap to fix in quick-edit; asking for the type up front while
 * someone is standing at the machine is the friction being removed.
 *
 * @param {string} name
 * @returns {string} one of the EQUIPMENT_TYPE_ICONS keys
 */
export function inferEquipmentType(name) {
    const n = ` ${equipNameKey(name)} `;
    if (/ (cable|pulley|crossover|pulldown|pushdown) /.test(n)) return 'Cable';
    if (/ (dumbbell|db) /.test(n)) return 'Dumbbell';
    if (/ (barbell|smith|ez bar) /.test(n)) return 'Barbell';
    if (/ (bench) /.test(n)) return 'Bench';
    if (/ (rack|rig) /.test(n)) return 'Rack';
    if (/ (treadmill|bike|rower|elliptical|stair) /.test(n)) return 'Cardio';
    if (/ (plate loaded|iso lateral|hammer) /.test(n)) return 'Plate-Loaded';
    // AP-12: a pin-and-stack machine was always guessed as plain 'Machine'.
    if (/ (selectorized|selector|stack|pin loaded|pin select) /.test(n)) return 'Selectorized';
    return 'Machine';
}

/**
 * AP-14 — the one catalog machine an inline-created doc can be linked to, or
 * null. Only for picker-created docs with no catalogRef and a brand; only when
 * EXACTLY one catalog machine of that brand starts with the doc's function
 * (or its name minus the brand). Linking sets catalogRef — it never renames.
 * @param {Object} equipment - the equipment doc
 * @param {Array} catalog - the augmented catalog (see searchCatalogMachines)
 * @returns {{catalogRef, name, brandName, lineName, type, bodyPart}|null}
 */
export function catalogLinkCandidate(equipment, catalog) {
    if (!equipment || equipment.catalogRef || equipment.createdVia !== 'picker') return null;
    const brand = (equipment.brand || '').trim();
    if (!brand || brand === 'Unknown') return null;
    let q = (equipment.function || '').trim();
    if (!q) {
        const name = (equipment.name || '').trim();
        q = name.toLowerCase().startsWith(brand.toLowerCase()) ? name.slice(brand.length).trim() : '';
    }
    q = q.toLowerCase();
    if (q.length < 2) return null;
    const hits = searchCatalogMachines(q, catalog, { max: 100, typos: false })
        .filter(h => (h.brandName || '').toLowerCase() === brand.toLowerCase()
            && (h.name || '').toLowerCase().startsWith(q));
    return hits.length === 1 ? hits[0] : null;
}

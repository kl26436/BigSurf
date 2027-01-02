// What a note on an exercise asks for next time: a weight to start at, how the machine is set, how much it holds - core/features/note-hints.js
//
// Notes are typed between sets, so this only acts on what can't be misread and
// leaves the rest as words: the note is shown next time either way. Pure.

const NUM = '(\\d{1,4}(?:[.,]\\d)?)';
const UNIT = '\\s*(kgs?|lbs?|pounds?)?';
const num = (s) => Number(String(s).replace(',', '.'));
const unitOf = (s) => (!s ? null : /^k/i.test(s) ? 'kg' : 'lbs');

// "start at 62", "start 45 next time", "Next time start at 62", "go to 180 next time", "try 110 next time".
// A number that counts something else ("start 2 sets earlier", "start 10 reps") isn't a weight.
const NOT_A_COUNT = '(?![\\d.,]*\\d)(?!\\s*(?:x\\b|×|reps?\\b|sets?\\b|sec|min|%|ish\\b))';
const START = new RegExp(`\\bstart(?:ing)?(?: (?:at|with|on|from))? ${NUM}${UNIT}${NOT_A_COUNT}`, 'i');
const NEXT = [
    new RegExp(`\\bnext time,? (?:go to|go|try|do|use) ${NUM}${UNIT}${NOT_A_COUNT}`, 'i'),
    new RegExp(`\\b(?:go to|try|use) ${NUM}${UNIT}${NOT_A_COUNT} next time\\b`, 'i'),
];
// What they did, not what to do: "was starting at 70", "started 45", "95lb starting resistance".
const PAST = /\b(?:was|were|been|had|did|kept|after|when|of) (?:\w+ )?$/i;

/**
 * The weight they told themselves to start at, or null.
 * @returns {{weight: number, unit: 'lbs'|'kg'|null}|null} unit null: the one they were logging in
 */
export function startWeightIn(note) {
    const text = String(note || '').replace(/\s+/g, ' ').trim();
    for (const re of [START, ...NEXT]) {
        const m = re.exec(text);
        if (!m || PAST.test(text.slice(0, m.index))) continue;
        // "90 before and starting at 75" tells about last time unless it says next time.
        if (/^starting/i.test(m[0]) && !/next time/i.test(text)) continue;
        // "Start at 40 or 50": theirs to pick.
        if (/^ ?(?:\/|or\b|-) ?\d/i.test(text.slice(m.index + m[0].length))) continue;
        const weight = num(m[1]);
        if (weight > 0) return { weight, unit: unitOf(m[2]) };
    }
    return null;
}

/** How the machine was set: [{label: 'Seat', value: '3'}], in the labels the settings sheet offers. */
export function settingsIn(note) {
    const out = [];
    const text = String(note || '');
    for (const m of text.matchAll(/\b(seat|pad|pin|handles?|back ?rest)(?: (?:at|on|is|was|to|level|hole|number|height))* ?[:#]? ?(\d{1,2})\b(?!\s*(?:lbs?|kgs?|%|reps?|sets?|x\b|\.\d))/gi)) {
        const label = m[1][0].toUpperCase() + m[1].slice(1).toLowerCase();
        if (!out.some((p) => p.label === label)) out.push({ label, value: m[2] });
    }
    const all = /\bsettings?: ?([^.\n]{1,24})/i.exec(text);
    if (!out.length && all) out.push({ label: 'Settings', value: all[1].trim() });
    return out;
}

/** Settings already on the machine, with the ones from the note put in. null: nothing new. */
export function withSettings(pairs, found) {
    const next = (pairs || []).map((p) => ({ ...p }));
    let changed = false;
    for (const f of found) {
        const had = next.find((p) => p.label.toLowerCase() === f.label.toLowerCase());
        if (had?.value === f.value) continue;
        if (had) had.value = f.value; else next.push({ ...f });
        changed = true;
    }
    return changed ? next : null;
}

/** "210 is max for the machine", "max on this machine is 250", "whole stack is 200 lb". Not "300 was max": that was them. */
export function stackIn(note) {
    const text = String(note || '');
    const m = new RegExp(`\\b${NUM}${UNIT} (?:is|was) (?:the )?(?:max|most|limit)\\w* (?:\\w+ )?(?:for|on|of) (?:the|this) (?:machine|stack)`, 'i').exec(text)
        || new RegExp(`\\b(?:machine|stack)(?:'s|’s)? (?:max(?:es)?(?: out)?|goes up|only goes|tops out)(?: (?:at|is|to))* ${NUM}${UNIT}`, 'i').exec(text)
        || new RegExp(`\\b(?:max|limit) (?:for|on|of) (?:the|this) (?:machine|stack) (?:is|was) ${NUM}${UNIT}`, 'i').exec(text)
        || new RegExp(`\\b(?:whole|full) stack (?:is|at|was) ${NUM}${UNIT}`, 'i').exec(text);
    return m ? { weight: num(m[1]), unit: unitOf(m[2]) } : null;
}

/**
 * Today's rows, started at the weight they asked for. The sets keep their
 * shape: 70, 80, 90 told to start at 75 becomes 75, 85, 95. Never below the
 * first one. Logged rows and warmups stay.
 */
export function startAt(rows, weight, unit, toUnit) {
    const open = (rows || []).filter((s) => s && !s.completed && !s._userEdited && s.type !== 'warmup');
    const first = open.find((s) => s.weight > 0);
    const from = first ? toUnit(first.weight, first.originalUnit || unit, unit) : 0;
    return (rows || []).map((s) => {
        if (!open.includes(s)) return s;
        const was = s.weight > 0 ? toUnit(s.weight, s.originalUnit || unit, unit) : from;
        const { _suggested, _adjusted, ...rest } = s; // their own number, not ours
        const w = Math.round((weight + Math.max(0, was - from)) * 10) / 10;
        return { ...rest, weight: w, originalUnit: unit, ...(typeof s._plateWeight === 'number' ? { _plateWeight: w } : {}) };
    });
}

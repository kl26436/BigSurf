// The coach's words, as the user reads them — functions/coach-words.js
//
// Server-only. The coach is told to use the app's plain words, and mostly
// does, but "a strength block" still slips out now and then: it's how trainers
// write. So the words with one plain meaning are swapped on the way to the
// screen, in the stream and in what's saved. Words the user used themselves
// stay, and so do names in quotes ("Strength block III" is what they called it)
// and a block you can stand on.
//
// Only swaps that can't change the meaning belong here. The rest of the banned
// list (plain-language.js) stays a matter for the instructions and the eval.

const { jargonTermsIn } = require('./plain-language');

/** How far around a word to look, and so how much of the newest text waits before it's sent. */
const NEAR = 40;
const HOLD = NEAR + 24;     // plus the longest thing a swap can match

// "Block" is also the thing under your heels, and "toes on a plan" is bad advice.
// So it's swapped only when the words around it say training. In doubt, it stays.
const COUNT = '(?:\\d+|two|three|four|five|six|seven|eight|nine|ten|twelve)';
/** Right before it: "strength", "size-focused", "8-week". */
const TRAINING_KIND = new RegExp(`(?:\\b(?:strength|training|muscle|mass|hypertrophy|accumulation|intensification|peaking|volume|recomp|cutting|bulking)|(?<!\\b(?:right|same|small|medium|large|big|any|what|which|inch) )\\bsize)(?:[\\s-](?:focused|leaning|based|style|first|biased|oriented|building))?[\\s-]+$|\\b${COUNT}(?:\\s*(?:-|–|to)\\s*\\d+)?[\\s-](?:week|day|month)s?[\\s-]+$`, 'i');
/** The name of a way to train: "a push/pull/legs block", "an upper/lower block". */
const PLAN_TYPE = /(?:\bpull\s*(?:\/|,|-|–|and|&)+\s*(?:and\s+)?legs?|\bppl|\bupper\s*(?:\/|-|–|and|&)\s*lower|\b(?:full|whole)[\s-]body|\b(?:split|legs|arms|shoulders))[\s*_)-]{1,4}$/i;
/** "Two blocks of push/pull/legs", "a block of heavier work". */
const OF_TRAINING = /^\s+of\s+\W{0,2}(?:push|pull|upper|lower|full|training|strength|size|muscle|heav(?:y|ier)|light(?:er)?|work)\b/i;
/** "8 to 14 weeks, then likely a … block": the sentence is about what's planned. */
const PLANNED = /\b(?:weeks?|months?|next step|natural(?:ly)?|likely|probably|after that|training|program|phase|cycle|progress(?:ion)?)\b/i;
/** "This block", "your next block": training, unless something you can touch is near. */
const WHICH_ONE = /\b(?:this|next|last|current|previous|push|build)\s+$/i;
/** "A block of 8 weeks", "the block is about 6 weeks": nothing under your heels is that long. */
const LASTS = new RegExp(`^\\s+(?:is|lasts?|runs?|of)\\s+(?:about\\s+|around\\s+|~\\s*)?${COUNT}(?:\\s*(?:-|–|to)\\s*\\d+)?[\\s-]weeks?\\b`, 'i');
const PHYSICAL = /\b(?:on|onto|under|underneath|beneath|against|between|behind|from|off|stand(?:s|ing)?|step(?:s|ping)?|squeez(?:e|es|ing)|heels?|toes?|foot|feet|hands?|chest|hips?|touch(?:es|ing)?|inch(?:es)?|ankles?|height|depth|deeper|deficit|upright|elevated?|raised?|grab|hold|place|put|pick|use|using|yoga|foam|cork|wood(?:en)?|rubber|mental)\b/i;
/** Part of a name ("Strength block III"), or another thing altogether ("block pulls", "a block of time"). */
const NAME_OR_LIFT = /^\s+(?:of time|pulls?|deadlifts?|press(?:es)?|squats?|[IVX]+|\d+(?!\s*(?:(?:-|–|to)\s*\d+\s*)?weeks?))\b/;
/** "With a block", "squat to the block": something you use. */
const WITH_ONE = /\b(?:with(?:out)?|to)\s+(?:an?|the|this|your)\s+(?:\w+\s+)?$/i;
/** "Does this block your view?" */
const VERB = /^\s+(?:off|out|up|the|your|you|it|them|any|every)\b/i;

/** "Stay on", "based on" and "the next step" are about a plan, not about standing on something. */
const NOT_STANDING = /\b(?:stay(?:s|ing)?|based|build(?:s|ing)?|depend(?:s|ing)?|plan(?:s|ning)?|move|moving) (?:on|off)\b|\bnext step\b/gi;

function meansTraining(before, after) {
    if (NAME_OR_LIFT.test(after)) return false;
    if (TRAINING_KIND.test(before) || PLAN_TYPE.test(before) || LASTS.test(after) || OF_TRAINING.test(after)) return true;
    if (VERB.test(after) || WITH_ONE.test(before)) return false;
    const sentence = `${before.split(/[.!?;\n]/).at(-1)} ${after.split(/[.!?;\n]/)[0]}`;
    if (!WHICH_ONE.test(before) && !PLANNED.test(sentence)) return false;
    return !PHYSICAL.test(sentence.replace(NOT_STANDING, ''));
}
/** "An hypertrophy block" is "a size plan": the little word goes with the new one. */
const withArticle = (article, a, word) => (article ? `${a} ${word}` : word);

const SWAPS = [
    // [term in plain-language.js, what to look for, what to say — or null to leave it]
    ['block', /\bblock(s?)\b/gi, (m, before, after) => (meansTraining(before, after) ? `plan${m[1]}` : null)],
    ['deload', /\bdeload(?=\s+(?:weeks?|days?|sessions?|workouts?)\b)/gi, () => 'lighter'],
    ['deload', /\b(a|the|this|your|another|next|planned|full)\s+deload\b(?!\s+(?:the|your|it|by|weeks?|days?|sessions?|workouts?)\b)/gi, (m) => `${m[1]} lighter week`],
    ['hypertrophy', /\b(?:(an?)\s+)?hypertrophy\b/gi, (m) => withArticle(m[1], 'a', 'size')],
    ['e1RM', /\b(?:(an?)\s+)?e1RM(s?)\b/gi, (m) => withArticle(m[1], 'an', `estimated max${m[2] ? 'es' : ''}`)],
    ['e1RM', /\b(?:(an?)\s+)?1RM(s?)\b/gi, (m) => withArticle(m[1], 'a', `one-rep max${m[2] ? 'es' : ''}`)],
    ['RPE', /\b(?:(an?|An?)\s+)?RPE\b/g, (m) => withArticle(m[1], 'an', 'effort')],
    ['primaries', /\bprimaries\b/gi, () => 'main lifts'],
];

/** Is this spot inside quotes on its own line? */
const inQuotes = (before) => {
    const line = before.slice(before.lastIndexOf('\n') + 1);
    return (line.match(/"/g) || []).length % 2 === 1 || line.lastIndexOf('“') > line.lastIndexOf('”');
};
/** "Block" becomes "Plan". The short forms are capitals anyway, so they only follow the start of a sentence. */
const sameCase = (was, now, before) => {
    const starts = /(^|[.!?:]\s+|\n\s*(?:[-*•]\s*)?|\*\*)$/.test(before);
    const capital = /^[A-Z][a-z]/.test(was) || (starts && /^[A-Z]/.test(was));
    return capital ? now[0].toUpperCase() + now.slice(1) : now;
};

/** Every swap due in `text`, in order and not overlapping. */
function swapsIn(text, allow) {
    const found = [];
    for (const [term, re, say] of SWAPS) {
        if (allow.includes(term)) continue;
        for (const m of text.matchAll(re)) {
            const before = text.slice(0, m.index);
            const now = inQuotes(before) ? null : say(m, before.slice(-NEAR), text.slice(m.index + m[0].length, m.index + m[0].length + NEAR));
            if (now) found.push({ term, at: m.index, end: m.index + m[0].length, now: sameCase(m[0], now, before) });
        }
    }
    found.sort((a, b) => a.at - b.at);
    return found.filter((s, i) => !i || s.at >= found[i - 1].end);
}

function apply(text, swaps, upTo) {
    let out = '';
    let from = 0;
    for (const s of swaps) {
        if (s.at >= upTo) break;
        out += text.slice(from, s.at) + s.now;
        from = s.end;
    }
    return out + text.slice(from, Math.max(from, upTo));
}

/**
 * @param {string} text
 * @param {{said?: string}} [opts] - what the user wrote: a term they used stays
 * @returns {{text: string, swapped: string[]}}
 */
function plainWords(text, { said = '' } = {}) {
    const t = String(text || '');
    const swaps = swapsIn(t, jargonTermsIn(said));
    return { text: apply(t, swaps, t.length), swapped: swaps.map(s => t.slice(s.at, s.end).split(/\s+/).at(-1)) };
}

/**
 * The same, for text that arrives in pieces: wraps `send` so each delta goes
 * out once the words around it are known. Any other event sends what's waiting
 * first, so the order on screen never changes.
 */
function plainStream(send, { said = '' } = {}) {
    const allow = jargonTermsIn(said);
    let raw = '';
    let sent = 0;
    const release = (all) => {
        const swaps = swapsIn(raw, allow);
        let upTo = all ? raw.length : Math.max(0, raw.length - HOLD);
        // Never stop inside a word, or inside something about to be swapped.
        if (!all) while (upTo > 0 && !/\s/.test(raw[upTo - 1])) upTo -= 1;
        const across = swaps.find(s => s.at < upTo && s.end > upTo);
        if (across) upTo = across.at;
        const out = apply(raw, swaps, upTo);
        if (out.length > sent) { send({ type: 'delta', text: out.slice(sent) }); sent = out.length; }
    };
    const say = (ev) => {
        if (ev?.type === 'delta') { raw += ev.text || ''; release(false); return; }
        release(true);
        send(ev);
    };
    /** The answer is over: send what's still waiting. */
    say.flush = () => release(true);
    return say;
}

module.exports = { plainWords, plainStream };

/**
 * Coach memory — keep the lasting things people say in chat (server-only).
 *
 * The coach has had a remember_fact tool since July 2026 and hardly uses it:
 * its mind is on the answer. So after the answer is sent, a small model reads
 * only what the person typed and picks out anything that will still be true in
 * a month. Two guards in code: it runs only when the words look lasting, and a
 * note is kept only when its quote is really in what they typed.
 *
 * Pure: index.js makes the call and the write. Never blocks or fails a chat.
 */

const MEMORY_MODEL = 'claude-haiku-5-5';
/** remember_fact stops at the same number. */
const MAX_FACTS = 40;
const MAX_NEW = 2;

const LASTING_RE = new RegExp([
    'hate', 'love', 'like (to|the|doing|how|when)', '(don|doesn|didn|won|can|cant|dont)[\'’]?t', 'never', 'always', 'prefer', 'rather', 'favou?rite',
    'bored?', 'boring', 'stale', 'static', 'repeating', 'same (exercises?|workouts?|thing|stuff)', 'sick of', 'tired of', 'variety',
    'hurts?', 'hurting', 'pain', 'sore', 'injur\\w*', 'surgery', 'tweaked',
    'want(ed)? to', 'my goals?', 'goals?', 'trying to', 'used to', 'usually', 'from now on', 'only (have|train|go|got)',
    'days? a week', '\\d days', '(minutes|hours?) (a|per|each)', 'mornings?', 'nights?', 'schedule', 'rest day', 'new gym', 'we do(n[\'’]t)?', 'keep it (at|to)',
].map(w => `\\b(?:${w})\\b`).join('|'), 'i');

/** Do these words look like they'll matter after today? Cheap, and wrong towards yes. */
const mightBeLasting = (said) => {
    const s = String(said || '').trim();
    return s.length >= 12 && LASTING_RE.test(s);
};

const SYSTEM = `You keep a strength coach's notes about one person. You get what they just typed and the notes already kept. Pick out only what will still matter in a month: what they like, dislike or are bored of, how they want to train, what hurts, days and times they can train, their gym or equipment, what they want most.

Leave out: questions, one-off plans ("tonight", "this week", a trip), anything about the app itself or a bug, weights and measurements, and anything already in the notes. Most messages have nothing to keep, so an empty list is the usual answer.

Each note is one short sentence in plain words, starting with "Wants", "Likes", "Dislikes", "Trains", "Has" or "Said". "quote" is the exact words from their message that it rests on. If a note in the list is no longer true because of what they typed, put its id in "outdated".`;

const SCHEMA = {
    type: 'object', additionalProperties: false, required: ['notes', 'outdated'],
    properties: {
        notes: {
            type: 'array',
            items: { type: 'object', additionalProperties: false, required: ['note', 'quote'], properties: { note: { type: 'string' }, quote: { type: 'string' } } },
        },
        outdated: { type: 'array', items: { type: 'string' } },
    },
};

/** The body for one small call. Structured output, not a forced tool: newer models refuse those. */
function buildMemoryRequest({ said, facts = [] }) {
    const kept = facts.length ? facts.map(f => `- [${f.id}] ${f.text}`).join('\n') : '(none yet)';
    return {
        model: MEMORY_MODEL,
        max_tokens: 2000,                       // its thinking counts towards this
        output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: 'user', content: `Notes already kept:\n${kept}\n\nWhat they just typed:\n"""\n${String(said).slice(0, 2000)}\n"""` }],
    };
}

const plain = (s) => String(s || '').toLowerCase().replace(/[’‘]/g, '\'').replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();

/**
 * What to keep from the reply. Anything odd means keep nothing.
 * @param {object} reply - the Messages API response
 * @returns {{add: string[], forget: string[]}}
 */
function readMemoryReply(reply, { said, facts = [] }) {
    const none = { add: [], forget: [] };
    if (reply?.stop_reason !== 'end_turn') return none;
    let out;
    try { out = JSON.parse((reply.content || []).filter(b => b?.type === 'text').map(b => b.text).join('')); } catch { return none; }
    const typed = plain(said);
    const known = new Set(facts.map(f => plain(f.text)));
    const add = [];
    for (const n of Array.isArray(out?.notes) ? out.notes : []) {
        const note = String(n?.note || '').replace(/\s+/g, ' ').trim().slice(0, 200);
        const quote = plain(n?.quote);
        if (note.length < 8 || quote.length < 6 || !typed.includes(quote) || known.has(plain(note))) continue;
        known.add(plain(note));
        add.push(note);
    }
    const ids = new Set(facts.map(f => f.id));
    // Only make room for something new: a small model never just deletes.
    const forget = add.length ? (Array.isArray(out?.outdated) ? out.outdated : []).filter(id => ids.has(id)).slice(0, MAX_NEW) : [];
    return { add: add.slice(0, MAX_NEW), forget };
}

/** The notes after this turn, newest last. */
function nextFacts(facts, { add, forget }, { nowIso }) {
    const kept = facts.filter(f => !forget.includes(f.id));
    const room = Math.max(0, MAX_FACTS - kept.length);
    const stamp = new Date(nowIso).getTime();
    return [...kept, ...add.slice(0, room).map((text, i) => ({ id: `fact_${stamp}_auto${i}`, text, createdAt: nowIso, source: 'chat-auto' }))];
}

module.exports = { MEMORY_MODEL, mightBeLasting, buildMemoryRequest, readMemoryReply, nextFacts };

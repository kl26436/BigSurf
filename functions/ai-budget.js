// What the coach may cost — functions/ai-budget.js
//
// Server-only (not mirrored). enforceAiDailyLimit counts questions; this counts
// money, because one question can cost a cent or five dollars. Every call to
// Anthropic opens a budget first and settles it after.
//
//   users/{uid}/preferences/aiRateLimits.spend  what one person used (server-only, see firestore.rules)
//   aiSpend/{YYYY-MM-DD}, aiSpend/{YYYY-MM}     { dollars, strangers }: what everyone used, and the part of it that
//                                               strangers did (only Kevin reads it)
//   aiAlerts/{YYYY-MM}                          written once, when strangers get close to their month: index.js tells Kevin
//
// Strangers are the people Kevin hasn't marked as friends (access.js). They share a
// small part, so what they use never takes the coach away from friends.
//
// Days and months are UTC, like Anthropic's own monthly limit in the Console,
// which stays the last stop. Kevin counts toward the totals and is never stopped here.

/** Dollars. MONTH leaves room under the $50 limit in the Console. */
const LIMITS = {
    personDay: 1, personMonth: 8, everyoneDay: 7, everyoneMonth: 40,
    // Each stranger, and all of them together. The rest of everyone's is only for Kevin and friends.
    strangerDay: 0.5, strangerMonth: 1.5, strangersDay: 2, strangersMonth: 10,
};
/** Kevin hears about it when strangers have used this much of their month. */
const TELL_AT = 0.75;
/** Set aside while an answer is on its way, so many at once can't slip past a limit. */
const HOLD = 0.15;
/** Over this many characters, the talk itself is counted and set aside too. */
const LONG_TALK = 40000;
/** Somebody mid-answer may go this far past a day or a month, so it doesn't stop halfway. */
const FINISH = 0.5;
/** One question stops looking things up after this much. */
const TURN_MAX = 1;
/** Characters in one request. A long talk with the whole training log is about a third of it. */
const MAX_REQUEST = 300000;
const MAX_MESSAGES = 200;
/** A body scan report is a few pages, about 3,000 tokens each. */
const MAX_PDF_TOKENS = 60000;

/** Dollars per million tokens: in, out, read from the cache. platform.claude.com/docs/en/about-claude/pricing */
const PRICES = [
    [/^claude-opus-5-[56]/, 4, 20, 0.2],
    [/^claude-(opus|fable|mythos)/, 10, 50, 1],
    [/^claude-sonnet-5/, 2, 10, 0.2],
    [/^claude-haiku-5/, 0.5, 2.5, 0.05],
    [/^claude-haiku-4/, 1, 5, 0.1],
];

/** @param {object} usage - as the API sends it */
function costOf(model, usage) {
    const [, input, output, cached] = PRICES.find(([re]) => re.test(model || '')) || PRICES[1];
    const n = (k) => Number(usage?.[k]) || 0;
    return (n('input_tokens') * input + n('cache_creation_input_tokens') * input * 1.25
        + n('cache_read_input_tokens') * cached + n('output_tokens') * output) / 1e6;
}

class OverBudget extends Error {
    /** @param {'day'|'month'|'off'} until - when there's more again. off: Kevin turned it off for strangers */
    constructor(until) { super(`AI limit reached (${until})`); this.until = until; }
}

/** Did Anthropic say Kevin's own limit or credit ran out? */
const isConsoleLimit = (text) => /usage limits|credit balance|spend(ing)? limit|billing_error/i.test(String(text || ''));

/**
 * Set money aside for one call or one conversation turn.
 * Throws OverBudget. Can't be counted = not sent.
 * @param {number} [opts.hold] - what this one could cost (holdFor)
 * @param {boolean} [opts.stranger] - not a friend: the small amounts, and counted in the strangers' part
 * @returns {Promise<{add(model, usage): void, check(): Promise<void>, reserve(dollars: number): Promise<void>, settle(): Promise<void>}>}
 */
async function openBudget(db, uid, { free = false, stranger = false, now = new Date(), limits = LIMITS, hold = HOLD } = {}) {
    const day = now.toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    const own = db.collection('users').doc(uid).collection('preferences').doc('aiRateLimits');
    const total = (key) => db.collection('aiSpend').doc(key);

    const [personDay, personMonth] = stranger ? [limits.strangerDay, limits.strangerMonth] : [limits.personDay, limits.personMonth];

    /** Adds to every count. With `limit`, refuses first when one of them is full. */
    const count = (dollars, limit, past = 0) => db.runTransaction(async (tx) => {
        const mine = (await tx.get(own)).data()?.spend || {};
        const [today, thisMonth] = [(await tx.get(total(day))).data() || {}, (await tx.get(total(month))).data() || {}];
        const all = [today.dollars || 0, thisMonth.dollars || 0];
        const theirs = [today.strangers || 0, thisMonth.strangers || 0];
        const me = [mine.day === day ? mine.today : 0, mine.month === month ? mine.thisMonth : 0];
        if (limit) {
            if (me[1] + dollars > personMonth + past || all[1] + dollars > limits.everyoneMonth + past) throw new OverBudget('month');
            if (me[0] + dollars > personDay + past || all[0] + dollars > limits.everyoneDay + past) throw new OverBudget('day');
            if (stranger && theirs[1] + dollars > limits.strangersMonth + past) throw new OverBudget('month');
            if (stranger && theirs[0] + dollars > limits.strangersDay + past) throw new OverBudget('day');
        }
        const sum = (a) => Math.max(0, Math.round((a + dollars) * 1e6) / 1e6);
        tx.set(own, { spend: { day, today: sum(me[0]), month, thisMonth: sum(me[1]) } }, { merge: true });
        const part = stranger ? theirs.map(sum) : theirs;
        const tell = stranger && !thisMonth.told && part[1] >= limits.strangersMonth * TELL_AT;
        tx.set(total(day), { dollars: sum(all[0]), strangers: part[0] });
        tx.set(total(month), { dollars: sum(all[1]), strangers: part[1], ...(tell || thisMonth.told ? { told: true } : {}) });
        if (tell) tx.set(db.collection('aiAlerts').doc(month), { at: now.toISOString() });
    });

    let held = hold;
    await count(held, !free);
    let spent = 0;
    let settled = false;
    return {
        add(model, usage) { spent += costOf(model, usage); },
        /** For a cost that isn't only tokens, like web searches. */
        addDollars(dollars) { spent += dollars; },
        /** Before each look-up round. What's already spent is counted now, not at the end, so several long answers at once can't slip past. */
        async check() {
            if (!free && spent > TURN_MAX) throw new OverBudget('day');
            await this.reserve(spent + HOLD, FINISH);
        },
        /** Set more aside, once it's clear what this one costs. */
        async reserve(dollars, past = 0) {
            if (dollars <= held) return;
            await count(dollars - held, !free, past);
            held = dollars;
        },
        async settle() {
            if (settled) return;
            settled = true;
            await count(spent - held, false).catch((e) => console.error('❌ Counting what the AI cost failed:', e.message));
        },
    };
}

/**
 * How much to set aside for a talk: the usual, plus what a long one costs to read.
 * @param {() => Promise<number|null>} countThem - null: every character counts as a token
 */
async function holdFor(model, messages, countThem) {
    const size = JSON.stringify(messages ?? null).length;
    if (size <= LONG_TALK) return HOLD;
    const tokens = (await countThem()) ?? size;
    return HOLD + costOf(model, { cache_creation_input_tokens: tokens });
}

/** The words of the alert, before strangers run out. */
const lowAlert = (limits = LIMITS) => ({
    title: 'Strangers are close to their coach limit',
    body: `They’ve used about $${Math.round(limits.strangersMonth * TELL_AT)} of $${limits.strangersMonth} this month. Then it stops for them, not for you and your friends.`,
    tag: 'coach-share',
    data: { url: '/?open=requests' },
});

/** Is this small enough to send? The app never comes close. */
const tooBig = (data) => JSON.stringify(data ?? null).length > MAX_REQUEST;

/** The talk as the app sends it: plain text from the two of them, nothing else. */
function cleanMessages(messages) {
    return (Array.isArray(messages) ? messages : [])
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content)
        .slice(-MAX_MESSAGES)
        .map((m) => ({ role: m.role, content: m.content }));
}

/** How many tokens a request is. Counting is free. null when it can't be counted. */
async function countTokens(headers, { model, system, messages }) {
    try {
        const r = await fetch('https://api.anthropic.com/v1/messages/count_tokens', {
            method: 'POST', headers, body: JSON.stringify({ model, system, messages }), signal: AbortSignal.timeout(20000),
        });
        return r.ok ? (await r.json()).input_tokens : null;
    } catch { return null; }
}

module.exports = { openBudget, OverBudget, costOf, isConsoleLimit, tooBig, cleanMessages, countTokens, holdFor, lowAlert, LIMITS, HOLD, TURN_MAX, MAX_REQUEST, MAX_PDF_TOKENS };

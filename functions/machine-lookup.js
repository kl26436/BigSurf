// Is a new machine real, and what does its maker say about it? - functions/machine-lookup.js
//
// Server-only (not mirrored). index.js runs `lookUpWaiting` on a schedule; it
// asks the AI to search the web, then checks in code what it claims: the page
// was really opened, it is on the maker's own site, and the words are on it.
// It can only confirm. Finding nothing leaves "Not checked yet" on.
//
// Tested Dec 28, 2026 on 20 real and 10 made-up machines ($5.45): no made-up
// one confirmed, no wrong starting weight. Sonnet found nothing extra on pages
// where Haiku had read the page and seen no weight, so it isn't asked then.
//
//   machineLookups/{machineId}      what was asked, found and spent
//   machineLookups/spent-{YYYY-MM}  this month's total, counted before each call
//
// It also counts toward what everyone's AI may cost (ai-budget.js) and waits when that is full.

const API = 'https://api.anthropic.com/v1/messages';
const LIMITS = { perPersonADay: 5, perDay: 20, dollarsAMonth: 10 };
// price: dollars per million tokens in and out · keep: held back before a call, more than any lookup cost in the test
const HAIKU = { id: 'claude-haiku-5-5', keep: 0.15, price: (read) => (read > 100_000 ? [0.5, 2.5] : [0.1, 0.5]) };
const SONNET = { id: 'claude-sonnet-5-6', keep: 0.6, price: () => [2, 10] };
const PER_SEARCH = 0.01;
const RUN_FOR_MS = 200_000; // no new machine after this; one can take 5 minutes
const TRIES = 2;

// Only the maker's own site can prove a machine is real, so a maker that isn't here is never looked up.
const MAKER_SITES = {
    'arsenal-strength': 'myarsenalstrength.com', 'hammer-strength': 'lifefitness.com', 'life-fitness': 'lifefitness.com',
    hoist: 'hoistfitness.com', panatta: 'panattasport.com', newtech: 'newtechworldwide.com', sorinex: 'sorinex.com',
};
const slug = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
function siteOf(maker) {
    const s = slug(maker);
    const key = Object.keys(MAKER_SITES).find(k => s === k || s.startsWith(`${k}-`));
    return key ? MAKER_SITES[key] : null;
}

const plain = (s) => String(s || '').replace(/[<>\n]/g, ' ').slice(0, 80);
const PROMPT = (m) => `Someone at a gym added this strength machine to a workout app. Check whether it is a real product.

<maker>${plain(m.maker)}</maker>
<machine>${plain([m.line, m.name].filter(Boolean).join(' '))}</machine>

Search the web, then open the maker's own page for this exact machine. Only open addresses that a search returned. A dealer's page can help you find it, but only the maker's own site proves it exists. A similar machine from the same maker is not this machine. People do type names that don't exist, so "no" and "unsure" are good answers.

Starting weight means the resistance with no plates loaded (also "starting resistance", "carriage weight", "carico a vuoto"). It is not the machine's own weight, the most it holds, or a weight stack. Give it only if a page states it, never an estimate. Copy the number as printed: "5+5 kg" is 5 per arm. If the page doesn't say whether it is per arm or in total, still give it, with "per": "not stated".

Finish with exactly one JSON object inside <answer></answer> and nothing after it:
{"exists": "yes" | "no" | "unsure", "page": "address of the maker's page for this machine, or null", "nameOnPage": "the machine's name copied exactly from that page, or null", "startingWeight": null | {"value": number, "unit": "lb" | "kg", "per": "arm" | "total" | "not stated", "quote": "the words copied exactly from the page", "page": "address"}, "video": "address of the maker's video of this machine, or null", "why": "one short sentence"}`;

const TOOLS = [
    { type: 'web_search_20260318', name: 'web_search', max_uses: 3, allowed_callers: ['direct'] },
    { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 3, max_content_tokens: 10000, allowed_callers: ['direct'] },
];

function costOf(model, u = {}) {
    const read = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    const [i, o] = model.price(read);
    return (read * i + (u.output_tokens || 0) * o) / 1e6 + (u.server_tool_use?.web_search_requests || 0) * PER_SEARCH;
}

// ── Checking what it says ────────────────────────────────────────────

const flat = (s) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}.]+|\.(?!\d)/gu, ' ').replace(/\btwo\b/g, '2').replace(/ +/g, ' ').trim();
const urlOf = (u) => { try { return new URL(u); } catch { return null; } };
const hostOf = (u) => (urlOf(u)?.hostname || '').replace(/^www\./, '');
const samePage = (a, b) => !!urlOf(a) && !!urlOf(b) && hostOf(a) === hostOf(b) && urlOf(a).pathname.replace(/\/$/, '') === urlOf(b).pathname.replace(/\/$/, '');
const FILLER = new Set(['the', 'and', 'series', 'machine', 'plate', 'loaded', 'reloaded', 'torture', 'select', 'axiom', 'forge', 'roc', 'it', 'm', 'x', '1']);
const videoId = (u) => /(?:youtu\.be\/|[?&]v=|\/embed\/|vimeo\.com\/(?:video\/)?)([\w-]{6,})/.exec(String(u || ''))?.[1] || null;

/**
 * What stands up without trusting the AI.
 * @param {{maker: string, name: string}} m
 * @param {object} a - its answer
 * @param {Array<{url: string, text: string}>} opened - pages it really opened
 */
function check(m, a, opened) {
    const site = siteOf(m.maker);
    const makers = (u) => !!site && urlOf(u)?.protocol === 'https:' && (hostOf(u) === site || hostOf(u).endsWith(`.${site}`));
    const pageOf = (u) => opened.find(p => samePage(p.url, u));
    const page = pageOf(a.page);
    const name = flat(a.nameOnPage);
    const wanted = flat(m.name).split(' ').filter(w => w && !FILLER.has(w));
    const nameFits = !!name && wanted.length > 0 && wanted.every(w => name.replace(/ /g, '').includes(w));
    const confirmed = a.exists === 'yes' && makers(a.page) && !!page && nameFits && flat(page.text).includes(name);
    const w = a.startingWeight;
    const from = w && pageOf(w.page);
    const said = w && Number.isFinite(w.value) && w.value > 0 && ['lb', 'kg'].includes(w.unit);
    const quoted = !!from && !!flat(w.quote) && flat(from.text).includes(flat(w.quote))
        && flat(w.quote).split(' ').some(t => t.replace(/[^\d.]/g, '') === String(w.value));
    const lb = said && confirmed && makers(w.page) && quoted
        ? Math.round(w.value * (w.unit === 'kg' ? 2.20462 : 1) * (w.per === 'arm' ? 2 : 1) * 10) / 10 : null;
    // The two models named different videos for one machine, so only one that is on the maker's page counts.
    const video = confirmed && videoId(a.video) && page.text.includes(videoId(a.video)) ? a.video : null;
    return { confirmed, page: confirmed ? a.page : null, weight: lb ? { lb, url: w.page, perArmStated: w.per !== 'not stated' } : null, video, weightInDoubt: !!said && !lb };
}

/** Worth asking the dearer model: not sure, or it claims something that didn't check out. */
const needsSecondLook = (r) => r.failed || r.answer.exists === 'unsure' || (r.answer.exists === 'yes' && (!r.confirmed || r.weightInDoubt));

const textOf = (blocks) => blocks.filter(b => b.type === 'text').map(b => b.text).join('');
function answerIn(blocks) {
    const text = textOf(blocks);
    const tagged = [...text.matchAll(/<answer>([\s\S]*?)<\/answer>/g)].at(-1)?.[1];
    for (const t of [tagged, text.slice(Math.max(0, text.lastIndexOf('{"exists"'))), text]) {
        const json = t?.match(/\{[\s\S]*\}/)?.[0];
        try { const a = JSON.parse(json); if (['yes', 'no', 'unsure'].includes(a?.exists)) return a; } catch { /* try the next */ }
    }
    return null;
}
const pagesIn = (blocks) => blocks.filter(b => b.type === 'web_fetch_tool_result' && b.content?.type === 'web_fetch_result')
    .map(b => ({ url: b.content.url, text: `${b.content.content?.title || ''}\n${b.content.content?.source?.type === 'text' ? b.content.content.source.data : ''}` }));

/** Ask one model about one machine. Never throws: a failure comes back as `failed`, with what it cost. */
async function askModel(model, m, { apiKey, fetchFn }) {
    const messages = [{ role: 'user', content: PROMPT(m) }];
    const blocks = [];
    let cost = 0;
    let nudged = false;
    let italian = false;
    try {
        for (let turn = 0; turn < 6; turn++) {
            const res = await fetchFn(API, {
                method: 'POST', signal: AbortSignal.timeout(240_000),
                headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
                body: JSON.stringify({ model: model.id, max_tokens: 6000, output_config: { effort: 'medium' }, tools: TOOLS, messages }),
            });
            if (!res.ok) throw new Error(`${res.status}: ${(await res.text()).slice(0, 200)}`);
            const r = await res.json();
            cost += costOf(model, r.usage);
            blocks.push(...(r.content || []));
            messages.push({ role: 'assistant', content: r.content });
            if (r.stop_reason === 'pause_turn') continue;
            if (r.stop_reason !== 'end_turn') throw new Error(`stopped with ${r.stop_reason}`);
            const answer = answerIn(blocks);
            if (!answer) {
                if (nudged) throw new Error('no answer');
                nudged = true;
                messages.push({ role: 'user', content: 'You left out the answer. Without searching or opening anything more, give the JSON object now inside <answer></answer>.' });
                continue;
            }
            const found = check(m, answer, pagesIn(blocks));
            // Panatta's English pages leave out the starting weight; its Italian ones have it.
            if (!italian && found.confirmed && !found.weight && /panattasport\.com\/en\//.test(found.page)) {
                italian = true;
                messages.push({ role: 'user', content: `Open ${found.page.replace('/en/', '/it/')} and look for "carico a vuoto". Then give the whole JSON object again, keeping "page" and "nameOnPage" as they were.` });
                continue;
            }
            return { ...found, answer, cost };
        }
        throw new Error('too many turns');
    } catch (e) {
        // A lost connection may still have been charged, so count what was held back.
        return { failed: e.message, cost: /^\d{3}:|stopped|no answer|too many/.test(e.message) ? cost : Math.max(cost, model.keep), confirmed: false, page: null, weight: null, video: null };
    }
}

// ── The money ────────────────────────────────────────────────────────

/**
 * One month's limit for every kind of lookup (own-machines.js uses it too).
 * @param {() => Promise<{addDollars, settle}>} [budget] - opens the whole app's AI budget; throws when it's full
 * @returns {(model: object, run: () => Promise<{cost: number}>) => Promise<object|null>} null: no money left, nothing was asked
 */
function spender({ db, now, budget = null }) {
    const month = db.collection('machineLookups').doc(`spent-${now().toISOString().slice(0, 7)}`);
    /** Count the money before spending it, so a crash can't hide it. False when the month is used up. */
    const hold = (dollars) => db.runTransaction(async (tx) => {
        const snap = await tx.get(month);
        const spent = snap.exists ? snap.data().dollars : 0;
        if (spent + dollars > LIMITS.dollarsAMonth) return false;
        tx.set(month, { dollars: spent + dollars });
        return true;
    });
    const settle = (held, cost) => db.runTransaction(async (tx) => {
        const snap = await tx.get(month);
        tx.set(month, { dollars: Math.max(0, (snap.exists ? snap.data().dollars : held) - held + cost) });
    });
    return async (model, run) => {
        let shared = null;
        try { shared = budget && await budget(); } catch (e) { console.log(`⏸️ Machine lookup waits: ${e.message}`); return null; }
        const held = await hold(model.keep);
        const r = held ? await run() : null;
        if (held) await settle(model.keep, r.cost);
        shared?.addDollars(r?.cost || 0);
        await shared?.settle();
        return r;
    };
}

// ── The queue ────────────────────────────────────────────────────────

/**
 * Look up new machines that are waiting, until time or money runs out.
 * @param {object} deps
 * @param {() => Promise<{addDollars, settle}>} [deps.budget] - opens the whole app's AI budget; throws when it's full
 * @param {(machineId: string) => Promise} deps.refresh - shared-library's, to update the gyms that list it
 */
async function lookUpWaiting({ db, apiKey, refresh, fetchFn = fetch, now = () => new Date(), ownerUid = null, budget = null }) {
    const start = now().getTime();
    const day = now().toISOString().slice(0, 10);
    const waiting = (await db.collection('catalogSuggestions').where('lookup', '==', 'waiting').get()).docs
        .sort((a, b) => String(a.data().on).localeCompare(String(b.data().on)));
    if (!waiting.length) return { done: 0, left: 0 };

    const addedBy = async (machineId) => (await db.collection('gymReports').where('machineId', '==', machineId).get()).docs
        .map(d => d.data()).filter(r => r.addedOn).sort((a, b) => a.addedOn.localeCompare(b.addedOn))[0]?.userId || null;
    const today = (await db.collection('machineLookups').where('on', '==', day).get()).docs;
    let count = today.length;
    const perPerson = new Map();
    for (const d of today) { const who = await addedBy(d.id); perPerson.set(who, (perPerson.get(who) || 0) + 1); }

    const spend = spender({ db, now, budget });
    const ask = (model, m) => spend(model, () => askModel(model, m, { apiKey, fetchFn }));

    let done = 0;
    for (const d of waiting) {
        if (count >= LIMITS.perDay || now().getTime() - start > RUN_FOR_MS) break;
        const { machineId, facts, hidden, lookupTries = 0 } = d.data();
        if (hidden) { await d.ref.set({ lookup: 'skipped' }, { merge: true }); continue; }
        if (!siteOf(facts.maker)) { await d.ref.set({ lookup: 'unknown-maker' }, { merge: true }); continue; }
        const who = await addedBy(machineId);
        if (who !== ownerUid && (perPerson.get(who) || 0) >= LIMITS.perPersonADay) continue;

        if (lookupTries >= TRIES) { await d.ref.set({ lookup: 'failed' }, { merge: true }); continue; }
        // Written before asking: a run that is cut off still counts as a try and toward the day.
        const log = db.collection('machineLookups').doc(machineId);
        await log.set({ on: day });
        await d.ref.set({ lookupTries: lookupTries + 1 }, { merge: true });
        const first = await ask(HAIKU, facts);
        const down = first && first.cost === 0 && /^\d{3}:/.test(first.failed || '');
        if (!first || down) {
            // Out of money for the month, or the service turned us away: nobody's fault, so it isn't a try.
            await d.ref.set({ lookupTries }, { merge: true });
            await log.delete();
            if (down) console.error(`❌ Machine lookup: ${first.failed}`);
            break;
        }
        const second = needsSecondLook(first) ? await ask(SONNET, facts) : null;
        const best = second?.confirmed || (second && !second.failed && !first.confirmed) ? second : first;
        const weight = best.weight || first.weight;
        const tryAgain = best.failed && lookupTries + 1 < TRIES;
        await log.set({
            on: day, dollars: first.cost + (second?.cost || 0), asked: second ? [HAIKU.id, SONNET.id] : [HAIKU.id],
            exists: best.answer?.exists || null, why: String(best.answer?.why || '').slice(0, 300), page: best.page, weight: weight || null, video: best.video, failed: best.failed || null,
        });
        await d.ref.set({
            lookup: tryAgain ? 'waiting' : best.confirmed ? 'found' : best.failed ? 'failed' : 'not-found',
            ...(best.confirmed ? { makerPage: best.page, published: weight || null, video: best.video } : {}),
        }, { merge: true });
        if (best.confirmed) await refresh(machineId);
        count += 1; done += 1;
        perPerson.set(who, (perPerson.get(who) || 0) + 1);
    }
    return { done, left: waiting.length - done };
}

module.exports = { lookUpWaiting, askModel, spender, flat, FILLER, slug, plain, API, check, answerIn, needsSecondLook, siteOf, costOf, LIMITS, HAIKU, SONNET };

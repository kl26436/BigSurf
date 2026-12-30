// The owner's own machines that aren't in the machine list - functions/own-machines.js
//
// Server-only (not mirrored). The app marks a machine `lookup.state: 'waiting'`
// (js/core/features/machine-finds.js) and lookUpMachines' schedule runs this:
//
//   1. A maker whose site we know: the same question and checks as machine-lookup.js.
//      A starting weight counts only when the maker's page states it, and it is
//      only offered: sets may be logged on the machine by now.
//   2. A video: the maker's, else a search on YouTube and Vimeo. Code then asks the
//      site itself who posted it and what it's called, and keeps it only when maker,
//      line and machine all fit. It fills a gap and never replaces a video.
//
// The owner's machines only: the privacy policy speaks of machine names from
// shared gyms, so it has to change before other people's are sent.
//
//   machineLookups/own__{equipmentId}   tries, what was found, and what it cost

const { API, HAIKU, costOf, slug, flat, plain, FILLER, spender, askModel, siteOf } = require('./machine-lookup');

const PER_DAY = 20;
const TRIES = 2;
const RUN_FOR_MS = 60_000; // no new machine after this; the rest waits for the next run

const hasVideo = (eq) => !!eq?.video || Object.values(eq?.exerciseVideos || {}).some(Boolean);
/** Where the app looks: on each exercise it's used for, or on the machine itself when it has none yet. */
const withVideo = (eq, url) => (eq.exerciseTypes?.length
    ? { exerciseVideos: { ...(eq.exerciseVideos || {}), ...Object.fromEntries(eq.exerciseTypes.map(n => [n, url])) } }
    : { video: url });

/** Writes what was found, unless the machine is gone or somebody said which one it is meanwhile. */
const save = (db, ref, lookup, video) => db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists || snap.data().lookup?.state !== 'waiting') return false;
    const fill = video && !hasVideo(snap.data());
    tx.set(ref, { ...(fill ? withVideo(snap.data(), video) : {}), lookup: { ...snap.data().lookup, ...lookup, ...(lookup.state === 'done' ? { video: !!fill } : {}) } }, { merge: true });
    return true;
});

// ── Is it this machine? ──────────────────────────────────────────────

// Words that make it another machine when only the video has them.
const OTHER = ['seated', 'lying', 'kneeling', 'standing', 'incline', 'decline', 'reverse', 'advanced', 'dual', 'iso', 'assisted', 'single'];
const fold = (s) => ` ${flat(s).replace(/\babductor\b/g, 'abduction').replace(/\badductor\b/g, 'adduction').replace(/\babdominals?\b|\babs\b/g, 'ab').replace(/\bdeltoid\b/g, 'delt').replace(/\bextention\b/g, 'extension')} `;
const words = (s) => fold(s).split(' ').filter(w => w && !FILLER.has(w) && w !== 'lat');
const LINE_FILLER = new Set(['series', 'line', 'machine', 'machines', 'plate', 'loaded', 'the', 'and']);
const lineWords = (s) => fold(s).split(' ').filter(w => w && !LINE_FILLER.has(w));

/** @param {{title: string, author_name: string}} v - what the video site says about it */
function fits(m, v) {
    const said = fold(`${v.title} ${v.author_name}`);
    const joined = said.replace(/ /g, '');
    const title = words(v.title);
    const name = [...words(m.name), ...lineWords(m.line)];
    // "Pulldown" is also "Pull Down". A short word has to stand alone: "ab" is in "cable".
    const has = (w) => said.includes(` ${w} `) || (w.length > 4 && joined.includes(w));
    return !!slug(m.maker) && joined.includes(slug(m.maker).replace(/-/g, ''))
        && words(m.name).length > 0 && name.every(has)
        && !OTHER.some(w => title.includes(w) && !name.includes(w));
}

/** A YouTube or Vimeo link in the form the app saves, or null. */
function cleanLink(url) {
    let u;
    try { u = new URL(url); } catch { return null; }
    const host = u.hostname.replace(/^(www|m|player)\./, '');
    const yt = host === 'youtu.be' ? u.pathname.slice(1) : host === 'youtube.com' ? u.searchParams.get('v') || /^\/(?:shorts|embed)\/([\w-]+)/.exec(u.pathname)?.[1] : null;
    if (yt && /^[\w-]{11}$/.test(yt)) return `https://www.youtube.com/watch?v=${yt}`;
    const vimeo = host === 'vimeo.com' && /^\/(?:video\/)?(\d{6,})\/?$/.exec(u.pathname)?.[1];
    return vimeo ? `https://vimeo.com/${vimeo}` : null;
}

/** What the site itself says. null when it's gone, private, or can't play inside another app. */
async function aboutVideo(url, fetchFn) {
    const site = url.includes('vimeo.com') ? 'https://vimeo.com/api/oembed.json?url=' : 'https://www.youtube.com/oembed?format=json&url=';
    const res = await fetchFn(site + encodeURIComponent(url), { signal: AbortSignal.timeout(10_000) });
    if (res.status === 429 || res.status >= 500) throw new Error(`video site ${res.status}`);
    return res.ok ? res.json() : null;
}

const PROMPT = (m) => `Find a video that shows how to use this gym machine.

<maker>${plain(m.maker)}</maker>
<line>${plain(m.line)}</line>
<machine>${plain(m.name)}</machine>

Search YouTube and Vimeo. The maker's own channel is best, then a gym or dealer showing this exact machine. The same machine from another line or maker is a different machine, and so is a similar one, such as a seated leg curl for a leg curl. Only give addresses that a search returned. Finding none is a good answer.

Finish with exactly one JSON object inside <answer></answer> and nothing after it, best first, at most 3:
{"videos": ["address"]}`;

/** Never throws: a failure comes back as `failed`, with what it cost. */
async function askForVideo(m, { apiKey, fetchFn }) {
    const messages = [{ role: 'user', content: PROMPT(m) }];
    let cost = 0;
    let status = 0;
    try {
        for (let turn = 0; turn < 4; turn++) {
            const res = await fetchFn(API, {
                method: 'POST', signal: AbortSignal.timeout(60_000),
                headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
                body: JSON.stringify({
                    model: HAIKU.id, max_tokens: 3000, output_config: { effort: 'medium' }, messages,
                    tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: 2, allowed_domains: ['youtube.com', 'vimeo.com'], allowed_callers: ['direct'] }],
                }),
            });
            if (!res.ok) { status = res.status; throw new Error(`${res.status}: ${(await res.text()).slice(0, 200)}`); }
            const r = await res.json();
            cost += costOf(HAIKU, r.usage);
            messages.push({ role: 'assistant', content: r.content });
            if (r.stop_reason === 'pause_turn') continue;
            const text = (r.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
            const { videos } = JSON.parse([...text.matchAll(/<answer>([\s\S]*?)<\/answer>/g)].at(-1)?.[1] || 'null') || {};
            if (!Array.isArray(videos)) throw new Error('no answer');
            return { videos: [...new Set(videos.map(cleanLink).filter(Boolean))].slice(0, 3), cost };
        }
        throw new Error('too many turns');
    } catch (e) {
        // Turned away before it did anything costs nothing. A lost connection may still have been charged.
        const lost = !status && e.name !== 'SyntaxError' && !/^(no answer|too many)/.test(e.message);
        return { failed: e.message, down: !!status && cost === 0, cost: lost ? Math.max(cost, HAIKU.keep) : cost };
    }
}

/** The first of these the site itself says is this machine. */
async function firstThatFits(m, urls, fetchFn) {
    for (const url of urls) {
        const about = await aboutVideo(url, fetchFn);
        if (about && fits(m, about)) return url;
    }
    return null;
}

/** Look up the owner's waiting machines, until the day's count, time or money runs out. */
async function lookUpOwn({ db, apiKey, ownerUid, fetchFn = fetch, now = () => new Date(), budget = null }) {
    const start = now().getTime();
    const day = now().toISOString().slice(0, 10);
    const lookups = db.collection('machineLookups');
    const waiting = (await db.collection('users').doc(ownerUid).collection('equipment').where('lookup.state', '==', 'waiting').get()).docs
        .sort((a, b) => String(a.data().createdAt).localeCompare(String(b.data().createdAt)));
    if (!waiting.length) return { done: 0, left: 0 };
    // `ownOn`, not `on`: machine-lookup.js counts its own day by `on`.
    let count = (await lookups.where('ownOn', '==', day).get()).size;
    const spend = spender({ db, now, budget });
    let done = 0;
    for (const d of waiting) {
        if (count >= PER_DAY || now().getTime() - start > RUN_FOR_MS) break;
        const eq = d.data();
        const log = lookups.doc(`own__${d.id}`);
        const { tries = 0, dollars = 0, ownOn = null } = (await log.get()).data() || {};
        const name = eq.function || eq.name;
        if (tries >= TRIES || !eq.brand || !name) {
            await save(db, d.ref, { state: 'failed' });
            done += 1;
            continue;
        }
        const m = { maker: eq.brand, line: eq.line, name };
        // Written before asking: a run that is cut off still counts as a try and toward the day.
        await log.set({ equipmentId: d.id, tries: tries + 1, ownOn: day, dollars }, { merge: true });
        let cost = 0;
        /** null: the money is up, or the service turned us away. Nobody's fault, so it isn't a try. */
        const ask = async (run) => {
            const r = await spend(HAIKU, run);
            if (r?.failed) console.error(`❌ Own machine lookup: ${r.failed}`);
            cost += r?.cost || 0;
            return r && !(r.cost === 0 && /^\d{3}:/.test(r.failed || '')) ? r : null;
        };
        const page = siteOf(eq.brand) ? await ask(() => askModel(HAIKU, m, { apiKey, fetchFn })) : { skipped: true };
        let search = null;
        let video = null;
        let failed = page?.failed || null;
        if (page && !hasVideo(eq)) {
            try {
                video = await firstThatFits(m, [cleanLink(page.video)].filter(Boolean), fetchFn);
                if (!video) {
                    search = await ask(() => askForVideo(m, { apiKey, fetchFn }));
                    if (search?.failed) failed = search.failed;
                    video = await firstThatFits(m, search?.videos || [], fetchFn);
                }
            } catch (e) { failed = e.message; }
        }
        const stopped = !page || (page.skipped && !hasVideo(eq) && !search);
        if (stopped && !failed) {
            await log.set({ tries, ownOn, dollars: dollars + cost }, { merge: true });
            break;
        }
        count += 1;
        const weight = page?.weight || null;
        const again = failed && !video && !weight && tries + 1 < TRIES;
        await log.set({ dollars: dollars + cost, page: page?.page || null, weight, video, failed, seen: search?.videos || [] }, { merge: true });
        if (again) continue;
        await save(db, d.ref, (failed && !video && !weight) || (page?.skipped && !search) ? { state: 'failed' } : { state: 'done', on: day, page: page?.page || null, weight, askedWeight: !page?.skipped }, video);
        done += 1;
    }
    return { done, left: waiting.length - done };
}

module.exports = { lookUpOwn, fits, cleanLink, PER_DAY };

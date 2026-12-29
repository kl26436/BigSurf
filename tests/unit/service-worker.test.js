// service-worker.js runs in a fake worker scope (node:vm) — the real file.
//
// 10/26 bug log: CSS was cache first while JS was network first, so the first
// launch after every deploy ran new JS against old CSS (DS-4's renamed
// .vol-badge rendered as bare text). And the precache used addAll with
// skipWaiting behind it: one deleted file on the list (metric-card.css, 10/27)
// would have left every later worker parked in "waiting".

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const ROOT = path.resolve(__dirname, '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'service-worker.js'), 'utf8');

function loadWorker({ cached = {}, network = {} } = {}) {
    const listeners = {};
    const store = new Map(Object.entries(cached));
    const fetched = [];
    const added = [];
    let skipped = false;
    const keyOf = (r) => (typeof r === 'string' ? r : r.url);
    const cache = {
        add: async (url) => {
            added.push(url);
            if (url.startsWith('/') && !fs.existsSync(path.join(ROOT, url))) throw new Error(`404 ${url}`);
        },
        put: async (req, res) => { store.set(keyOf(req), res); },
        match: async (req) => store.get(keyOf(req)),
        keys: async () => [...store.keys()],
        delete: async (req) => store.delete(keyOf(req)),
    };
    const self = {
        location: { origin: 'https://bigsurf.fit' },
        addEventListener: (type, fn) => { listeners[type] = fn; },
        skipWaiting: () => { skipped = true; return Promise.resolve(); },
        clients: { claim: () => Promise.resolve() },
        registration: { showNotification: () => {} },
    };
    const ctx = {
        self,
        URL,
        console: { error: () => {}, log: () => {} },
        caches: {
            open: async () => cache,
            match: async (req) => store.get(keyOf(req)),
            keys: async () => [],
            delete: async () => true,
        },
        fetch: async (req) => {
            fetched.push(keyOf(req));
            const body = network[keyOf(req)];
            if (!body) throw new Error('offline');
            return { ok: true, type: 'basic', body, headers: { get: () => body.type }, clone() { return this; } };
        },
    };
    vm.runInNewContext(SRC, ctx);
    return {
        listeners, fetched, added, store,
        get skipped() { return skipped; },
        async request(url, mode = 'no-cors', destination = '') {
            let responded = null;
            listeners.fetch({ request: { url, method: 'GET', mode, destination }, respondWith: (p) => { responded = p; } });
            return responded ? responded : 'browser-default';
        },
    };
}

describe('service worker — CSS and JS come from the same deploy', () => {
    const css = 'https://bigsurf.fit/styles/pages/dashboard-v2.css';

    it('CSS goes to the network first, even with a cached copy', async () => {
        const sw = loadWorker({
            cached: { [css]: { body: { text: 'old .vol-chip' } } },
            network: { [css]: { text: 'new .vol-badge', type: 'text/css' } },
        });
        const res = await sw.request(css);
        expect(sw.fetched).toEqual([css]);
        expect(res.body.text).toBe('new .vol-badge');
    });

    it('offline, the cached CSS still answers', async () => {
        const sw = loadWorker({ cached: { [css]: { body: { text: 'old' } } } });
        const res = await sw.request(css);
        expect(res.body.text).toBe('old');
    });

    it('JS is network first as before', async () => {
        const js = 'https://bigsurf.fit/js/main.js';
        const sw = loadWorker({ network: { [js]: { type: 'text/javascript' } } });
        await sw.request(js);
        expect(sw.fetched).toEqual([js]);
    });
});

describe('service worker — install', () => {
    it('a missing precache file does not stop the new worker taking over', async () => {
        const sw = loadWorker();
        let done;
        sw.listeners.install({ waitUntil: (p) => { done = p; } });
        await done;
        expect(sw.skipped).toBe(true);
    });
});

describe('service worker — precache list', () => {
    const list = [...SRC.match(/const STATIC_ASSETS = \[([\s\S]*?)\];/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);

    it('every local path exists', () => {
        const missing = list.filter((p) => p.startsWith('/') && !fs.existsSync(path.join(ROOT, p)));
        expect(missing).toEqual([]);
    });

    it('its CSS is exactly styles/index.css\'s @imports, in order', () => {
        const index = fs.readFileSync(path.join(ROOT, 'styles/index.css'), 'utf8');
        const imports = [...index.matchAll(/@import\s+(?:url\()?['"]?([^'")\s]+)/g)]
            .map((m) => '/styles/' + m[1].replace(/^\.\//, ''));
        const precached = list.filter((p) => p.startsWith('/styles/') && p !== '/styles/index.css');
        expect(precached).toEqual(imports);
    });
});

describe('service worker — the exercises’ pictures', () => {
    const at = (name) => `https://firebasestorage.googleapis.com/v0/b/x/o/exercise-media%2F${name}?alt=media&token=t`;
    it('are kept the first time, and show without a signal', async () => {
        const network = { [at('a.webp')]: { type: 'image/webp' } };
        const sw = loadWorker({ network });
        await sw.request(at('a.webp'), 'no-cors', 'image');
        await new Promise(r => setTimeout(r, 0));
        delete network[at('a.webp')];
        expect((await sw.request(at('a.webp'), 'no-cors', 'image')).body.type).toBe('image/webp');
        expect(sw.fetched).toEqual([at('a.webp')]);
    });
    it('clips and other files in Storage are left alone', async () => {
        const sw = loadWorker();
        expect(await sw.request(at('a.mp4'), 'no-cors', 'video')).toBe('browser-default');
        expect(await sw.request('https://firebasestorage.googleapis.com/v0/b/x/o/users%2Fa.webp?alt=media', 'no-cors', 'image')).toBe('browser-default');
    });
});

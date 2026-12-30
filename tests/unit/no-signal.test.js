// A connection that goes nowhere: reads, sign-in and launch give up quickly
// (offline.js, no-signal-launch.js), and the service worker opens the whole
// saved version, never a mix of two (service-worker.js).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import vm from 'vm';

const h = vi.hoisted(() => ({ known: true }));
vi.mock('../../js/core/data/firebase-config.js', () => ({
    db: 'db', doc: (...p) => p.join('/'), getDocFromCache: async () => { if (!h.known) throw new Error('not cached'); return { exists: () => true }; },
}));
import { checkSignal, reallyNoSignal, failSlowRequests, markServerReachable, onServerUnreachable, readWithCacheFallback, serverLooksReachable } from '../../js/core/data/offline.js';
import { openFromPhone } from '../../js/core/data/no-signal-launch.js';

const never = () => new Promise(() => {});
beforeEach(() => { markServerReachable(); onServerUnreachable(null); h.known = true; });

describe('no answer', () => {
    it('one failed check frees every read that is waiting', async () => {
        const read = readWithCacheFallback(never, async () => ({ empty: false, from: 'phone' }));
        expect(await checkSignal({ timeoutMs: 10, ask: never })).toBe(false);
        expect((await read).from).toBe('phone');
        expect(serverLooksReachable()).toBe(false);
    });
    it('but a read with nothing on the phone keeps waiting for the server', async () => {
        let answer;
        const read = readWithCacheFallback(() => new Promise((r) => { answer = r; }), async () => ({ empty: true }));
        await checkSignal({ timeoutMs: 5, ask: never });
        answer({ empty: false, from: 'server' });
        expect((await read).from).toBe('server');
    });
    it('tells the user once per outage', async () => {
        const tell = vi.fn(); onServerUnreachable(tell);
        await checkSignal({ timeoutMs: 5, ask: never });
        await checkSignal({ timeoutMs: 5, ask: never });
        expect(tell).toHaveBeenCalledTimes(1);
    });
    it('one slow answer is not "no signal": asked again, an answer settles it', async () => {
        const answers = async () => ({ ok: true });
        expect(await reallyNoSignal({ timeoutMs: 5, ask: answers })).toBe(false);
        expect(await reallyNoSignal({ timeoutMs: 5, ask: never })).toBe(true);
    });
    it('sign-in requests fail quickly, others are left alone, and it can be undone', async () => {
        const real = vi.fn(never); const scope = { fetch: real };
        const undo = failSlowRequests(/securetoken/, 10, scope);
        await expect(scope.fetch('https://securetoken.googleapis.com/v1/token')).rejects.toThrow('Failed to fetch');
        const other = scope.fetch('https://example.com');
        expect(await Promise.race([other, new Promise((r) => setTimeout(() => r('waiting'), 30))])).toBe('waiting');
        undo();
        expect(scope.fetch).toBe(real);
    });
});

describe('launch', () => {
    const sdk = () => ({ disableNetwork: vi.fn(async () => {}), enableNetwork: vi.fn(async () => {}) });
    it('works from the phone until Home is up, then reconnects', async () => {
        const s = sdk(); const homeIsUp = openFromPhone('me', Promise.resolve(false), async () => s);
        await new Promise((r) => setTimeout(r, 5));
        expect(s.disableNetwork).toHaveBeenCalled();
        expect(s.enableNetwork).not.toHaveBeenCalled();
        await homeIsUp();
        expect(s.enableNetwork).toHaveBeenCalled();
    });
    it('leaves a good connection and a new phone alone', async () => {
        const s = sdk();
        await openFromPhone('me', Promise.resolve(true), async () => s)();
        h.known = false;
        const up = openFromPhone('me', Promise.resolve(false), async () => s);
        await new Promise((r) => setTimeout(r, 5)); await up();
        expect(s.disableNetwork).not.toHaveBeenCalled();
    });
});

describe('the saved version', () => {
    const SRC = fs.readFileSync(path.resolve(__dirname, '../../service-worker.js'), 'utf8').replace('ANSWER_WAIT_MS = 3000', 'ANSWER_WAIT_MS = 20');
    const O = 'https://bigsurf.fit';
    const FILES = ['/index.html', '/js/main.js', 'https://www.gstatic.com/firebasejs/10.7.1/firebase-app.js'];
    function phone() {
        const all = new Map(); const net = { mode: 'ok', build: 'B1', broken: null }; const L = {};
        const key = (r) => new URL(typeof r === 'string' ? r : r.url, O).href;
        const res = (body, type) => ({ ok: true, type: 'basic', body, headers: { get: () => type }, clone() { return this; }, json: async () => JSON.parse(body) });
        const open = (n) => { if (!all.has(n)) all.set(n, new Map()); const m = all.get(n); return { match: async (r) => m.get(key(r)), put: async (r, v) => { m.set(key(r), v); }, add: async () => {} }; };
        const fetch = async (r) => {
            const u = key(r);
            if (net.mode === 'down') throw new TypeError('Failed to fetch');
            if (net.mode === 'hang') return new Promise(() => {});
            if (net.mode === 'login') return res('<html>Sign in to Gym Wi-Fi', 'text/html');
            if (u.includes('/version.json')) return res(JSON.stringify({ builtAt: net.build }), 'application/json');
            if (u.includes('/app-files.json')) return res(JSON.stringify({ builtAt: net.build, files: FILES }), 'application/json');
            if (net.broken && u.includes(net.broken)) return res('index', 'text/html');
            return res(`${net.build} ${u}`, u.endsWith('.js') ? 'text/javascript' : 'text/html');
        };
        const start = () => vm.runInNewContext(SRC, {
            self: { location: { origin: O }, addEventListener: (t, f) => { L[t] = f; }, skipWaiting() {}, clients: { claim() {} }, registration: {} },
            URL, setTimeout, clearTimeout, console: { log() {}, error() {} }, fetch,
            Response: class { constructor(b) { this.body = b; this.ok = true; } async json() { return JSON.parse(this.body); } },
            caches: { open: async (n) => open(n), keys: async () => [...all.keys()], has: async (n) => all.has(n), delete: async (n) => all.delete(n), match: async (r) => { for (const m of all.values()) if (m.has(key(r))) return m.get(key(r)); } },
        });
        start();
        const ask = (url, mode) => { let p = 'browser'; L.fetch({ request: { url: O + url, method: 'GET', mode }, respondWith: (x) => { p = x; } }); return p; };
        return {
            net, start, all,
            keep: () => { let p; L.message({ data: { type: 'KEEP_THIS_VERSION' }, waitUntil: (x) => { p = x; } }); return p; },
            launch: async () => { const page = await ask('/', 'navigate'); const js = await ask('/js/main.js', 'cors'); return [page.body.split(' ')[0], js.body.split(' ')[0]]; },
        };
    }

    it.each(['down', 'hang', 'login'])('after one visit, opens with the network %s', async (mode) => {
        const p = phone(); await p.launch(); await p.keep();
        p.net.mode = mode; p.start(); // the browser restarted the worker
        expect(await p.launch()).toEqual(['B1', 'B1']);
    });
    it('a new version loads whole; without signal, the old one whole', async () => {
        const p = phone(); await p.keep(); p.net.build = 'B2';
        expect(await p.launch()).toEqual(['B2', 'B2']);
        p.net.mode = 'hang';
        expect(await p.launch()).toEqual(['B1', 'B1']);
        p.net.mode = 'ok'; await p.launch(); await p.keep(); p.net.mode = 'down';
        expect(await p.launch()).toEqual(['B2', 'B2']);
        expect([...p.all.keys()].filter((k) => k.startsWith('big-surf-build-'))).toHaveLength(1);
    });
    it('a half-saved version is never opened, and is finished later', async () => {
        const p = phone(); await p.keep(); p.net.build = 'B2'; p.net.broken = '/js/main.js';
        await p.keep(); p.net.broken = null; p.net.mode = 'down';
        expect(await p.launch()).toEqual(['B1', 'B1']);
        p.net.mode = 'ok'; await p.keep(); p.net.mode = 'down';
        expect(await p.launch()).toEqual(['B2', 'B2']);
    });
});

describe('a launch stuck on a slow connection', () => {
    it('starts its timer before anything the page has to download', () => {
        const page = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');
        const timer = page.indexOf('OPEN_SAVED_VERSION');
        expect(timer).toBeGreaterThan(0);
        // Without this the browser holds the worker's answer until the page has loaded.
        expect(page).toContain('navigator.serviceWorker.startMessages()');
        expect(timer).toBeLessThan(page.indexOf('rel="stylesheet"'));
        expect(timer).toBeLessThan(page.indexOf('rel="modulepreload"'));
        expect(timer).toBeLessThan(page.search(/<script[^>]*\ssrc=/));
    });
});

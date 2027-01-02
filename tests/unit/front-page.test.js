// The front page: who is sent there, what it links to, and the files it names.
import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import vm from 'node:vm';
import { belongsOnFrontPage, goToFrontPage, FRONT_PAGE } from '../../js/core/utils/front-page.js';
import { PAGES, SUPPORT_EMAIL } from '../../js/core/features/legal.js';
import { hashOf, mediaIn, stamped } from '../../scripts/load-front-page-media.mjs';

const ROOT = resolve(__dirname, '../..');
const page = readFileSync(join(ROOT, 'welcome/index.html'), 'utf8');
const app = readFileSync(join(ROOT, 'index.html'), 'utf8');
const tab = { installed: false, online: true };
const home = { pathname: '/', search: '', hash: '' };

describe('who sees the front page', () => {
    it('a signed-out visitor in a browser tab', () => expect(belongsOnFrontPage(home, tab)).toBe(true));
    it.each([
        ['the Home Screen icon', home, { installed: true, online: true }],
        ['no signal', home, { installed: false, online: false }],
        ['"Open the app"', { ...home, search: '?app' }, tab],
        ['a notification link', { ...home, search: '?open=weekly-review' }, tab],
        ['any other address', { ...home, pathname: '/welcome' }, tab],
    ])('not from %s', (_, place, how) => expect(belongsOnFrontPage(place, how)).toBe(false));

    const win = (over = {}) => ({ location: { ...home, replace: vi.fn() }, navigator: { onLine: true }, matchMedia: () => ({ matches: false }), ...over });
    it('goes there without leaving the sign-in page in the back button', () => {
        const w = win();
        expect(goToFrontPage(w)).toBe(true);
        expect(w.location.replace).toHaveBeenCalledWith(FRONT_PAGE);
    });
    it('stays in the app on an iPhone Home Screen and in the App Store app', () => {
        expect(goToFrontPage(win({ navigator: { onLine: true, standalone: true } }))).toBe(false);
        expect(goToFrontPage(win({ Capacitor: {} }))).toBe(false);
    });
});

describe('the script at the top of index.html', () => {
    const src = [...app.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).find((s) => s.includes('firebaseLocalStorageDb'));
    const run = async ({ dbs = [], over = {}, place = home, standalone = false } = {}) => {
        const replace = vi.fn();
        const window = { location: { ...place, replace }, matchMedia: () => ({ matches: standalone }), indexedDB: {}, ...over };
        vm.runInNewContext(src, { window, navigator: { onLine: true }, indexedDB: { databases: async () => dbs } });
        await new Promise((r) => setTimeout(r));
        return replace.mock.calls[0]?.[0] || null;
    };
    it('sends a first visit on', async () => expect(await run()).toBe(FRONT_PAGE));
    it('leaves anyone who opened the app here before to the app', async () => expect(await run({ dbs: [{ name: 'firebaseLocalStorageDb' }] })).toBe(null));
    it('leaves the Home Screen icon and /?app alone', async () => {
        expect(await run({ standalone: true })).toBe(null);
        expect(await run({ place: { ...home, search: '?app' } })).toBe(null);
    });
});

describe('the page itself', () => {
    it('leads to the app, never back to itself', () => {
        const open = [...page.matchAll(/<a class="btn" href="([^"]+)">Open the app/g)].map((m) => m[1]);
        expect(open.length).toBeGreaterThan(1);
        expect(new Set(open)).toEqual(new Set(['/?app']));
        expect(page).not.toMatch(/href="\/"/);
    });
    it('links the policy pages and support', () => {
        for (const to of Object.values(PAGES)) expect(page).toContain(`href="${to}"`);
        expect(page).toContain(SUPPORT_EMAIL);
        // Hidden until those pages are out (START_DATE).
        expect(page).toMatch(/id="links" hidden/);
        expect(page).toContain("hidden = !legalIsOn()");
    });
    it('is one of the addresses the service worker leaves alone', () => {
        expect(readFileSync(join(ROOT, 'service-worker.js'), 'utf8')).toMatch(/PLAIN_PAGES = \[[^\]]*'\/welcome'/);
    });
    it('uses files that exist, and keeps the licensed ones out of the repo', () => {
        for (const [, f] of page.matchAll(/(?:href|src)="(\/assets\/[^"]+)"|url\((\/assets[^)]+)\)/g)) if (f) expect(existsSync(join(ROOT, f)), f).toBe(true);
        expect(page).not.toMatch(/(?:src|poster)="(?!\/assets\/|https:\/\/firebasestorage)[^"]+"/);
        expect(mediaIn(page).length).toBeGreaterThan(15);
        expect(page).not.toMatch(/<a[^>]+(?:download|\.mp4)/);
    });
    it('keeps one video per line, so taking one off is deleting a line', () => {
        const lines = page.split('\n').filter((l) => l.includes('<figure>'));
        expect(lines.length).toBeGreaterThan(0);
        for (const l of lines) expect(l).toMatch(/^<figure>.*<\/figure>/);
    });
    it('tells people how to put the app on their phone', () => {
        expect(page).toMatch(/href="#phone"/);
        expect(page).toMatch(/id="phone"[\s\S]*Add to Home Screen[\s\S]*Add to Home screen/);
    });
    it('keeps each line about asking for access on its own, so opening to everyone is deleting them', () => {
        for (const l of page.split('\n').filter((x) => / data-access>/.test(x))) expect(l).toMatch(/^<(p|div|details)\b.*<\/\1>$/);
    });
    it('opens on logging and progress, and the link preview says the same', () => {
        const title = page.match(/<h1>(.*?)<\/h1>/)[1];
        expect(title).toBe('Log your lifts. Beat your last PR!');
        for (const html of [page, app]) expect(html).toContain(`property="og:title" content="${title}"`);
    });
    it('has a picture and a line for each thing to tell the coach', () => {
        const asks = page.match(/class="ask"/g).length;
        expect(page.match(/front-page%2Fcoach-[a-z]+\./g)).toHaveLength(asks);
        expect(vm.runInNewContext(page.match(/const why=(\[.*?\]);/)[1])).toHaveLength(asks);
    });
    it('says nothing we decided not to', () => expect(page.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/g, '')).not.toMatch(/\bfree\b|\$\d|rating|reviews/i));
});

describe('names for its pictures and videos', () => {
    it('change with the content, everywhere the file is named', () => {
        const html = 'a front-page%2Fswap.00000000.mp4 b front-page%2Fswap.00000000.jpg';
        const out = stamped(html, (f) => hashOf(f));
        expect(mediaIn(out).map((m) => m.stored)).toEqual([`front-page/swap.${hashOf('swap.mp4')}.mp4`, `front-page/swap.${hashOf('swap.jpg')}.jpg`]);
    });
});

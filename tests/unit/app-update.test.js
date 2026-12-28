// @vitest-environment jsdom
// Dec 2026: after a deploy, an app or tab left open kept running the old code
// until someone reloaded by hand. See js/core/utils/app-update.js.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';

const note = vi.fn();
vi.mock('../../js/core/ui/ui-helpers.js', () => ({ showNotification: note }));

const OLD = { build: 'aaa1111', builtAt: '2026-01-01T10:00:00.000Z' };
const NEW = { build: 'bbb2222', builtAt: '2026-01-02T10:00:00.000Z' };
let live;
let AppState, up, reload;

beforeEach(async () => {
    vi.resetModules();
    vi.useRealTimers();
    note.mockClear();
    sessionStorage.clear();
    window.inProgressWorkout = null;
    document.body.innerHTML = '<section id="dashboard"></section>';
    live = OLD;
    global.fetch = vi.fn(async () => {
        if (live === 'offline') throw new Error('offline');
        return { ok: true, json: async () => { if (live === 'html') throw new SyntaxError('<'); return live; } };
    });
    reload = vi.fn();
    ({ AppState } = await import('../../js/core/utils/app-state.js'));
    AppState.currentWorkout = null;
    up = await import('../../js/core/utils/app-update.js');
    await up.watchForUpdates();
});
const back = () => up.checkForUpdate({ returning: true, reload });

describe('coming back to an app that was left open', () => {
    it('does nothing when the build is current', async () => {
        expect(await back()).toBe('current');
        expect(reload).not.toHaveBeenCalled();
    });

    it('on Home, reloads into the new build', async () => {
        live = NEW;
        expect(await back()).toBe('reloaded');
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['a workout is running', () => { AppState.currentWorkout = {}; }],
        ['a workout is paused', () => { window.inProgressWorkout = {}; }],
        ['another page is open', () => document.getElementById('dashboard').classList.add('hidden')],
        ['a sheet is open', () => { document.body.insertAdjacentHTML('beforeend', '<div class="sheet visible"></div>'); }],
        ['a field has focus', () => { document.body.insertAdjacentHTML('beforeend', '<input id="f">'); document.getElementById('f').focus(); }],
    ])('offers a Reload button instead when %s', async (_n, arrange) => {
        arrange();
        live = NEW;
        expect(await back()).toBe('offered');
        expect(reload).not.toHaveBeenCalled();
        note.mock.calls[0][3].onClick();
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('never reloads twice for one build', async () => {
        sessionStorage.setItem('bigsurf-update-tried', NEW.builtAt);
        live = NEW;
        expect(await back()).toBe('offered');
        expect(reload).not.toHaveBeenCalled();
    });

    it('never reloads while the person is looking at the page', async () => {
        live = NEW;
        expect(await up.checkForUpdate({ reload })).toBe('offered');
    });

    it('offline or with no version file, leaves the app alone', async () => {
        live = 'offline';
        expect(await back()).toBe('unknown');
        expect(note).not.toHaveBeenCalled();
    });

    it('asks at most once a minute', async () => {
        await back();
        expect(await back()).toBe('skipped');
    });
});

describe('the deploy side', () => {
    const { hosting } = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
    it.each(hosting.map((h) => [h.target, h]))('%s stamps the build and never lets the page be cached', (_t, h) => {
        expect(h.predeploy).toContain('node scripts/stamp-version.mjs');
        for (const source of ['/', '/version.json']) {
            const cc = h.headers.find((x) => x.source === source).headers.find((x) => x.key === 'Cache-Control');
            expect(cc.value).toBe('no-cache');
        }
    });
});

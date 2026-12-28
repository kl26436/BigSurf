// First-four-fixes PR 1, code part (run sheet step 9): a phone's push
// subscription is locked to the public key it was made with, so once the key is
// replaced every old subscription must be swapped for a new one. Before this,
// initializeFCM kept whatever subscription it found, and would never recover.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

vi.mock('../../js/core/data/firebase-config.js', () => ({
    functions: {},
    auth: { currentUser: { uid: 'u1' } },
    httpsCallable: () => async () => ({ data: { success: true } }),
}));

const push = await import('../../js/core/utils/push-notification-manager.js');

const KEY = new Uint8Array([4, 1, 2, 3, 4, 5]);
const OLD = new Uint8Array([4, 9, 9, 9, 9, 9]);

function fakeSub(key, endpoint = 'https://push.example/old') {
    return {
        endpoint,
        options: { applicationServerKey: key ? key.buffer.slice(0) : null },
        unsubscribe: vi.fn(async () => true),
        toJSON() { return { endpoint }; },
    };
}

function fakePushManager(existing) {
    return {
        getSubscription: vi.fn(async () => existing),
        subscribe: vi.fn(async ({ applicationServerKey }) => fakeSub(applicationServerKey, 'https://push.example/new')),
    };
}

describe('subscriptionUsesKey', () => {
    it('is true only for the same key bytes', () => {
        expect(push.subscriptionUsesKey(fakeSub(KEY), KEY)).toBe(true);
        expect(push.subscriptionUsesKey(fakeSub(OLD), KEY)).toBe(false);
        expect(push.subscriptionUsesKey(fakeSub(new Uint8Array([4, 1, 2])), KEY)).toBe(false);
    });

    it('counts an unknown key as no', () => {
        expect(push.subscriptionUsesKey(fakeSub(null), KEY)).toBe(false);
        expect(push.subscriptionUsesKey({}, KEY)).toBe(false);
        expect(push.subscriptionUsesKey(null, KEY)).toBe(false);
    });
});

describe('ensureSubscription', () => {
    let pm;

    it('keeps a subscription made with the current key', async () => {
        const sub = fakeSub(KEY);
        pm = fakePushManager(sub);
        const r = await push.ensureSubscription(pm, KEY);
        expect(r).toEqual({ subscription: sub, isNew: false });
        expect(sub.unsubscribe).not.toHaveBeenCalled();
        expect(pm.subscribe).not.toHaveBeenCalled();
    });

    it('replaces one made with an old key: unsubscribes once, then subscribes on the new key', async () => {
        const sub = fakeSub(OLD);
        pm = fakePushManager(sub);
        const r = await push.ensureSubscription(pm, KEY);
        expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
        expect(pm.subscribe).toHaveBeenCalledTimes(1);
        expect(pm.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: KEY });
        expect(r.isNew).toBe(true);
        expect(r.subscription.endpoint).toBe('https://push.example/new');
    });

    it('replaces one whose key it can\'t read', async () => {
        const sub = fakeSub(null);
        pm = fakePushManager(sub);
        const r = await push.ensureSubscription(pm, KEY);
        expect(sub.unsubscribe).toHaveBeenCalledTimes(1);
        expect(r.isNew).toBe(true);
    });

    it('subscribes when there is none', async () => {
        pm = fakePushManager(null);
        const r = await push.ensureSubscription(pm, KEY);
        expect(pm.subscribe).toHaveBeenCalledTimes(1);
        expect(r.isNew).toBe(true);
    });
});

describe('the public key', () => {
    it('is the same in the app and in functions/index.js', () => {
        const keyIn = (file) => readFileSync(file, 'utf8').match(/const VAPID_PUBLIC_KEY = '([^']+)'/)?.[1];
        const client = keyIn('js/core/utils/push-notification-manager.js');
        const server = keyIn('functions/index.js');
        expect(client).toBeTruthy();
        expect(client).toBe(server);
    });
});

describe('scheduleRestNotification', () => {
    beforeEach(() => {
        vi.stubGlobal('window', { atob: (s) => Buffer.from(s, 'base64').toString('binary') });
    });

    it("won't pick up a subscription made with another key", async () => {
        const stale = fakeSub(OLD);
        vi.stubGlobal('navigator', { serviceWorker: { ready: Promise.resolve({ pushManager: fakePushManager(stale) }) } });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await push.scheduleRestNotification(60, 'Leg Press')).toBeNull();
        expect(push.getPushSubscription()).toBeNull();
        warn.mockRestore();
        vi.unstubAllGlobals();
    });
});

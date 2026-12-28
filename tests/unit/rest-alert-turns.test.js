// @vitest-environment jsdom
// The rest alert waits on the server. A cancel sent while its schedule was
// still on the way cancelled nothing, and one from before a reload was lost.

import { it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({ server: new Set(), calls: [], schedule: null, offline: false, auth: { currentUser: { uid: 'u1' } } }));
vi.mock('../../js/core/data/firebase-config.js', () => ({
    functions: {}, auth: h.auth,
    httpsCallable: (_f, name) => async (data) => {
        h.calls.push([name, data]);
        if (h.offline) throw new Error('offline');
        if (name === 'scheduleRestNotification') { if (h.schedule) await h.schedule; h.server.add(data.notificationId); }
        if (name === 'cancelRestNotification') h.server.delete(data.notificationId);
        return { data: { success: true } };
    },
}));

const key = readFileSync('js/core/utils/push-notification-manager.js', 'utf8').match(/VAPID_PUBLIC_KEY = '([^']+)'/)[1];
const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (key.length % 4)) % 4)), c => c.charCodeAt(0));
const sub = { options: { applicationServerKey: bytes.buffer }, toJSON: () => ({ endpoint: 'x' }) };
Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { ready: Promise.resolve({ pushManager: { getSubscription: async () => sub } }) } });

let push;
const reload = async () => { vi.resetModules(); push = await import('../../js/core/utils/push-notification-manager.js'); };
beforeEach(async () => {
    localStorage.clear();
    h.server.clear();
    h.calls.length = 0;
    h.schedule = null;
    h.offline = false;
    h.auth.currentUser = { uid: 'u1' };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await reload();
});

it('a cancel sent while the schedule is on its way still wins', async () => {
    let arrive;
    h.schedule = new Promise(r => { arrive = r; });
    const scheduled = push.scheduleRestNotification(90, 'Bench Press');
    await vi.waitFor(() => expect(h.calls).toHaveLength(1));
    const cancelled = push.cancelRestNotification();
    arrive();
    await Promise.all([scheduled, cancelled]);
    expect(h.server.size).toBe(0);
});

it('three sets in a row leave one alert, the last', async () => {
    await Promise.all(['A', 'B', 'C'].map(n => push.scheduleRestNotification(90, n)));
    expect(h.server.size).toBe(1);
    expect(h.calls.filter(([n]) => n === 'scheduleRestNotification').map(([, d]) => d.exerciseName)).toEqual(['C']);
});

it('one from before a reload can still be cancelled', async () => {
    await push.scheduleRestNotification(90, 'Bench Press');
    expect(h.server.size).toBe(1);
    await reload();
    await push.cancelRestNotification();
    expect(h.server.size).toBe(0);
});

it('cancelled with no signal: done once there is some', async () => {
    await push.scheduleRestNotification(90, 'Bench Press');
    h.offline = true;
    await push.cancelRestNotification();
    expect(h.server.size).toBe(1);
    h.offline = false;
    window.dispatchEvent(new Event('online'));
    await vi.waitFor(() => expect(h.server.size).toBe(0));
});

it('one account never cancels another\'s, and it is not forgotten either', async () => {
    await push.scheduleRestNotification(90, 'Bench Press');
    h.auth.currentUser = { uid: 'u2' };
    await push.cancelRestNotification();
    expect(h.server.size).toBe(1);
    h.auth.currentUser = { uid: 'u1' };
    await push.cancelRestNotification();
    expect(h.server.size).toBe(0);
});

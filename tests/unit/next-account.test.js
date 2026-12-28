// @vitest-environment jsdom
// Signing in opened the page the last person left, even with another account
// (Kevin, Dec 28, 2026). The page kept everything the app had in memory, so
// the next person also saw some of the last one's data and could save it as
// their own. Signing out now saves what's waiting, then loads the page again.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
    order: [], listener: null, mode: { value: 'persistent' }, sent: true, answer: true,
    confirm: vi.fn(), notify: vi.fn(), unsubscribe: vi.fn(async () => {}),
}));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return {
        ...createFirestoreMock(new Map()), auth: {}, functions: {}, provider: {}, httpsCallable: () => async () => ({ data: {} }), onSnapshot: () => () => {},
        get firestoreCacheMode() { return h.mode.value; },
        signOut: vi.fn(async () => { h.order.push('signed out'); if (h.fail) throw new Error('no'); h.listener?.(null); }),
        onAuthStateChanged: (_a, fn) => { h.listener = fn; }, getRedirectResult: async () => null, signInWithPopup: vi.fn(), signInWithRedirect: vi.fn(),
    };
});
vi.mock('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js', () => ({ GoogleAuthProvider: class {} }));
vi.mock('https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js', () => ({ waitForPendingWrites: () => (h.sent ? Promise.resolve() : new Promise(() => {})) }));
vi.mock('../../js/core/utils/push-notification-manager.js', () => ({
    cancelRestNotification: async () => { if (h.stuck) await new Promise(() => {}); h.order.push('alert cancelled'); }, scheduleRestNotification: async () => null, isFCMAvailable: () => false,
    initializeFCM: async () => false, unsubscribeThisDevice: async () => { h.order.push('messages stopped'); },
}));
vi.mock('../../js/core/ui/confirm-sheet.js', async (orig) => ({ ...(await orig()), confirmSheet: h.confirm }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: h.notify }));

let app, AppState;
const reload = vi.fn(() => h.order.push('loaded again'));
beforeEach(async () => {
    vi.useRealTimers();
    vi.resetModules();
    vi.clearAllMocks();
    Object.assign(h, { order: [], listener: null, sent: true, fail: false, stuck: false });
    h.mode.value = 'persistent';
    document.body.innerHTML = '<div id="loading-screen" class="hidden"><div class="loading-spinner"></div><div id="loading-message"></div><div id="loading-signin-prompt" class="hidden"></div></div><div id="dashboard"></div>';
    window.matchMedia = () => ({ matches: false });
    ({ AppState } = await import('../../js/core/utils/app-state.js'));
    app = await import('../../js/core/app-initialization.js');
    AppState.currentUser = { uid: 'a' };
    vi.useFakeTimers();
});
const out = async (opts = {}) => { const p = app.signOutUser({ reload, ...opts }); await vi.advanceTimersByTimeAsync(12000); await p; };

describe('signing out', () => {
    it('loads the page again, after everything that needs the account', async () => {
        await out();
        expect(h.order).toEqual(['alert cancelled', 'messages stopped', 'signed out', 'loaded again']);
        expect(AppState.currentUser).toBeNull();
    });

    it('a change made just before is saved under the account it belongs to', async () => {
        const saved = [];
        setTimeout(() => saved.push(AppState.currentUser?.uid), 800); // the slowest of the waiting edits
        await out();
        expect(saved).toEqual(['a']);
    });

    it('waits for the rest alert to be cancelled, but not forever', async () => {
        h.stuck = true;
        await out();
        expect(h.order).toEqual(['messages stopped', 'signed out', 'loaded again']);
    });

    it('two taps sign out once', async () => {
        await Promise.all([out(), out()]);
        expect(reload).toHaveBeenCalledTimes(1);
    });

    it('no signal: the phone keeps what was not sent, so it does not ask', async () => {
        h.sent = false;
        await out();
        expect(h.confirm).not.toHaveBeenCalled();
        expect(reload).toHaveBeenCalled();
    });

    it('no signal in a browser that keeps nothing: asks first, and can stay', async () => {
        h.sent = false;
        h.mode.value = 'memory';
        h.confirm.mockResolvedValue(false);
        await out();
        expect(h.confirm).toHaveBeenCalled();
        expect(h.order).not.toContain('signed out');
        expect(AppState.currentUser.uid).toBe('a');
        h.confirm.mockResolvedValue(true);
        await out(); // and a second try works
        expect(reload).toHaveBeenCalled();
    });

    it('when it fails they stay signed in and are told', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        h.fail = true;
        await out();
        expect(reload).not.toHaveBeenCalled();
        expect(AppState.currentUser.uid).toBe('a');
        expect(h.notify).toHaveBeenCalledWith(expect.stringMatching(/Couldn't sign out/), 'error');
    });

    it('a deleted account has nothing to save or ask', async () => {
        h.sent = false;
        h.mode.value = 'memory';
        await out({ deleted: true });
        expect(h.confirm).not.toHaveBeenCalled();
        expect(h.order).toContain('signed out');
    });
});

// @vitest-environment jsdom
// Signing in on an iPhone ended on a white page: "Unable to process request due to
// missing initial state" (Kevin, Safari, Dec 29, 2026). Sign-in went through
// firebaseapp.com, another site. It now stays on the app's own address, in the same
// tab on an iPhone, and says so in plain words when it doesn't work.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { LIVE_CONFIG, SIGN_IN_ADDRESSES, firebaseConfigFor, insideAnotherApp, signsInBySameTab, signsInHere } =
    await vi.importActual('../../js/core/data/firebase-projects.js');

const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = SAFARI.replace('Version/18.5', 'CriOS/140.0');
const INSTAGRAM = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 390.0';
const UNKNOWN_APP = INSTAGRAM.replace(' Instagram 390.0', '');
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36';
const PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
const browser = (userAgent, { icon = false, ...nav } = {}) => ({ navigator: { userAgent, ...nav }, matchMedia: () => ({ matches: icon }) });
const at = (host) => new URL(`https://${host}/`);

describe('where sign-in goes', () => {
    it.each(SIGN_IN_ADDRESSES)('stays on %s in a browser tab', (host) => {
        expect(firebaseConfigFor(at(host), null, browser(SAFARI))).toEqual({ ...LIVE_CONFIG, authDomain: host });
    });

    it.each(['www.bigsurf.fit', 'workout-tracker-b94b6--try-abc.web.app', 'localhost', 'bigsurf.fit.evil.com'])('%s keeps the old way: Google would refuse it', (host) => {
        expect(firebaseConfigFor(at(host), null, browser(SAFARI))).toBe(LIVE_CONFIG);
        expect(signsInBySameTab(at(host), browser(SAFARI))).toBe(false);
    });

    it('opened from its icon, nothing changes', () => {
        for (const win of [browser(SAFARI, { icon: true }), browser(SAFARI, { standalone: true })]) {
            expect(firebaseConfigFor(at('bigsurf.fit'), null, win)).toBe(LIVE_CONFIG);
            expect(signsInHere(at('bigsurf.fit'), win)).toBe(false);
            expect(signsInBySameTab(at('bigsurf.fit'), win)).toBe(false);
        }
    });

    it.each([
        ['iPhone Safari', browser(SAFARI), true], ['iPhone Chrome', browser(IPHONE_CHROME), true],
        ['an iPad', browser(PC, { platform: 'MacIntel', maxTouchPoints: 5 }), true], ['Mac', browser(PC, { platform: 'MacIntel', maxTouchPoints: 0 }), false],
        ['Instagram', browser(INSTAGRAM), true], ['Android Chrome', browser(ANDROID), false], ['a PC', browser(PC), false],
    ])('%s goes the right way', (_name, win, same) => {
        expect(signsInBySameTab(at('bigsurf.fit'), win)).toBe(same);
    });

    it('knows a browser inside another app from a real one', () => {
        for (const ua of [INSTAGRAM, UNKNOWN_APP, `${ANDROID} [FBAN/FB4A;FBAV/500]`, ANDROID.replace('Pixel 9', 'Pixel 9; wv')]) expect(insideAnotherApp({ userAgent: ua }), ua).toBe(true);
        for (const ua of [SAFARI, IPHONE_CHROME, ANDROID, PC, '']) expect(insideAnotherApp({ userAgent: ua }), ua).toBe(false);
    });
});

const h = vi.hoisted(() => ({ listener: null, popup: vi.fn(), redirect: vi.fn(), result: vi.fn(), same: false, here: true, inApp: false }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return {
        ...createFirestoreMock(new Map()), auth: {}, functions: {}, provider: {}, httpsCallable: () => async () => ({ data: {} }), onSnapshot: () => () => {}, firestoreCacheMode: 'persistent',
        signOut: vi.fn(), onAuthStateChanged: (_a, fn) => { h.listener = fn; }, getRedirectResult: h.result, signInWithPopup: h.popup, signInWithRedirect: h.redirect,
    };
});
vi.mock('../../js/core/data/firebase-projects.js', async (orig) => ({ ...(await orig()), signsInBySameTab: () => h.same, signsInHere: () => h.here, insideAnotherApp: () => h.inApp }));
vi.mock('https://www.gstatic.com/firebasejs/10.7.1/firebase-auth.js', () => ({ GoogleAuthProvider: class { setCustomParameters() {} } }));

describe('the sign-in screen', () => {
    let app;
    const note = () => document.getElementById('signin-note')?.textContent || '';
    const button = () => document.getElementById('loading-signin-btn').textContent.trim();
    const failWith = (code) => Object.assign(new Error(code), { code });

    beforeEach(async () => {
        vi.resetModules();
        vi.clearAllMocks();
        sessionStorage.clear();
        Object.assign(h, { same: false, here: true, inApp: false });
        h.popup.mockResolvedValue({});
        h.redirect.mockResolvedValue(undefined);
        h.result.mockResolvedValue(null);
        window.matchMedia = () => ({ matches: false });
        window.history.replaceState(null, '', '/?app');
        document.body.innerHTML = '<div id="loading-screen"><div class="loading-spinner"></div><div id="loading-message"></div><div id="loading-signin-prompt" class="hidden"><button id="loading-signin-btn"><i></i> Sign in with Google</button></div></div>';
        app = await import('../../js/core/app-initialization.js');
    });

    it('an iPhone tab leaves for Google and never opens a second one', async () => {
        h.same = true;
        await app.signIn();
        expect(h.redirect).toHaveBeenCalledTimes(1);
        expect(h.popup).not.toHaveBeenCalled();
    });

    it('a blocked pop-up goes the same-tab way, only where that works', async () => {
        h.popup.mockRejectedValue(failWith('auth/popup-blocked'));
        app.showSignInPrompt();
        await app.signIn();
        expect(h.redirect).toHaveBeenCalledTimes(1);
        h.here = false;
        await app.signIn();
        expect(h.redirect).toHaveBeenCalledTimes(1);
        expect(note()).toMatch(/Allow pop-ups/);
    });

    it('closing the Google window says so and offers another try, which clears it', async () => {
        app.showSignInPrompt();
        expect(button()).toBe('Sign in with Google');
        h.popup.mockRejectedValueOnce(failWith('auth/popup-closed-by-user'));
        await app.signIn();
        expect(note()).toMatch(/didn’t finish/);
        expect(button()).toBe('Try again');
        await app.signIn();
        expect(note()).toBe('');
    });

    it('coming back without being signed in says so, once', async () => {
        h.same = true;
        await app.signIn();
        app.showSignInPrompt();
        expect(note()).toMatch(/didn’t finish/);
        document.getElementById('signin-note').remove();
        app.showSignInPrompt();
        expect(note()).toBe('');
    });

    it('keeps the reason Firebase gave', async () => {
        h.same = true;
        await app.signIn();
        h.result.mockRejectedValue(failWith('auth/network-request-failed'));
        app.setupAuthenticationListener();
        await vi.waitFor(() => expect(note()).toMatch(/No connection/));
        await h.listener(null);
        expect(note()).toMatch(/No connection/);
    });

    it('Back from Google, on a page the phone kept, the button works again', async () => {
        h.same = true;
        app.showSignInPrompt();
        h.redirect.mockReturnValue(new Promise(() => {})); // Firebase never answers: the page is meant to be gone
        app.signIn();
        app.signIn();
        expect(h.redirect).toHaveBeenCalledTimes(1);
        window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
        expect(button()).toBe('Try again');
        app.signIn();
        expect(h.redirect).toHaveBeenCalledTimes(2);
    });

    it('inside another app it says where to open it, before they try', () => {
        h.inApp = true;
        app.showSignInPrompt();
        expect(note()).toMatch(/Safari or Chrome/);
        expect(button()).toBe('Sign in with Google');
    });
});

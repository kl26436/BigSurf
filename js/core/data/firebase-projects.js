// Which Firebase project this page talks to. No build step, so it's decided by
// the address the page came from:
//   bigsurf.fit, live's own web.app address, the phone app               → live
//   everything else (dev.bigsurf.fit, a local server, an unknown address) → test
// A Firebase web config isn't a secret; the database rules do the protecting.

import { TEST_COPY } from './test-copy.js';

export const LIVE_CONFIG = {
    apiKey: 'AIzaSyAbzL4bGY026Z-oWiWcYLfDgkmmgAfUY3k',
    authDomain: 'workout-tracker-b94b6.firebaseapp.com',
    projectId: 'workout-tracker-b94b6',
    storageBucket: 'workout-tracker-b94b6.firebasestorage.app',
    messagingSenderId: '111958991290',
    appId: '1:111958991290:web:23e1014ab2ba27df6ebd83',
};

// Where live runs. The phone app is capacitor://localhost.
const LIVE_HOSTS = ['bigsurf.fit', 'www.bigsurf.fit', 'workout-tracker-b94b6.web.app', 'workout-tracker-b94b6.firebaseapp.com', 'localhost'];

/**
 * Is this page the test copy? Live has to be on the list; any other web address is
 * the test copy, so one the app wasn't told about can never show or change real
 * data. (dev.bigsurf.fit was added before the app knew it, Dec 29, 2026.)
 */
export function isTestAddress({ protocol = '', hostname = '' } = {}, copy = TEST_COPY) {
    if (!copy) return false;
    if (protocol === 'http:') return true;
    // The phone app carries its files itself; build-web.mjs --test gives it the test copy's name.
    if (protocol === 'capacitor:') return hostname === copy.domain;
    return protocol === 'https:' && !LIVE_HOSTS.includes(hostname) && !/^workout-tracker-b94b6--[\w-]+\.web\.app$/.test(hostname);
}

/** The test copy's details when this page is it, else null (live). */
export function testCopy(where = globalThis.location, copy = TEST_COPY) {
    return isTestAddress(where, copy) ? copy : null;
}

// Our own addresses that can carry a Google sign-in from start to finish. Each needs
// https://<address>/__/auth/handler under "Authorized redirect URIs" on the Google web
// client BEFORE it's listed here, or nobody can sign in there (redirect_uri_mismatch).
// The test copy's own two count too (scripts/check-sign-in.mjs asks Google about them).
export const SIGN_IN_ADDRESSES = ['bigsurf.fit', 'workout-tracker-b94b6.web.app'];

const isIcon = (win) => Boolean(win?.matchMedia?.('(display-mode: standalone)').matches) || win?.navigator?.standalone === true;

/**
 * Does sign-in stay on this page's own address? In a browser tab, yes: going through
 * firebaseapp.com, another site, made an iPhone lose the sign-in halfway ("missing
 * initial state", Kevin, Dec 29, 2026). Opened from its icon it still goes the old
 * way, which works there.
 */
export const signsInHere = (where = globalThis.location, win = globalThis, copy = TEST_COPY) =>
    (SIGN_IN_ADDRESSES.includes(where?.hostname) || (Boolean(copy) && [`${copy.site}.web.app`, copy.domain].includes(where?.hostname || ''))) && !isIcon(win);

/** The browser inside another app (Instagram, Facebook...). Google refuses to sign people in there. */
export function insideAnotherApp({ userAgent = '' } = globalThis.navigator || {}) {
    if (/FBAN|FBAV|Instagram|Messenger|Snapchat|Line\/|MicroMessenger|TikTok|musical_ly|BytedanceWebview|LinkedInApp|Pinterest|; wv\)/i.test(userAgent)) return true;
    // An iPhone app's own web view leaves "Safari" out; Safari, Chrome and links from Messages have it.
    return /iPhone|iPad|iPod/.test(userAgent) && !/Safari\//.test(userAgent);
}

/**
 * Leave the page for Google and come back, in the same tab? On an iPhone the other way
 * opens a second tab, which has to find its way back to this one. Only where sign-in
 * stays on our own address: from any other, the way back is what breaks.
 */
export function signsInBySameTab(where = globalThis.location, win = globalThis, copy = TEST_COPY) {
    const nav = win?.navigator || {};
    const apple = /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === 'MacIntel' && nav.maxTouchPoints > 1);
    return signsInHere(where, win, copy) && (apple || insideAnotherApp(nav));
}

export function firebaseConfigFor(where = globalThis.location, copy = TEST_COPY, win = globalThis) {
    const config = testCopy(where, copy)?.config || LIVE_CONFIG;
    return signsInHere(where, win, copy) ? { ...config, authDomain: where.hostname } : config;
}

/**
 * The coach's streaming server (coachChatStream). It's called by its own address, not
 * through the Firebase library, so it has to follow the project by itself: another
 * project's server refuses the sign-in. The sender id is the project's number.
 */
export function coachStreamUrl(where = globalThis.location, copy = TEST_COPY) {
    const test = testCopy(where, copy);
    return test ? `https://coachchatstream-${test.config.messagingSenderId}.us-central1.run.app`
        : 'https://coachchatstream-z6lvqykira-uc.a.run.app';
}

/** Say so on every screen and under the home-screen icon, so the two never get mixed up. */
export function markTestCopy(doc = globalThis.document, copy = testCopy()) {
    if (!copy || !doc) return;
    doc.documentElement.dataset.copy = 'test';
    doc.title = `TEST ${doc.title}`;
    doc.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', 'Surf TEST');
}

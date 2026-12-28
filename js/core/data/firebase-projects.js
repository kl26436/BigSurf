// Which Firebase project this page talks to. No build step, so it's decided by
// the address the page came from:
//   the test copy's own site, or anything over plain http (a local server) → test
//   everything else (bigsurf.fit, the phone app)                           → live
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

/** Does this address belong to the test copy? Preview links (`site--name-hash`) count. */
export function isTestAddress({ protocol = '', hostname = '' } = {}, copy = TEST_COPY) {
    if (!copy) return false;
    if (protocol === 'http:') return true;
    const [site, ...rest] = hostname.split('.');
    return ['web.app', 'firebaseapp.com'].includes(rest.join('.'))
        && (site === copy.site || site.startsWith(`${copy.site}--`));
}

/** The test copy's details when this page is it, else null (live). */
export function testCopy(where = globalThis.location, copy = TEST_COPY) {
    return isTestAddress(where, copy) ? copy : null;
}

export function firebaseConfigFor(where = globalThis.location, copy = TEST_COPY) {
    return testCopy(where, copy)?.config || LIVE_CONFIG;
}

/** Say so on every screen and under the home-screen icon, so the two never get mixed up. */
export function markTestCopy(doc = globalThis.document, copy = testCopy()) {
    if (!copy || !doc) return;
    doc.documentElement.dataset.copy = 'test';
    doc.title = `TEST ${doc.title}`;
    doc.querySelector('meta[name="apple-mobile-web-app-title"]')?.setAttribute('content', 'Surf TEST');
}

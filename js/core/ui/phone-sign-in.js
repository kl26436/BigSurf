// Signing in inside the iPhone app: the phone's own Google and Apple windows give a
// token, and Firebase takes it from there. The website's way (a second web page) can't
// work in an app, and Apple wants its own sign-in offered beside Google's.

import { auth, GoogleAuthProvider, OAuthProvider, signInWithCredential, updateProfile } from '../data/firebase-config.js';
import { phoneApp } from '../utils/phone-app.js';

const cancelled = (e) => /cancel|\b1001\b/i.test(`${e?.code} ${e?.message}`);

/**
 * @param {'google'|'apple'} how
 * @returns {Promise<boolean>} false when they closed the window
 */
export async function signInOnPhone(how) {
    let got;
    try {
        got = await phoneApp().signIn(how);
    } catch (e) {
        if (cancelled(e)) return false;
        throw e;
    }
    const credential = how === 'apple'
        ? new OAuthProvider('apple.com').credential({ idToken: got.idToken, rawNonce: got.nonce })
        : GoogleAuthProvider.credential(got.idToken, got.accessToken);
    const { user } = await signInWithCredential(auth, credential);
    // Apple gives the name once, the first time, and to us only.
    if (got.name && !user.displayName) {
        await updateProfile(user, { displayName: got.name }).then(() => user.getIdToken(true)).catch((e) => console.error('❌ Saving the name from Apple failed:', e));
    }
    return true;
}

/** The Apple button above Google's, as Apple wants it: the same size, no further down. */
export function addAppleButton(onTap) {
    const google = document.getElementById('loading-signin-btn');
    if (!google || document.getElementById('apple-signin-btn')) return;
    const apple = document.createElement('button');
    apple.type = 'button';
    apple.id = 'apple-signin-btn';
    apple.className = 'btn btn-secondary signin-apple';
    apple.style.color = 'black'; // Apple allows only black or white, not our dark blue
    apple.innerHTML = '<i class="fab fa-apple" aria-hidden="true"></i> Sign in with Apple';
    apple.addEventListener('click', onTap);
    google.before(apple);
}

/**
 * Deleting the account: Apple has to forget the link too, and only a fresh sign-in
 * gives the code for that. Asks Apple through Firebase, whose Apple settings hold the
 * key. Never stops the deletion. (3 = a one-time code, as Firebase's own iPhone library sends it.)
 */
export async function unlinkApple(ask = globalThis.fetch) {
    const user = auth.currentUser;
    if (!phoneApp() || !user?.providerData?.some((p) => p.providerId === 'apple.com')) return;
    try {
        const { code } = await phoneApp().signIn('apple');
        const res = await ask(`https://identitytoolkit.googleapis.com/v2/accounts:revokeToken?key=${auth.app.options.apiKey}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ providerId: 'apple.com', tokenType: '3', token: code, idToken: await user.getIdToken() }),
        });
        if (!res.ok) throw new Error(`Apple unlink ${res.status}`);
    } catch (e) {
        if (!cancelled(e)) console.error('❌ Apple still has the link after the account is deleted:', e);
    }
}

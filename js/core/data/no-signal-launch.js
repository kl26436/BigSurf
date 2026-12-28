// Opening the app when the phone is connected but nothing answers —
// js/core/data/no-signal-launch.js
//
// Firestore waits 10 seconds for a server before it answers from the device,
// and a launch asks it several things one after another. When the signal check
// fails, Firestore is told to stay offline until Home is on screen: every read
// then comes from the device at once, and saves wait in its queue as always.

import { db, doc, getDocFromCache } from './firebase-config.js';

const FIRESTORE_SDK_URL = 'https://www.gstatic.com/firebasejs/10.7.1/firebase-firestore.js';

/** Someone who has used the app on this phone. A new phone has nothing to open with, so it waits for the server. */
async function hasDataHere(uid) {
    try {
        return (await getDocFromCache(doc(db, 'users', uid, 'preferences', 'settings'))).exists();
    } catch {
        return false;
    }
}

/**
 * @param {string} uid
 * @param {Promise<boolean>} signal - offline.js#checkSignal, started at launch
 * @returns {() => Promise<void>} call it once Home is on screen
 */
export function openFromPhone(uid, signal, loadSdk = () => import(FIRESTORE_SDK_URL)) {
    let opened = false;
    const offline = signal.then(async (answered) => {
        if (answered || opened || !(await hasDataHere(uid)) || opened) return null;
        const sdk = await loadSdk();
        await sdk.disableNetwork(db);
        return sdk;
    }).catch((e) => { console.error('❌ Opening from the phone failed:', e); return null; });
    return async () => {
        opened = true;
        await (await offline)?.enableNetwork(db);
    };
}

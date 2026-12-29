// Is this person in? While Big Surf is being tested, new people ask to join and
// Kevin answers (functions/access.js has the whole story).
//
// This only picks the screen. firestore.rules and the functions keep people out,
// so when it can't be read (no signal, a slow gym) the app just opens.

import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';

const KNOWN = 'bigsurf-in';
const WAIT_MS = 8000;

const firestore = () => import('./firebase-config.js');
const isAdmin = (uid) => uid === Config.ADMIN_UID;

/** Was this account in the last time the app looked? Then it opens without waiting for the answer. */
export function wasIn(uid) {
    try { return localStorage.getItem(KNOWN) === uid; } catch { return false; }
}
function remember(uid, yes) {
    try { if (yes) localStorage.setItem(KNOWN, uid); else localStorage.removeItem(KNOWN); } catch { /* asks again next time */ }
}

/** @returns {Promise<'in'|'ask'|'waiting'|'no'|'unknown'>} */
export async function readAccess(uid) {
    if (isAdmin(uid)) return 'in';
    let timer;
    const read = (async () => {
        const { db, doc, getDoc } = await firestore();
        const [own, settings] = await Promise.all([getDoc(doc(db, 'access', uid)), getDoc(doc(db, 'appSettings', 'access'))]);
        if (own.metadata?.fromCache && !own.exists()) return 'unknown';
        const status = own.exists() ? own.data().status : null;
        const state = status === 'in' || status === 'no' ? status
            : settings.exists() && settings.data().askFirst === true ? status || 'ask' : 'in';
        remember(uid, state === 'in');
        return state;
    })().catch(() => 'unknown');
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve('unknown'), WAIT_MS); });
    try { return await Promise.race([read, late]); } finally { clearTimeout(timer); }
}

/** @returns {Promise<'waiting'|'in'|'no'|'full'>} */
export async function askToJoin() {
    const { functions, httpsCallable } = await firestore();
    return (await httpsCallable(functions, 'askToJoin')({})).data.status;
}

/** Tells `onState` when Kevin answers. Returns how to stop. */
export async function watchAnswer(uid, onState) {
    const { db, doc, onSnapshot } = await firestore();
    return onSnapshot(doc(db, 'access', uid), (snap) => {
        if (!snap.exists()) return;
        const { status } = snap.data();
        if (status === 'in') remember(uid, true);
        onState(status);
    }, (e) => console.error('❌ Waiting for an answer failed:', e));
}

// ---- Kevin's side -----------------------------------------------------------

/** Everyone who asked or is in, and whether people have to ask. The rules answer only the admin. */
export async function loadPeople() {
    const { db, collection, doc, getDoc, getDocs } = await firestore();
    const [snap, settings] = await Promise.all([getDocs(collection(db, 'access')), getDoc(doc(db, 'appSettings', 'access'))]);
    return {
        people: snap.docs.map((d) => ({ ...d.data(), uid: d.id })),
        askFirst: settings.exists() && settings.data().askFirst === true,
    };
}

export async function countWaiting() {
    if (!isAdmin(AppState.currentUser?.uid)) return null;
    const { db, collection, getDocs, query, where } = await firestore();
    return (await getDocs(query(collection(db, 'access'), where('status', '==', 'waiting')))).size;
}

/** @param {'in'|'no'|'waiting'} status */
export async function answerPerson(uid, status) {
    const { db, doc, updateDoc } = await firestore();
    const now = new Date().toISOString();
    return updateDoc(doc(db, 'access', uid), { status, answeredAt: now, ...(status === 'in' ? { letInAt: now } : {}) });
}

export async function setAskFirst(on) {
    const { functions, httpsCallable } = await firestore();
    return (await httpsCallable(functions, 'setAskFirst')({ on })).data;
}

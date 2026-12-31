// Is this person in? While Big Surf is being tested, new people ask to join and
// Kevin answers (functions/access.js has the whole story).
//
// This only picks the screen. firestore.rules and the functions keep people out,
// so when it can't be read (no signal, a slow gym) the app just opens.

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

/** Did Kevin pick them to help? For an alert tapped before watchAnswer has said so. */
export async function readApprover(uid) {
    const { db, doc, getDoc } = await firestore();
    const own = (await getDoc(doc(db, 'access', uid))).data();
    return own?.status === 'in' && own.approver === true;
}

/** Tells `onState` when Kevin answers. Returns how to stop. */
export async function watchAnswer(uid, onState) {
    const { db, doc, onSnapshot } = await firestore();
    return onSnapshot(doc(db, 'access', uid), (snap) => {
        if (!snap.exists()) return;
        const { status } = snap.data();
        remember(uid, status === 'in');
        onState(status, snap.data());
    }, (e) => console.error('❌ Waiting for an answer failed:', e));
}

// ---- Kevin's side -----------------------------------------------------------

/**
 * Everyone who asked or is in, whether people have to ask, whether the coach is on
 * for strangers, and what they used this month (null: couldn't be read). The rules answer only the admin.
 * Whoever signed up since last time is put on the list first; `missing`: that didn't work.
 */
export async function loadPeople() {
    const { db, collection, doc, getDoc, getDocs, functions, httpsCallable } = await firestore();
    const missing = await httpsCallable(functions, 'catchUpPeople')({}).then(() => false, (e) => { console.error('❌ Looking for new people failed:', e); return true; });
    const month = new Date().toISOString().slice(0, 7); // UTC, like the server's count
    const [snap, settings, coach, spend] = await Promise.all([
        getDocs(collection(db, 'access')), getDoc(doc(db, 'appSettings', 'access')), getDoc(doc(db, 'appSettings', 'coach')),
        getDoc(doc(db, 'aiSpend', month)).then((s) => (s.exists() ? s.data().strangers || 0 : 0), () => null),
    ]);
    return {
        missing,
        strangersCoach: !(coach.exists() && coach.data().strangers === false),
        strangersSpent: spend,
        people: snap.docs.map((d) => ({ ...d.data(), uid: d.id })),
        askFirst: settings.exists() && settings.data().askFirst === true,
    };
}

/** @param {'in'|'no'|'waiting'} status */
export async function answerPerson(uid, status) {
    const { db, doc, updateDoc } = await firestore();
    const now = new Date().toISOString();
    return updateDoc(doc(db, 'access', uid), { status, answeredAt: now, ...(status === 'in' ? { letInAt: now } : { approver: false }) });
}

export async function setAskFirst(on) {
    const { functions, httpsCallable } = await firestore();
    return (await httpsCallable(functions, 'setAskFirst')({ on })).data;
}

export async function setFriend(uid, friend) {
    const { db, doc, updateDoc } = await firestore();
    return updateDoc(doc(db, 'access', uid), { friend });
}

export async function setApprover(uid, approver) {
    const { db, doc, updateDoc } = await firestore();
    return updateDoc(doc(db, 'access', uid), { approver });
}

export async function setStrangersCoach(on) {
    const { db, doc, setDoc } = await firestore();
    return setDoc(doc(db, 'appSettings', 'coach'), { strangers: on });
}

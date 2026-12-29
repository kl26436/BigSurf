// Who may use Big Surf while it's being tested — functions/access.js
//
// Server-only (not mirrored). Someone new signs in, asks, and Kevin says yes or
// no from the app (js/core/ui/access-list-ui.js).
//
//   appSettings/access  { askFirst: true }  do new people have to ask? Missing or
//                                           false: anyone with a Google account is in.
//   access/{uid}        { status: 'waiting'|'in'|'no', name, email, askedAt, answeredAt, letInAt }
//
// Keyed on the account, not the email. Written here, except Kevin's answer.
// firestore.rules asks the same question before anyone reads or writes
// anything, and index.js before every function does its work.

const ASKS_A_DAY = 50;      // everyone together, so a script can't fill the list
const ALERTS_A_DAY = 10;
const KEEP_NO_DAYS = 30;    // the policy says so
const ID = /^[\w-]{1,128}$/;

const settingsRef = (db) => db.collection('appSettings').doc('access');
const countRef = (db) => db.collection('appSettings').doc('accessCount');
const accessRef = (db, uid) => db.collection('access').doc(uid);

/** May this account use the app? Can't be read = no. */
async function isIn(db, uid, adminUid) {
    if (uid === adminUid) return true;
    try {
        const own = await accessRef(db, uid).get();
        if (own.exists && own.data().status !== 'waiting') return own.data().status === 'in';
        const settings = await settingsRef(db).get();
        return !(settings.exists && settings.data().askFirst === true);
    } catch (e) {
        console.error(`❌ Couldn't read whether ${uid} is in:`, e.message);
        return false;
    }
}

const clip = (v, n) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, n);

/**
 * Ask to join. Asking twice changes nothing and sends nothing.
 * @returns {Promise<{status: 'waiting'|'in'|'no'|'full', alert: null|{name, email, last}}>}
 */
async function askToJoin(db, { uid, name, email }, now = new Date()) {
    const day = now.toISOString().slice(0, 10);
    return db.runTransaction(async (tx) => {
        const [own, settings, count] = [await tx.get(accessRef(db, uid)), await tx.get(settingsRef(db)), await tx.get(countRef(db))];
        if (own.exists) return { status: own.data().status, alert: null };
        if (!(settings.exists && settings.data().askFirst === true)) return { status: 'in', alert: null };
        const asked = count.exists && count.data().day === day ? count.data().asked : 0;
        if (asked >= ASKS_A_DAY) return { status: 'full', alert: null };
        const who = { name: clip(name, 80), email: clip(email, 200) };
        tx.set(accessRef(db, uid), { status: 'waiting', ...who, askedAt: now.toISOString() });
        tx.set(countRef(db), { day, asked: asked + 1 });
        return { status: 'waiting', alert: asked < ALERTS_A_DAY ? { ...who, last: asked + 1 === ALERTS_A_DAY } : null };
    });
}

/** The words of the alert. */
function alertFor({ name, email, last }) {
    return {
        title: `${name || email || 'Someone'} wants to join`,
        body: [name && email, last && 'That’s the last alert today. More people may be on the list.'].filter(Boolean).join('. ') || 'Tap to answer',
        tag: 'access',
        data: { url: '/?open=requests' },
    };
}

/**
 * Turn asking on or off. On: everyone who has an account now is let in first,
 * and only then does the door close, so nobody who was here gets locked out.
 * Someone who was told no stays out.
 */
async function setAskFirst(db, auth, on, now = new Date()) {
    let kept = 0;
    if (on) {
        // Someone still waiting from last time has been using the app since it opened up.
        const before = await settingsRef(db).get();
        const wasOpen = !(before.exists && before.data().askFirst === true);
        for (let page; ;) {
            const { users, pageToken } = await auth.listUsers(1000, page);
            for (const u of users) {
                const ref = accessRef(db, u.uid);
                const own = await ref.get();
                if (own.exists && !(wasOpen && own.data().status === 'waiting')) continue;
                await ref.set({ status: 'in', name: clip(u.displayName, 80), email: clip(u.email, 200), letInAt: now.toISOString(), wasHere: true });
                kept++;
            }
            if (!pageToken) break;
            page = pageToken;
        }
    }
    await settingsRef(db).set({ askFirst: on === true });
    return { askFirst: on === true, kept };
}

/** Requests turned down 30 days ago go, with the sign-in. Never someone who was in once: their workouts are theirs. */
async function clearTurnedDown(db, auth, now = new Date()) {
    const before = new Date(now.getTime() - KEEP_NO_DAYS * 86400000).toISOString();
    const snap = await db.collection('access').where('status', '==', 'no').get();
    let gone = 0;
    for (const d of snap.docs) {
        const { answeredAt, letInAt } = d.data();
        if (letInAt || !answeredAt || answeredAt >= before || !ID.test(d.id)) continue;
        await auth.deleteUser(d.id).catch((e) => { if (e.code !== 'auth/user-not-found') throw e; });
        await d.ref.delete();
        gone++;
    }
    return gone;
}

module.exports = { isIn, askToJoin, alertFor, setAskFirst, clearTurnedDown, ASKS_A_DAY, ALERTS_A_DAY };

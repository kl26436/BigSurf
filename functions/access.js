// Who may use Big Surf while it's being tested — functions/access.js
//
// Server-only (not mirrored). Someone new signs in, asks, and Kevin says yes or
// no from the app (js/core/ui/access-list-ui.js).
//
//   appSettings/access  { askFirst: true }  do new people have to ask? Missing or
//                                           false: anyone with a Google account is in.
//   access/{uid}        { status: 'waiting'|'in'|'no', name, email, askedAt, answeredAt, letInAt, joinedAt, friend, approver }
//   appSettings/coach   { strangers: false }  the coach is off for everyone who isn't a friend
//
// Friends keep the coach when the strangers' part is used up (ai-budget.js).
// Someone Kevin let in is a friend, unless `friend` is false. Someone who
// joined while nobody had to ask gets on this list when Kevin next opens it
// (catchUpPeople), and is a stranger until Kevin says otherwise.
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

/** Did Kevin let them in, or add them, as a friend? Can't be read = no. */
async function isFriend(db, uid) {
    try {
        const own = (await accessRef(db, uid).get()).data();
        return own?.status === 'in' && own.friend !== false;
    } catch (e) {
        console.error(`❌ Couldn't read whether ${uid} is a friend:`, e.message);
        return false;
    }
}

/** Did Kevin pick them to help with photos, gyms and machines? Can't be read = no. */
async function isApprover(db, uid) {
    try {
        const own = (await accessRef(db, uid).get()).data();
        return own?.status === 'in' && own.approver === true;
    } catch (e) {
        console.error(`❌ Couldn't read whether ${uid} is an approver:`, e.message);
        return false;
    }
}
const allApprovers = async (db) => (await db.collection('access').where('approver', '==', true).get()).docs.filter((d) => d.data().status === 'in').map((d) => d.id);

/** Kevin's switch. No setting = on. */
const coachOnForStrangers = async (db) => (await db.collection('appSettings').doc('coach').get()).data()?.strangers !== false;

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
        const tell = asked < ALERTS_A_DAY;
        // quiet: no alert of its own, so the 6 PM one counts it as new (needs-you.js)
        tx.set(accessRef(db, uid), { status: 'waiting', ...who, askedAt: now.toISOString(), ...(tell ? {} : { quiet: true }) });
        tx.set(countRef(db), { day, asked: asked + 1 });
        return { status: 'waiting', alert: tell ? { ...who, last: asked + 1 === ALERTS_A_DAY } : null };
    });
}

/** The words of the alert. */
function alertFor({ name, email, last }) {
    return {
        title: `${name || email || 'Someone'} wants to join`,
        body: [name && email, last && 'That’s the last alert today. More people may be on the list.'].filter(Boolean).join('. ') || 'Tap to answer',
        tag: 'access',
        data: { url: '/?open=needs' },
    };
}

/**
 * Everyone with an account who isn't on the list yet goes on it: in, and not a friend.
 * Someone still waiting from when people had to ask has been in since, too.
 */
async function listEveryone(db, auth, now) {
    const known = new Map((await db.collection('access').get()).docs.map((d) => [d.id, d.data().status]));
    let added = 0;
    for (let page; ;) {
        const { users, pageToken } = await auth.listUsers(1000, page);
        const missing = users.filter((u) => !known.has(u.uid) || known.get(u.uid) === 'waiting');
        for (let i = 0; i < missing.length; i += 50) {
            await Promise.all(missing.slice(i, i + 50).map((u) => {
                const joined = new Date(u.metadata?.creationTime || now);
                return accessRef(db, u.uid).set({ status: 'in', name: clip(u.displayName, 80), email: clip(u.email, 200), letInAt: now.toISOString(), joinedAt: joined.toISOString(), wasHere: true, friend: false });
            }));
        }
        added += missing.length;
        if (!pageToken) return added;
        page = pageToken;
    }
}
const asksFirst = async (db) => (await settingsRef(db).get()).data()?.askFirst === true;

/** Before Kevin looks at the list. While people have to ask, only who asked is on it. */
const catchUpPeople = async (db, auth, now = new Date()) => (await asksFirst(db) ? 0 : listEveryone(db, auth, now));

/**
 * Turn asking on or off. On: everyone who has an account now is let in first,
 * and only then does the door close, so nobody who was here gets locked out.
 * Someone who was told no stays out. Being here doesn't make them a friend.
 */
async function setAskFirst(db, auth, on, now = new Date()) {
    // Turned on twice: people waiting now were asked to wait, and nobody new slips in.
    const kept = on ? await catchUpPeople(db, auth, now) : 0;
    await settingsRef(db).set({ askFirst: on === true });
    return { askFirst: on === true, kept };
}

/**
 * Out, also someone who never had to ask. They show under "Turned down", where
 * they can be let back in. `letInAt` keeps their account and workouts: see clearTurnedDown.
 */
async function shutOut(db, auth, uid, now = new Date()) {
    const at = now.toISOString();
    const user = await auth.getUser(uid).catch((e) => { if (e.code !== 'auth/user-not-found') throw e; return null; });
    await db.runTransaction(async (tx) => {
        const own = await tx.get(accessRef(db, uid));
        tx.set(accessRef(db, uid), {
            ...(own.exists ? { letInAt: at, ...own.data() }
                : { name: clip(user?.displayName, 80), email: clip(user?.email, 200), letInAt: at, friend: false }),
            status: 'no', answeredAt: at, approver: false,
        });
    });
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

module.exports = { isIn, isFriend, isApprover, allApprovers, coachOnForStrangers, catchUpPeople, askToJoin, alertFor, setAskFirst, shutOut, clearTurnedDown, ASKS_A_DAY, ALERTS_A_DAY };

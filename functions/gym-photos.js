// Photos of machines at shared gyms, and what happens when somebody reports one - functions/gym-photos.js
//
// Server-only (not mirrored). shared-library.js decides who may share what and
// calls this. A photo is only ever read from the person's own account, and only
// the picture itself goes on: every note a camera leaves inside a file (place,
// time, phone) is cut out here too, whatever the phone sent.
//
//   users/{uid}/machinePhotos/{equipmentId}  their own: {thumb, full, at}. `at`: the saved gym they stood in.
//   sharedGyms/{gym}/photos/{machine}        the small one, for lists. Anyone let in reads it.
//   sharedGyms/{gym}/photosFull/{machine}    the big one
//   gymPhotos/{gym}__{machine}               whose it is, and where it stands. Only the owner reads these.
//                                            state: 'waiting' (nobody else has seen it yet) | 'shown' | 'reported' | 'refused'
//   gymPhotos/{gym}__{machine}__by__{uid}    who reported it
const PREFIX = 'data:image/jpeg;base64,';
const MOST = { thumb: 16 * 1024, full: 160 * 1024 }; // bytes of picture
const PHOTOS_A_DAY = 40;
const REPORTS_A_DAY = 10;

/** The same picture with nothing in the file but the picture, or null when it isn't a photo we can show. */
function onlyThePicture(dataUrl, most) {
    if (typeof dataUrl !== 'string' || !dataUrl.startsWith(PREFIX) || dataUrl.length > PREFIX.length + most * 1.4) return null;
    const file = Buffer.from(dataUrl.slice(PREFIX.length), 'base64');
    if (file.length < 100 || file.length > most || file[0] !== 0xFF || file[1] !== 0xD8) return null;
    const keep = [file.subarray(0, 2)];
    let i = 2;
    while (i + 4 <= file.length) {
        if (file[i] !== 0xFF) return null;
        const kind = file[i + 1];
        if (kind === 0xFF) { i += 1; continue; }
        if (kind === 0xDA) { // from here on it's the picture, up to its end mark
            const end = file.lastIndexOf(Buffer.from([0xFF, 0xD9]));
            if (end <= i) return null;
            keep.push(file.subarray(i, end + 2));
            return PREFIX + Buffer.concat(keep).toString('base64');
        }
        const next = i + 2 + file.readUInt16BE(i + 2);
        if (next <= i + 3 || next > file.length) return null;
        // E1 to EF and FE hold notes: where, when, which phone. The rest says how to draw it.
        if (!((kind >= 0xE1 && kind <= 0xEF) || kind === 0xFE)) keep.push(file.subarray(i, next));
        i = next;
    }
    return null;
}

function makeGymPhotos({ db, ownerUid, today }) {
    const records = () => db.collection('gymPhotos');
    const recordOf = (gymId, machineId) => records().doc(`${gymId}__${machineId}`);
    const seen = (gymId, machineId) => ['photos', 'photosFull'].map(c => db.collection('sharedGyms').doc(gymId).collection(c).doc(machineId));
    const doneToday = async (uid, report) => (await records().where('userId', '==', uid).where('on', '==', today()).get())
        .docs.filter(d => (d.data().report === true) === report).length;
    const hide = (tx, gymId, machineId) => seen(gymId, machineId).forEach(ref => tx.delete(ref));
    const show = (tx, gymId, machineId, { thumb, full }) => {
        const [small, big] = seen(gymId, machineId);
        tx.set(small, { thumb });
        tx.set(big, { full });
    };

    /**
     * The owner's own goes straight up. Anyone else's waits until the owner has looked.
     * @param {{uid, gymId, machineId, equipmentId, name, photo: {thumb, full}}} o - name: the machine's, for the owner's list
     * @param {(tx) => Promise<void>} still - throws once they stopped sharing
     * @returns {Promise<'shared'|'waiting'|'taken'|'refused'|'later'|'unfit'>} taken: another photo is there already, or waiting
     */
    async function put({ uid, gymId, machineId, equipmentId, name = '', photo }, still) {
        const picture = { thumb: onlyThePicture(photo.thumb, MOST.thumb), full: onlyThePicture(photo.full, MOST.full) };
        if (!picture.thumb || !picture.full) return 'unfit';
        if (uid !== ownerUid && await doneToday(uid, false) >= PHOTOS_A_DAY) return 'later';
        return db.runTransaction(async (tx) => {
            await still(tx);
            const ref = recordOf(gymId, machineId);
            const [there, now] = [await tx.get(ref), await tx.get(seen(gymId, machineId)[0])];
            const had = there.exists ? there.data() : null;
            if (had?.state === 'reported') return 'taken'; // it's being looked at
            if (had?.state === 'refused' && had.userId === uid) return 'refused';
            if ((now.exists || had?.state === 'waiting') && had?.userId !== uid) return 'taken';
            const record = { userId: uid, gymId, machineId, equipmentId, name, on: today() };
            if (uid === ownerUid) {
                tx.set(ref, { ...record, state: 'shown' });
                show(tx, gymId, machineId, picture);
                return 'shared';
            }
            hide(tx, gymId, machineId); // a new one of theirs, in place of the one that was up
            tx.set(ref, { ...record, state: 'waiting', picture });
            return 'waiting';
        });
    }

    /** Their photos, off every list. One that was reported stays marked, so taking it back isn't a way around that. */
    async function takeBack(uid, { gymId = null, equipmentId = null } = {}) {
        const theirs = (await records().where('userId', '==', uid).get()).docs.map(d => ({ ...d.data(), ref: d.ref }))
            .filter(r => !r.report && (!gymId || r.gymId === gymId) && (!equipmentId || r.equipmentId === equipmentId));
        for (const r of theirs) {
            await db.runTransaction(async (tx) => {
                const snap = await tx.get(r.ref);
                if (!snap.exists || snap.data().userId !== uid) return;
                const { picture: _picture, ...rest } = snap.data();
                if (['shown', 'waiting'].includes(rest.state)) { hide(tx, r.gymId, r.machineId); tx.delete(r.ref); } else tx.set(r.ref, { ...rest, state: 'refused' });
            });
        }
        return theirs.length;
    }

    /** Nobody sees it from this moment. The owner decides whether it comes back. Their own is deleted: nobody has to look first. */
    async function report(uid, gymId, machineId) {
        const own = (await recordOf(gymId, machineId).get()).data()?.userId === uid;
        if (!own && uid !== ownerUid && await doneToday(uid, true) >= REPORTS_A_DAY) return 'enough';
        return db.runTransaction(async (tx) => {
            const ref = recordOf(gymId, machineId);
            const [record, small, big] = [await tx.get(ref), ...await Promise.all(seen(gymId, machineId).map(r => tx.get(r)))];
            if (!small.exists) return 'gone';
            hide(tx, gymId, machineId);
            if (record.data()?.userId === uid) { tx.delete(ref); return 'deleted'; }
            tx.set(ref, { ...(record.exists ? record.data() : { gymId, machineId, on: today() }), state: 'reported', picture: { thumb: small.data().thumb, full: big.data()?.full || small.data().thumb } });
            tx.set(records().doc(`${gymId}__${machineId}__by__${uid}`), { userId: uid, gymId, machineId, report: true, on: today() });
            return 'hidden';
        });
    }

    /** Onto the list: back, by whoever reported it by mistake (uid), or by the owner (no uid), who also lets new ones in. */
    async function putBack(gymId, machineId, uid = null) {
        const by = uid && records().doc(`${gymId}__${machineId}__by__${uid}`);
        return db.runTransaction(async (tx) => {
            const ref = recordOf(gymId, machineId);
            const line = await tx.get(db.collection('sharedGyms').doc(gymId).collection('machines').doc(machineId));
            const snap = await tx.get(ref);
            if (by && !(await tx.get(by)).exists) return false;
            if (!(by ? ['reported'] : ['reported', 'waiting']).includes(snap.data()?.state) || !line.exists) return false;
            const { picture, ...rest } = snap.data();
            tx.set(ref, { ...rest, state: 'shown' });
            show(tx, gymId, machineId, picture);
            if (by) tx.delete(by);
            return true;
        });
    }

    /** The owner agrees it's a bad photo: the picture goes for good, and the same person can't add one there again. */
    async function refuse(gymId, machineId, uid = null) {
        await db.runTransaction(async (tx) => {
            const ref = recordOf(gymId, machineId);
            const snap = await tx.get(ref);
            if (!snap.exists || (uid && snap.data().userId !== uid)) return;
            const { picture: _picture, ...rest } = snap.data();
            hide(tx, gymId, machineId);
            tx.set(ref, { ...rest, state: 'refused' });
        });
    }

    const whose = async (gymId, machineId) => (await recordOf(gymId, machineId).get()).data()?.userId || null;
    const waiting = async () => (await records().where('state', '==', 'waiting').get()).docs.length;

    /** Everything this person put up goes for good, whatever state it's in. */
    async function refuseAll(uid) {
        const theirs = (await records().where('userId', '==', uid).get()).docs.map(d => d.data()).filter(r => !r.report);
        for (const r of theirs) await refuse(r.gymId, r.machineId, uid);
        return theirs.length;
    }

    /** A gym's list was taken off or cleared: its photos go with it. */
    async function dropGym(gymId) {
        for (const d of (await records().where('gymId', '==', gymId).get()).docs) {
            const { machineId, state, report: isReport } = d.data();
            if (!isReport) await Promise.all(seen(gymId, machineId).map(ref => ref.delete()));
            if (state !== 'refused') await d.ref.delete();
        }
    }

    return { put, takeBack, report, putBack, refuse, refuseAll, whose, waiting, dropGym, hide };
}

module.exports = { makeGymPhotos, onlyThePicture };

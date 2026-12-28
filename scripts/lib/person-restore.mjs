// The rules behind scripts/backups.mjs: reading one person's records out of a
// copy, deciding what goes back, and an undo file that keeps Firestore types.
// Kept apart from the script so tests can run it on a pretend database.

import { isDeepStrictEqual } from 'node:util';

// Never copied back: sign-ins to other services and phone addresses go stale,
// and an old one can break the working one. People reconnect instead.
// meta/sync is only a note to the phone, written fresh after a restore.
export const NEVER_RESTORED = ['integrations', 'push_subscriptions', 'device_tokens', 'meta'];

// Everybody's shared lists, outside users/.
export const SHARED_COLLECTIONS = ['exercises', 'exerciseGuides', 'workouts', 'equipmentCatalog'];

/** Every document in a collection and below it: Map(path → {data, createTime}). */
export async function readCollection(col, into = new Map()) {
    // listDocuments also names documents that hold nothing but collections.
    const refs = await col.listDocuments();
    for (let i = 0; i < refs.length; i += 300) {
        const snaps = await col.firestore.getAll(...refs.slice(i, i + 300));
        for (const s of snaps) if (s.exists) into.set(s.ref.path, { data: s.data(), createTime: s.createTime });
        await Promise.all(snaps.map((s) => readBelow(s.ref, into)));
    }
    return into;
}

async function readBelow(ref, into) {
    for (const sub of await ref.listCollections()) await readCollection(sub, into);
}

export async function readPerson(db, uid) {
    if (typeof uid !== 'string' || !uid.trim() || uid.includes('/')) throw new Error('Not a person id: ' + uid);
    const ref = db.doc(`users/${uid}`);
    const into = new Map();
    const snap = await ref.get();
    if (snap.exists) into.set(ref.path, { data: snap.data(), createTime: snap.createTime });
    await readBelow(ref, into);
    return into;
}

/** The collection a path belongs to, for counting: 'workouts', 'profile' for the person's own record. */
export function kindOf(path) {
    const parts = path.split('/');
    if (parts[0] !== 'users') return parts[0];
    return parts.length === 2 ? 'profile' : parts[2];
}

/** The same data under another person's id: paths, and fields that hold the id. */
export function moveTo(docs, fromUid, toUid) {
    if (fromUid === toUid) return docs;
    const swap = (v) => {
        if (v === fromUid) return toUid;
        if (Array.isArray(v)) return v.map(swap);
        if (isPlain(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)]));
        return v;
    };
    const head = `users/${fromUid}`;
    return new Map([...docs].map(([p, d]) => [`users/${toUid}${p.slice(head.length)}`, { ...d, data: swap(d.data) }]));
}

/**
 * What to write so the live records match the copy. Never deletes anything.
 * missing   in the copy, gone from live: always put back
 * changed   in both but different: put back only with overwrite
 * newer     only in live: always left alone
 */
export function planRestore(copy, live, { only = null, overwrite = false } = {}) {
    const plan = { missing: [], changed: [], newer: [], same: 0, skipped: [], writes: [] };
    for (const [path, { data }] of copy) {
        const kind = kindOf(path);
        if (only && !only.includes(kind)) continue;
        const now = live.get(path);
        if (now && isDeepStrictEqual(now.data, data)) { plan.same += 1; continue; }
        if (path.startsWith('users/') && NEVER_RESTORED.includes(kind)) { plan.skipped.push(path); continue; }
        (now ? plan.changed : plan.missing).push(path);
        if (!now || overwrite) plan.writes.push({ path, data, before: now ? now.data : null });
    }
    for (const path of live.keys()) {
        if (!copy.has(path) && !(only && !only.includes(kindOf(path)))) plan.newer.push(path);
    }
    return plan;
}

/** Live records that existed when the copy was taken but aren't in it. Should be none. */
export function lostInCopy(copy, live, takenMs) {
    return [...live].filter(([path, d]) => !copy.has(path) && d.createTime.toMillis() < takenMs).map(([path]) => path);
}

export function countByKind(paths) {
    const n = {};
    for (const p of paths) n[kindOf(p)] = (n[kindOf(p)] || 0) + 1;
    return Object.entries(n).sort().map(([k, v]) => `${k} ${v}`).join(', ');
}

const isPlain = (v) => v !== null && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype;
const isTimestamp = (v) => typeof v?.toMillis === 'function' && Number.isInteger(v.seconds);

// JSON turns a Firestore time into a plain object, and putting that back would
// not be a time any more. Any other special value stops the run up front.
export function pack(v) {
    if (isTimestamp(v)) return { $time: [v.seconds, v.nanoseconds] };
    if (Array.isArray(v)) return v.map(pack);
    if (isPlain(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, pack(x)]));
    if (v !== null && typeof v === 'object') throw new Error('A record holds a kind of value the undo file cannot keep.');
    if (typeof v === 'number' && !Number.isFinite(v)) return { $number: String(v) };
    return v;
}

export function unpack(v, Timestamp) {
    if (Array.isArray(v)) return v.map((x) => unpack(x, Timestamp));
    if (!isPlain(v)) return v;
    const keys = Object.keys(v);
    if (keys.length === 1 && keys[0] === '$time') return new Timestamp(...v.$time);
    if (keys.length === 1 && keys[0] === '$number') return Number(v.$number);
    // How plain JSON wrote a time in the older backups/ files.
    if (keys.length === 2 && Number.isInteger(v._seconds) && Number.isInteger(v._nanoseconds)) {
        return new Timestamp(v._seconds, v._nanoseconds);
    }
    return Object.fromEntries(keys.map((k) => [k, unpack(v[k], Timestamp)]));
}

/** Write in small groups. `null` data deletes, which only an undo ever asks for. */
export async function writeAll(db, writes) {
    // By size as well as count: one write request may hold at most 10 MB.
    let batch = db.batch(), count = 0, bytes = 0;
    for (const { path, data } of writes) {
        const size = data ? JSON.stringify(data).length : 0;
        if (count && (count >= 300 || bytes + size > 4_000_000)) {
            await batch.commit();
            batch = db.batch(); count = 0; bytes = 0;
        }
        if (data) batch.set(db.doc(path), data); else batch.delete(db.doc(path));
        count += 1; bytes += size;
    }
    if (count) await batch.commit();
}

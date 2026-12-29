// This phone's own copy of each workout — js/core/data/workout-copies.js
//
// Firestore keeps unsent saves on the device, but it writes them a moment
// later and in the background: a set ticked right before the phone closed the
// app was gone (Dec 2026). And a save replaces the whole workout, so an older
// copy sent late, or a second device, wiped sets the server already had.
//
// So every change is also put in localStorage before the tap is over, with a
// count of saves per open page (`savesBy`). Comparing two counts says whether
// one copy already holds the other or each has something the other lacks.
//
// PURE apart from localStorage — no Firebase, no DOM. workout-sync.js uses it.

const PREFIX = 'bigsurf-workout:';
const KEEP_SENT = 6;
const KEEP_SENT_MS = 14 * 24 * 60 * 60 * 1000;

// One id per page load, not per phone: two tabs share localStorage but not memory.
const PAGE_ID = Math.random().toString(36).slice(2, 8).padEnd(6, '0');

const clone = (x) => JSON.parse(JSON.stringify(x));
const storage = () => { try { return globalThis.localStorage || null; } catch { return null; } };
const keyFor = (uid, id) => `${PREFIX}${uid}:${id}`;

/** Where one save of this page is counted, for an update that leaves the other counts alone. */
export const saveCountField = `savesBy.${PAGE_ID}`;
export const saveCountOf = (doc) => doc?.savesBy?.[PAGE_ID] || 0;

/** One more save from this page. */
export function countSave(savesBy, page = PAGE_ID) {
    return { ...(savesBy || {}), [page]: ((savesBy || {})[page] || 0) + 1 };
}

/**
 * How copy `a` stands to copy `b`: 'same', 'newer' (a has all of b and more),
 * 'older', or 'both' (each has saves the other never saw).
 */
export function compareSaves(a, b) {
    const x = a?.savesBy || {};
    const y = b?.savesBy || {};
    let more = false;
    let less = false;
    for (const page of new Set([...Object.keys(x), ...Object.keys(y)])) {
        if ((x[page] || 0) > (y[page] || 0)) more = true;
        if ((x[page] || 0) < (y[page] || 0)) less = true;
    }
    if (more && less) return 'both';
    return more ? 'newer' : less ? 'older' : 'same';
}

function allSaves(a, b) {
    const out = { ...(a || {}) };
    for (const [page, n] of Object.entries(b || {})) out[page] = Math.max(out[page] || 0, n);
    return out;
}

const slotsOf = (doc) => {
    const seen = new Set([...Object.keys(doc?.exercises || {}), ...Object.keys(doc?.exerciseNames || {})]);
    return [...seen].map((k) => Number(k.split('_')[1])).filter(Number.isInteger).sort((a, b) => a - b);
};
const nameAt = (doc, i) => String(doc?.exerciseNames?.[`exercise_${i}`] || doc?.exercises?.[`exercise_${i}`]?.name
    || doc?.originalWorkout?.exercises?.[i]?.machine || '').trim().toLowerCase();
const ticked = (ex) => (ex?.sets || []).filter((s) => s?.completed).length;

/** How many sets are ticked in a workout. */
export function setsDone(doc) {
    return Object.values(doc?.exercises || {}).reduce((n, ex) => n + ticked(ex), 0);
}

/** What was done, for telling whether one copy has something another lacks. */
export function whatWasDone(doc) {
    const rows = slotsOf(doc).map((i) => {
        const sets = (doc.exercises?.[`exercise_${i}`]?.sets || []).filter((s) => s?.completed);
        return sets.length ? `${nameAt(doc, i)}:${sets.map((s) => `${s.reps}x${s.weight}`).join(',')}` : '';
    }).filter(Boolean).sort();
    return `${rows.join('|')}#${doc?.completedAt ? 'done' : ''}${doc?.cancelledAt ? 'cancelled' : ''}`;
}

function mergeSets(first, second) {
    const out = [];
    for (let i = 0; i < Math.max(first.length, second.length); i++) {
        out.push(first[i]?.completed ? first[i] : second[i]?.completed ? second[i] : first[i] || second[i]);
    }
    return out;
}

/**
 * One workout out of two copies: every set ticked in either is in it. Where
 * they disagree (the same set with other numbers, the order), the copy saved
 * last decides. Finished in one is finished.
 */
export function mergeWorkouts(a, b) {
    const [first, second] = String(a.lastUpdated || '') >= String(b.lastUpdated || '') ? [a, b] : [b, a];
    const out = clone(first);
    out.exercises = out.exercises || {};
    out.exerciseNames = out.exerciseNames || {};
    const rows = out.originalWorkout?.exercises;
    const taken = new Set();

    for (const i of slotsOf(second)) {
        const from = second.exercises?.[`exercise_${i}`];
        if (!ticked(from)) continue;
        const name = nameAt(second, i);
        const open = slotsOf(out).filter((j) => !taken.has(j) && nameAt(out, j) === name);
        let at = open.includes(i) ? i : open[0];
        const isNew = at === undefined;
        if (isNew) at = Math.max(rows?.length || 0, ...slotsOf(out).map((j) => j + 1), 0);
        taken.add(at);

        const key = `exercise_${at}`;
        const into = out.exercises[key];
        if (!ticked(into)) {
            // Nothing done there in the other copy: this one says which machine too.
            out.exercises[key] = clone(from);
            out.exerciseNames[key] = second.exerciseNames?.[`exercise_${i}`] || from.name || name;
            const row = second.originalWorkout?.exercises?.[i];
            if (rows && row) rows[at] = clone(row);
            const unit = second.exerciseUnits?.[i];
            if (unit) out.exerciseUnits = { ...(out.exerciseUnits || {}), [at]: unit };
        } else {
            into.sets = clone(mergeSets(into.sets, from.sets));
            into.completed = Boolean(into.completed || from.completed);
            if (!into.notes && from.notes) into.notes = from.notes;
        }
    }
    if (rows) out.totalExercises = rows.length;

    const finished = [first, second].find((d) => d.completedAt);
    const cancelled = [first, second].find((d) => d.cancelledAt);
    if (finished) {
        out.completedAt = finished.completedAt;
        if (finished.totalDuration != null) out.totalDuration = finished.totalDuration;
        delete out.currentExerciseIdx;
        // A finished workout only holds what was done.
        if (!first.completedAt || !second.completedAt) {
            for (const [key, ex] of Object.entries(out.exercises)) {
                ex.sets = (ex.sets || []).filter((s) => s?.completed);
                if (!ex.sets.length) delete out.exercises[key];
            }
        }
        if (cancelled) out.cancelledAt = null;
    } else if (cancelled) {
        const other = cancelled === first ? second : first;
        const wentOn = !other.cancelledAt && String(other.lastUpdated || '') > cancelled.cancelledAt && setsDone(other) > setsDone(cancelled);
        out.cancelledAt = wentOn ? null : cancelled.cancelledAt;
    }
    out.lastUpdated = first.lastUpdated;
    out.savesBy = allSaves(first.savesBy, second.savesBy);
    return out;
}

// ---- On the phone ---------------------------------------------------------

// What the phone wouldn't store, for as long as the page is open.
const unstored = new Map();

function read(key) {
    if (unstored.has(key)) return clone(unstored.get(key));
    try {
        const copy = JSON.parse(storage()?.getItem(key) || 'null');
        return copy?.doc?.workoutId ? copy : null;
    } catch { return null; }
}

function keysFor(uid) {
    const s = storage();
    const out = [];
    try {
        for (let i = 0; i < (s?.length || 0); i++) {
            const k = s.key(i);
            if (k?.startsWith(`${PREFIX}${uid}:`)) out.push(k);
        }
    } catch { /* storage blocked */ }
    for (const k of unstored.keys()) if (k.startsWith(`${PREFIX}${uid}:`) && !out.includes(k)) out.push(k);
    return out;
}

/** This phone's copies for one person, oldest first: { doc, sent, at }. */
export function copiesFor(uid) {
    return keysFor(uid).map(read).filter(Boolean).sort((a, b) => a.at - b.at);
}

let phoneIsFull = false;
/** Firestore couldn't store something on this phone (offline.js#onStorageFailure). */
export function setPhoneIsFull(full = true) { phoneIsFull = full; }

/** Workouts that exist only on this open page: closing the app would lose them. */
export function onlyOnThisPage(uid) {
    return Boolean(uid) && phoneIsFull && copiesFor(uid).some((c) => !c.sent);
}

export function copyOf(uid, id) {
    return read(keyFor(uid, id));
}

/** Old copies the server already has. One that wasn't sent is never dropped. */
function tidy(uid, keep, { now = Date.now(), most = KEEP_SENT } = {}) {
    const sent = copiesFor(uid).filter((c) => c.sent && c.doc.workoutId !== keep);
    sent.forEach((c, i) => {
        if (i < sent.length - most || now - c.at > KEEP_SENT_MS) dropCopy(uid, c.doc.workoutId);
    });
}

/**
 * Put a workout on the phone, now. Another tab's copy with sets this one
 * lacks is merged in, not replaced.
 * @returns {boolean} false when the phone wouldn't take it; then it's kept
 *   while the page is open, so it can still be sent
 */
export function keepCopy(uid, doc, { sent = false, now = Date.now() } = {}) {
    const s = storage();
    if (!uid || !doc?.workoutId) return false;
    const key = keyFor(uid, doc.workoutId);
    const old = read(key);
    const how = old ? compareSaves(old.doc, doc) : 'older';
    if (how === 'newer') return true;
    const both = how === 'both';
    const value = JSON.stringify({ doc: both ? mergeWorkouts(doc, old.doc) : doc, sent: sent && !both, at: now });
    const hold = () => { unstored.set(key, JSON.parse(value)); return false; };
    if (!s) return hold();
    try {
        s.setItem(key, value);
        unstored.delete(key);
        if (!old) tidy(uid, doc.workoutId, { now });
        return true;
    } catch {
        try {
            tidy(uid, doc.workoutId, { now, most: 0 }); // full: make room
            s.setItem(key, value);
            unstored.delete(key);
            return true;
        } catch { return hold(); }
    }
}

/** The server has this version. A newer copy on the phone stays unsent. */
export function markSent(uid, doc) {
    const copy = copyOf(uid, doc?.workoutId);
    if (!copy || copy.sent) return;
    const how = compareSaves(copy.doc, doc);
    if (how !== 'same' && how !== 'older') return;
    const key = keyFor(uid, doc.workoutId);
    if (unstored.has(key)) unstored.set(key, { ...copy, sent: true });
    else try { storage().setItem(key, JSON.stringify({ ...copy, sent: true })); } catch { /* it's sent anyway */ }
    globalThis.window?.dispatchEvent?.(new CustomEvent('bigsurf:workout-sent', { detail: { id: doc.workoutId } }));
}

/** Deleted on purpose: don't bring it back. */
export function dropCopy(uid, id) {
    unstored.delete(keyFor(uid, id));
    try { storage()?.removeItem(keyFor(uid, id)); } catch { /* storage blocked */ }
}

export function dropAllCopies(uid) {
    keysFor(uid).forEach((k) => { unstored.delete(k); try { storage().removeItem(k); } catch { /* storage blocked */ } });
}

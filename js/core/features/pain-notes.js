// What someone said hurts, and what's left out because of it.
//
// users/{uid}/plan/notes: { avoid: { names: [...] }, hurts: [{ name, date, score, nextDay?, warning? }] }
// Its own document, next to plan/current: these notes are true with or without
// a plan, and a plan document must not appear just because a shoulder hurt.
// The Sunday job reads both.

import { AppState } from '../utils/app-state.js';
import { makeSessionCache } from '../data/session-cache.js';

export const KEEP_HURTS = 20;
/** Ask about the next morning for this long; after that nobody remembers. */
export const ASK_DAYS = 21;

const _cache = makeSessionCache();
let _now = null; // { uid, notes }: the last read or write, for the lift screen, which can't wait
export function clearPainNotes() { _cache.clear(); _now = null; }

const lc = (s) => String(s || '').trim().toLowerCase();
const uid = () => AppState.currentUser?.uid || null;
// Loaded with the first read, so files that only look at what's in memory don't pull Firebase in.
async function store() {
    const { db, doc, getDoc, setDoc } = await import('../data/firebase-config.js');
    const ref = doc(db, 'users', uid(), 'plan', 'notes');
    return { read: () => getDoc(ref), write: (data) => setDoc(ref, data, { merge: true }) };
}
const EMPTY = { avoid: { names: [] }, hurts: [] };
const tidy = (d) => ({ avoid: { names: d?.avoid?.names || [] }, hurts: d?.hurts || [] });

export async function loadPainNotes() {
    if (!uid()) return EMPTY;
    try {
        const mine = uid();
        const notes = await _cache.get('notes', mine, async () => {
            const snap = await (await store()).read();
            return tidy(snap.exists() ? snap.data() : null);
        });
        if (uid() === mine) _now = { uid: mine, notes };
        return notes;
    } catch (e) {
        console.error('❌ Failed to load pain notes:', e);
        return EMPTY;
    }
}
/** What's in memory now, without waiting. */
export const painNotesNow = () => (_now && _now.uid === uid() ? _now.notes : EMPTY);

async function change(fn) {
    if (!uid()) return false;
    const { read, write } = await store();
    const snap = await read();
    const next = fn(tidy(snap.exists() ? snap.data() : null));
    await write({ ...next, lastUpdated: new Date().toISOString() });
    clearPainNotes();
    _now = { uid: uid(), notes: tidy(next) };
    return true;
}

/** Add what they said, newest first. `leaveOut` also stops it being picked again. */
export function noteHurt({ name, score, warning = false }, { leaveOut = false } = {}) {
    const date = AppState.getTodayDateString();
    return change((n) => ({
        avoid: { names: leaveOut && !n.avoid.names.some(x => lc(x) === lc(name)) ? [...n.avoid.names, name] : n.avoid.names },
        hurts: [{ name, date, score, ...(warning ? { warning: true } : {}) }, ...n.hurts.filter(h => !(lc(h.name) === lc(name) && h.date === date))].slice(0, KEEP_HURTS),
    }));
}

/** Undo: today's note goes, and so does leaving it out, unless it was left out before. */
export function forgetHurt(name, { allow = false } = {}) {
    const date = AppState.getTodayDateString();
    return change((n) => ({
        avoid: { names: allow ? n.avoid.names.filter(x => lc(x) !== lc(name)) : n.avoid.names },
        hurts: n.hurts.filter(h => !(lc(h.name) === lc(name) && h.date === date)),
    }));
}

/** "Allow again" on the Plan page. The coach can leave exercises out too, in plan/current. */
export async function allowAgain(name) {
    const ok = await change((n) => ({ ...n, avoid: { names: n.avoid.names.filter(x => lc(x) !== lc(name)) } }));
    const { loadPlan, savePlan } = await import('./plan.js');
    const plan = await loadPlan();
    const names = plan?.avoid?.names || [];
    if (names.some(x => lc(x) === lc(name))) await savePlan({ avoid: { ...plan.avoid, names: names.filter(x => lc(x) !== lc(name)) } });
    return ok;
}

/** The note to ask "was it worse the next morning?" about, the next time this exercise comes up. */
export function toAskAbout(notes, name, today) {
    const h = (notes?.hurts || []).find(x => lc(x.name) === lc(name));
    if (!h || h.nextDay !== undefined || h.warning || !(h.date < today)) return null;
    const ago = Math.round((new Date(`${today}T12:00:00`) - new Date(`${h.date}T12:00:00`)) / 86400000);
    return ago <= ASK_DAYS ? h : null;
}

export function answerNextDay(hurt, worse) {
    return change((n) => ({ ...n, hurts: n.hurts.map(h => (lc(h.name) === lc(hurt.name) && h.date === hurt.date ? { ...h, nextDay: worse === true } : h)) }));
}

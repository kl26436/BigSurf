// What this person agreed to: the terms, and the coach (Anthropic).
//
// users/{uid}/agreements/{id} = { kind: 'terms'|'coach', yes, version, at }.
// An answer is added, never changed (firestore.rules), and `at` is the server's
// time. The newest of a kind counts. functions/coach-yes.js reads the same list
// before anything goes to Anthropic.

import { AppState } from '../utils/app-state.js';
import { isOnline, NEEDS_CONNECTION_COPY } from './offline.js';
import { COACH_VERSION, termsVersion } from '../features/legal.js';

let _who = null;    // whose answers these are
let _known = {};    // kind → its newest answer, null when they were never asked, missing when that can't be read
let _reading = null;
let _saving = null;

// The bottom bar's button leads here, so the database comes in when it's needed.
const firestore = () => import('./firebase-config.js');

const uid = () => AppState.currentUser?.uid || null;
function mine() {
    if (_who !== uid()) { _who = uid(); _known = {}; _reading = null; _saving = null; }
    return _known;
}

/** One not sent yet has no time: it's the newest. */
const timeOf = ({ at }) => (at == null ? Infinity : typeof at.toMillis === 'function' ? at.toMillis() : Date.parse(at) || 0);

export function loadAgreements() {
    const known = mine();
    if (!_who) return Promise.resolve();
    _reading ||= (async () => {
        const who = _who;
        const { collection, db, getDocs } = await firestore();
        const snap = await getDocs(collection(db, 'users', who, 'agreements'));
        for (const kind of ['terms', 'coach']) {
            if (known[kind]) continue; // answered here while this was on its way
            const newest = snap.docs.map(d => d.data()).filter(a => a.kind === kind).sort((a, b) => timeOf(b) - timeOf(a))[0];
            if (newest) known[kind] = newest;
            else if (!snap.metadata?.fromCache) known[kind] = null;
        }
        // Without a connection an empty list only means this phone hasn't got it.
        if (!('coach' in known) || !('terms' in known)) _reading = null;
    })().catch((e) => {
        console.error('❌ Reading what they agreed to failed:', e);
        _reading = null;
    });
    return _reading;
}

/** true, false, null when they were never asked, undefined when it isn't known yet */
export function coachAnswer() {
    const a = mine().coach;
    return a ? a.yes === true : a;
}

/** Before anything goes to Anthropic. Only a yes that's known is one. */
export async function coachSaidYes() {
    mine();
    await _saving;
    if (coachAnswer() === undefined) await loadAgreements();
    return coachAnswer() === true;
}

function told() {
    try { document.dispatchEvent(new CustomEvent('bigsurf:coach-answer')); } catch { /* no DOM */ }
}

let _n = 0;
/** @returns {Promise<'synced'|'queued'>} */
async function add(kind, yes, version) {
    const who = uid();
    const { db, doc, serverTimestamp, setDoc } = await firestore();
    return setDoc(doc(db, 'users', who, 'agreements', `${kind}_${Date.now()}_${_n++}`), { kind, yes, version, at: serverTimestamp() });
}

/**
 * Turn the coach on or off. Off counts here at once. On counts once the server
 * has it, because the server checks too.
 * Throws with `said`, the words to show, when it couldn't be turned on.
 */
export function answerCoach(yes) {
    const known = mine();
    const saving = (async () => {
        if (!yes) {
            known.coach = { yes: false, version: COACH_VERSION };
            told();
            await add('coach', false, COACH_VERSION);
            return;
        }
        if (!isOnline()) throw Object.assign(new Error('offline'), { said: NEEDS_CONNECTION_COPY });
        if (await add('coach', true, COACH_VERSION) === 'queued') throw Object.assign(new Error('no answer'), { said: NEEDS_CONNECTION_COPY });
        known.coach = { yes: true, version: COACH_VERSION };
        told();
    })();
    _saving = saving.catch(() => {});
    return saving;
}

/** The server says it's off, so it was turned off on another phone. */
export function coachIsOff() {
    mine().coach = { yes: false };
    told();
}

/** The answer to the terms that hold now, null when they haven't agreed to those, undefined when it isn't known. */
export function termsAnswer(version = termsVersion()) {
    const a = mine().terms;
    if (a === undefined) return undefined;
    return a?.yes === true && a.version === version ? a : null;
}

export async function agreeToTerms() {
    const version = termsVersion();
    mine().terms = { yes: true, version, at: new Date().toISOString() };
    await add('terms', true, version);
}

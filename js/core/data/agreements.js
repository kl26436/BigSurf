// What this person agreed to: the terms, and the coach (Anthropic). And their age group.
//
// users/{uid}/agreements/{id} = { kind: 'terms'|'coach', yes, version, at }.
// An answer is added, never changed (firestore.rules), and `at` is the server's
// time. The newest of a kind counts. functions/coach-yes.js reads the same list
// before anything goes to Anthropic.
//
// users/{uid}/agreements/age = { kind: 'age', group: 'adult'|'teen'|'under', turns18? }
// is written by the server only (functions/age.js). Under 18 there is no coach.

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
        for (const kind of ['terms', 'coach', 'age']) {
            if (known[kind]) continue; // answered here while this was on its way
            const newest = snap.docs.map(d => d.data()).filter(a => a.kind === kind).sort((a, b) => timeOf(b) - timeOf(a))[0];
            if (newest) known[kind] = newest;
            else if (!snap.metadata?.fromCache) known[kind] = null;
        }
        if (known.age) remember(known.age);
        // Without a connection an empty list only means this phone hasn't got it.
        if (!('coach' in known) || !('terms' in known) || !('age' in known)) _reading = null;
    })().catch((e) => {
        console.error('❌ Reading what they agreed to failed:', e);
        _reading = null;
    });
    return _reading;
}

// ---- Age --------------------------------------------------------------------

/** Their group on this phone, so the Coach button isn't there for a moment at every start. */
const AGE = 'bigsurf-age';
const remembered = () => { try { const a = JSON.parse(localStorage.getItem(AGE)); return a?.uid === uid() ? a : undefined; } catch { return undefined; } };
function remember({ group, turns18 = null }) {
    try { localStorage.setItem(AGE, JSON.stringify({ uid: uid(), group, turns18 })); } catch { /* read again next time */ }
    told();
}

/** { group, turns18 }, null when they were never asked, undefined when it isn't known. */
export function ageAnswer() {
    const { age } = mine();
    return age === undefined ? remembered() : age;
}

/** Adults only. Not known yet counts as yes: the server checks before anything is sent. */
export const coachIsForMe = () => !['teen', 'under'].includes(ageAnswer()?.group);

/** 'April 2028': the coach opens the month after they turn 18. '' when that isn't known. */
export function coachOpens() {
    const [y, m] = String(ageAnswer()?.turns18 || '').split('-').map(Number);
    return m ? new Date(y, m, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' }) : '';
}

/**
 * The server works out the group. With nothing given it only looks again.
 * @param {{year?: number, month?: number, apple?: 'adult'|'teen'|'under'}} said
 * @returns {Promise<{group: string, turns18: string|null, erased: boolean}>}
 */
export async function saveAge(said = {}) {
    const known = mine();
    const { functions, httpsCallable } = await firestore();
    const { data } = await httpsCallable(functions, 'setAge')(said);
    known.age = { group: data.group, turns18: data.turns18 };
    if (!data.erased) remember(known.age);
    return data;
}

// ---- The coach --------------------------------------------------------------

/** true, false, null when they were never asked, undefined when it isn't known yet. Under 18 it's always no. */
export function coachAnswer() {
    if (!coachIsForMe()) return false;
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

/** 16 and 17 have their own wording. */
const myVersion = () => termsVersion(undefined, { teen: ageAnswer()?.group === 'teen' });

/** Someone who was here before, whatever version they agreed to. */
export const agreedBefore = () => mine().terms?.yes === true;

/** Did they last agree as a teen? */
export const agreedAsTeen = () => String(mine().terms?.version).startsWith('teen-');

/** The answer to the terms that hold now, null when they haven't agreed to those, undefined when it isn't known. */
export function termsAnswer(version = myVersion()) {
    const a = mine().terms;
    if (a === undefined) return undefined;
    return a?.yes === true && a.version === version ? a : null;
}

export async function agreeToTerms() {
    const version = myVersion();
    mine().terms = { yes: true, version, at: new Date().toISOString() };
    await add('terms', true, version);
}

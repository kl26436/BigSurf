// Problem reports — what gets sent when someone taps "Report a problem".
//
// Data only; the sheet and the list are ui/problem-report-ui.js. To take the
// whole feature out, set Config.PROBLEM_REPORTS_ENABLED to false.
//
// A report is one doc in the top-level `errorLogs` collection, because its
// rules already say what a report needs: anyone signed in can add one, only
// the admin can read or delete them. Pictures travel inside the doc, so a
// report sent with no signal queues like a logged set does.
//
// A report has `sentAt` and NO `timestamp`, on purpose: the error log reads
// and trims by `orderBy('timestamp')`, which skips docs without the field, so
// a flood of errors can't push a report out.

import { AppState } from '../utils/app-state.js';
import { getAppContext, getErrorLog } from '../utils/error-handler.js';
import { Config } from '../utils/config.js';
import { buildLabel } from '../utils/app-update.js';

export const REPORT_KIND = 'problem-report';
export const MAX_SHOTS = 3;

const MAX_TEXT = 4000;
const MAX_SCREEN_TEXT = 3000;
// Firestore's limit is 1 MiB a doc: three of these leave room for the words.
const MAX_SHOT_CHARS = 300_000;
const MAX_TAPS = 15;

// Health and chat pages: their words stay on the phone. A screenshot of one
// is still the person's own choice.
const PRIVATE_SCREENS = new Set([
    'profile-section', 'composition-detail-section', 'body-measurements-entry-section',
    'dexa-upload-section', 'dexa-history-section', 'dexa-detail-section',
]);

const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// ---- The last few taps ------------------------------------------------------
// "It did something odd" is hard to act on; the buttons pressed just before
// usually say what happened. Labels only, never what was typed, and nothing
// leaves the phone unless a report is sent.

const taps = [];

export function noteTap(target, now = new Date()) {
    const el = target?.closest?.('button, a, [onclick], [role="button"], input, select, textarea');
    if (!el || el.closest('#problem-report-sheet') || /openProblemReport/.test(el.getAttribute('onclick') || '')) return;
    const typed = el.matches('input, select, textarea');
    // What they and the coach said stays on the phone.
    const label = el.closest('.coach-panel__past, .coach-panel__log, .coach-panel__asks') ? 'Something in the coach' : squash(el.getAttribute('aria-label') || (typed ? el.placeholder || el.type || el.tagName : el.textContent)).slice(0, 60);
    if (!label) return;
    taps.push({ at: now.toISOString(), label });
    if (taps.length > MAX_TAPS) taps.shift();
}

export function startTapTrail() {
    document.addEventListener('click', (e) => noteTap(e.target), { capture: true, passive: true });
}

// ---- The screen -------------------------------------------------------------

/** The words on a page, with the numbers sitting in its fields. */
export function screenText(section) {
    if (!section || PRIVATE_SCREENS.has(section.id)) return null;
    const fields = [...section.querySelectorAll('input, select, textarea')]
        .filter((el) => el.type !== 'file' && (el.value || el.placeholder))
        // A set not filled in yet shows its suggestion, which is the placeholder.
        .map((el) => `${squash(el.getAttribute('aria-label') || 'Field')}: ${el.value ? squash(el.value) : `(${squash(el.placeholder)})`}`);
    const words = String(section.innerText ?? section.textContent ?? '').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
    return [words, ...fields].join('\n').slice(0, MAX_SCREEN_TEXT) || null;
}

/** What the app knows at the moment someone taps Report, before the sheet covers it. */
export function captureMoment(sectionId) {
    const section = sectionId ? document.getElementById(sectionId) : null;
    const exercise = squash(section?.querySelector('.aw-hero__title')?.textContent);
    return {
        screen: sectionId || null,
        screenText: screenText(section),
        context: { ...getAppContext(), activePage: sectionId || null, ...(exercise && { focusedExercise: exercise }) },
        taps: [...taps],
        recentErrors: getErrorLog().filter((e) => e.severity !== 'info').slice(0, 5)
            .map(({ timestamp, message, source, stack }) => ({ timestamp, message, source, stack: stack ? String(stack).slice(0, 600) : null })),
    };
}

// ---- Pictures ---------------------------------------------------------------

/** A picture from the phone as a JPEG small enough to travel in the report. */
export async function shrinkShot(file) {
    const bitmap = await createImageBitmap(file);
    try {
        for (const [side, quality] of [[1400, 0.75], [1200, 0.6], [900, 0.5], [600, 0.4]]) {
            const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(bitmap.width * scale);
            canvas.height = Math.round(bitmap.height * scale);
            canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
            const url = canvas.toDataURL('image/jpeg', quality);
            if (url.length <= MAX_SHOT_CHARS) return url;
        }
    } finally {
        bitmap.close?.();
    }
    throw new Error('Picture too large to send');
}

export const isShot = (s) => typeof s === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(s);

// ---- Sending and reading ----------------------------------------------------

export function buildReport({ text, shots = [], moment = {} }, now = new Date()) {
    const user = AppState.currentUser;
    // The JSON trip drops undefined, which Firestore refuses.
    return JSON.parse(JSON.stringify({
        kind: REPORT_KIND,
        userId: user.uid,
        userEmail: user.email || null,
        userName: user.displayName || null,
        sentAt: now.toISOString(),
        text: String(text || '').trim().slice(0, MAX_TEXT),
        shots: shots.slice(0, MAX_SHOTS),
        build: buildLabel() || null,
        userAgent: navigator.userAgent,
        display: {
            width: window.innerWidth,
            height: window.innerHeight,
            homeScreenApp: !!window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true,
        },
        ...moment,
        // On the owner's "Needs you" list until they tap Done. Their own aren't: they wrote them.
        ...(user.uid === Config.ADMIN_UID ? {} : { open: true }),
    }));
}

/** @returns {Promise<'synced'|'queued'>} 'queued' = on the phone, goes out with the next signal. */
export async function sendReport(draft) {
    const { db, doc, setDoc } = await import('../data/firebase-config.js');
    const report = buildReport(draft);
    const id = `report_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    return setDoc(doc(db, 'errorLogs', id), report);
}

/** Every report, newest first. The rules answer only the admin. */
export async function loadReports() {
    const { db, collection, query, where, getDocs } = await import('../data/firebase-config.js');
    const snap = await getDocs(query(collection(db, 'errorLogs'), where('kind', '==', REPORT_KIND)));
    return snap.docs.map((d) => ({ ...d.data(), id: d.id }))
        .sort((a, b) => String(b.sentAt).localeCompare(String(a.sentAt)));
}

export async function deleteReport(id) {
    const { db, doc, deleteDoc } = await import('../data/firebase-config.js');
    return deleteDoc(doc(db, 'errorLogs', id));
}

/** Done with it, or not after all. The report stays under All reports. */
export async function setReportOpen(id, open) {
    const { db, doc, updateDoc } = await import('../data/firebase-config.js');
    return updateDoc(doc(db, 'errorLogs', id), { open });
}

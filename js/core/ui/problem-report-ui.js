// Report a problem — the sheet anyone can send from, and Kevin's list of what
// came in. What a report holds is features/problem-reports.js.
//
// Doors: the megaphone at the top of the lift screen, the first row of More
// everywhere else, and Report in the error log.

import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { isTheOwner } from '../data/needs-you.js';
import { formatRelative } from '../utils/date-helpers.js';
import { escapeHtml, escapeAttr, escapeJsArg, showNotification } from './ui-helpers.js';
import { confirmSheet } from './confirm-sheet.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { once } from './busy.js';
import { getCurrentView } from './navigation.js';
import {
    MAX_SHOTS, captureMoment, shrinkShot, sendReport, loadReports, deleteReport, isShot,
} from '../features/problem-reports.js';

const SHEET_ID = 'problem-report-sheet';
const LIST_ID = 'problem-reports-list';
const ONE_ID = 'problem-report-one';

/** Only this account's database access can read reports (firestore.rules). */
export const canReadReports = isTheOwner;

// ===================================================================
// SENDING
// ===================================================================

// What's typed and attached survives a swipe-down: opening the sheet again
// brings it back. Cleared only once it's on its way.
let draft = { text: '', shots: [], moment: null };

/** @param {string} [about] - starts the report off, unless one is already being written */
export function openProblemReport(about = '') {
    if (!Config.PROBLEM_REPORTS_ENABLED) return;
    if (!AppState.currentUser) {
        showNotification('Sign in first', 'info');
        return;
    }
    if (about && !draft.text) draft.text = about;
    draft.moment = captureMoment(getCurrentView());
    const sheet = openSheet({
        id: SHEET_ID,
        title: 'Report a problem or idea',
        bodyHTML: `
            <textarea id="problem-report-text" class="field-input problem-report__text" rows="4" maxlength="4000"
                      aria-label="What happened, or what would be better?"
                      placeholder="What happened, or what would be better?">${escapeHtml(draft.text)}</textarea>
            <div class="problem-report__shots" id="problem-report-shots"></div>
            <p class="problem-report__note">Goes privately to the maker of Big Surf Fit, with the screen you're on, your last few taps and your phone type.</p>
        `,
        actions: [
            { label: 'Close', onClick: 'closeProblemReport()' },
            { label: 'Send', onClick: 'sendProblemReport()', primary: true },
        ],
    });
    const box = sheet.body.querySelector('textarea');
    box.addEventListener('input', () => { draft.text = box.value; });
    box.addEventListener('paste', (e) => {
        const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
        if (files.length) { e.preventDefault(); addShots(files); }
    });
    paintShots();
    box.focus(); // still inside the tap, so the keyboard comes up
}

export function closeProblemReport() {
    closeSheet(SHEET_ID);
}

function paintShots() {
    const el = document.getElementById('problem-report-shots');
    if (!el) return;
    el.innerHTML = draft.shots.map((s, i) => `
        <div class="problem-report__shot">
            <img src="${escapeAttr(s)}" alt="Screenshot ${i + 1}">
            <button type="button" class="problem-report__remove" onclick="removeProblemShot(${i})" aria-label="Remove screenshot ${i + 1}"><i class="fas fa-times" aria-hidden="true"></i></button>
        </div>`).join('') + (draft.shots.length < MAX_SHOTS ? `
        <button type="button" class="btn btn-secondary problem-report__add" onclick="pickProblemShot()">
            <i class="fas fa-image" aria-hidden="true"></i> ${draft.shots.length ? 'Add another' : 'Add a screenshot'}
        </button>` : '');
}

export function pickProblemShot() {
    // A fresh input each time: iOS won't fire change twice for the same file.
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.className = 'hidden';
    input.addEventListener('change', () => {
        addShots([...(input.files || [])]);
        input.remove();
    });
    input.addEventListener('cancel', () => input.remove());
    document.body.appendChild(input);
    input.click();
}

export async function addShots(files) {
    for (const file of files) {
        if (draft.shots.length >= MAX_SHOTS) {
            showNotification(`Up to ${MAX_SHOTS} screenshots per report`, 'info');
            break;
        }
        try {
            const shot = await shrinkShot(file);
            if (draft.shots.length < MAX_SHOTS) draft.shots.push(shot);
        } catch (e) {
            console.error('❌ Report picture failed:', e);
            showNotification("Couldn't add that picture", 'error');
        }
        paintShots();
    }
}

export function removeProblemShot(i) {
    draft.shots.splice(i, 1);
    paintShots();
}

export function sendProblemReport() {
    return once('problem-report', async () => {
        const sending = draft;
        if (!sending.text.trim() && !sending.shots.length) {
            showNotification('Add a few words or a screenshot', 'info');
            document.getElementById('problem-report-text')?.focus();
            return;
        }
        // Off the screen at once: nobody waits for signal between sets.
        draft = { text: '', shots: [], moment: null };
        closeProblemReport();
        try {
            const result = await sendReport(sending);
            showNotification(result === 'queued' ? "Saved, sends when you're back online" : 'Report sent, thank you', 'success');
        } catch (e) {
            console.error('❌ Report failed to send:', e);
            // Put it back, unless a new one was started meanwhile.
            if (!draft.text && !draft.shots.length) draft = sending;
            showNotification("Couldn't send your report", 'error', undefined, { label: 'Try again', onClick: openProblemReport });
        }
    });
}

// ===================================================================
// READING (admin account only)
// ===================================================================

let reports = [];

export async function openProblemReports() {
    if (!canReadReports()) return;
    openSheet({ id: LIST_ID, title: 'Reports', size: 'full', bodyHTML: '<p class="problem-report__note">Loading reports…</p>' });
    try {
        reports = await loadReports();
        paintReports();
    } catch (e) {
        console.error('❌ Loading reports failed:', e);
        sheetById(LIST_ID)?.setBody('<p class="problem-report__note">Couldn\'t load the reports. Close this and try again.</p>');
    }
}

function paintReports() {
    sheetById(LIST_ID)?.setBody(reports.length
        ? reports.map(reportCard).join('')
        : '<p class="problem-report__note">No reports yet. They show up here when someone sends one.</p>');
}

/** One report with everything in it, from "Needs you". */
export function openOneReport(r) {
    openSheet({ id: ONE_ID, title: 'Report', size: 'full', bodyHTML: reportCard(r, false) });
}

/** "Lift screen · Bench Press · Chest day", or the page's name. */
export function whereLine(r) {
    const c = r.context || {};
    if (r.screen === 'active-workout') {
        return ['Lift screen', c.focusedExercise, c.workoutType]
            .filter(Boolean).join(' · ');
    }
    const page = String(r.screen || '').replace(/-section$/, '').replace(/-/g, ' ');
    const name = page ? page[0].toUpperCase() + page.slice(1) : 'Unknown page';
    return c.workoutType ? `${name} · during ${c.workoutType}` : name;
}

// Anyone signed in can write one of these, so every field is escaped and only
// real JPEG data is shown.
function reportCard(r, canDelete = true) {
    const details = [
        r.build && `Build ${r.build}`,
        r.display && `${r.display.width}×${r.display.height}${r.display.homeScreenApp ? ', home screen app' : ', browser'}`,
        r.userAgent,
        r.context?.online === false && 'Offline when reported',
        r.taps?.length && `Last taps:\n${r.taps.map((t) => `  ${t.label}`).join('\n')}`,
        r.recentErrors?.length && `Recent errors:\n${r.recentErrors.map((e) => `  ${e.message}`).join('\n')}`,
        r.screenText && `On the screen:\n${r.screenText}`,
    ].filter(Boolean).join('\n\n');
    return `
        <article class="problem-report__card">
            <div class="problem-report__meta">${escapeHtml(r.userName || r.userEmail || 'Someone')} · ${escapeHtml(formatRelative(r.sentAt))}</div>
            ${r.text ? `<p class="problem-report__words">${escapeHtml(r.text)}</p>` : ''}
            <div class="problem-report__meta">${escapeHtml(whereLine(r))}</div>
            ${(Array.isArray(r.shots) ? r.shots : []).filter(isShot).map((s) => `<img class="problem-report__full" src="${escapeAttr(s)}" alt="Screenshot sent with this report">`).join('')}
            <details class="problem-report__details"><summary>Details</summary><pre>${escapeHtml(details)}</pre></details>
            ${canDelete ? `<button type="button" class="btn-text btn-danger" onclick="removeProblemReport('${escapeJsArg(r.id)}')">Delete report</button>` : ''}
        </article>`;
}

export function removeProblemReport(id) {
    return once(`problem-report-delete-${id}`, async () => {
        const ok = await confirmSheet({
            title: 'Delete this report?',
            message: "Its screenshots go too. This can't be undone.",
            confirmLabel: 'Delete report',
            cancelLabel: 'Keep report',
            destructive: true,
        });
        if (!ok) return;
        try {
            await deleteReport(id);
            reports = reports.filter((r) => r.id !== id);
            paintReports();
        } catch (e) {
            console.error('❌ Deleting a report failed:', e);
            showNotification("Couldn't delete the report", 'error');
        }
    });
}

if (typeof window !== 'undefined') {
    window.openProblemReport = openProblemReport;
    window.openProblemReports = openProblemReports;
    window.closeProblemReport = closeProblemReport;
    window.sendProblemReport = sendProblemReport;
    window.pickProblemShot = pickProblemShot;
    window.removeProblemShot = removeProblemShot;
    window.removeProblemReport = removeProblemReport;
}

// Check your log — More, "Check your log". Lists what looks like a slip and
// offers the fix that already exists for it: the History editor, or moving a
// machine's workouts to another exercise. Nothing changes by opening it.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, showNotification } from './ui-helpers.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { formatDateShort } from '../utils/date-helpers.js';
import { loadAllWorkouts } from '../data/data-manager.js';
import { findLogProblems } from '../features/log-check.js';
import { confirmPair, isMachine, machineQuestion, weightQuestion } from '../workout/right-machine-ui.js';

const SHEET_ID = 'log-check';
const ASK_ID = 'log-check-fix';
let problems = [];
const skipped = new Set(); // until the page is opened again

const docOf = (p) => (AppState._cachedEquipment || []).find((e) => e.id === p.equipmentId) || null;
const times = (n) => `${n} workout${n === 1 ? '' : 's'}`;

/** One card's words. Pure but for the machine it's handed. */
export function describeProblem(p, doc, library = []) {
    if (p.kind === 'pair') {
        const why = machineQuestion({ exercise: p.exercise, doc, library })?.message || '';
        return {
            tag: "Machine and exercise don't match",
            title: `${p.exercise} on ${p.machine}`,
            detail: `${why} ${times(p.count)}, last on ${formatDateShort(p.date)}.`.trim(),
        };
    }
    if (p.kind === 'weight') {
        return {
            tag: 'Unusual weight',
            title: `${p.exercise}, ${formatDateShort(p.date)}`,
            detail: weightQuestion(p.problem, { onMachine: isMachine(doc) }),
        };
    }
    return {
        tag: 'Same machine twice',
        title: p.twins.map((t) => t.name).join(' and '),
        detail: `Used in ${p.twins.map((t) => t.count).join(' and ')} workouts.`,
    };
}

function cardHTML(p) {
    const { tag, title, detail } = describeProblem(p, docOf(p), AppState.exerciseDatabase || []);
    return `
        <div class="log-check__card" data-key="${escapeHtml(p.key)}">
            <div class="log-check__tag">${escapeHtml(tag)}</div>
            <div class="log-check__title">${escapeHtml(title)}</div>
            <div class="log-check__detail">${escapeHtml(detail)}</div>
            <div class="log-check__actions">
                ${p.kind === 'twice' ? '' : '<button type="button" class="btn btn-sm btn-primary" data-do="fix">Fix</button>'}
                <button type="button" class="btn btn-sm btn-ghost" data-do="right">It's right</button>
                <button type="button" class="btn btn-sm btn-ghost" data-do="skip">Skip</button>
            </div>
        </div>`;
}

function bodyHTML() {
    const left = problems.filter((p) => !skipped.has(p.key));
    if (!left.length) return '<p class="log-check__intro">Nothing looks unusual.</p>';
    return `<p class="log-check__intro">These look unusual. Nothing changes unless you fix it.</p>${left.map(cardHTML).join('')}`;
}

const redraw = () => sheetById(SHEET_ID)?.setBody(bodyHTML());

export async function openLogCheck() {
    skipped.clear();
    problems = [];
    const sheet = openSheet({
        id: SHEET_ID, title: 'Check your log', size: 'full', bodyClass: 'log-check',
        bodyHTML: '<p class="log-check__intro">Looking through your workouts…</p>',
        actions: [{ label: 'Close', onClick: 'closeLogCheck()' }],
    });
    sheet.body.addEventListener('click', onTap);
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        const [workouts, equipment] = await Promise.all([
            loadAllWorkouts(AppState, { throwOnError: true }),
            new FirebaseWorkoutManager(AppState).getUserEquipment(),
        ]);
        AppState._cachedEquipment = equipment;
        problems = findLogProblems({
            workouts, equipment, library: AppState.exerciseDatabase || [], answers: AppState.settings?.logCheckAnswers || [],
        });
        redraw();
    } catch (e) {
        console.error('Check your log failed:', e);
        sheetById(SHEET_ID)?.setBody('<p class="log-check__intro">Couldn\'t read your workouts. Close this and try again.</p>');
    }
}

export function closeLogCheck() {
    closeSheet(SHEET_ID);
}

async function onTap(e) {
    const what = e.target.closest('[data-do]')?.dataset.do;
    const key = e.target.closest('[data-key]')?.dataset.key;
    const p = problems.find((x) => x.key === key);
    if (!what || !p) return;
    if (what === 'fix') { p.kind === 'pair' ? askWhichIsWrong(p) : editWorkout(p); return; }
    skipped.add(p.key);
    redraw();
    if (what !== 'right') return;
    try {
        if (p.kind === 'pair') await confirmPair(docOf(p), p.exercise);
        else {
            const { updateSetting } = await import('./settings-ui.js');
            updateSetting('logCheckAnswers', [...new Set([...(AppState.settings?.logCheckAnswers || []), p.key])].slice(-300));
        }
    } catch (err) {
        console.error('Saving the answer failed:', err);
        showNotification("Couldn't save that. Try again", 'error');
        skipped.delete(p.key);
        redraw();
    }
}

/** A machine or a set: open that workout ready to edit. */
async function editWorkout(p) {
    closeSheet(SHEET_ID, { immediate: true });
    await window.viewWorkout?.(p.docId);
    await window.enterHistoricalEditMode?.(p.docId);
}

function askWhichIsWrong(p) {
    const sheet = openSheet({
        id: ASK_ID, title: "What's wrong?", subtitle: `${p.exercise} on ${p.machine}`, bodyClass: 'right-machine',
        bodyHTML: `
            <button type="button" class="btn btn-primary btn-block" data-do="exercise">The exercise</button>
            <p class="right-machine__why">Moves all ${times(p.count)} to another exercise. The machine stays.</p>
            <button type="button" class="btn btn-block" data-do="machine">The machine</button>
            <p class="right-machine__why">Opens ${p.count > 1 ? 'the latest one' : 'that workout'} so you can pick another machine.</p>`,
    });
    sheet.body.addEventListener('click', (e) => {
        const what = e.target.closest('[data-do]')?.dataset.do;
        if (!what) return;
        closeSheet(ASK_ID, { immediate: true });
        if (what === 'machine') { editWorkout(p); return; }
        closeSheet(SHEET_ID, { immediate: true });
        window.showReassignEquipment?.({ equipment: docOf(p), exercise: p.exercise });
    });
}

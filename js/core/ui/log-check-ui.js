// Check your log — History offers it when something looks off. Lists what looks like a slip and
// offers the fix that already exists for it: the History editor, the saved
// workout, moving a machine's workouts to another exercise, or taking away a
// machine nobody used. Nothing changes by opening it.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, showNotification } from './ui-helpers.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { confirmSheet } from './confirm-sheet.js';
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
            tag: p.problem.why === 'reps' ? 'Unusual reps' : 'Unusual weight',
            title: `${p.exercise}, ${formatDateShort(p.date)}`,
            detail: weightQuestion(p.problem, { onMachine: isMachine(doc), later: true }),
        };
    }
    if (p.kind === 'name') {
        return {
            tag: p.to ? 'Two names for one exercise' : 'Named after a machine',
            title: p.exercise,
            detail: `${p.to ? `The same as ${p.to}?` : 'Its workouts belong to an exercise.'} ${times(p.count)}${doc ? ` on ${doc.name}` : ''}, last on ${formatDateShort(p.date)}.`,
        };
    }
    if (p.kind === 'gone') {
        return {
            tag: "Machine isn't on your list", title: `${p.exercise} on ${p.machine}`,
            detail: `${times(p.count)}, last on ${formatDateShort(p.date)}.`,
        };
    }
    if (p.kind === 'plan') {
        return { tag: 'Saved workout has an old machine', title: p.workout || 'Saved workout', detail: `${p.exercise} is on ${p.machine}, which isn't on your list.` };
    }
    if (p.kind === 'gym') {
        return { tag: 'Is it at this gym?', title: `${p.machine} at ${p.gym}`, detail: `You've never used it there. ${times(p.count)} at ${p.usedAt}.` };
    }
    if (p.kind === 'blank') {
        return { tag: 'Machine without a name', title: p.machine || 'No name', detail: p.count ? `Used in ${times(p.count)}.` : 'Never used.' };
    }
    return {
        tag: 'Same machine twice',
        title: p.twins.map((t) => t.name).join(' and '),
        detail: `Used in ${p.twins.map((t) => t.count).join(' and ')} workouts.`,
    };
}

/** What the first button does, or null when there's nothing to offer. Pure. */
export function fixLabel(p) {
    if (p.spare) return p.twins ? 'Remove the unused one' : 'Remove it';
    if (p.kind === 'twice') return null;
    if (p.kind === 'gym') return 'Take it off this gym';
    if (p.kind === 'name' && p.to && p.equipmentId) return `Move to ${p.to}`;
    return p.kind === 'blank' ? 'Name it' : 'Fix';
}

function cardHTML(p) {
    const { tag, title, detail } = describeProblem(p, docOf(p), AppState.exerciseDatabase || []);
    return `
        <div class="log-check__card" data-key="${escapeHtml(p.key)}">
            <div class="log-check__tag">${escapeHtml(tag)}</div>
            <div class="log-check__title">${escapeHtml(title)}</div>
            <div class="log-check__detail">${escapeHtml(detail)}</div>
            <div class="log-check__actions">
                ${fixLabel(p) ? `<button type="button" class="btn btn-sm btn-primary" data-do="fix">${escapeHtml(fixLabel(p))}</button>` : ''}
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

/**
 * What looks off. History asks first, for its one row, and goes by the machines
 * the app already has; opening the page reads them again.
 */
export async function logProblems({ fresh = false } = {}) {
    const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
    const mgr = new FirebaseWorkoutManager(AppState);
    const known = !fresh && AppState._cachedEquipment?.length && AppState.workoutPlans?.length;
    const [workouts, equipment, templates] = await Promise.all([
        loadAllWorkouts(AppState, { throwOnError: true }),
        known ? AppState._cachedEquipment : mgr.getUserEquipment(),
        known ? AppState.workoutPlans : mgr.getUserWorkoutTemplates(),
    ]);
    AppState._cachedEquipment = equipment;
    return findLogProblems({ workouts, equipment, templates, library: AppState.exerciseDatabase || [], answers: AppState.settings?.logCheckAnswers || [] });
}

export async function openLogCheck() {
    skipped.clear();
    problems = [];
    const sheet = openSheet({
        id: SHEET_ID, title: 'Check your log', size: 'full', closeButton: false, bodyClass: 'log-check',
        bodyHTML: '<p class="log-check__intro">Looking through your workouts…</p>',
        actions: [{ label: 'Close', onClick: 'closeLogCheck()' }],
        onClose: () => window.workoutHistory?.checkLog?.(),
    });
    sheet.body.addEventListener('click', onTap);
    try {
        problems = await logProblems({ fresh: true });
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
    if (what === 'fix') { fix(p); return; }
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

function fix(p) {
    if (p.kind === 'pair') return askWhichIsWrong(p);
    if (p.spare) return removeSpare(p);
    if (p.kind === 'gym') return takeOffGym(p);
    if (p.kind === 'name' && p.equipmentId) {
        closeSheet(SHEET_ID, { immediate: true });
        return window.showReassignEquipment?.({ equipment: docOf(p), exercise: p.exercise, to: p.to });
    }
    if (p.kind === 'plan') {
        closeSheet(SHEET_ID, { immediate: true });
        return window.editTemplate?.(p.templateId);
    }
    if (p.kind === 'blank') return openMachine(p.equipmentId);
    return editWorkout(p);
}

async function openMachine(id) {
    closeSheet(SHEET_ID, { immediate: true });
    (await import('./equipment-library-ui.js')).setPendingEquipmentDetail(id);
    window.navigateTo?.('equipment-library');
}

const manager = async () => new (await import('../data/firebase-workout-manager.js')).FirebaseWorkoutManager(AppState);

function done(p) {
    problems = problems.filter((x) => x !== p);
    redraw();
}

async function removeSpare(p) {
    const name = p.twins ? p.twins.find((t) => t.id === p.spare)?.name : p.machine;
    const sure = await confirmSheet({
        title: `Remove "${name || 'No name'}"?`,
        message: `No workout uses it.${p.twins ? ' The one you use stays.' : ''}`,
        confirmLabel: 'Remove', cancelLabel: 'Keep it', destructive: true,
    });
    if (!sure) return;
    try {
        const rest = (AppState._cachedEquipment || []).filter((e) => e.id !== p.spare);
        await (await manager()).deleteEquipment(p.spare);
        AppState._cachedEquipment = rest; // saving empties it, and the other cards read it
        done(p);
    } catch (e) {
        console.error('Removing the machine failed:', e);
        showNotification("Couldn't remove it. Try again", 'error');
    }
}

async function takeOffGym(p) {
    const doc = docOf(p);
    if (!doc) return;
    try {
        const locations = (doc.locations || []).filter((g) => g !== p.gym);
        const all = AppState._cachedEquipment;
        await (await manager()).updateEquipment(doc.id, { locations });
        doc.locations = locations;
        AppState._cachedEquipment = all;
        done(p);
    } catch (e) {
        console.error('Taking the machine off the gym failed:', e);
        showNotification("Couldn't save that. Try again", 'error');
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

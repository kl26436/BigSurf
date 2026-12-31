// "I'm on a different machine", on the lift screen. The exercise follows the
// machine, sets already done stay where they were done, and nothing here
// changes the saved workout: that's asked when the workout is finished
// (completion-switches.js). The rules are in features/machine-switch.js.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, formatSet, showNotification } from '../ui/ui-helpers.js';
import { openSheet, closeSheet } from '../ui/sheet.js';
import { once } from '../ui/busy.js';
import { getExerciseName } from '../utils/workout-helpers.js';
import { loadAllWorkouts, saveWorkoutData } from '../data/data-manager.js';
import { loggedMachine } from '../data/equipment-row.js';
import { standInRow, lastBestSet, nameInPlan } from '../features/session-swap.js';
import { tooAlike } from '../features/look-alikes.js';
import { findInLibrary } from '../features/exercise-taxonomy.js';
import { confirmPair } from './right-machine-ui.js';
import { setSwitchNote, switchNote } from './switch-note.js';
import { awCloseSheet, awReplaceExercise, putMachine, renderActiveWorkout, savedRowOf, swapInSession } from './active-workout-ui.js';

const SHEET_ID = 'machine-switch-sheet';
const lc = (s) => String(s || '').trim().toLowerCase();
const placeOf = (exercise) => (AppState.currentWorkout?.exercises || []).indexOf(exercise);
const setsWord = (n) => (n === 1 ? 'set' : `${n} sets`);

/** @param {{do: string, to?: string, options?: string[], guess?: boolean}} next - from exerciseFor() */
export async function onMachine(idx, doc, next) {
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    if (!exercise) return;
    awCloseSheet();
    if (next.do === 'choose') { askWhat(exercise, doc, next); return; }
    await switchTo(exercise, doc, next.do === 'follow' ? next.to : getExerciseName(exercise));
}

/** The machine does several exercises, or it's new: which one? Closing it changes nothing. */
function askWhat(exercise, doc, { options, guess }) {
    const name = getExerciseName(exercise);
    const last = new Map();
    const html = () => `
        ${options.length ? '' : `<p class="right-machine__why">Pick what you’re doing on ${escapeHtml(doc.name)}, so your numbers end up in the right place.</p>`}
        ${options.map((o, i) => `
            <button type="button" class="aw-swap-pick" data-pick="${i}">
                <span class="js-row__info">
                    <span class="js-row__name">${escapeHtml(o)}</span>
                    <span class="js-row__meta">${escapeHtml([guess ? 'Our guess from the name' : null, last.get(o)].filter(Boolean).join(' · '))}</span>
                </span>
                <i class="fas fa-chevron-right" aria-hidden="true"></i>
            </button>`).join('')}
        <button type="button" class="aw-swap-pick" data-pick="other">
            <span class="js-row__info">
                <span class="js-row__name">${options.length ? 'Something else' : 'Find the exercise'}</span>
                <span class="js-row__meta">Search all exercises</span>
            </span>
            <i class="fas fa-chevron-right" aria-hidden="true"></i>
        </button>
        <button type="button" class="btn btn-block" data-pick="keep">Keep ${escapeHtml(name)}</button>`;
    const sheet = openSheet({ id: SHEET_ID, title: 'What are you doing on it?', subtitle: doc.name, bodyClass: 'right-machine', bodyHTML: html() });
    loadAllWorkouts(AppState).then((all) => {
        const unit = AppState.globalUnit || 'lbs';
        for (const o of options) {
            const best = lastBestSet(all, o, doc.name);
            last.set(o, best ? `Last time ${formatSet(best, unit, { effort: false })}` : 'New on this machine');
        }
        if (sheet.el?.isConnected !== false && options.length) sheet.setBody(html());
    }).catch((e) => console.error('❌ Last times for the machine failed:', e));

    sheet.body.addEventListener('click', (e) => {
        const pick = e.target.closest('[data-pick]')?.dataset.pick;
        if (!pick) return;
        closeSheet(SHEET_ID, { immediate: true });
        if (placeOf(exercise) < 0) return;
        if (pick === 'keep') once('machine-switch', () => keepOn(exercise, doc));
        else if (pick === 'other') {
            awReplaceExercise(placeOf(exercise), {
                subtitle: `On ${doc.name}`,
                onPick: (record) => once('machine-switch', () => switchTo(exercise, doc, getExerciseName(record))),
            });
        } else once('machine-switch', () => switchTo(exercise, doc, options[Number(pick)]));
    });
}

/** This exercise on this machine, and it's right: don't ask again. */
async function keepOn(exercise, doc) {
    const name = getExerciseName(exercise);
    confirmPair(doc, name).catch((e) => console.error('❌ Saving the machine for this exercise failed:', e));
    await switchTo(exercise, doc, name);
}

/** The new session row, and how the one it takes over from closes when it has sets done. */
function rowFor(exercise, doc, to, { split }) {
    const row = standInRow(exercise, { name: to, equipment: doc.name, equipmentId: doc.id || null }, { library: AppState.exerciseDatabase || [] });
    const name = getExerciseName(exercise);
    const stands = exercise._inPlanAs;
    const had = loggedMachine(AppState.savedData.exercises?.[`exercise_${placeOf(exercise)}`], exercise);
    const inPlan = !!savedRowOf(exercise);
    if (exercise._addedLive) row._addedLive = true;
    let closed = {};
    if (stands === false || !inPlan) {
        if (stands !== undefined) row._inPlanAs = stands;
    } else {
        const planned = typeof stands === 'string' ? stands : name;
        if (split && lc(planned) === lc(to) && lc(name) !== lc(to)) closed = { _inPlanAs: false }; // back on the planned one
        else if (split) {
            // The one with sets done is still the planned one; this is extra today.
            closed = { _inPlanAs: planned };
            delete row.variantOf;
            row._inPlanAs = false;
        } else if (lc(planned) !== lc(to)) row._inPlanAs = planned;
    }
    const planned = exercise._switch?.planned || (inPlan && !exercise.variantOf ? nameInPlan(exercise) : null);
    if (planned) row._switch = { planned, from: exercise._switch?.from ?? had.name, fromId: exercise._switch?.fromId ?? had.id };
    return { row, closed };
}

async function switchTo(exercise, doc, to) {
    const idx = placeOf(exercise);
    if (idx < 0 || !to) return;
    const name = getExerciseName(exercise);
    const saved = AppState.savedData.exercises?.[`exercise_${idx}`];
    const had = loggedMachine(saved, exercise);
    const done = (saved?.sets || []).filter((s) => s?.completed);
    const same = lc(to) === lc(name);
    if (same && (!done.length || !had.name)) { await putMachine(idx, doc.name, doc.id || null); return; }

    // Every set is done: they're putting right what was logged, not moving on.
    const left = (Number(exercise.sets) || 3) - done.filter((s) => s.type !== 'warmup').length;
    if (done.length && left <= 0) { await moveAll(exercise, doc, to); return; }

    const { row, closed } = rowFor(exercise, doc, to, { split: done.length > 0 });
    if (done.length) row.sets = left;
    const slot = swapInSession(idx, row, closed);
    remember({ row, exercise, doc, to, from: had.name, kept: done.length, undo: slot.undo });
    await putMachine(slot.at, doc.name, doc.id || null);
}

/** All of it, sets included, was on this machine. */
async function moveAll(exercise, doc, to) {
    const idx = placeOf(exercise);
    const key = `exercise_${idx}`;
    const before = { saved: JSON.parse(JSON.stringify(AppState.savedData.exercises[key])), unit: AppState.exerciseUnits?.[idx] };
    const { row } = rowFor(exercise, doc, to, { split: false });
    AppState.currentWorkout.exercises[idx] = row;
    const undo = () => {
        const at = placeOf(row);
        if (at < 0) return false;
        AppState.currentWorkout.exercises[at] = exercise;
        AppState.savedData.exercises[`exercise_${at}`] = before.saved;
        if (AppState.exerciseUnits) {
            if (before.unit) AppState.exerciseUnits[at] = before.unit;
            else delete AppState.exerciseUnits[at];
        }
        saveWorkoutData(AppState);
        renderActiveWorkout();
        return true;
    };
    remember({ row, exercise, doc, to, from: loggedMachine(before.saved, exercise).name, moved: before.saved.sets.filter((s) => s?.completed).length, undo });
    await putMachine(idx, doc.name, doc.id || null);
}

/** The card that says what happened. */
function remember({ row, exercise, doc, to, from, kept = 0, moved = 0, undo }) {
    const name = getExerciseName(exercise);
    const same = lc(to) === lc(name);
    const known = (n) => findInLibrary(n, AppState.exerciseDatabase || []) || { name: n };
    const others = (AppState.currentWorkout?.exercises || []).filter((e) => e !== row && e !== exercise && lc(getExerciseName(e)) !== lc(name));
    const twin = same ? null : tooAlike(known(to), others.map((e) => known(getExerciseName(e))));
    const says = [
        same ? null : `That’s what ${doc.name} is for.`,
        kept ? `The ${setsWord(kept)} you did ${kept === 1 ? 'stays' : 'stay'} ${same ? 'on the other machine' : `on ${name}`}.` : null,
        moved ? `The ${setsWord(moved)} you did ${moved === 1 ? 'counts' : 'count'} here now.` : null,
        twin ? `It’s a lot like ${twin}, which is in this workout too.` : null,
    ];
    setSwitchNote({
        row, exercise, doc, to, undo,
        title: same ? 'Machine changed' : 'Exercise changed',
        text: says.filter(Boolean).join(' '),
        was: (same && from) || name,
        now: same ? doc.name : to,
        keep: same ? null : name,
        move: kept ? `Move my ${setsWord(kept)} here` : null,
        stays: moved > 0,
    });
}

/** Take the switch back. False when a set has been done since. */
function takeBack(n) {
    if (!n.undo()) {
        showNotification(`You’ve done a set of ${n.to}, so it stays`, 'warning');
        return false;
    }
    setSwitchNote(null);
    renderActiveWorkout();
    return true;
}

/** Fine as it is: only the card goes. */
export function acceptSwitch() {
    setSwitchNote(null);
    renderActiveWorkout();
}

export function undoSwitch() {
    const n = switchNote();
    if (n) takeBack(n);
}

/** The new machine, but the exercise they came for. */
export function keepExercise() {
    const n = switchNote();
    if (!n) return null;
    return once('machine-switch', async () => { if (takeBack(n)) await keepOn(n.exercise, n.doc); });
}

/** The sets were done on the new machine all along. */
export function moveSets() {
    const n = switchNote();
    if (!n) return null;
    return once('machine-switch', async () => { if (takeBack(n)) await moveAll(n.exercise, n.doc, n.to); });
}


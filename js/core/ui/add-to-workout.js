// + on a picture — core/ui/add-to-workout.js
//
// Pick the workout once, then every + puts that exercise straight in. A bar at
// the bottom says where they're going until Done. A second tap takes one back
// out, only if it was added this way: one that was already in the workout has
// its own sets and machine, so it's left alone.

import { AppState } from '../utils/app-state.js';
import { findInLibrary } from '../features/exercise-taxonomy.js';
import { getExerciseName } from '../utils/workout-helpers.js';
import { once } from './busy.js';
import { promptSheet } from './confirm-sheet.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr, escapeHtml, escapeJsArg, showNotification } from './ui-helpers.js';

const SHEET_ID = 'add-to-workout-sheet';
const keyOf = (name) => String(name || '').trim().toLowerCase();

/** Where they're going: { id: template id or null for the workout happening now, name, had: Set, added: Set } */
let target = null;
let waiting = null; // the exercise whose + opened the sheet
let choices = [];
let saving = Promise.resolve(); // one write at a time: quick taps must not overwrite each other

const liveWorkout = () => (AppState.currentWorkout && AppState.savedData && !AppState.savedData.completedAt
    && !AppState.savedData.cancelledAt && !window.editingHistoricalWorkout ? AppState.currentWorkout : null);
const templates = () => import('./template-selection.js');
const lifting = () => import('../workout/active-workout-ui.js');

const isIn = (name) => !!target && (target.added.has(keyOf(name)) || target.had.has(keyOf(name)));

function buttonState(name) {
    if (!target) return { icon: 'fa-plus', label: `Add ${name} to a workout`, on: false };
    const on = isIn(name);
    return { icon: on ? 'fa-check' : 'fa-plus', label: on ? `${name} is in ${target.name}` : `Add ${name} to ${target.name}`, on };
}

/** The + in the corner of a picture. */
export function addButtonHtml(name) {
    const { icon, label, on } = buttonState(name);
    return `<button type="button" class="ex-tile__add${on ? ' is-in' : ''}" data-add-exercise="${escapeAttr(name)}" aria-pressed="${on}"
                aria-label="${escapeAttr(label)}" onclick="toggleInWorkout('${escapeJsArg(name)}')"><i class="fas ${icon}" aria-hidden="true"></i></button>`;
}

/** The button at the bottom of an exercise's own page. */
export function addPageButtonHtml(name) {
    const on = isIn(name);
    const text = !target ? 'Add to a workout' : on ? `In ${target.name}` : `Add to ${target.name}`;
    return `<button type="button" class="btn ${on ? 'btn-secondary' : 'btn-primary'} btn-full" data-add-page="${escapeAttr(name)}" onclick="toggleInWorkout('${escapeJsArg(name)}')">
                <i class="fas ${on ? 'fa-check' : 'fa-plus'}" aria-hidden="true"></i> ${escapeHtml(text)}</button>`;
}

/** Every + on screen, and the bar, in place: drawing the grid again would lose the scroll. */
function draw() {
    document.querySelectorAll('[data-add-exercise]').forEach((b) => {
        const { icon, label, on } = buttonState(b.dataset.addExercise);
        b.classList.toggle('is-in', on);
        b.setAttribute('aria-pressed', String(on));
        b.setAttribute('aria-label', label);
        b.firstElementChild.className = `fas ${icon}`;
    });
    document.querySelectorAll('[data-add-page]').forEach((b) => { b.outerHTML = addPageButtonHtml(b.dataset.addPage); });
    const bar = document.getElementById('adding-bar');
    if (!bar) return;
    bar.classList.toggle('hidden', !target);
    const n = target?.added.size || 0;
    bar.innerHTML = target ? `
        <div class="adding-bar__text" role="status">
            <span class="adding-bar__to">Adding to ${escapeHtml(target.name)}</span>
            <span class="adding-bar__count">${n === 0 ? 'Tap + on an exercise' : `${n} exercise${n === 1 ? '' : 's'} added`}</span>
        </div>
        <button type="button" class="btn btn-primary" onclick="doneAdding()">Done</button>` : '';
}

/** Stop adding. The next + asks which workout again. */
export function doneAdding() {
    target = null;
    draw();
}

/** A + tap. */
export function toggleInWorkout(name) {
    // The workout they were adding to may be finished by now.
    if (target && target.id === null && target.workout !== liveWorkout()) doneAdding();
    if (!target) { waiting = name; return once('add-to-workout', openPicker); }
    const key = keyOf(name);
    if (target.had.has(key)) {
        showNotification(`Already in ${target.name}`, 'info');
        return undefined;
    }
    return change(name, !target.added.has(key));
}

/** Shows at once; goes back if it couldn't be saved. */
function change(name, adding) {
    const at = target;
    const key = keyOf(name);
    const mark = (on) => { at.added[on ? 'add' : 'delete'](key); draw(); };
    mark(adding);
    saving = saving.then(async () => {
        try {
            if (await write(at, name, adding) === false) mark(!adding);
        } catch (e) {
            console.error('❌ Adding to the workout failed:', e);
            showNotification("Couldn't save that. Try again", 'error');
            mark(!adding);
        }
    });
    return saving;
}

async function write(at, name, adding) {
    if (at.id === null) {
        const m = await lifting();
        if (adding) { m.addToLiveWorkout(name); return true; }
        if (m.takeOutOfLiveWorkout(name)) return true;
        showNotification('You already logged a set of it', 'info');
        return false;
    }
    const m = await templates();
    return adding
        ? m.addExerciseToWorkout(at.id, findInLibrary(name, AppState.exerciseDatabase) || { name, machine: name })
        : m.removeExerciseFromWorkout(at.id, name);
}

// ── Which workout ────────────────────────────────────────────────────

async function openPicker() {
    const live = liveWorkout();
    const saved = await (await templates()).workoutsToAddTo();
    choices = [
        ...(live ? [{ id: null, name: 'today’s workout', title: 'The workout you’re doing now', exercises: live.exercises || [], workout: live }] : []),
        ...saved.map(t => ({ id: t._id, name: t._name, title: t._name, exercises: t.exercises })),
    ];
    const row = (icon, title, sub, call) => `
        <button type="button" class="row-card add-to-row" onclick="${call}">
            <span class="row-card__icon"><i class="fas ${icon}" aria-hidden="true"></i></span>
            <span class="row-card__content">
                <span class="row-card__title">${escapeHtml(title)}</span>
                ${sub ? `<span class="row-card__subtitle">${escapeHtml(sub)}</span>` : ''}
            </span>
        </button>`;
    const count = (n) => (n === 0 ? 'No exercises yet' : `${n} exercise${n === 1 ? '' : 's'}`);
    openSheet({
        id: SHEET_ID, title: 'Add to which workout?', subtitle: waiting,
        bodyHTML: `<div class="add-to-list">
            ${choices.map((c, i) => row(c.id === null ? 'fa-stopwatch' : 'fa-dumbbell', c.title, count(c.exercises.length), `pickWorkoutToAddTo(${i})`)).join('')}
            ${row('fa-plus', 'New workout', '', 'newWorkoutToAddTo()')}
        </div>`,
    });
}

function startAdding({ id, name, exercises, workout = null }) {
    const had = new Set(exercises.map(e => keyOf(getExerciseName(e))));
    target = { id, name, workout, had, added: new Set() };
    const first = waiting;
    waiting = null;
    if (!first) { draw(); return undefined; }
    if (had.has(keyOf(first))) {
        draw();
        showNotification(`Already in ${name}`, 'info');
        return undefined;
    }
    return change(first, true);
}

export function pickWorkoutToAddTo(i) {
    closeSheet(SHEET_ID);
    return choices[i] && startAdding(choices[i]);
}

export function newWorkoutToAddTo() {
    closeSheet(SHEET_ID);
    return once('add-to-new-workout', async () => {
        const name = (await promptSheet({ title: 'Name your new workout', placeholder: 'e.g. Upper body', confirmLabel: 'Create workout' }))?.trim();
        if (!name) return;
        const made = await (await templates()).workoutNamed(name);
        if (made) await startAdding({ id: made._id, name: made._name, exercises: made.exercises });
    });
}

window.toggleInWorkout = toggleInWorkout;
window.doneAdding = doneAdding;
window.pickWorkoutToAddTo = pickWorkoutToAddTo;
window.newWorkoutToAddTo = newWorkoutToAddTo;

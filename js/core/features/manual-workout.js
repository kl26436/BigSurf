// Add a past workout: pick the day and which workout it was. It goes in with
// last time's numbers and opens like any other past workout, to be corrected
// there (past-exercise-sheet.js).

import { AppState } from '../utils/app-state.js';
import { generateWorkoutId } from '../data/data-manager.js';
import { dayBefore, pastWorkout, patchFor } from './past-workout.js';
import { templateType } from './plan-week.js';
import { lastSessionOf } from './workouts-list.js';
import { once } from '../ui/busy.js';
import { navigateTo } from '../ui/navigation.js';
import { addPastExercise } from '../ui/past-exercise-sheet.js';
import { escapeHtml, escapeJsArg, showNotification } from '../ui/ui-helpers.js';
import { workoutTypePicHtml } from '../ui/workout-type-picture.js';
import { addPastWorkout } from '../workout/past-workout-save.js';

const nameOf = (t) => t.name || t.day || 'Workout';
const saved = () => (AppState.workoutPlans || []).filter((t) => !t.isHidden && !t.deleted && nameOf(t));

const said = (day) => {
    const date = new Date(`${day}T12:00:00`);
    const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
    return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year });
};

/** @param {string|null} [day] - the empty day tapped on the calendar; else yesterday */
export function showAddManualWorkoutModal(day = null) {
    if (!AppState.currentUser) { showNotification('Sign in to add a workout', 'warning'); return; }
    const today = AppState.getTodayDateString();
    const input = document.getElementById('manual-workout-date');
    if (input) {
        input.max = today;
        input.value = typeof day === 'string' && day ? day : dayBefore(today);
    }
    drawList();
    navigateTo('manual-workout-section');
}

function drawList() {
    const list = document.getElementById('manual-workout-list');
    if (!list) return;
    const rows = saved().map((t) => ({ t, last: lastSessionOf(t, AppState.workouts) }))
        .sort((a, b) => String(b.last?.date || '').localeCompare(String(a.last?.date || '')));
    list.innerHTML = rows.length ? `<div class="group">${rows.map(({ t, last }) => `
        <button type="button" class="row-card" onclick="addSavedPastWorkout('${escapeJsArg(t.id || nameOf(t))}', this)">
            ${workoutTypePicHtml(templateType(t, nameOf(t)))}
            <span class="row-card__content">
                <span class="row-card__title">${escapeHtml(nameOf(t))}</span>
                <span class="row-card__subtitle">${last ? `Last done ${said(last.date)}` : 'Not done yet'}</span>
            </span>
            <i class="fas fa-plus row-card__action" aria-hidden="true"></i>
        </button>`).join('')}</div>` : '';
}

const pickedDay = () => {
    const day = document.getElementById('manual-workout-date')?.value;
    if (day && day <= AppState.getTodayDateString()) return day;
    showNotification(day ? 'Pick a day that has been' : 'Pick a date', 'warning');
    return null;
};

const build = (date, template = null) => pastWorkout({
    id: generateWorkoutId(date), date, template, last: template && lastSessionOf(template, AppState.workouts),
    workouts: AppState.workouts || [], unit: AppState.globalUnit || 'lbs',
});

/** The saved workout tapped in the list. */
export function addSavedPastWorkout(id, button = null) {
    return once('past-workout-add', () => addSavedNow(id), { button });
}

async function addSavedNow(id) {
    const date = pickedDay();
    const template = saved().find((t) => (t.id || nameOf(t)) === id);
    if (date && template) await addPastWorkout(build(date, template), "Added with last time's numbers");
}

/** Something that isn't a saved workout: it starts with one exercise, so an empty one is never saved. */
export function addBlankPastWorkout() {
    const date = pickedDay();
    if (!date) return;
    const workout = build(date);
    addPastExercise(workout, {
        onAdd: (row) => {
            row.ex.sets = row.ex.sets.map(({ _new, ...set }) => set);
            once('past-workout-add', async () => {
                if (await addPastWorkout({ ...workout, ...patchFor(workout, [row]) }, 'Workout added')) window.openPastExercise?.('exercise_0');
            });
        },
    });
}

window.showAddManualWorkoutModal = showAddManualWorkoutModal;
window.addSavedPastWorkout = addSavedPastWorkout;
window.addBlankPastWorkout = addBlankPastWorkout;

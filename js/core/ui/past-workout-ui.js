// A past workout's own details: name, day, length, gym and note. Its sets are
// changed from the exercises (past-exercise-sheet.js).

import { AppState } from '../utils/app-state.js';
import { detailsPatch, noteOf, placeOf } from '../features/past-workout.js';
import { isRunning, savePastWorkout, workoutIdOf } from '../workout/past-workout-save.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr, escapeHtml, showNotification } from './ui-helpers.js';

const SHEET_ID = 'past-details';
const STEP = 5;

async function gymNames() {
    if (AppState._cachedLocations?.length) return AppState._cachedLocations;
    try {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        return await new FirebaseWorkoutManager(AppState).getUserLocations() || [];
    } catch (e) {
        console.warn('Gyms not loaded:', e);
        return [];
    }
}

const gymOptions = (names, picked) => ['', ...new Set([picked, ...names].filter(Boolean))]
    .map((n) => `<option value="${escapeAttr(n)}"${n === picked ? ' selected' : ''}>${n ? escapeHtml(n) : 'No gym'}</option>`).join('');

export function openPastDetails() {
    const wh = window.workoutHistory;
    const workout = wh?._detailWorkout;
    if (!workout) return;
    if (isRunning(workout)) { showNotification('This workout is still going. You can edit it once it\'s finished', 'info'); return; }
    const was = {
        name: wh.resolveWorkoutDisplayName(workout), date: workout.date, minutes: Math.round(wh.getWorkoutDuration(workout) / 60000), gym: placeOf(workout), note: noteOf(workout),
    };
    const now = { ...was };
    const today = AppState.getTodayDateString();
    const sheet = openSheet({
        id: SHEET_ID, title: 'Edit workout', subtitle: 'To fix sets, tap the exercise instead', bodyClass: 'past-details',
        bodyHTML: `
            <div class="field"><label class="field-label" for="past-name">Name</label>
                <input class="field-input" id="past-name" data-field="name" value="${escapeAttr(was.name)}" maxlength="100" autocomplete="off"></div>
            <div class="field"><label class="field-label" for="past-date">Date</label>
                <input class="field-input" id="past-date" type="date" data-field="date" value="${escapeAttr(was.date)}" max="${today}"></div>
            <div class="field past-details__time"><span class="field-label">Time</span>
                <span class="past-details__min" aria-live="polite">${was.minutes} min</span>
                <span class="stepper"><button type="button" data-min="-${STEP}" aria-label="5 minutes less">−</button><button type="button" data-min="${STEP}" aria-label="5 minutes more">+</button></span></div>
            <div class="field"><label class="field-label" for="past-gym">Gym</label>
                <select class="field-input" id="past-gym" data-field="gym">${gymOptions([], was.gym)}</select></div>
            <div class="field"><label class="field-label" for="past-note">Note</label>
                <textarea class="field-input" id="past-note" rows="2" maxlength="1000" data-field="note">${escapeHtml(was.note)}</textarea></div>
            <button type="button" class="btn btn-danger btn-block" data-do="delete">Delete workout</button>`,
        footerHTML: '<button type="button" class="sheet__action sheet__action--primary" data-do="done">Done</button>',
        onClose: () => {
            if (now.date > today) now.date = was.date;
            const patch = detailsPatch(workout, was, now);
            if (Object.keys(patch).length) savePastWorkout(workout, patch);
        },
    });
    const type = (e) => { const { field } = e.target.dataset; if (field) now[field] = e.target.value; };
    sheet.body.addEventListener('input', type);
    sheet.body.addEventListener('change', type);
    sheet.el.addEventListener('click', (e) => {
        const { min, do: what } = e.target.closest('[data-min],[data-do]')?.dataset || {};
        if (min) {
            now.minutes = Math.max(STEP, now.minutes + Number(min));
            sheet.body.querySelector('.past-details__min').textContent = `${now.minutes} min`;
        } else if (what === 'done') closeSheet(SHEET_ID);
        else if (what === 'delete') { Object.assign(now, was); closeSheet(SHEET_ID); window.deleteWorkoutById?.(workoutIdOf(workout)); }
    });
    gymNames().then((list) => {
        const select = sheet.body.querySelector('#past-gym');
        if (select) select.innerHTML = gymOptions(list.map((l) => l.name), now.gym);
    });
}

window.openPastDetails = openPastDetails;

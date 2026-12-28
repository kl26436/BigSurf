// "Is this the same exercise?" Asked once, when someone adds a name that looks
// like one they have, or like a machine. The rules are in features/same-exercise.js.

import { AppState } from '../utils/app-state.js';
import { escapeHtml } from './ui-helpers.js';
import { openSheet, closeSheet } from './sheet.js';
import { confirmSheet } from './confirm-sheet.js';
import { exerciseTwin, machineNamed } from '../features/same-exercise.js';

const SHEET_ID = 'same-exercise-sheet';

/** The question for a new name, or null. Pure. */
export function sameExerciseQuestion(name, { library = [], equipment = [] } = {}) {
    if (library.some((ex) => String(ex.name || ex.machine || '').toLowerCase() === name.toLowerCase())) return null;
    const twin = exerciseTwin(name, library);
    if (twin) {
        const has = twin.name || twin.machine;
        return { twin, title: 'Is it the same exercise?', message: `You already have ${has}. Using it keeps your history in one place.`, use: `Use ${has}` };
    }
    const machine = machineNamed(name, equipment, { asking: true });
    if (!machine) return null;
    return { twin: null, title: 'Is this a machine?', message: `That looks like your machine, ${machine.name}. Pick the exercise you do on it, then choose the machine.`, use: 'Pick an exercise' };
}

const questionFor = (name) => sameExerciseQuestion(name, { library: AppState.exerciseDatabase || [], equipment: AppState._cachedEquipment || [] });

/** On a form for a new exercise: whether to save it. True when there's nothing to ask. */
export async function confirmNewExercise(name) {
    const q = questionFor(name);
    return !q || confirmSheet({ title: q.title, message: q.message, confirmLabel: 'Add it anyway', cancelLabel: "Don't add it" });
}

/**
 * Ask, when the name looks like something that's there already.
 * @param {string} name
 * @param {{onUse:Function, onAdd:Function, onBack?:Function}} args - onUse gets the library's exercise;
 *   onBack is for a machine's name, to go and pick an exercise
 * @returns {boolean} whether it asked
 */
export function askSameExercise(name, { onUse, onAdd, onBack = null }) {
    const q = questionFor(name);
    if (!q) return false;
    const sheet = openSheet({
        id: SHEET_ID, title: q.title, bodyClass: 'right-machine',
        bodyHTML: `
            <p class="right-machine__why">${escapeHtml(q.message)}</p>
            <button type="button" class="btn btn-primary btn-block" data-do="use">${escapeHtml(q.use)}</button>
            <button type="button" class="btn btn-block" data-do="add">It's different, add it</button>`,
    });
    sheet.body.addEventListener('click', (e) => {
        const what = e.target.closest('[data-do]')?.dataset.do;
        if (!what) return;
        closeSheet(SHEET_ID, { immediate: true });
        if (what === 'add') onAdd();
        else if (q.twin) onUse(q.twin);
        else onBack?.();
    });
    return true;
}

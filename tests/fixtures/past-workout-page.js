// The opened past workout and its sheets, driven the way a thumb does: tap an
// exercise, type in the boxes, Done. Import after mocking firebase-config.
import { vi } from 'vitest';

const { getWorkoutHistory } = await import('../../js/core/workout/workout-history.js');
const { AppState } = await import('../../js/core/utils/app-state.js');
const { pastSaves } = await import('../../js/core/workout/past-workout-save.js');
await import('../../js/core/ui/past-exercise-sheet.js');
await import('../../js/core/ui/past-workout-ui.js');

Element.prototype.scrollIntoView ||= () => {};
HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
HTMLDialogElement.prototype.close ||= function () { this.open = false; };

export const $ = (q) => document.querySelector(q);
export const $$ = (q) => [...document.querySelectorAll(q)];
export const tap = (q) => { const el = typeof q === 'string' ? $(q) : q; if (!el) throw new Error(`nothing to tap: ${q}`); el.click(); };
export const type = (el, value) => { el.value = value; el.dispatchEvent(new window.Event('input', { bubbles: true })); };

/** Show this workout's page, as History does. */
export function openPage(workout, docId = 'w1') {
    document.body.innerHTML = `<section id="workout-detail-section"><div id="workout-detail-title"></div><div id="workout-detail-subtitle"></div>
        <div id="workout-detail-content"></div><div id="workout-detail-footer"></div></section>`;
    window.workoutHistory = getWorkoutHistory(AppState);
    window.workoutHistory.showFixedWorkoutModal({ ...JSON.parse(JSON.stringify(workout)), docId });
    return window.workoutHistory;
}
export const openExercise = (key = 'exercise_0') => window.openPastExercise(key);
const sheet = '#past-exercise:not(.sheet--closing)';
export const box = (n, field) => $$(`${sheet} .past-set`)[n].querySelector(`[data-box="${field}"]`);
export const typeSet = (n, field, value) => type(box(n, field), value);
export const more = (n) => tap($$(`${sheet} .past-set`)[n].querySelector('[data-do="more"]'));
export const press = (what) => tap(`${sheet} [data-do="${what}"]`);
export const done = async () => { press('done'); await settled(); };
export const settled = async () => { await pastSaves(); await vi.dynamicImportSettled(); };

// Workout complete: "Do this every Monday?" It lets a week fill in a day at a
// time. Only for people who set their own days (own-week-ui.js), and only for a
// workout that isn't on a day yet. After three times "Just this once" it stops.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, showNotification } from '../ui/ui-helpers.js';
import { once } from '../ui/busy.js';
import { saveWorkoutSheet } from '../ui/confirm-sheet.js';
import { saveWeek, setDaysOf, weekIsTheirs, weekNow } from '../ui/own-week-ui.js';
import { dayNames, daysOf, listed } from '../features/own-week.js';
import { DAY_KEYS, DAY_LABELS, dayKeyOf } from '../features/week-plan.js';

const nameOf = (id) => { const t = (AppState.workoutPlans || []).find(x => (x.id || x.day) === id); return t?.name || t?.day || ''; };
const longDay = (key) => DAY_LABELS[key].toLowerCase();
const keyOf = (long) => DAY_KEYS.find(k => longDay(k) === long);

/** Saved-workout days, "every Monday" ones, as the sheet gives them: ['monday'] → ['mon'] */
export const daysFromSheet = (days) => days.map(keyOf).filter(Boolean);

/** Is there anything to ask? `saved`: started from a saved workout. */
export function asksForDay(workout) {
    if (!weekIsTheirs() || (AppState.settings?.freestyleSaveDismissals || 0) >= 3) return false;
    if (!workout.templateId) return true;
    const t = (AppState.workoutPlans || []).find(x => (x.id || x.day) === workout.templateId);
    return Boolean(t && !t.archived && t.kind !== 'oneOff' && !daysOf(weekNow(), workout.templateId).length);
}

/**
 * @param {HTMLElement} el
 * @param {object} workout - the one just finished
 * @param {{name: string, save: (picked: {name: string}) => Promise<string|null>}} how
 *   name: what an unsaved workout would be called. save: saves it and gives its id.
 */
export function askForDay(el, workout, { name, save }) {
    if (!el || !asksForDay(workout)) return;
    const today = dayKeyOf(new Date(`${workout.date || AppState.getTodayDateString()}T12:00:00`));
    const day = DAY_LABELS[today];
    const taken = weekNow().days[today];

    const draw = () => {
        el.innerHTML = `
            <div class="completion-switch completion-switch--ask">
                <span class="completion-switch__title">Do this every ${day}?</span>
                <span class="completion-switch__text">${taken ? `It takes the place of ${escapeHtml(nameOf(taken))}, which stays in your workouts.` : `It’ll be here next ${day}. You can change it any time.`}</span>
                <button type="button" class="btn btn-primary" data-week="yes">Yes, every ${day}</button>
                <div class="completion-switch__actions">
                    <button type="button" class="btn btn-secondary btn-sm" data-week="days">Pick other days</button>
                    <button type="button" class="btn btn-secondary btn-sm" data-week="once">Just this once</button>
                </div>
            </div>`;
    };

    const keep = async (picked, keys) => {
        const id = workout.templateId || await save(picked);
        if (!id) return;
        const before = weekNow();
        if (keys.length && !(await setDaysOf(id, keys))) return;
        const lost = [...new Set(keys.map(k => before.days[k]).filter(x => x && x !== id))].map(nameOf);
        const text = `${nameOf(id) || picked.name}${keys.length ? `, every ${dayNames(keys)}` : ' is saved'}.${lost.length ? ` It took the place of ${listed(lost)}.` : ''}`;
        el.innerHTML = `
            <div class="completion-switch">
                <span class="completion-switch__text" role="status"><i class="fas fa-check completion-template-saved" aria-hidden="true"></i> ${escapeHtml(text)}</span>
                ${keys.length ? '<button type="button" class="btn btn-ghost btn-sm" data-week="undo">Undo</button>' : ''}
            </div>`;
        el.querySelector('[data-week="undo"]')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            if (await saveWeek(before)) draw();
        });
    };

    draw();
    el.onclick = (e) => {
        const button = e.target.closest('[data-week]');
        const what = button?.dataset.week;
        if (what === 'yes') {
            once('completion-week', () => keep({ name }, [today]), { button, label: 'Saving…' });
        } else if (what === 'days') {
            once('completion-week', async () => {
                const picked = await saveWorkoutSheet({
                    title: workout.templateId ? 'Which days?' : 'Save this workout', named: !workout.templateId,
                    initialValue: name, today: longDay(today), daysLabel: 'Every',
                });
                if (picked) await keep(picked, daysFromSheet(picked.days));
            });
        } else if (what === 'once') {
            el.innerHTML = '';
            import('../ui/settings-ui.js')
                .then(m => m.updateSetting('freestyleSaveDismissals', (AppState.settings?.freestyleSaveDismissals || 0) + 1))
                .catch((err) => { console.error('❌ Counting "just this once" failed:', err); showNotification("Couldn't save that", 'warning'); });
        }
    };
}

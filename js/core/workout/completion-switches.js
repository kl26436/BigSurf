// Workout complete: the machines and exercises switched today. Each is one
// quiet line, since a switch is for today. It's a question only when this gym
// doesn't have the planned machine, or the same switch was made last time too.
// What counts: features/machine-switch.js. What gets saved: features/gym-picks.js.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, showNotification } from '../ui/ui-helpers.js';
import { once } from '../ui/busy.js';
import { loadAllWorkouts } from '../data/data-manager.js';
import { normalizeExercisesToArray } from '../utils/template-helpers.js';
import { otherGyms, switchesIn } from '../features/machine-switch.js';
import { justToday, useFromNowOn } from '../features/gym-picks.js';

const lc = (s) => String(s || '').trim().toLowerCase();
const same = (sw) => lc(sw.to.name) === lc(sw.planned);
const what = (sw) => (same(sw) ? sw.to.equipment : sw.to.name);
const usual = (sw) => (same(sw) ? sw.from.name : sw.planned);
const gymOf = (w) => (typeof w.location === 'object' ? w.location?.name : w.location) || null;

function lineHTML(sw, i) {
    const text = usual(sw)
        ? `${what(sw)} was just for today. Next time you’ll be back on ${usual(sw)}.`
        : `${sw.planned}: you used ${what(sw)} today.`;
    return `
        <div class="completion-switch" data-switch="${i}">
            <span class="completion-switch__text">${escapeHtml(text)}</span>
            ${sw.twice ? '' : '<button type="button" class="btn btn-secondary btn-sm" data-from-now-on>From now on</button>'}
        </div>`;
}

function askHTML(sw, i, { gym, others }) {
    const why = sw.why === 'notHere' ? `${sw.from.name} isn’t saved at ${gym}.` : 'You switched to it last time too.';
    const elsewhere = others.length && usual(sw) ? ` At ${others.length === 1 ? others[0] : 'your other gyms'}, your plan stays on ${usual(sw)}.` : '';
    return `
        <div class="completion-switch completion-switch--ask" data-switch="${i}">
            <span class="completion-switch__title">${escapeHtml(same(sw) ? `Use ${what(sw)} here from now on?` : `Do ${what(sw)} here from now on?`)}</span>
            <span class="completion-switch__text">${escapeHtml(why + elsewhere)}</span>
            <div class="completion-switch__actions">
                <button type="button" class="btn btn-secondary btn-sm" data-just-today>Just today</button>
                <button type="button" class="btn btn-primary btn-sm" data-from-now-on>From now on</button>
            </div>
        </div>`;
}

/** Fill `el` with today's switches. Nothing for built-in and freestyle workouts. */
export async function showSwitches(el, workout) {
    const template = workout?.templateId && !workout.templateIsDefault
        ? (AppState.workoutPlans || []).find((t) => t.id === workout.templateId) : null;
    if (!el || !template || template.isDefault || template._isDefault) return;
    const saved = { ...template, exercises: normalizeExercisesToArray(template.exercises) };
    const gym = gymOf(workout);
    const gymId = (AppState._cachedLocations || []).find((l) => l.name === gym)?.id || null;
    const find = (workouts) => switchesIn(workout, saved, { docs: AppState._cachedEquipment || [], workouts, gymId });
    if (!find([]).length) return;

    let workouts = [];
    try { workouts = (await loadAllWorkouts(AppState)) || []; } catch (e) { console.error('❌ Earlier workouts for the switches failed:', e); }
    const switches = find(workouts);
    const others = gym ? otherGyms(workouts, gym, { today: workout.date }) : [];
    const draw = (sw, i) => (sw.why ? askHTML(sw, i, { gym, others }) : lineHTML(sw, i));
    el.innerHTML = switches.map(draw).join('');

    const say = (box, text, undo, i) => {
        box.className = 'completion-switch';
        box.innerHTML = `<span class="completion-switch__text" role="status"><i class="fas fa-check completion-template-saved" aria-hidden="true"></i> ${escapeHtml(text)}</span>
            <button type="button" class="btn btn-ghost btn-sm" data-undo>Undo</button>`;
        box.querySelector('[data-undo]').addEventListener('click', (e) => once('completion-switch', async () => {
            try {
                if (!(await undo())) { showNotification('That exercise was changed since, so it stays', 'warning'); return; }
                box.outerHTML = draw(switches[i], i);
            } catch (err) {
                console.error('❌ Undoing the switch failed:', err);
                showNotification("Couldn't undo — try again", 'error');
            }
        }, { button: e.currentTarget }));
    };

    el.onclick = (e) => {
        const button = e.target.closest('[data-from-now-on], [data-just-today]');
        const box = button?.closest('[data-switch]');
        const i = Number(box?.dataset.switch);
        const sw = switches[i];
        if (!sw) return;
        const forGood = button.hasAttribute('data-from-now-on');
        once('completion-switch', async () => {
            try {
                const undo = forGood ? (await useFromNowOn(template.id, sw, { gym, workouts }))?.undo : await justToday(template.id, sw, { gym });
                if (!undo) { showNotification(`Couldn't find ${sw.planned} in this workout`, 'warning'); return; }
                say(box, forGood
                    ? `${what(sw)}${others.length ? ` at ${gym}` : ''} from now on.`
                    : (usual(sw) ? `Just today. Next time you’ll be back on ${usual(sw)}.` : 'Just today.'), undo, i);
            } catch (err) {
                console.error('❌ Saving the switch failed:', err);
                showNotification("Couldn't save — try again", 'error');
            }
        }, { button, label: 'Saving…' });
    };
}

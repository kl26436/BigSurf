// "Is there an ab wheel at your gym?" The note about gear nobody knows a gym
// has: how to recognise it, what to do if it isn't there, and two answers that
// are remembered for that gym. What to say is worked out in
// features/worth-finding.js. The plan preview draws the note itself
// (plan-start-ui.js); this file draws it on a workout's page.

import { AppState } from '../utils/app-state.js';
import { debugLog } from '../utils/config.js';
import { THINGS } from '../features/gym-finds.js';
import { inDoubt, worthLooking } from '../features/worth-finding.js';
import { rowName } from '../features/exercise-pool.js';
import { planTemplateIds } from '../features/plan-days.js';
import { escapeHtml, showNotification } from './ui-helpers.js';
import { once } from './busy.js';

const bare = (thing) => THINGS[thing].an.replace(/^an? /, '');

/** Under an exercise offered to swap in. */
export const unsureLine = (o) => (THINGS[o?.unsure] ? `Needs ${THINGS[o.unsure].an}, and we’re not sure there is one` : '');

/** The gym's saved id, or null when it isn't a saved gym. */
export const gymIdOf = (name) => (AppState._cachedLocations || []).find(l => l.name === name)?.id || null;

/**
 * @param {object|null} tip - inDoubt() or worthLooking()
 * @param {Array} rows - the workout's exercises
 * @param {{gym: string|null, saved: boolean, call: (answer: string) => string}} at - saved: the answer can be remembered · call: the onclick for 'yes' | 'no'
 */
export function gearNoteHTML(tip, rows, { gym, saved, call }) {
    if (!tip) return '';
    const { kind, thing } = tip;
    const place = gym || 'your gym';
    const name = rowName(rows[tip.index]);
    const [title, text] = {
        ask: [`Is there ${THINGS[thing].an} at ${place}?`, `${THINGS[thing].look} ${name} needs it. If it isn’t there, ${tip.backup ? `do ${tip.backup.name} instead` : 'leave it out'}.`],
        gone: [`There’s no ${bare(thing)} at ${place}`, tip.backup ? `${tip.backup.name} does the same job.` : `${name} needs it, and nothing else here does the same job.`],
        look: [`Worth looking for: ${THINGS[thing].an}`, `${THINGS[thing].look} If ${place} has one, try ${tip.option?.name} in place of ${name}.`],
    }[kind];
    const button = (label, answer, primary = false) => `<button type="button" class="btn ${primary ? 'btn-primary' : 'btn-secondary'} btn-sm" onclick="${call(answer)}">${label}</button>`;
    const buttons = kind === 'gone' ? (tip.backup ? button('Change it', 'no') : '')
        : saved ? button('Not here', 'no') + button('Found it', 'yes') : kind === 'ask' && tip.backup ? button('Not here', 'no') : '';
    return `
        <div class="gear-note">
            <b class="gear-note__title">${escapeHtml(title)}</b>
            <p class="gear-note__text">${escapeHtml(text)}</p>
            ${buttons ? `<div class="gear-note__actions">${buttons}</div>` : ''}
        </div>`;
}

/** What goes in the workout for this answer, or null when it stays as it is. */
export const goesIn = (tip, answer) => (tip.kind === 'look' ? (answer === 'yes' ? tip.option : null) : (answer === 'no' ? tip.backup : null));

/** What to say when the workout stays as it is. */
export function gotIt(tip, answer, gym) {
    const place = gym || 'your gym';
    return answer === 'yes' ? `Got it. ${place} has ${THINGS[tip.thing].an}` : `Got it. No ${bare(tip.thing)} at ${place}`;
}

/**
 * Remember an answer on the gym.
 * @param {string|null} locationId - null: no saved gym, so there's nowhere to keep it
 * @param {'yes'|'no'|null} answer - null forgets it
 * @returns {Promise<'yes'|'no'|null>} what it was before
 */
export async function rememberFind(locationId, thing, answer) {
    if (!locationId) return null;
    const now = (AppState._cachedLocations || []).find(l => l.id === locationId)?.gearFinds || {};
    const next = { ...now };
    if (answer) next[thing] = answer; else delete next[thing];
    const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
    if (!(await new FirebaseWorkoutManager(AppState).updateLocation(locationId, { gearFinds: next }))) throw new Error('gym not found');
    return now[thing] || null;
}

// ── On a workout's own page ──────────────────────────────────────────

let _w = null; // { templateId, tip, rows, gym, locationId, redraw }

/**
 * @param {HTMLElement} spot
 * @param {string} templateId
 * @param {() => void} redraw - after the workout changed
 */
export async function drawWorkoutGearNote(spot, templateId, redraw) {
    if (!spot || !AppState.currentUser || !planTemplateIds(AppState._weekPlan || null).includes(templateId)) return;
    try {
        const [{ rulesFor }, { loadPlan }, { loadAllWorkouts }] = await Promise.all([import('./plan-changes-ui.js'), import('../features/plan.js'), import('../data/data-manager.js')]);
        const [plan, workouts] = await Promise.all([loadPlan(), loadAllWorkouts(AppState)]);
        const rules = await rulesFor({ plan, weekPlan: AppState._weekPlan, templates: AppState.workoutPlans || [], workouts: workouts || [], today: AppState.getTodayDateString() });
        const rowsOf = (t) => (Array.isArray(t?.exercises) ? t.exercises : []);
        const rows = rowsOf(rules.templates.find(t => t.id === templateId));
        const locationId = gymIdOf(rules.location);
        let tip = inDoubt(rows, rules);
        // One new thing to look for at a time, on the first workout it suits. Someone new keeps to what they're learning.
        if (!tip && rows.length && locationId && rules.maxLearn > 2) {
            const look = worthLooking(rules.templates.map(t => (inDoubt(rowsOf(t), rules) ? [] : rowsOf(t))), { ...rules, logged: rules.workouts });
            if (look && rules.templates[look.at].id === templateId) tip = look;
        }
        if (!spot.isConnected) return;
        _w = tip ? { templateId, tip, rows, gym: rules.location, locationId, redraw } : null;
        spot.innerHTML = gearNoteHTML(tip, rows, { gym: rules.location, saved: Boolean(locationId), call: (a) => `gearNoteAnswer('${a}')` });
    } catch (e) {
        debugLog('gear note: not shown', e);
    }
}

export function gearNoteAnswer(answer) {
    const w = _w;
    if (!w) return null;
    return once('gear-note', async () => {
        const { tip, rows, templateId, gym, locationId, redraw } = w;
        const to = goesIn(tip, answer);
        const row = rows[tip.index];
        const plan = to && await import('../features/plan-changes.js');
        let done = null;
        const putBack = async () => { if (done) await plan.undoWeekChange(done.week, done.change, { hold: false }); };
        try {
            if (to) {
                const why = answer === 'yes' ? `you found ${THINGS[tip.thing].an}` : `there’s no ${bare(tip.thing)} at your gym`;
                done = await plan.changeNow(templateId, rowName(row), to, { why, main: row.role === 'primary' });
                if (!done) { showNotification("Couldn't find that exercise. Reopen the workout and try again", 'error'); return; }
            }
            let was;
            try { was = await rememberFind(locationId, tip.thing, answer); } catch (e) { await putBack(); throw e; }
            _w = null;
            showNotification(to ? `${to.name} is in for ${rowName(row)}` : gotIt(tip, answer, gym), 'success', null, {
                label: 'Undo',
                onClick: async () => {
                    try {
                        await rememberFind(locationId, tip.thing, was);
                        await putBack();
                        redraw();
                    } catch (e) {
                        console.error('❌ Undo failed:', e);
                        showNotification("Couldn't undo it — try again", 'error');
                    }
                },
            });
            redraw();
        } catch (e) {
            console.error('❌ Gym answer failed:', e);
            showNotification("Couldn't save that — try again", 'error');
        }
    });
}

if (typeof window !== 'undefined') window.gearNoteAnswer = gearNoteAnswer;

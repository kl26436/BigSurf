// Workouts that are different for a while, outside the talk: a line on the Plan
// page with the way back early, and on Home the question once a sore week is
// over. The rules are features/for-now.js.

import { coachIsForMe } from '../data/agreements.js';
import { AppState } from '../utils/app-state.js';
import { once } from './busy.js';
import { escapeHtml, escapeJsArg, showNotification } from './ui-helpers.js';
import { askNow, dropForNow, forNowTag, stillSore } from '../features/for-now.js';
import { daysBetweenDates } from '../features/plan-days.js';
import { homeRowHtml } from './home-ui.js';

const today = () => AppState.getTodayDateString();
const dayName = (date) => new Date(`${date}T12:00:00`).toLocaleDateString('en-US', daysBetweenDates(today(), date) < 7 ? { weekday: 'long' } : { month: 'long', day: 'numeric' });

/** Keep this, tell the pages, and give the way back. */
async function setForNow(value, said) {
    const { updateSetting } = await import('./settings-ui.js');
    const was = AppState.settings?.forNow || null;
    const set = (v) => { // the pages draw themselves when they hear about it
        updateSetting('forNow', v);
        window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'plan', why: 'for-now' } }));
    };
    set(value);
    showNotification(said, 'success', 6000, { label: 'Undo', onClick: () => set(was) });
}

/** "Dumbbells only, through Tuesday." A line for each that's still on. */
export function forNowBandsHTML() {
    const lines = [];
    for (let f = AppState.settings?.forNow; f; f = f.under) {
        if (f.until < today()) continue;
        lines.push(`
        <div class="plan-moved">
            <span>${escapeHtml(`${forNowTag(f)}, through ${dayName(f.until)}.`)}</span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="endForNow('${escapeJsArg(f.why)}')">${f.why === 'sore' ? 'It’s fine again' : 'I’m back early'}</button>
        </div>`);
    }
    return lines.join('');
}

export const endForNow = (why) => once('for-now-end', () => setForNow(dropForNow(AppState.settings?.forNow, why, today()), 'Your workouts are back to normal'));

/** A sore week is over: their answer decides what this week looks like. '' when there's nothing to ask. */
export function howIsItHTML() {
    const it = askNow(AppState.settings, today());
    if (!it) return '';
    const kept = it.lighter ? 'Keep the lighter weights' : 'Keep the other exercises';
    return `
        <div class="home-extra">
            <div class="home-extra__title">How’s your ${escapeHtml(it.joint)}?</div>
            <div class="home-extra__line">${it.weeks >= 2 ? 'It’s been two weeks or more. If it’s still sore, get it looked at by a doctor or physical therapist.' : 'Your easier week is over. Your answer decides what this week looks like.'}</div>
            ${homeRowHtml('It’s fine', 'Your usual workouts', "answerHowIsIt('fine')")}
            ${homeRowHtml('Still sore', `${kept} this week`, "answerHowIsIt('sore')")}
            ${coachIsForMe() ? homeRowHtml('Worse', 'Leave more out, with your coach', "answerHowIsIt('worse')") : ''}
        </div>`;
}

/** @param {'fine'|'sore'|'worse'} how */
export const answerHowIsIt = (how) => once('for-now-answer', async () => {
    const it = askNow(AppState.settings, today());
    if (!it) return;
    if (how === 'fine') { await setForNow(dropForNow(AppState.settings.forNow, 'sore', today()), 'Good. Your usual workouts are back'); return; }
    await setForNow(stillSore(AppState.settings.forNow, today()), 'It stays easier through Sunday');
    if (how !== 'worse') return;
    const { openCoach, send } = await import('./coach-panel.js');
    await openCoach();
    await send(`My ${it.joint} is worse than last week`, { typed: false });
});

if (typeof window !== 'undefined') Object.assign(window, { endForNow, answerHowIsIt });

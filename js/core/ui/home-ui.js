// Home — core/ui/home-ui.js
//
// Home answers "what am I doing today?". This draws it: the week, today's
// workout (before, during and after), a rest day, someone brand new, the
// "Change" sheet and the plain rows underneath. dashboard-ui.js reads the data
// and decides which of these it is.
//
// At most one picture on the page: rows are words. Under Start there is one
// extra row at a time.

import { AppState } from '../utils/app-state.js';
import { guideFor, guidesLoaded, loadGuideIndex } from '../features/exercise-guides.js';
import { formatDuration } from '../utils/date-helpers.js';
import { loggedExercises } from '../features/used-exercises.js';
import { clipVideoHtml, resumeClips } from './exercise-guide-ui.js';
import { escapeAttr, escapeHtml, escapeJsArg, formatSet, showNotification } from './ui-helpers.js';
import { openSheet, closeSheet } from './sheet.js';

const DAY_WORDS = { done: 'done', today: 'today', plan: 'planned', rest: 'rest' };

/** @param {{label: string, call: string, primary?: boolean}} b */
const buttonHtml = (b) => `<button type="button" class="btn ${b.primary ? 'btn-primary' : 'btn-secondary'} home-btn" onclick="${b.call}">${escapeHtml(b.label)}</button>`;

/** A plain row that opens something. */
export function homeRowHtml(title, line, call) {
    return `
        <button type="button" class="row-card row-card--flat home-door" onclick="${call}">
            <span class="row-card__content"><span class="row-card__title">${escapeHtml(title)}</span>${line ? `<span class="row-card__detail">${escapeHtml(line)}</span>` : ''}</span>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>`;
}

/** The date, how the week is going, and a bar per day. Opens the plan, or the week they set themselves (`own`). */
export function weekHtml({ days, count, own = false }) {
    const date = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
    const said = days.map(d => `${d.dayName} ${DAY_WORDS[d.state]}`).join(', ');
    return `
        <button type="button" class="home-week dash-rise" onclick="${own ? 'openOwnWeek()' : 'openBlockPage()'}" aria-label="${escapeAttr(`${date}. ${count}. ${said}. Open your ${own ? 'week' : 'plan'}`)}">
            <span class="home-week__top"><span>${date}</span><span>${escapeHtml(count)}</span></span>
            <span class="home-week__days">${days.map(d => `<span class="home-week__day is-${d.state}${d.isToday ? ' is-now' : ''}">${d.dayName.slice(0, 3)}</span>`).join('')}</span>
        </button>`;
}

export const titleHtml = (title, line) => `
        <div class="dash-rise"><h1 class="home-title">${escapeHtml(title)}</h1>${line ? `<p class="home-line">${escapeHtml(line)}</p>` : ''}</div>`;

/** The page's one picture, still. Its place is kept while the pictures load, so nothing jumps. */
export function pictureHtml(name) {
    if (!name) return '';
    const guide = guideFor(name);
    const src = guide?.still || guide?.thumb;
    if (!src && guidesLoaded()) return '';
    return `<button type="button" class="home-pic dash-rise" data-home-pic="${escapeAttr(name)}" onclick="showExerciseDetail('${escapeJsArg(name)}')" aria-label="${escapeAttr(name)}">${src ? `<img src="${escapeAttr(src)}" alt="" width="400" height="400">` : ''}</button>`;
}

/** Pictures not read yet on the first screen of a launch: fill the place once they are. */
export async function fillPicture(root) {
    const place = root.querySelector('[data-home-pic]:empty, [data-home-clip]');
    if (!place) return;
    await loadGuideIndex();
    if (!place.isConnected) return;
    const { homePic, homeClip } = place.dataset;
    if (homePic) place.outerHTML = guidesLoaded() ? pictureHtml(homePic) : '';
    else {
        place.parentElement.outerHTML = guidesLoaded() ? movingHtml(homeClip) : '';
        startHomeClock(root);
    }
}

/** @param {Array<{name: string, line: string, tone: string}>} rows */
export const rowsHtml = (rows) => (rows.length ? `
        <div class="home-list dash-rise">${rows.map(r => `
            <button type="button" class="home-ex" onclick="showExerciseDetail('${escapeJsArg(r.name)}')">
                <span class="home-ex__name">${escapeHtml(r.name)}</span><span class="home-ex__line${r.tone ? ` is-${r.tone}` : ''}">${escapeHtml(r.line)}</span>
            </button>`).join('')}</div>` : '');

export const buttonsHtml = (buttons) => `<div class="home-btns${buttons.length === 2 && buttons[1].small ? ' home-btns--two' : ''} dash-rise">${buttons.map(buttonHtml).join('')}</div>`;

// ── During a workout ─────────────────────────────────────────────────

let tick = 0;
let live = null; // where the workout is: active-workout-ui.js#whereInWorkout

/** One fact about it: from the workout screen, or from the workout found at launch and not opened yet. */
const about = (key) => AppState.savedData?.[key] || AppState.currentWorkout?.[key] || window.inProgressWorkout?.[key];
const exercisesNow = () => AppState.currentWorkout?.exercises || window.inProgressWorkout?.originalWorkout?.exercises || [];
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** The exercise, moving, inside the border that runs down. Its place is kept while the pictures load. */
function movingHtml(name) {
    if (!name) return '';
    const guide = guideFor(name);
    const picture = guide?.clip ? clipVideoHtml(guide) : guide?.thumb ? `<img src="${escapeAttr(guide.thumb)}" alt="">` : '';
    if (!picture && guidesLoaded()) return '';
    return `<span class="home-now__ring rest-ring" id="home-ring"><span class="${guide?.clip ? 'guide-clip ' : ''}home-now__clip" ${picture ? '' : `data-home-clip="${escapeAttr(name)}"`}>${picture}</span></span>`;
}

/** The exercise they're on, moving, and how long is left to rest. */
export async function duringHtml(allWorkouts) {
    const { whereInWorkout } = await import('../workout/active-workout-ui.js');
    live = whereInWorkout(exercisesNow(), AppState.savedData?.exercises || window.inProgressWorkout?.exercises || {});
    const list = exercisesNow();
    const type = about('workoutType') || 'Workout';
    const name = live.name;
    const started = about('startedAt');
    const mins = started ? Math.floor((Date.now() - new Date(started).getTime()) / 60000) : 0;
    const where = [type, list.length ? `${live.done} of ${list.length} exercise${list.length === 1 ? '' : 's'} done` : null, mins > 0 ? `${formatDuration(mins * 60)} in` : null].filter(Boolean).join(', ');
    const top = name ? loggedExercises(AppState.exerciseDatabase || [], allWorkouts).get(name.trim().toLowerCase())?.top : null;
    return `
        <button type="button" class="home-now dash-rise" onclick="resumeActiveWorkout()" aria-label="Continue workout">
            ${movingHtml(name)}
            <span class="home-now__name">${escapeHtml(name || type)}</span>
            <span class="home-now__where">${escapeHtml(where)}</span>
        </button>
        <div class="home-rest" id="home-rest">
            <span class="home-rest__time" id="home-rest-time" role="timer"></span>
            <span class="home-rest__text"><b id="home-rest-next"></b>${top ? `<span>${escapeHtml(formatSet(top, AppState.globalUnit || 'lbs', { effort: false }))} last time</span>` : ''}</span>
        </div>
        ${buttonsHtml([{ label: 'Continue', call: 'resumeActiveWorkout()', primary: true }])}
        <button type="button" class="btn btn-danger btn-block" onclick="confirmCancelActiveWorkout()">Cancel workout</button>`;
}

function drawRest() {
    const time = document.getElementById('home-rest-time');
    if (!time || !live || !(AppState.currentWorkout || window.inProgressWorkout) || document.getElementById('dashboard')?.classList.contains('hidden')) { stopHomeClock(); return; }
    const { rest, next } = live;
    const left = rest ? Math.max(0, Math.ceil((rest.endsAt - Date.now()) / 1000)) : 0;
    const go = Boolean(rest) && left === 0;
    time.hidden = !rest;
    time.textContent = go ? 'Go' : clock(left);
    document.getElementById('home-rest').classList.toggle('is-go', go);
    document.getElementById('home-rest-next').textContent = !next ? '' : rest && !go ? `Rest, then ${next}` : next[0].toUpperCase() + next.slice(1);
    const ring = document.getElementById('home-ring');
    ring?.classList.toggle('is-go', go);
    ring?.style.setProperty('--rest-left', rest ? String(go ? 100 : (left / rest.duration) * 100) : '0');
    // The rest ends here too: the same buzz and chime as on the workout screen.
    if (go && !rest.over) {
        rest.over = true;
        import('../workout/active-workout-ui.js').then(m => m.resumeRestTimerIfActive()).catch(() => {});
    }
}

export function startHomeClock(root) {
    stopHomeClock();
    resumeClips(root);
    drawRest();
    if (live?.rest) tick = setInterval(drawRest, 500);
}
export function stopHomeClock() {
    clearInterval(tick);
    tick = 0;
}

// ── Someone brand new ────────────────────────────────────────────────

/** Two ready-made workouts (`open` is that page's own ready call), a plan, or an empty start. */
export async function newcomerHtml() {
    let picks = [];
    try {
        picks = await (await import('./ready-workouts-ui.js')).firstWorkouts();
    } catch { /* the buttons below still start a workout */ }
    return `
        ${titleHtml(picks.length ? 'Pick your first workout' : 'Your first workout', 'Or set up your days, now or as you go.')}
        ${picks.length ? `<div class="home-picks dash-rise">${picks.map(p => `
            <button type="button" class="home-pick" onclick="${p.open}">
                <span class="home-pick__top"><b>${escapeHtml(p.name)}</b><span>Easy, ${Number(p.minutes)} min</span></span>
                <span class="home-pick__line">${escapeHtml(p.line)}</span>
            </button>`).join('')}</div>` : ''}
        <button type="button" class="home-link" onclick="openReadyWorkouts()">See all ready-made workouts</button>
        ${buttonsHtml([
        { label: 'Make me a plan', call: "openPlanStart('home')", primary: true },
        { label: 'Build my own week', call: 'openOwnWeek()' },
        { label: 'Start empty, add as I go', call: 'startFreestyleWorkout()' },
    ])}`;
}

// ── Change today ─────────────────────────────────────────────────────

const SHEET = 'home-change';
let coachCall = null;

/** A changed week has its own conversation with the coach. null: the trainer, with the plan. */
export const setCoachCall = (call) => { coachCall = call; };

/** Everything that isn't "Start today's workout". A plan that runs in order has its own: order-ui.js#openOrderMenu. */
export function openHomeChange(templateId = null) {
    const t = templateId ? (AppState.workoutPlans || []).find(x => (x.id || x.day) === templateId) : null;
    const choice = (label, line, call) => `
        <button type="button" class="order-choice" onclick="closeHomeChange(); ${call}">
            <span class="order-choice__title">${label}</span><span class="order-choice__line">${escapeHtml(line)}</span>
        </button>`;
    openSheet({
        id: SHEET,
        title: 'Change today',
        bodyHTML: `<div class="order-choices">
            ${choice('Do a different workout', 'Pick from all your workouts.', "navigateTo('workout-selector')")}
            ${choice('Start empty', 'Add exercises as you go.', 'startFreestyleWorkout()')}
            ${t ? choice(`Edit ${escapeHtml(t.name || t.day)}`, 'Its exercises and its days.', `editTemplate('${escapeJsArg(templateId)}')`) : ''}
            ${coachCall ? choice('Ask your coach', 'Short on time, sore, or at a different gym.', coachCall)
        : choice('Talk to your coach', 'Short on time, a machine is taken, or something hurts.', `talkAboutPlan(${templateId ? `'${escapeJsArg(templateId)}'` : ''})`)}
        </div>`,
    });
}
/** The plan with the trainer under it, on this workout. Without a plan it's the coach. */
async function talkAboutPlan(templateId = null) {
    try {
        if (!(await (await import('./own-plan-ui.js')).openOwnPlan({ templateId }))) window.bottomNavTo('ai-coach');
    } catch (e) {
        console.error('❌ Opening the plan with the trainer failed:', e);
        showNotification('Couldn’t open your plan — try again', 'error');
    }
}

export const closeHomeChange = () => closeSheet(SHEET, { immediate: true });

if (typeof window !== 'undefined') {
    window.openHomeChange = openHomeChange;
    // The page loads when it's first opened.
    window.openOwnWeek = async () => (await import('./own-week-ui.js')).openOwnWeek();
    window.closeHomeChange = closeHomeChange;
    window.talkAboutPlan = talkAboutPlan;
}

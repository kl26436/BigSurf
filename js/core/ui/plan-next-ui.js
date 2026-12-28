// What comes next for the plan: the card that suggests another type when this
// one has stopped fitting, a focus on one or two muscles, and what probably
// follows this plan. The card and the focus line are on the Plan page; Home
// has one row that leads there. Loaded only when there's something to show or a button is tapped.
//
// features/plan-suggest.js decides whether to suggest and features/focus.js
// what a focus does. Nothing here changes a plan without a tap.

import { AppState } from '../utils/app-state.js';
import { openSuggestion } from '../features/plan-suggest.js';
import { FOCUS_WEEKS, MAX_FOCUS, FOCUS_MUSCLES, newFocus, focusOn, focusWords, weeksLeft, focusPreview, focusChoices } from '../features/focus.js';
import { mainLiftsOf } from '../features/exercise-clock.js';
import { answersFrom, PROGRAMS } from '../features/program-catalog.js';
import { roadAhead } from '../features/program-path.js';
import { planTemplateIds } from '../features/plan-days.js';
import { replacePlanFields } from '../features/plan.js';
import { escapeHtml, escapeJsArg, showNotification } from './ui-helpers.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { once } from './busy.js';

const FOCUS_SHEET = 'plan-focus';
const TITLES = { back: 'Welcome back', eased: 'Ready for full training again?', sore: 'Time to ease off?' };

let _shown = null; // the suggestion on screen
let _focus = null; // { templates, mains, picked } while the sheet is open

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const redraw = () => window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'plan', why: 'plan-next' } }));

// ── The card ─────────────────────────────────────────────────────────

function cardHTML(s) {
    const back = Boolean(s.goBack);
    const offer = back ? '' : s.ask ? '<div class="plan-notice__text">Answer a few quick questions and see three plans that suit you.</div>' : `<div class="plan-next__name">${escapeHtml(s.name)}</div>${s.length ? `<div class="plan-notice__text plan-next__len">${s.length} days, then repeat</div>` : ''}`;
    return `
        <section class="hero-card plan-notice plan-next" aria-label="A suggestion for your plan">
            <div class="plan-notice__title">${TITLES[s.code] || 'Time for a change?'}</div>
            <div class="plan-notice__text">${escapeHtml(s.message)}</div>
            ${offer}
            ${s.why ? `<div class="plan-notice__text">${escapeHtml(s.why)}</div>` : ''}
            ${back ? '' : `<div class="plan-notice__text">${PROGRAMS[s.programId]?.gentle ? 'Your plan is kept, so you can go back to it after.' : 'Your main lifts and their history carry over either way.'}</div>`}
            <button type="button" class="btn btn-primary btn-block" onclick="${back ? `planNextGoBack('${escapeJsArg(s.goBack)}')` : 'planNextSee()'}">${back ? 'Go back to my old plan' : s.ask ? 'Find a plan that fits' : 'See this plan'}</button>
            <div class="plan-next__more">
                ${s.ask ? '' : '<button type="button" class="btn btn-secondary btn-sm" onclick="planNextSee(true)">Something else</button>'}
                <button type="button" class="btn btn-secondary btn-sm" onclick="planNextKeep()">Keep my plan</button>
            </div>
        </section>`;
}

function focusLineHTML(focus, today) {
    const n = weeksLeft(focus, today);
    return `
        <div class="row-card row-card--flat row-card--static order-day">
            <span class="row-card__content">
                <span class="row-card__title">${escapeHtml(cap(focusWords(focus.muscles)))} focus</span>
                <span class="row-card__detail">${n === 1 ? 'Last week' : `${n} weeks left`}</span>
            </span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="stopFocus()">Stop</button>
        </div>`;
}

/** @param {{plan, weekPlan, workouts, today}} ctx @returns {string} the card and the focus line, or '' */
export function planNextHTML(ctx) {
    _shown = openSuggestion({ ...ctx, settings: AppState.settings || {} }, ctx.today);
    const focus = ctx.plan && !ctx.plan.paused && focusOn(ctx.plan.focus, ctx.today) ? focusLineHTML(ctx.plan.focus, ctx.today) : '';
    return `${_shown ? cardHTML(_shown) : ''}${focus}`;
}

/** The same suggestion as one row, for Home. null when there's none. */
export function planNextWords(ctx) {
    const s = openSuggestion({ ...ctx, settings: AppState.settings || {} }, ctx.today);
    return s ? { title: TITLES[s.code] || 'Time for a change?', line: s.message } : null;
}

/** The Plan page's two spots: the same card and line at the top, what probably follows further down. */
export function drawPlanNext(ctx) {
    const top = document.getElementById('plan-next');
    if (top) top.innerHTML = planNextHTML(ctx);
    const road = document.getElementById('plan-road');
    if (road) road.innerHTML = roadHTML(ctx);
}

function roadHTML({ plan, today }) {
    if (!plan || plan.paused || !plan.startedOn || !PROGRAMS[plan.programId]) return '';
    const next = roadAhead({ current: plan.programId, answers: answersFrom(AppState.settings || {}, plan), startedOn: plan.startedOn, tried: plan.tried || [] }).slice(1);
    if (!next.length) return '';
    const when = (d) => (d <= today ? 'Whenever you’re ready' : `Around ${new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: d.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric' })}`);
    return `
        <details class="plan-past">
            <summary>What probably comes next</summary>
            <ul class="plan-list">${next.map(n => `<li><b>${escapeHtml(n.name)}</b>. ${escapeHtml(when(n.from))}. ${escapeHtml(n.why || '')}</li>`).join('')}</ul>
            <p class="plan-ask__hint">A guess for now. It’s worked out again as you go, and nothing changes without your yes.</p>
        </details>`;
}

export async function planNextSee(other = false) {
    if (!_shown) return;
    const { openPlanStart, openSuggestedPlan } = await import('./plan-start-ui.js');
    if (_shown.ask) openPlanStart('plan');
    else openSuggestedPlan(_shown, { other: other === true });
}

export async function planNextGoBack(beforeId) {
    (await import('./plan-start-ui.js')).planGoBack(beforeId);
}

export function planNextKeep() {
    return once('plan-next', async () => {
        if (!_shown) return;
        const { date: _date, ...s } = _shown;
        if (!await replacePlanFields({ suggestion: { ...s, answer: 'kept', date: AppState.getTodayDateString() } })) {
            showNotification("Couldn't save that — try again", 'error');
            return;
        }
        showNotification(`Keeping your plan. We won’t ask again for ${s.code === 'eased' ? 'two' : 'eight'} weeks`, 'success', 2500);
        redraw();
    });
}

// ── A focus ──────────────────────────────────────────────────────────

export function openFocusSheet() {
    return once('plan-focus', async () => {
        const ids = new Set(planTemplateIds(AppState._weekPlan));
        const templates = (AppState.workoutPlans || []).filter(t => ids.has(t.id));
        const { loadAllWorkouts } = await import('../data/data-manager.js');
        const mains = mainLiftsOf({ templates, workouts: (await loadAllWorkouts(AppState)) || [], today: AppState.getTodayDateString() });
        _focus = { templates, mains, picked: [] };
        const can = new Set(focusChoices(templates, { mains }));
        openSheet({
            id: FOCUS_SHEET, title: 'Add a focus',
            subtitle: `Pick one or two muscles to bring up for ${FOCUS_WEEKS === 6 ? 'six' : FOCUS_WEEKS} weeks. Workouts that train them get a set or two more there and that many fewer somewhere else, so they take the same time.`,
            bodyHTML: `
                <div class="plan-ask__chips" role="group" aria-label="Muscles">${FOCUS_MUSCLES.map(m => `
                    <button type="button" class="chip" aria-pressed="false" ${can.has(m) ? '' : 'disabled'} onclick="focusPick('${m}', this)">${cap(m)}</button>`).join('')}</div>
                ${can.size < FOCUS_MUSCLES.length ? '<p class="plan-ask__hint">Your plan has nothing to add a set to for the ones you can’t pick.</p>' : ''}
                <div id="plan-focus-shows" aria-live="polite"></div>`,
            actions: [{ label: 'Not now', onClick: 'closeFocusSheet()' }, { label: 'Pick a muscle', onClick: 'saveFocus()', primary: true, disabled: true }],
        });
        drawFocus();
    });
}

export function closeFocusSheet() {
    closeSheet(FOCUS_SHEET);
}

function drawFocus() {
    const sheet = sheetById(FOCUS_SHEET);
    if (!sheet || !_focus) return;
    const { picked, templates, mains } = _focus;
    const save = sheet.el.querySelector('.sheet__action--primary');
    if (save) {
        save.disabled = !picked.length;
        save.textContent = picked.length ? `Focus on ${focusWords(picked)}` : 'Pick a muscle';
    }
    const spot = sheet.el.querySelector('#plan-focus-shows');
    if (spot) spot.innerHTML = picked.length ? `
        <div class="field-label plan-next__does">What it does</div>
        <ul class="plan-list">${focusPreview(templates, picked, { mains }).map(t => `<li><b>${escapeHtml(t.name)}</b>: one more set of ${escapeHtml(t.more.join(' and '))}, one fewer of ${escapeHtml(t.fewer.join(' and '))}</li>`).join('')}</ul>
        <p class="plan-ask__hint">Your saved workouts stay as they are, and lighter weeks stay light.</p>` : '';
}

/** Tapping a third muscle lets go of the first. */
export function focusPick(muscle) {
    if (!_focus) return;
    const { picked } = _focus;
    _focus.picked = picked.includes(muscle) ? picked.filter(m => m !== muscle) : [...picked, muscle].slice(-MAX_FOCUS);
    sheetById(FOCUS_SHEET)?.el.querySelectorAll('.plan-ask__chips .chip').forEach((b) => {
        const on = _focus.picked.includes(b.textContent.trim().toLowerCase());
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
    });
    drawFocus();
}

async function setFocus(focus) {
    if (await replacePlanFields({ focus })) { redraw(); return true; }
    showNotification("Couldn't save that — try again", 'error');
    return false;
}

export function saveFocus() {
    return once('plan-focus', async () => {
        if (!_focus?.picked.length) return;
        const { picked } = _focus;
        if (!await setFocus(newFocus(picked, AppState.getTodayDateString()))) return;
        closeSheet(FOCUS_SHEET);
        showNotification(`${cap(focusWords(picked))} focus is on, from your next workout`, 'success', 6000, { label: 'Undo', onClick: () => setFocus(null) });
    }, { button: document.querySelector(`#${FOCUS_SHEET} .sheet__action--primary`), label: 'Saving…' });
}

export function stopFocus() {
    return once('plan-focus', async () => {
        const { loadPlan } = await import('../features/plan.js');
        const was = (await loadPlan())?.focus || null;
        if (!was || !await setFocus(null)) return;
        showNotification(`${cap(focusWords(was.muscles))} focus stopped`, 'success', 6000, { label: 'Undo', onClick: () => setFocus(was) });
    });
}

if (typeof window !== 'undefined') {
    window.planNextSee = planNextSee;
    window.planNextGoBack = planNextGoBack;
    window.planNextKeep = planNextKeep;
    window.openFocusSheet = openFocusSheet;
    window.closeFocusSheet = closeFocusSheet;
    window.focusPick = focusPick;
    window.saveFocus = saveFocus;
    window.stopFocus = stopFocus;
}

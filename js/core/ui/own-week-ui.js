// "Your week": Monday to Sunday, set all at once or a day at a time. A tap
// saves, so there is nothing to finish, and an open day is fine for good.
//
// What a change does is decided in features/own-week.js. The same save is used
// from a workout's own page (its day buttons) and after a workout ("Do this
// every Monday?"), so there is one place a day is kept.

import { AppState } from '../utils/app-state.js';
import { debugLog } from '../utils/config.js';
import { normalizeExercisesToArray } from '../utils/template-helpers.js';
import { countSet, dayNames, daysOf, nameFor, openDays, placedLine, weekOf, weekTip, withDay, withDays } from '../features/own-week.js';
import { DAY_KEYS, DAY_LABELS, dayKeyOf, isOwnWeek, loadWeekPlan, saveWeekPlan } from '../features/week-plan.js';
import { sizeLine } from '../features/home-day.js';
import { once } from './busy.js';
import { forNowBandsHTML } from './for-now-ui.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr, escapeHtml, escapeJsArg, showNotification } from './ui-helpers.js';

/** Their workouts, with the id a week plan knows them by. */
const workouts = () => (AppState.workoutPlans || []).map(t => ({ ...t, id: t.id || t.day, name: t.name || t.day }));

// ── The week, and saving it ──────────────────────────────────────────

let _pending = null;               // the newest week not saved yet
let _saving = Promise.resolve();   // one save at a time, in the order they were tapped

/** The week as it stands, changes still being saved included. */
export const weekNow = () => _pending || weekOf(AppState._weekPlan || null, workouts());

/** Can they set their own days? False until the plan and its weeks have been read. */
export const weekIsTheirs = () => AppState._weekPlan !== undefined && isOwnWeek(AppState._weekPlan, AppState._activeProgram, workouts());

/** The same, after reading what isn't read yet. */
export async function readWeek() {
    try {
        if (AppState._weekPlan === undefined) await loadWeekPlan();
        if (AppState._activeProgram === undefined) await (await import('../features/program-session.js')).loadActiveProgram();
    } catch (e) { debugLog('your week: not read', e); }
    return weekIsTheirs();
}

/** @returns {Promise<boolean>} false when it wasn't saved; the week is then what it was */
export function saveWeek(next) {
    _pending = next;
    const run = _saving.then(async () => {
        const ok = await saveWeekPlan(next.days, next.restDays);
        if (_pending === next) _pending = null;
        if (!ok) showNotification("Couldn't save your week — try again", 'error');
        try { (await import('../features/plan.js')).clearPlanCache(); } catch (e) { debugLog('your week: plan cache', e); }
        window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'plan', why: 'own-week' } }));
        if (!ok) redraw();
        return ok;
    });
    _saving = run.catch(() => false);
    return run;
}

const isShown = (id) => { const el = document.getElementById(id); return Boolean(el && !el.classList.contains('hidden')); };

/** Whichever page shows days. */
function redraw() {
    if (isShown('own-week-section')) drawWeek();
    if (isShown('workout-editor-section')) import('./template-selection.js').then(m => m.renderActiveWorkoutEditor()).catch(() => {});
}

/** Back to what that day was. Only that day: more may have been filled in since. */
const undoDay = (key, before) => ({
    label: 'Undo',
    onClick: () => { saveWeek(withDay(weekNow(), key, before.restDays.includes(key) ? 'rest' : before.days[key])); redraw(); },
});

/** Put a workout on a day, say so, and offer the way back. */
export function placeOnDay(key, id) {
    const before = weekNow();
    const saved = saveWeek(withDay(before, key, id));
    showNotification(placedLine(before, key, id, workouts()), 'success', null, undoDay(key, before));
    return saved;
}

/** One of the day buttons on a workout: on that day, or off it. */
export function toggleDayOf(id, key) {
    const before = weekNow();
    if (before.days[key] === id) saveWeek(withDay(before, key, null));
    else if (before.days[key]) placeOnDay(key, id);
    else saveWeek(withDay(before, key, id));
    redraw();
}

/** Exactly these days. Says nothing: the finish screen has its own line. */
export const setDaysOf = (id, keys) => saveWeek(withDays(weekNow(), id, keys));

// ── The page ─────────────────────────────────────────────────────────

// The day a ready-made workout is being picked for: { label, part, put, page }.
// `put` takes the workout, `page` is where to go back to.
let _forDay = null;

export const pickingFor = () => _forDay;
export const stopPicking = () => { _forDay = null; };
/** Open the ready-made workouts for a day. */
export function pickReady(day) {
    _forDay = day;
    window.navigateTo('ready-workouts');
}

/** Their week, or whatever sets the days for a plan the app made. */
export async function openOwnWeek() {
    if (await readWeek()) window.navigateTo('own-week');
    else window.openWeekPlanSheet?.();
}

export async function renderOwnWeek() {
    stopPicking();
    const container = document.getElementById('own-week-content');
    if (!container) return;
    if (!container.childElementCount) container.innerHTML = '<div class="skeleton skeleton-card"></div>';
    if (!(await readWeek())) { window.navigateTo('plan', { replace: true }); return; }
    drawWeek();
}

function drawWeek() {
    const container = document.getElementById('own-week-content');
    if (!container) return;
    const week = weekNow();
    const all = workouts();
    const set = countSet(week);
    const today = dayKeyOf(new Date(`${AppState.getTodayDateString()}T12:00:00`));
    const sub = document.getElementById('own-week-sub');
    if (sub) sub.textContent = set ? `${set} workout day${set === 1 ? '' : 's'}, repeats every week` : '';
    const line = !set ? 'Tap a day to fill it. Any order, as many as you like.'
        : openDays(week).length ? 'Open days are fine. Fill them whenever.' : 'This repeats every week.';
    const tip = weekTip(week, all.map(t => ({ ...t, exercises: normalizeExercisesToArray(t.exercises) })), AppState.exerciseDatabase || []);
    container.innerHTML = `
        ${forNowBandsHTML()}
        ${tip ? `
        <div class="own-week__tip">
            <span>${escapeHtml(tip.text)}</span>
            ${tip.day ? `<button type="button" class="btn btn-secondary btn-sm" onclick="ownWeekReady('${tip.day}', '${tip.part}')" aria-label="${escapeAttr(`Add ${tip.part.toLowerCase()} on ${DAY_LABELS[tip.day]}`)}">Add</button>` : ''}
        </div>` : `<p class="own-week__line">${line}</p>`}
        <div class="group">${DAY_KEYS.map(d => dayRow(d, week, all, d === today)).join('')}</div>
        ${set > 1 ? `
        <button type="button" class="row-card row-card--flat own-week__order" onclick="ownWeekInOrder(this)">
            <span class="row-card__content"><span class="row-card__title">Follow these in order instead</span><span class="row-card__detail">Miss a day and the next one waits for you.</span></span>
        </button>` : ''}`;
}

function dayRow(key, week, all, isToday) {
    const t = week.days[key] ? all.find(x => x.id === week.days[key]) : null;
    const rest = week.restDays.includes(key);
    const name = t ? t.name : rest ? 'Rest' : 'Open';
    const right = t ? '<i class="fas fa-chevron-right own-day__go" aria-hidden="true"></i>' : `<span class="own-day__do">${rest ? 'Change' : 'Add'}</span>`;
    const call = t ? `showWorkoutEditor('${escapeJsArg(t.id)}')` : `openOwnDay('${key}')`;
    return `
        <button type="button" class="own-day${t ? ' is-set' : ''}${isToday ? ' is-today' : ''}" onclick="${call}" aria-label="${escapeAttr(`${DAY_LABELS[key]}: ${name}`)}">
            <span class="own-day__when">${DAY_LABELS[key].slice(0, 3)}</span>
            <span class="own-day__what"><b>${escapeHtml(name)}</b>${t ? `<span>${escapeHtml(sizeLine(t, AppState.workouts || []))}</span>` : ''}</span>
            ${right}
        </button>`;
}

// ── One day ──────────────────────────────────────────────────────────

const DAY_SHEET = 'own-day-sheet';
export const choice = (title, line, call) => `
    <button type="button" class="order-choice" onclick="${call}">
        <span class="order-choice__title">${escapeHtml(title)}</span><span class="order-choice__line">${escapeHtml(line)}</span>
    </button>`;

/** Their own workouts: the ones they meant for this day, then the latest. Built-in ones are under ready-made. */
export function mineFor(key) {
    const meant = (t) => Boolean(key) && (t.suggestedDays || []).includes(DAY_LABELS[key].toLowerCase());
    return workouts().filter(t => !t.archived && !t.isDefault && normalizeExercisesToArray(t.exercises).length)
        .sort((a, b) => meant(b) - meant(a) || String(b.lastUsedDate || b.lastUpdated || '').localeCompare(String(a.lastUsedDate || a.lastUpdated || '')));
}

const FIRST = 4;

/** What goes on an open or a rest day. `all`: every workout of theirs, not just the first few. */
export function openOwnDay(key, all = false) {
    const week = weekNow();
    const day = DAY_LABELS[key];
    const mine = mineFor(key);
    const rest = week.restDays.includes(key);
    const line = (t) => { const on = daysOf(week, t.id); return on.length ? `Also on ${dayNames(on)}` : 'One of yours'; };
    const rows = (all ? mine : mine.slice(0, FIRST)).map(t => choice(t.name, line(t), `ownDayUse('${key}', '${escapeJsArg(t.id)}')`)).join('');
    openSheet({
        id: DAY_SHEET,
        title: day,
        bodyHTML: `<div class="group">
            ${rows}
            ${all ? '' : `
            ${mine.length > FIRST ? choice('All your workouts', `${mine.length} to choose from`, `openOwnDay('${key}', true)`) : ''}
            ${choice('Pick a ready-made workout', 'By body part. Change anything in it.', `ownWeekReady('${key}')`)}
            ${choice('Build it myself', 'Choose the exercises one by one', `ownDayBuild('${key}')`)}
            ${rest ? choice('Leave it open', 'Decide on the day', `ownDaySet('${key}', '')`) : choice('Rest day', 'Nothing planned, on purpose', `ownDaySet('${key}', 'rest')`)}
            `}
        </div>
            ${all || rest ? '' : `<p class="own-week__line">Not sure yet? Leave it open. On ${day} you can add exercises as you go, then keep them.</p>`}`,
        actions: [{ label: 'Close', onClick: 'closeOwnDay()' }],
    });
}
const closeOwnDay = () => closeSheet(DAY_SHEET);

function ownDayUse(key, id) {
    closeSheet(DAY_SHEET);
    placeOnDay(key, id);
    redraw();
}

function ownDaySet(key, value) {
    closeSheet(DAY_SHEET);
    saveWeek(withDay(weekNow(), key, value));
    redraw();
}

/** The ready-made page, for this day. Its workout page then says "Put it on Monday". */
function ownWeekReady(key, part = '') {
    closeSheet(DAY_SHEET, { immediate: true });
    pickReady({
        label: DAY_LABELS[key], part, page: 'own-week',
        put: async ({ name, category, exercises }) => {
            const made = await (await import('./template-selection.js')).saveNewWorkout(exercises, () => name, category);
            if (made) placeOnDay(key, made);
            return Boolean(made);
        },
    });
}

/** Pick exercises, and it's a workout on that day: named, saved, and open to change. */
async function ownDayBuild(key) {
    closeSheet(DAY_SHEET, { immediate: true });
    const { openSharedAddExerciseSheet } = await import('../workout/active-workout-ui.js');
    openSharedAddExerciseSheet({
        title: `Exercises for ${DAY_LABELS[key]}`,
        alreadyAdded: [],
        onSelectMany: (exercises) => once('own-day-build', async () => {
            const page = await import('./template-selection.js');
            const made = await page.saveNewWorkout(exercises, (rows) => nameFor(rows, AppState.exerciseDatabase || [], workouts().map(t => t.name)));
            if (!made) return;
            placeOnDay(key, made);
            page.showWorkoutEditor(made);
        }),
    });
}

/** The same workouts, one after the other instead of on fixed days. */
function ownWeekInOrder(button) {
    return once('week-plan-save', async () => {
        const before = weekNow();
        await _saving;
        const { followInOrder, sameDaysEveryWeek } = await import('../features/order-actions.js');
        if (!(await followInOrder(before.days))) { showNotification("Couldn't save — try again", 'error'); return; }
        window.navigateTo('plan', { replace: true });
        showNotification('Your plan runs in order now', 'success', null, { label: 'Undo', onClick: async () => {
            if (await sameDaysEveryWeek(before.days, before.restDays)) window.navigateTo('own-week', { replace: true });
        } });
    }, { button, label: 'Saving…' });
}

if (typeof window !== 'undefined') {
    window.addEventListener('bigsurf:data-changed', (e) => { if (e.detail?.why === 'for-now' && isShown('own-week-section')) drawWeek(); });
    window.openOwnWeek = openOwnWeek;
    window.openOwnDay = openOwnDay;
    window.closeOwnDay = closeOwnDay;
    window.ownDayUse = ownDayUse;
    window.ownDaySet = ownDaySet;
    window.ownWeekReady = ownWeekReady;
    window.ownDayBuild = ownDayBuild;
    window.ownWeekInOrder = ownWeekInOrder;
}

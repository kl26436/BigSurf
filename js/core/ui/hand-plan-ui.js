// "Your own plan": building one by hand while another keeps running. Opened
// from the Plan page. Start from an empty week or a copy of the plan they're
// on, change any day or workout, and use it when it's right.
//
// What a change does is decided in features/hand-plan.js. The draft is saved as
// they go, in a record of its own; the running plan is only read.

import { AppState } from '../utils/app-state.js';
import { debugLog } from '../utils/config.js';
import { normalizeExercisesToArray } from '../utils/template-helpers.js';
import {
    addDay, addWorkout, asWeek, canAddDay, changeWorkout, copyPlan, countDays, dayName, daysWith, emptyPlan, goalOf, isUnfinished, notReady, planLine, removeDay, shortDay, toDraft, withDay, withMode,
} from '../features/hand-plan.js';
import { listed, nameFor, weekTip } from '../features/own-week.js';
import { loadGuideIndex } from '../features/exercise-guides.js';
import { planTemplateIds } from '../features/plan-days.js';
import { templateType } from '../features/plan-week.js';
import { DAY_KEYS } from '../features/week-plan.js';
import { minutesOf } from '../features/ready-workouts.js';
import { once } from './busy.js';
import { choice, mineFor, openOwnWeek, pickReady, readWeek, stopPicking } from './own-week-ui.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr, escapeHtml, escapeJsArg, showNotification } from './ui-helpers.js';
import { workoutTypePicHtml } from './workout-type-picture.js';

const CHOICE_SHEET = 'hand-plan-start';
const DAY_SHEET = 'hand-plan-day';
const FIRST = 4;

// ── The draft, and saving it ─────────────────────────────────────────

let _draft = null;                 // { uid, plan }
let _saving = Promise.resolve(true);

const uid = () => AppState.currentUser?.uid || null;
const planNow = () => (_draft && _draft.uid === uid() ? _draft.plan : null);

/** Keep it. Taps made while one save is on its way go out together in the next. */
function save(plan) {
    const mine = { uid: uid(), plan };
    _draft = mine;
    _saving = _saving.then(async () => {
        if (_draft !== mine) return true;
        try {
            await (await import('../features/plan-use.js')).saveHandPlan(plan);
            return true;
        } catch (e) {
            console.error('❌ Saving the new plan failed:', e);
            showNotification("Couldn't save that — try again", 'error');
            return false;
        }
    });
    return _saving;
}

/** The one they started, read again unless a change is still on its way. Null when there is none to go on with. */
async function readDraft() {
    await _saving;
    const { readHandPlan } = await import('../features/plan-use.js');
    const plan = await readHandPlan();
    _draft = isUnfinished(plan) ? { uid: uid(), plan } : null;
    return planNow();
}

/** For the Plan page: "3 workout days so far", or '' when they aren't building one. */
export async function unfinishedLine() {
    try {
        const plan = await readDraft();
        return plan ? planLine(plan) : '';
    } catch (e) { debugLog('own plan: not read', e); return ''; }
}

// ── Starting one ─────────────────────────────────────────────────────

/** Where building by hand happens: their week when no plan is running, else a new plan beside it. */
export function openHandPlan() {
    return once('hand-plan-open', async () => {
        if (!uid()) return;
        if (await readWeek()) { await openOwnWeek(); return; }
        let plan;
        try { plan = await readDraft(); } catch (e) {
            console.error('❌ Your own plan failed to load:', e);
            showNotification("Couldn't open that — check your connection", 'error');
            return;
        }
        if (plan) window.navigateTo('hand-plan');
        else if (planTemplateIds(AppState._weekPlan).length) askHow();
        else start(emptyPlan());
    });
}

function askHow() {
    openSheet({
        id: CHOICE_SHEET,
        title: 'Build your own plan',
        bodyHTML: `<div class="order-choices">
            ${choice('Start from an empty week', 'Put a workout on Monday, then fill the other days', "handPlanStart('empty')")}
            ${choice('Start from a copy of my plan', 'Same days and workouts. Change what you like.', "handPlanStart('copy')")}
            <p class="own-week__line">The plan you’re on stays as it is until you choose to switch.</p>
        </div>`,
        actions: [{ label: 'Close', onClick: 'closeHandPlanStart()' }],
    });
}
const closeHandPlanStart = () => closeSheet(CHOICE_SHEET);

async function handPlanStart(how) {
    closeSheet(CHOICE_SHEET, { immediate: true });
    if (how === 'empty') { start(emptyPlan()); return; }
    let name = '';
    try { name = (await (await import('../features/plan.js')).loadPlan())?.name || ''; } catch (e) { debugLog('own plan: name not read', e); }
    start(copyPlan(AppState._weekPlan, (AppState.workoutPlans || []).map(t => ({ ...t, id: t.id || t.day, exercises: normalizeExercisesToArray(t.exercises) })), { name }));
}

/** An empty one isn't saved until something is in it. */
function start(plan) {
    const before = planNow();
    if (Object.keys(plan.workouts).length || before) save(plan);
    else _draft = { uid: uid(), plan };
    window.navigateTo('hand-plan');
    document.getElementById('hand-plan-content')?.scrollTo?.(0, 0);
    window.scrollTo(0, 0);
    if (before) showNotification('Started over', 'info', null, { label: 'Undo', onClick: () => { save(before); draw(); } });
}

// ── The page ─────────────────────────────────────────────────────────

export async function renderHandPlan() {
    stopPicking();
    const container = document.getElementById('hand-plan-content');
    if (!container) return;
    if (!planNow()) {
        container.innerHTML = '<div class="skeleton skeleton-card"></div>';
        try { await readDraft(); } catch (e) { debugLog('own plan: not read', e); }
        if (!planNow()) { window.navigateTo('plan', { replace: true }); return; }
    }
    draw();
    if (await loadGuideIndex()) draw(); // the pictures
}

const isShown = (id) => { const el = document.getElementById(id); return Boolean(el && !el.classList.contains('hidden')); };

/** Whichever page shows days. */
function redraw() {
    if (isShown('hand-plan-section')) draw();
    if (isShown('workout-editor-section')) import('./template-selection.js').then(m => m.renderActiveWorkoutEditor()).catch(() => {});
}

function change(next) {
    save(next);
    redraw();
}

function draw() {
    const container = document.getElementById('hand-plan-content');
    const plan = planNow();
    if (!container || !plan) return;
    const sub = document.getElementById('hand-plan-sub');
    if (sub) sub.textContent = planLine(plan);
    const inOrder = plan.mode === 'order';
    const workouts = Object.entries(plan.workouts).map(([id, w]) => ({ id, ...w }));
    const tip = inOrder ? null : weekTip(asWeek(plan), workouts, AppState.exerciseDatabase || []);
    const mode = (value, label) => `<button type="button" class="${plan.mode === value ? 'active' : ''}" aria-pressed="${plan.mode === value}" onclick="handPlanMode('${value}')">${label}</button>`;
    container.innerHTML = `
        <p class="own-week__line">Saved as you go. The plan you’re on keeps running until you use this one.</p>
        <div class="segmented hand-plan__mode" role="group" aria-label="How the days run">${mode('week', 'Same days every week')}${mode('order', 'One after another')}</div>
        ${tip ? `
        <div class="own-week__tip">
            <span>${escapeHtml(tip.text)}</span>
            ${tip.day ? `<button type="button" class="btn btn-secondary btn-sm" onclick="handPlanReady(${DAY_KEYS.indexOf(tip.day)}, '${tip.part}')" aria-label="${escapeAttr(`Add ${tip.part.toLowerCase()} on ${dayName(plan, DAY_KEYS.indexOf(tip.day))}`)}">Add</button>` : ''}
        </div>` : ''}
        <div class="group">${plan.days.map((_, i) => dayRow(plan, i)).join('')}</div>
        ${canAddDay(plan) ? '<button type="button" class="btn btn-secondary btn-block hand-plan__add" onclick="handPlanAddDay()">Add a day</button>' : ''}
        <button type="button" class="btn btn-primary btn-block hand-plan__use" onclick="handPlanUse(this)" ${countDays(plan) ? '' : 'disabled'}>Switch to this plan now</button>
        <button type="button" class="btn btn-secondary btn-block hand-plan__later" onclick="handPlanLater()" ${countDays(plan) ? '' : 'disabled'}>Save for later</button>
        <p class="own-week__line hand-plan__after">“Save for later” keeps the plan you’re on. If you switch, you can go back for 30 days.</p>
        <button type="button" class="btn-text-small" onclick="handPlanAgain()">Start over</button>`;
}

/** The same words as at the top of the workout's own page. */
const sizeOf = ({ exercises: rows }) => (rows.length ? `${rows.length} exercise${rows.length === 1 ? '' : 's'}, about ${minutesOf(rows)} min` : 'No exercises yet');

function dayRow(plan, i) {
    const w = plan.workouts[plan.days[i]];
    const name = w ? w.name : plan.days[i] === 'rest' ? 'Rest' : 'Open';
    const right = w ? '<i class="fas fa-chevron-right own-day__go" aria-hidden="true"></i>' : `<span class="own-day__do">${name === 'Rest' ? 'Change' : 'Add'}</span>`;
    return `
        <button type="button" class="own-day${w ? ' is-set' : ''}" onclick="${w ? `handPlanOpen('${escapeJsArg(plan.days[i])}')` : `openHandPlanDay(${i})`}" aria-label="${escapeAttr(`${dayName(plan, i)}: ${name}`)}">
            <span class="own-day__when">${shortDay(plan, i)}</span>
            ${w ? workoutTypePicHtml(templateType(w, w.name)) : ''}
            <span class="own-day__what"><b>${escapeHtml(name)}</b>${w ? `<span>${sizeOf(w)}</span>` : ''}</span>
            ${right}
        </button>`;
}

function handPlanMode(mode) {
    const plan = planNow();
    const next = plan && withMode(plan, mode);
    if (next) change(next);
    else if (plan) showNotification(`A week has seven days and this has ${plan.days.length}. Take one out first.`, 'warning');
}

const handPlanAddDay = () => change(addDay(planNow()));

// ── One day ──────────────────────────────────────────────────────────

/** What goes on a day. `all`: every workout of theirs, not just the first few. */
export function openHandPlanDay(i, all = false) {
    const plan = planNow();
    if (!plan) return;
    const day = dayName(plan, i);
    const rest = plan.days[i] === 'rest';
    const already = Object.entries(plan.workouts);
    const names = new Set(already.map(([, w]) => w.name.toLowerCase()));
    const mine = mineFor(plan.mode === 'week' ? DAY_KEYS[i] : null).filter(t => !names.has(t.name.toLowerCase()));
    const where = (key) => { const on = daysWith(plan, key); return on.length ? `Also on ${listed(on.map(x => dayName(plan, x)))}` : 'In this plan, not on a day'; };
    openSheet({
        id: DAY_SHEET,
        title: day,
        bodyHTML: `<div class="order-choices">
            ${all ? '' : already.map(([key, w]) => choice(w.name, where(key), `handPlanSet(${i}, '${escapeJsArg(key)}')`)).join('')}
            ${(all ? mine : mine.slice(0, FIRST)).map(t => choice(t.name, 'A copy of one of yours', `handPlanCopy(${i}, '${escapeJsArg(t.id)}')`)).join('')}
            ${all ? '' : `
            ${mine.length > FIRST ? choice('All your workouts', `${mine.length} to choose from`, `openHandPlanDay(${i}, true)`) : ''}
            ${choice('Pick a ready-made workout', 'By body part. Change anything in it.', `handPlanReady(${i})`)}
            ${choice('Build it myself', 'Choose the exercises one by one', `handPlanBuild(${i})`)}
            ${plan.mode === 'order' ? (plan.days.length > 1 ? choice('Take this day out', 'The days after it move up', `handPlanRemove(${i})`) : '')
        : rest ? choice('Leave it open', 'Decide on the day', `handPlanSet(${i}, '')`) : choice('Rest day', 'Nothing planned, on purpose', `handPlanSet(${i}, 'rest')`)}`}
        </div>`,
        actions: [{ label: 'Close', onClick: 'closeHandPlanDay()' }],
    });
}
const closeHandPlanDay = () => closeSheet(DAY_SHEET);

function handPlanSet(i, value) {
    closeSheet(DAY_SHEET);
    change(withDay(planNow(), i, value));
}

function handPlanRemove(i) {
    closeSheet(DAY_SHEET);
    change(removeDay(planNow(), i));
}

function handPlanCopy(i, id) {
    closeSheet(DAY_SHEET);
    const t = mineFor(null).find(x => x.id === id);
    if (t) change(addWorkout(planNow(), i, { ...t, exercises: normalizeExercisesToArray(t.exercises) }).plan);
}

function handPlanReady(i, part = '') {
    closeSheet(DAY_SHEET, { immediate: true });
    pickReady({
        label: dayName(planNow(), i), part, page: 'hand-plan',
        put: (workout) => { save(addWorkout(planNow(), i, workout).plan); return true; },
    });
}

/** Pick exercises, and it's a workout on that day: named, and open to change. */
async function handPlanBuild(i) {
    closeSheet(DAY_SHEET, { immediate: true });
    const { openSharedAddExerciseSheet } = await import('../workout/active-workout-ui.js');
    openSharedAddExerciseSheet({
        title: `Exercises for ${dayName(planNow(), i)}`,
        alreadyAdded: [],
        onSelectMany: async (picked) => {
            const { categoryOfRows, rowsFrom } = await import('./template-selection.js');
            const exercises = rowsFrom(picked);
            const taken = Object.values(planNow().workouts).map(w => w.name);
            const made = addWorkout(planNow(), i, { name: nameFor(exercises, AppState.exerciseDatabase || [], taken), category: categoryOfRows(exercises), exercises });
            save(made.plan);
            handPlanOpen(made.key);
        },
    });
}

// ── One workout, on the workout page ─────────────────────────────────

async function handPlanOpen(key) {
    const w = planNow()?.workouts[key];
    if (!w) return;
    (await import('./template-selection.js')).showDraftWorkout({
        ...JSON.parse(JSON.stringify(w)), // the page changes its rows in place
        daysHTML: () => daysHTML(key),
        save: (patch) => save(changeWorkout(planNow(), key, patch)),
    });
}

function daysHTML(key) {
    const plan = planNow();
    const on = daysWith(plan, key);
    const names = listed(on.map(i => dayName(plan, i)));
    return `
            <div class="we-days">
                <p class="we-days__line">In your new plan: ${on.length ? (plan.mode === 'week' ? `every ${names}` : names) : 'not on a day yet'}</p>
                <div class="te-days hand-plan__days" role="group" aria-label="Days">${plan.days.map((_, i) => `
                    <button type="button" class="day-chip ${on.includes(i) ? 'active' : ''}" aria-pressed="${on.includes(i)}" onclick="handPlanToggle('${escapeJsArg(key)}', ${i})"
                            aria-label="${dayName(plan, i)}">${plan.mode === 'week' ? dayName(plan, i).charAt(0) : i + 1}</button>`).join('')}
                </div>
            </div>`;
}

/** One of the day buttons: on that day, or off it. */
function handPlanToggle(key, i) {
    const plan = planNow();
    const was = plan.days[i];
    change(withDay(plan, i, was === key ? null : key));
    const other = was !== key && plan.workouts[was];
    if (!other) return;
    showNotification(`${dayName(plan, i)} was ${other.name}. Now it’s ${plan.workouts[key].name}.`, 'success', null, {
        label: 'Undo', onClick: () => change(withDay(planNow(), i, was)),
    });
}

/** Nothing left to save, it's saved as they go: this is the way out that doesn't switch plans. */
async function handPlanLater() {
    if (!(await _saving)) return;
    showNotification('Saved. You’re still on your plan. Carry on with this one any time from Plan.', 'success');
    window.navigateTo('plan', { replace: true });
}

// ── Using it ─────────────────────────────────────────────────────────

function handPlanUse(button) {
    const plan = planNow();
    const problem = plan ? notReady(plan) : '';
    if (!plan || problem) { if (problem) showNotification(problem, 'warning'); return null; }
    return once('plan-use', async () => {
        let used = false;
        try {
            await _saving;
            const [{ startPlan }, { loadPlan }, { loadAllWorkouts }] = await Promise.all([import('./plan-start-ui.js'), import('../features/plan.js'), import('../data/data-manager.js')]);
            const [running, workouts] = await Promise.all([loadPlan(), loadAllWorkouts(AppState)]);
            used = await startPlan(toDraft(plan, running || {}), {
                workouts: workouts || [], gym: null, settings: { weeklyGoal: goalOf(plan) }, hadPlan: planTemplateIds(AppState._weekPlan).length > 0,
            });
        } catch (e) {
            console.error('❌ Using your own plan failed:', e);
            showNotification("Couldn't save your plan — try again", 'error');
        }
        if (!used) return;
        _draft = null;
        window.navigateTo('plan', { replace: true });
    }, { button, label: 'Saving…' });
}

if (typeof window !== 'undefined') {
    window.openHandPlan = openHandPlan;
    window.closeHandPlanStart = closeHandPlanStart;
    window.handPlanStart = handPlanStart;
    window.handPlanAgain = askHow;
    window.handPlanMode = handPlanMode;
    window.handPlanAddDay = handPlanAddDay;
    window.openHandPlanDay = openHandPlanDay;
    window.closeHandPlanDay = closeHandPlanDay;
    window.handPlanSet = handPlanSet;
    window.handPlanRemove = handPlanRemove;
    window.handPlanCopy = handPlanCopy;
    window.handPlanReady = handPlanReady;
    window.handPlanBuild = handPlanBuild;
    window.handPlanOpen = handPlanOpen;
    window.handPlanToggle = handPlanToggle;
    window.handPlanUse = handPlanUse;
    window.handPlanLater = handPlanLater;
}

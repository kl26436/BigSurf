// Plan page (TP-3; was the Block page, AP-24) — one continuous plan.
//
// Route 'plan' (alias 'block' for old links). One week at a time: a bar per
// week to pick it, its days, and one row to change something. A plan that runs
// in order shows its days instead of weeks (order-ui.js). The user never sees
// a "block": waves are scaffolding (features/plan-timeline.js). When a wave
// ends, the Sunday job rolls the next (features/plan-roller.js) — this page
// shows the notice, the waiting accessory swaps, and undo.

import { AppState } from '../utils/app-state.js';
import { coachAnswer } from '../data/agreements.js';
import { escapeHtml, escapeAttr, showNotification, formatSet, unitLabel, escapeJsArg } from './ui-helpers.js';
import { navigateTo } from './navigation.js';
import { debugLog } from '../utils/config.js';
import { buildBlockSession } from '../features/block-view.js';
import { buildPlanTimeline } from '../features/plan-timeline.js';
import { rollUndoable } from '../features/plan-roller.js';
import { waitingSwaps, variantForWeek, DEFAULT_VARIETY_CADENCE } from '../features/exercise-rotation.js';
import { inferPattern } from '../features/movement-patterns.js';
import { travelOn, genericFallbacks, LEVEL_LABELS } from '../features/gym-profile.js';
import { standIns, sureFirst } from '../features/exercise-pool.js';
import { unsureLine } from './gear-note.js';
import { extrasFor, recentlyOut } from '../features/exercise-clock.js';
import { currentWeekPlan, planNow } from '../features/week-plan.js';
import { addDaysTo, isOrderPlan, planTemplateIds } from '../features/plan-days.js';
import { mondayOn } from '../features/moved-days.js';
import { forNowOn, forNowTag } from '../features/for-now.js';
import { forNowBandsHTML } from './for-now-ui.js';
import { todaysVersion } from '../features/just-today.js';
import { orderView } from '../features/order-view.js';
import { focusOn } from '../features/focus.js';
import { orderDaysHTML, orderHeadHTML } from './order-ui.js';
import { drawPlanChanges, rulesFor } from './plan-changes-ui.js';
import { weekBarsHTML, weekHeadHTML, weekDaysHTML, showBar } from './plan-week-ui.js';
import { weekOverrideOf } from '../features/session-intent.js';
import { setThisWeek } from '../features/lighter-week.js';
import { drawMarks } from './coach-marks.js';
import { openSheet, closeSheet } from './sheet.js';
import { confirmSheet, promptSheet } from './confirm-sheet.js';
import { cloneForMyWorkouts } from '../features/plan-sessions.js';
import { once } from './busy.js';

let _tl = null;    // the timeline on screen
let _ctx = null;   // the data it was built from
let _order = null; // the days of a plan that runs in order, or null
let _week = null;  // the week on screen, by its first day; null = this week

export function openBlockPage() {
    navigateTo('plan');
}

// TP-6 b — another surface (the Sunday card's "Pick a different one") opens
// the Plan page with the rotate sheet already on one exercise.
let _pendingRotate = null;
export function openRotateFromCard(templateId, index) {
    _pendingRotate = { templateId, index: Number(index) };
    navigateTo('plan');
}

const fmtDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const varietyCadence = () => _ctx?.plan?.varietyCadence || DEFAULT_VARIETY_CADENCE;

function plates(unit) {
    return unit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs;
}

async function loadContext() {
    const [{ loadPlan, loadPrograms }, { loadGoalData, loadGoals, loadEvents }] = await Promise.all([
        import('../features/plan.js'), import('../features/goals.js'),
    ]);
    // TP-6 j — a coach edit whose re-read missed the server: ask again first.
    // Never fatal: the page renders from what's in memory.
    try {
        const { ensureFreshAfterServerWrite } = await import('../data/server-sync.js');
        await ensureFreshAfterServerWrite();
    } catch (e) { debugLog('plan: server re-read skipped', e); }
    if (AppState._weekPlan === undefined) {
        try {
            const { loadWeekPlan } = await import('../features/week-plan.js');
            await loadWeekPlan();
        } catch (e) { debugLog('plan: week plan load failed', e); }
    }
    const [plan, programs, data, goals, events] = await Promise.all([loadPlan(), loadPrograms(), loadGoalData(), loadGoals(), loadEvents()]);
    return {
        plan, programs, goals, events,
        weekPlan: currentWeekPlan({ workouts: data.workouts, templates: data.templates, today: data.today }),
        templates: data.templates, workouts: data.workouts, measurements: data.measurements, dexa: data.dexa,
        unit: data.unit, today: data.today,
        override: weekOverrideOf(AppState.settings),
    };
}

export async function renderBlockPage() {
    const container = document.getElementById('block-content');
    if (!container) return;
    container.innerHTML = '<div class="skeleton skeleton-card dash-skel--hero"></div>';
    try {
        _ctx = await loadContext();
        const nothingOn = !planTemplateIds(_ctx.weekPlan).length && (!_ctx.plan || _ctx.plan.paused === true)
            && !_ctx.programs.some(p => p.state !== 'superseded');
        if (nothingOn) { container.innerHTML = emptyHTML(); return; }
        _tl = buildPlanTimeline({ ..._ctx, plates: plates(_ctx.unit) });
        _order = orderView(_ctx.weekPlan, _ctx);
        container.innerHTML = planHTML(_tl, _ctx);
        drawMarks();
        showBar(container);
        drawPlanChanges(_ctx, renderBlockPage); // fills its spots when ready
        drawNext();
        drawByHand();
        if (_pendingRotate) {
            const r = _pendingRotate;
            _pendingRotate = null;
            openRotateSheet(r.templateId, r.index);
        }
    } catch (e) {
        console.error('❌ Plan page failed:', e);
        container.innerHTML = `${headerHTML('Your plan', '')}<div class="d-content"><div class="empty-state">
            <div class="empty-state-title">Couldn't load your plan</div>
            <div class="empty-state-description">Check your connection and try again.</div>
        </div></div>`;
    }
}

/** What's suggested next: a card on the page, the rest in "Change something". */
function drawNext() {
    if (_ctx.plan) import('./plan-next-ui.js').then(m => m.drawPlanNext(_ctx)).catch((e) => debugLog('plan: what comes next not drawn', e));
}

/** The way back to a plan they started building and haven't used. */
async function drawByHand() {
    const line = await (await import('./hand-plan-ui.js')).unfinishedLine();
    const spot = document.getElementById('plan-by-hand');
    if (spot) spot.innerHTML = line ? row('Carry on with your new plan', line, 'openHandPlan()') : '';
}

/** Days they set themselves have "Change your days", which does the same without a second plan. */
const ctxIsTheirs = () => _ctx.weekPlan?.byHand === true;

function headerHTML(title, subtitle) {
    return `
        <div class="page-header page-header--detail">
            <button class="page-header__back" onclick="navigateBack()" aria-label="Back"><i class="fas fa-chevron-left"></i></button>
            <div class="d-header-info">
                <div>
                    <div class="d-title">${escapeHtml(title)}</div>
                    ${subtitle ? `<div class="d-subtitle">${escapeHtml(subtitle)}</div>` : ''}
                </div>
            </div>
        </div>`;
}

function emptyHTML() {
    return `
        ${headerHTML('Your plan', '')}
        <div class="d-content block-page">
            <div class="empty-state">
                <div class="empty-state-icon"><i class="fas fa-flag-checkered"></i></div>
                <div class="empty-state-title">No plan yet</div>
                <div class="empty-state-description">Five quick questions and you’ll have one. Every day shows up here, and it keeps going on its own.</div>
                <div class="empty-state-actions empty-state-actions--wide">
                    <button class="btn btn-primary btn-block" onclick="openPlanStart('plan')">Make me a plan</button>
                    <button class="btn btn-secondary btn-block" onclick="openOwnWeek()">Build my own week</button>
                </div>
            </div>
        </div>`;
}

function noticeHTML(tl, ctx) {
    const active = tl.activeProgram;
    if (!ctx.plan && active) {
        return `
            <div class="hero-card plan-notice">
                <div class="plan-notice__title">Keep it going</div>
                <div class="plan-notice__text">When these weeks end, the next ones are set up for you — same sessions, a lighter week every fourth. You can undo any week until you log a workout in it.</div>
                <div class="plan-notice__actions"><button class="btn btn-primary btn-sm" onclick="planEnable()">Turn it on</button></div>
            </div>`;
    }
    if (!ctx.plan) {
        return `
            <div class="hero-card plan-notice">
                <div class="plan-notice__title">Turn on your plan</div>
                <div class="plan-notice__text">${isOrderPlan(ctx.weekPlan) ? 'Your days repeat as they are.' : 'Your week plan repeats as it is.'} Turn on your plan and the weeks fill in with targets — three build weeks, then a lighter one.</div>
                <div class="plan-notice__actions"><button class="btn btn-primary btn-sm" onclick="planEnable()">Turn it on</button></div>
            </div>`;
    }
    if (ctx.plan.paused) {
        return `
            <div class="hero-card plan-notice">
                <div class="plan-notice__title">Your plan is paused</div>
                <div class="plan-notice__text">It won't continue on its own until you turn it back on.</div>
                <div class="plan-notice__actions"><button class="btn btn-primary btn-sm" onclick="planResume()">Resume</button></div>
            </div>`;
    }
    // TP-6 f — swaps waiting on ANY program (a rolled wave's, or ones a
    // coach-made plan describes but the workouts don't have yet).
    const pending = waitingSwaps(active, ctx.templates);
    if (active?.createdVia === 'auto-roll' && (pending.length || rollUndoable(active, ctx.workouts))) {
        const lighter = tl.weeks.find(w => w.programId === active.id && w.kind === 'lighter');
        const undoable = rollUndoable(active, ctx.workouts);
        const applied = (active.rotationsApplied || []).flatMap(r => r.swaps);
        return `
            <div class="hero-card plan-notice">
                <div class="plan-notice__title">Your plan continues</div>
                <div class="plan-notice__text">The next ${escapeHtml(String(active.weeks))} weeks are set from ${escapeHtml(fmtDate(active.startDate))}: same sessions${lighter ? `, lighter week ${escapeHtml(fmtDate(lighter.weekStart))}` : ''}.${applied.length ? ` Swapped in: ${escapeHtml(applied.map(s => `${s.from} → ${s.to}`).join(', '))}.` : ''}</div>
                ${pending.length ? `<div class="plan-notice__text">${pending.length} change${pending.length === 1 ? '' : 's'} ready: ${escapeHtml(pending.map(s => `${s.from} → ${s.to}`).join(', '))}</div>` : ''}
                ${pending.length || undoable ? `<div class="plan-notice__actions">
                    ${pending.length ? `<button class="btn btn-primary btn-sm" onclick="planApplySwaps()">Make ${pending.length === 1 ? 'this change' : 'these changes'}</button>` : ''}
                    ${undoable ? '<button class="btn btn-secondary btn-sm" onclick="planUndoRoll()">Undo</button>' : ''}
                </div>` : ''}
            </div>`;
    }
    if (pending.length) {
        return `
            <div class="hero-card plan-notice">
                <div class="plan-notice__title">${pending.length} swap${pending.length === 1 ? '' : 's'} waiting</div>
                <div class="plan-notice__text">Your plan lists ${escapeHtml(pending.map(s => `${s.to} in place of ${s.from}`).join(', '))} — your workouts don't have ${pending.length === 1 ? 'it' : 'them'} yet.</div>
                <div class="plan-notice__actions"><button class="btn btn-primary btn-sm" onclick="planApplySwaps()">Make ${pending.length === 1 ? 'this swap' : 'these swaps'}</button></div>
            </div>`;
    }
    return '';
}

/** TP-6 m — a "what's new" row says whether it happened. */
function changedState(x, waiting) {
    if (x.state === 'not-applied') return 'not made';
    if (x.from && waiting.some(w => w.from.toLowerCase() === x.from.toLowerCase() && w.to.toLowerCase() === String(x.to).toLowerCase())) return 'waiting';
    return '';
}

function rationaleHTML(r, waiting = []) {
    if (!r?.block) return '';
    const list = (items, render) => `<ul class="block-rationale__list">${items.map(render).join('')}</ul>`;
    return `
        <div class="block-rationale">
            <div class="block-rationale__line">${escapeHtml(r.block)}</div>
            ${r.fixed?.length ? `<details class="block-rationale__more"><summary>What stays the same and why (${r.fixed.length})</summary>
                ${list(r.fixed, x => `<li><b>${escapeHtml(x.name)}</b>${x.why ? ` — ${escapeHtml(x.why)}` : ''}</li>`)}</details>` : ''}
            ${r.changed?.length ? `<details class="block-rationale__more"><summary>What's new and why (${r.changed.length})</summary>
                ${list(r.changed, x => {
                    const st = changedState(x, waiting);
                    return `<li>${x.from ? `${escapeHtml(x.from)} → ` : ''}<b>${escapeHtml(x.to)}</b>${x.why ? ` — ${escapeHtml(x.why)}` : ''}${st ? ` <span class="chip chip--sm">${st}</span>` : ''}</li>`;
                })}</details>` : ''}
            ${r.watch?.length ? `<details class="block-rationale__more"><summary>What we're watching</summary>
                ${list(r.watch, x => `<li>${escapeHtml(x)}</li>`)}</details>` : ''}
        </div>`;
}

const row = (title, line, call) => `
    <button type="button" class="row-card row-card--flat plan-more" onclick="${call}">
        <span class="row-card__content"><span class="row-card__title">${escapeHtml(title)}</span>${line ? `<span class="row-card__detail">${escapeHtml(line)}</span>` : ''}</span>
        <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
    </button>`;

/** The week on screen: the one they tapped, else this week, else the next one. -1 when none is left. */
function weekIndex(weeks) {
    const picked = _week ? weeks.findIndex(w => w.weekStart === _week) : -1;
    if (picked >= 0) return picked;
    const now = weeks.findIndex(w => w.state === 'current');
    return now >= 0 ? now : weeks.findIndex(w => w.state !== 'past');
}

/** Days the coach moved for once, with the way back. */
function movedHTML() {
    const plan = planNow(_ctx.today);
    const kept = plan?.moved || plan?.pins;
    if (!kept || !Object.keys(kept.days).some(d => d >= _ctx.today)) return '';
    const past = addDaysTo(mondayOn(_ctx.today), 6) < Object.keys(kept.days).sort().at(-1);
    return `
        <div class="plan-moved">
            <span>Days moved, just for ${past || plan.pins ? 'these days' : 'this week'}.</span>
            <button type="button" class="btn btn-secondary btn-sm" onclick="planPutDaysBack()">Put it back</button>
        </div>`;
}

export function planPutDaysBack() {
    return once('plan-days-back', async () => {
        const { updateSetting } = await import('./settings-ui.js');
        const was = AppState.settings?.movedDays || null;
        const set = (value) => { // the page draws itself when it hears about it
            updateSetting('movedDays', value);
            window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'plan', why: 'moved-days' } }));
        };
        set(null);
        showNotification('Your days are back to normal', 'success', 6000, { label: 'Undo', onClick: () => set(was) });
    });
}

function weekPartHTML(tl, ctx) {
    if (_order) return `${orderHeadHTML(_order, tl.header.nextLighter)}${movedHTML()}${forNowBandsHTML()}${orderDaysHTML(_order)}`;
    const i = weekIndex(tl.weeks);
    if (i < 0) return '';
    const w = tl.weeks[i];
    const chips = [...w.markers.map(m => m.label), ...(switchesThisWeek(w) ? ['Pairs take turns'] : [])];
    return `
        ${weekBarsHTML(tl.weeks, i)}
        ${weekHeadHTML(tl.weeks, i, { chips })}
        ${w.state === 'current' ? movedHTML() : ''}
        ${w.state === 'past' ? '' : forNowBandsHTML()}
        ${weekDaysHTML(tl.weeks, i, {
        templates: ctx.templates, weekPlan: ctx.weekPlan, today: ctx.today, unit: ctx.unit,
        placeOf: (date) => { const f = date >= ctx.today && forNowOn(AppState.settings, date); if (f) return forNowTag(f); const t = tripOf(date); return t ? `${t.name}, ${LEVEL_LABELS[t.level || 'hotel'].toLowerCase()}` : ''; },
    })}`;
}

function planHTML(tl, ctx) {
    const h = tl.header;
    const e = h.nextEvent;
    return `
        ${headerHTML(h.name === 'My plan' ? 'Your plan' : h.name, '')}
        <div class="d-content block-page">
            ${noticeHTML(tl, ctx)}
            <div id="plan-next"></div>
            <div id="plan-changes"></div>
            <div id="plan-week">${weekPartHTML(tl, ctx)}</div>
            <div class="plan-foot">
                <div id="plan-new"></div>
                ${tl.goalsStrip.map(g => row(`Goal: ${g.name}`, g.statusLabel, 'openGoalsPage()')).join('')}
                ${e ? row(e.name, e.weeks ? `In ${e.weeks} week${e.weeks === 1 ? '' : 's'}` : 'This week', 'openGoalsPage()') : ''}
                <div id="plan-by-hand"></div>
                ${row('Change something', 'Swap, go lighter, try another plan or build one', 'openPlanMenu()')}
            </div>
        </div>`;
}

/** The page opens on this week, whichever one was up last time. */
export const backToThisWeek = () => { _week = null; };

/** Another week's bar was tapped. Only that part is drawn again. */
export function planShowWeek(i) {
    const part = document.getElementById('plan-week');
    const w = _tl?.weeks?.[i];
    if (!part || !w) return;
    const at = part.querySelector('.plan-bars')?.scrollLeft || 0;
    _week = w.state === 'current' ? null : w.weekStart;
    part.innerHTML = weekPartHTML(_tl, _ctx);
    drawMarks();
    const strip = part.querySelector('.plan-bars');
    if (strip) strip.scrollLeft = at;
    strip?.children[i]?.focus?.({ preventScroll: true });
}

// ── Change something ─────────────────────────────────────────────────

const MENU_ID = 'plan-menu';

export const closePlanMenu = () => closeSheet(MENU_ID, { immediate: true });

/** Everything that changes the plan, in one place. */
export function openPlanMenu() {
    if (!_tl || !_ctx) return;
    const { plan, weekPlan, today, templates } = _ctx;
    const why = rationaleHTML(_tl.activeProgram?.rationale, waitingSwaps(_tl.activeProgram, templates));
    const go = (title, line, call) => row(title, line, `closePlanMenu(); ${call}`);
    openSheet({
        id: MENU_ID,
        title: 'Change something',
        bodyHTML: `
            ${go('Swap an exercise', 'And see what’s staying, and why', 'openStays()')}
            ${go('Make this week lighter', 'Tired, sore or short on time', 'blockAdjustWeek()')}
            ${plan && !plan.paused && !focusOn(plan.focus, today) ? go('Focus on a muscle', 'A bit extra for one or two, for a few weeks', 'openFocusSheet()') : ''}
            ${isOrderPlan(weekPlan) ? go('Change the order', 'Move, add or remove days', 'openOrderEditor()') : go('Change your days', trainingDaysText(), 'openOwnWeek()')}
            ${go('Try a different plan', 'See three that suit you. Yours is kept', "openPlanStart('plan')")}
            ${ctxIsTheirs() ? '' : go('Build your own plan', 'From an empty week or a copy of this one. Yours is kept', 'openHandPlan()')}
            <div id="plan-go-back"></div>
            ${plan ? go('Plan settings', 'Pause it, or change how often a lighter week comes', 'openPlanSettings()') : ''}
            ${why ? `<details class="plan-past plan-why"><summary>Why this plan</summary>${why}</details>` : ''}
            <div id="plan-road"></div>`,
    });
    drawNext();
    if (plan?.beforeId) import('./plan-start-ui.js').then(m => m.drawGoBack(plan)).catch((e) => debugLog('plan: go back not drawn', e));
}

// Block targets and results are already in the plan's unit — no conversion.
function blockSet(x, unit) {
    if (!x) return '—';
    if (!x.reps) return `${x.weight} ${unitLabel(unit)}`;
    return formatSet({ reps: x.reps, weight: x.weight, originalUnit: unit }, unit, { effort: false });
}

/** TP-7 c — the trip a date falls on (the plan keeps the session; the gym changes). */
function tripOf(date) {
    return date ? travelOn(date, _ctx?.events || []) : null;
}

/** TP-8 — any session this week on a different version than last week. */
function switchesThisWeek(w) {
    if (!w.programId || !(w.waveWeek > 1)) return false;
    const byId = new Map((_ctx?.templates || []).map(t => [t.id, t]));
    const cad = varietyCadence();
    return w.days.some(c => (byId.get(c.templateId)?.exercises || []).some((row, i) =>
        variantForWeek(row, w.waveWeek, cad, i).variantIndex !== variantForWeek(row, w.waveWeek - 1, cad, i).variantIndex));
}

// ── Session sheet: one cell in full ──────────────────────────────────

const BLOCK_SESSION_SHEET_ID = 'block-session-sheet';

export function closeBlockSession({ immediate = false } = {}) {
    closeSheet(BLOCK_SESSION_SHEET_ID, { immediate: immediate === true });
}

/** A day in the order's list: the same sheet, with "Make it next" when it isn't. */
export function openOrderDay(i) {
    const d = _order?.days?.[i];
    if (!d?.template) return;
    for (const [w, week] of (_tl?.weeks || []).entries()) {
        const c = week.days.findIndex(x => x.date === d.date && x.templateId === d.template.id && x.status !== 'done');
        if (c >= 0) { openBlockSession(w, c, { orderIndex: d.index === _order.next.index ? null : d.index }); return; }
    }
    window.editTemplate?.(d.template.id);
}

export function openBlockSession(weekIdx, cellIdx, { orderIndex = null } = {}) {
    const w = _tl?.weeks?.[weekIdx];
    const cell = w?.days?.[cellIdx];
    if (!cell || !_ctx) return;
    const saved = (_ctx.templates || []).find(t => t.id === cell.templateId);
    const just = ['today', 'upcoming'].includes(cell.status) ? todaysVersion(saved, AppState.settings, cell.date) : null;
    const template = just ? { ...saved, exercises: just.rows } : saved;
    const program = w.programId ? (_ctx.programs || []).find(p => p.id === w.programId) : null;
    const rows = w.projected
        ? (template?.exercises || []).map(ex => ({ name: ex.machine || ex.name, sets: Number(ex.sets) || 3, primary: ex.role === 'primary', target: null, logged: null })).filter(r => r.name)
        : buildBlockSession({ cell, template, workouts: _ctx.workouts, program, override: _ctx.override, unit: _ctx.unit, plates: plates(_ctx.unit), week: w.waveWeek, cadence: varietyCadence() });
    // TP-7 c — on a trip, each exercise gets what to do on the gym there.
    const trip = tripOf(cell.date);
    const tripText = (r) => {
        if (!trip) return '';
        const f = genericFallbacks(inferPattern({ name: r.name }), trip.level || 'hotel', { exclude: [r.name] })[0];
        return f ? ` · ${LEVEL_LABELS[trip.level || 'hotel'].toLowerCase()}: ${f.name}` : '';
    };
    // TP-8 — "Rope Face Pulls from Nov 9": the date the slot switches next.
    const switchText = (r) => {
        if (!r.next || !program?.startDate) return '';
        const d = new Date(`${program.startDate}T12:00:00`);
        d.setDate(d.getDate() + (r.next.week - 1) * 7);
        return ` · ${r.next.name} from ${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
    };
    // Any exercise can be changed from here (not on a session already done).
    const swapIndex = (name) => {
        if (!template || cell.status === 'done' || w.state === 'past') return -1;
        const i = (saved.exercises || []).findIndex(ex => (ex.machine || ex.name) === name || (ex.alternates || []).some(a => a?.name === name));
        return i;
    };
    const fmt = (x) => blockSet(x, _ctx?.unit || 'lbs');
    const status = { done: `Done ${cell.doneOn ? fmtDate(cell.doneOn) : ''}`, missed: 'Missed', today: 'Today', upcoming: fmtDate(cell.date), projected: `${fmtDate(cell.date)} · projected` }[cell.status];
    const startable = ['today', 'upcoming', 'missed', 'projected'].includes(cell.status);
    const primaryAction = startable
        ? { label: `Start ${escapeHtml(cell.name)}`, onClick: `blockStartSession('${escapeJsArg(cell.name)}')`, primary: true }
        : (cell.workoutId ? { label: 'Open workout', onClick: `closeBlockSession(); viewWorkout('${escapeJsArg(cell.workoutId)}')`, primary: true } : null);

    openSheet({
        id: BLOCK_SESSION_SHEET_ID,
        title: cell.name,
        subtitle: `${w.label} · ${status}${trip ? ` · ${trip.name}` : ''}`,
        bodyHTML: (just ? `<p class="own-plan__just">${forNowOn(AppState.settings, cell.date) ? `${escapeHtml(forNowTag(forNowOn(AppState.settings, cell.date)))}. After that it’s` : cell.status === 'today' ? 'Just for today. Next time it’s' : 'Just this once. After that it’s'} back to normal.</p>` : '') + (rows.length ? rows.map(r => `
                <div class="js-row">
                    <div class="js-row__info">
                        <div class="js-row__name">${escapeHtml(r.name)}${r.primary ? ' <span class="block-session__main">Main lift</span>' : ''}</div>
                        <div class="js-row__meta">${r.sets} sets${w.projected ? ' · targets fill in when these weeks are set' : ` · target ${escapeHtml(fmt(r.target))}`}${r.logged ? ` · logged ${escapeHtml(fmt(r.logged))}` : ''}${r.variantOf ? ` · in place of ${escapeHtml(r.variantOf)}` : ''}${escapeHtml(switchText(r))}${escapeHtml(tripText(r))}</div>
                    </div>
                    ${swapIndex(r.name) >= 0 ? `<button class="btn btn-secondary btn-sm" onclick="closeBlockSession({ immediate: true }); openRotateSheet('${escapeJsArg(template.id)}', ${swapIndex(r.name)})" aria-label="${escapeAttr(`Swap ${r.name}`)}"><i class="fas fa-arrow-right-arrow-left" aria-hidden="true"></i></button>` : ''}
                </div>`).join('') : `
                <div class="empty-state-compact">
                    <p>This workout has no exercises yet</p>
                    <p class="empty-state-hint">Add some in your workouts and their targets show up here.</p>
                </div>`),
        actions: [
            orderIndex == null
                ? { label: 'Close', onClick: 'closeBlockSession()' }
                : { label: 'Make it next', onClick: `closeBlockSession(); orderMakeNext(${Number(orderIndex)})` },
            // TP-4 — a session built for the plan can be kept in the user's own list.
            ...(template?.planOwned ? [{ label: 'Save to my workouts', onClick: `closeBlockSession(); saveSessionToMyWorkouts('${escapeJsArg(template.id)}')` }] : []),
            ...(primaryAction ? [primaryAction] : []),
        ],
    });
}

// ── Actions ──────────────────────────────────────────────────────────

/** One tap, with a way back. From the start of the week on screen, so the days already done count in it. */
export function blockAdjustWeek() {
    return once('lighter-week', async () => {
        const from = _tl?.weeks?.find(w => w.state === 'current')?.weekStart || AppState.getTodayDateString();
        const undo = await setThisWeek({ from, setBy: 'plan' });
        await renderBlockPage();
        showNotification('This week is lighter: 10% less weight', 'success', 6000, { label: 'Undo', onClick: () => { undo(); renderBlockPage(); } });
    });
}

export async function blockStartSession(templateName) {
    closeBlockSession({ immediate: true });
    if (typeof window.startWorkout === 'function') await window.startWorkout(templateName);
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function planEnable() {
    return once('plan-enable', () => planEnableNow());
}

async function planEnableNow() {
    const { enablePlanFromProgram } = await import('../features/plan.js');
    if (await enablePlanFromProgram(_tl?.activeProgram || {})) {
        showNotification('Plan on — it keeps going on its own', 'success', 2000);
        await renderBlockPage();
    } else showNotification("Couldn't turn the plan on — try again", 'error');
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function planResume() {
    return once('plan-resume', () => planResumeNow());
}

async function planResumeNow() {
    const { savePlan } = await import('../features/plan.js');
    if (await savePlan({ paused: false })) {
        showNotification('Plan resumed', 'success', 1500);
        await renderBlockPage();
    } else showNotification("Couldn't resume the plan — try again", 'error');
}

// ── Plan settings (TP-6 a) ───────────────────────────────────────────
// Every field update_plan takes, without the coach. The swap choice is a
// setting with a date, not an action: nothing happens on tap.

const PLAN_SETTINGS_ID = 'plan-settings-sheet';
let _draft = null;

const SETTING_OPTIONS = {
    sessionMinutes: [[45, '45 min'], [60, '60 min'], [75, '75 min'], [90, '90 min']],
    lighter: [[2, 'Every 3rd week'], [3, 'Every 4th week'], [4, 'Every 5th week'], [0, 'Never']],
    horizonWeeks: [[4, '1 month'], [8, '2 months'], [12, '3 months'], [26, '6 months']],
    rotationPolicy: [['ask', 'Ask me first'], ['auto', 'Just do it']],
    paused: [[false, 'Keep going'], [true, 'Paused']],
};

function segmentedHTML(key) {
    return `<div class="segmented" role="group">${SETTING_OPTIONS[key].map(([v, label]) => `
        <button class="${_draft[key] === v ? 'active' : ''}" onclick="planSettingPick('${key}', ${JSON.stringify(v).replace(/"/g, "'")}, this)">${escapeHtml(label)}</button>`).join('')}</div>`;
}

function trainingDaysText() {
    if (isOrderPlan(_ctx?.weekPlan)) return `${_ctx.weekPlan.order.length} days, then repeat`;
    const days = _ctx?.weekPlan?.days || {};
    const names = { mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat', sun: 'Sun' };
    const on = Object.keys(names).filter(d => days[d] && days[d] !== 'rest').map(d => names[d]);
    return on.length ? on.join(' · ') : 'Not set';
}

function planSettingsBody() {
    return `
        <div class="plan-settings">
            <label class="field-label" for="plan-set-name">Name</label>
            <input id="plan-set-name" class="field-input" value="${escapeAttr(_draft.name)}" maxlength="60">
            <div class="group plan-settings__row"><button type="button" class="row-card" onclick="closePlanSettings(); openWeekPlanSheet()">
                <span class="row-card__content"><span class="row-card__title">Training days</span><span class="row-card__subtitle">${escapeHtml(trainingDaysText())}</span></span>
                <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
            </button></div>
            <div class="field-label">Minutes per session</div>
            ${segmentedHTML('sessionMinutes')}
            <div class="field-label">Lighter week</div>
            ${segmentedHTML('lighter')}
            <div class="field-label">How far ahead to fill in</div>
            ${segmentedHTML('horizonWeeks')}
            <div class="field-label">When it's time for a change</div>
            ${segmentedHTML('rotationPolicy')}
            <p class="plan-settings__hint">You can always put one back.</p>
            <div class="field-label">Plan</div>
            ${segmentedHTML('paused')}
        </div>`;
}

export function openPlanSettings() {
    const p = _ctx?.plan;
    if (!p) return;
    const cad = p.cadence || {};
    _draft = {
        name: p.name || 'My plan',
        sessionMinutes: Number(p.sessionMinutes) || null,
        lighter: cad.lighterWeek === false ? 0 : (Number(cad.buildWeeks) || 3),
        horizonWeeks: Number(p.horizonWeeks) || 12,
        rotationPolicy: p.rotationPolicy === 'auto' ? 'auto' : 'ask',
        paused: p.paused === true,
    };
    openSheet({
        id: PLAN_SETTINGS_ID,
        title: 'Plan settings',
        bodyHTML: planSettingsBody(),
        actions: [
            { label: 'Close', onClick: 'closePlanSettings()' },
            { label: 'Save changes', onClick: 'savePlanSettings()', primary: true },
        ],
    });
}

export function closePlanSettings() {
    closeSheet(PLAN_SETTINGS_ID);
}

export function planSettingPick(key, value, btn) {
    if (!_draft || !(key in SETTING_OPTIONS)) return;
    _draft[key] = value;
    btn?.parentElement?.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function savePlanSettings() {
    return once('plan-settings-save', () => savePlanSettingsNow(), { button: document.querySelector(`#${PLAN_SETTINGS_ID} .btn-primary`), label: 'Saving…' });
}

async function savePlanSettingsNow() {
    const p = _ctx?.plan;
    if (!p || !_draft) return;
    const name = (document.getElementById('plan-set-name')?.value || '').trim().slice(0, 60) || 'My plan';
    const cadence = _draft.lighter === 0
        ? { buildWeeks: Number(p.cadence?.buildWeeks) || 3, lighterWeek: false }
        : { buildWeeks: _draft.lighter, lighterWeek: true };
    const patch = {};
    if (name !== (p.name || 'My plan')) patch.name = name;
    if (_draft.sessionMinutes && _draft.sessionMinutes !== Number(p.sessionMinutes)) patch.sessionMinutes = _draft.sessionMinutes;
    if (cadence.buildWeeks !== Number(p.cadence?.buildWeeks || 3) || cadence.lighterWeek !== (p.cadence?.lighterWeek !== false)) patch.cadence = cadence;
    if (_draft.horizonWeeks !== (Number(p.horizonWeeks) || 12)) patch.horizonWeeks = _draft.horizonWeeks;
    const policyChanged = _draft.rotationPolicy !== (p.rotationPolicy === 'auto' ? 'auto' : 'ask');
    if (policyChanged) patch.rotationPolicy = _draft.rotationPolicy;
    if (_draft.paused !== (p.paused === true)) Object.assign(patch, _draft.paused ? { paused: true, pausedAt: new Date().toISOString(), pausedBy: 'plan-settings' } : { paused: false });
    if (!Object.keys(patch).length) { closePlanSettings(); return; }
    const { savePlan } = await import('../features/plan.js');
    if (!(await savePlan(patch))) { showNotification("Couldn't save your plan — try again", 'error'); return; }
    // The choice takes effect on Sunday, so say when.
    const msg = !policyChanged ? 'Plan saved'
        : _draft.rotationPolicy === 'auto' ? 'Got it. Changes are made on Sunday evening' : 'Got it. You’ll be asked on Sunday evening';
    showNotification(msg, 'success', 2500);
    closePlanSettings();
    await renderBlockPage();
}

// ── Change one exercise: rules only, no coach turn ───────────────────

const ROTATE_SHEET_ID = 'plan-rotate-sheet';
let _rotate = null; // { templateId, name, options }

const nameOfRow = (ex) => ex?.machine || ex?.name || '';

/** What the row under an option says: where it is, and when it was last done. */
function optionMeta(o) {
    const last = o.last ? `Last done ${fmtDate(o.last)}` : 'New for you';
    return [o.equipment, last, unsureLine(o)].filter(Boolean).join(' · ');
}

/** Pick what one exercise in the plan changes to, now. */
export async function openRotateSheet(templateId, index) {
    const t = (_ctx?.templates || []).find(x => x.id === templateId);
    const row = t?.exercises?.[index];
    if (!row) return;
    const name = nameOfRow(row);
    const rules = await rulesFor(_ctx);
    const inPlan = rules.templates.flatMap(x => x.exercises || []);
    const ownRows = t.exercises || [];
    const options = sureFirst(standIns(row, rules.pool, {
        // One workout never gets the same exercise twice; a plan may.
        usedNames: ownRows.map(nameOfRow), usedMachines: inPlan.map(r => r.equipment).filter(Boolean),
        recent: recentlyOut(row, { log: rules.log, today: rules.today }), avoid: { ...rules.avoid, sure: false }, maxLearn: rules.maxLearn,
        today: rules.today, library: rules.library, extras: extrasFor(rules.variety, rules.maxLearn), unlike: ownRows.filter(r => r !== row),
    })).slice(0, 5);
    _rotate = { templateId, name, options };
    const paired = (row.alternates || []).map(a => a?.name).filter(Boolean);
    openSheet({
        id: ROTATE_SHEET_ID,
        title: `Change ${name}`,
        subtitle: t.name || '',
        bodyHTML: `
            ${paired.length ? `<p class="plan-settings__hint">Takes turns with ${escapeHtml(paired.join(', '))} now.</p>` : ''}
            ${options.map((o, i) => `
                <div class="js-row">
                    <div class="js-row__info"><div class="js-row__name">${escapeHtml(o.name)}</div><div class="js-row__meta">${escapeHtml(optionMeta(o))}</div></div>
                    <button class="btn btn-secondary btn-sm" onclick="rotateAlternate(${i})" aria-label="${escapeAttr(`Take turns with ${o.name}`)}">Take turns</button>
                    <button class="btn btn-primary btn-sm" onclick="rotateApply(${i})" aria-label="${escapeAttr(`Change ${name} to ${o.name}`)}">Change</button>
                </div>`).join('') || `<div class="empty-state-compact"><p>Nothing else at your gym does this</p>${coachAnswer() === false ? '' : '<p class="empty-state-hint">Tell your coach what you’d rather do.</p>'}</div>`}`,
        actions: [
            { label: 'Close', onClick: 'closeRotateSheet()' },
        ],
    });
}

export function closeRotateSheet() {
    closeSheet(ROTATE_SHEET_ID);
}

/** Keep the exercise and let another take turns with it. */
export function rotateAlternate(i) {
    return once('plan-rotate', () => changeFromSheet(i, 'turns'));
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function rotateApply(i) {
    return once('plan-rotate', () => changeFromSheet(i, 'swap'));
}

async function changeFromSheet(i, kind) {
    const to = _rotate?.options?.[i];
    if (!to) return;
    const { templateId, name } = _rotate;
    try {
        const { changeNow, undoWeekChange } = await import('../features/plan-changes.js');
        const done = await changeNow(templateId, name, to, { kind, ...(kind === 'turns' ? { why: 'the two take turns' } : {}) });
        if (!done) { showNotification("Couldn't find that exercise. Reopen your plan and try again", 'error'); return; }
        closeRotateSheet();
        showNotification(kind === 'turns' ? `${name} and ${to.name} now take turns` : `${to.name} is in for ${name}`, 'success', null, {
            label: 'Undo',
            onClick: async () => {
                await undoWeekChange(done.week, done.change, { hold: false });
                showNotification(`${name} is back`, 'success', 1500);
                await renderBlockPage();
            },
        });
        await renderBlockPage();
    } catch (e) {
        console.error('❌ Change failed:', e);
        showNotification("Couldn't change it — try again", 'error');
    }
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function planApplySwaps() {
    return once('plan-apply-swaps', () => planApplySwapsNow());
}

async function planApplySwapsNow() {
    const program = _tl?.activeProgram;
    if (!program) return;
    try {
        const { applyPendingRotations } = await import('../features/plan.js');
        const r = await applyPendingRotations(program);
        showNotification(r.skipped ? `${r.applied} swapped · ${r.skipped} skipped (the workout changed)` : `${r.applied} swapped in`, 'success', 2500);
        await renderBlockPage();
    } catch (e) {
        console.error('❌ Apply swaps failed:', e);
        showNotification("Couldn't apply the swaps — try again", 'error');
    }
}

/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function planUndoRoll() {
    return once('plan-undo', () => planUndoRollNow());
}

async function planUndoRollNow() {
    const program = _tl?.activeProgram;
    if (!program) return;
    const ok = await confirmSheet({
        title: 'Undo the next few weeks?',
        message: 'The weeks go back to a projection and your plan pauses until you resume it. Any swaps it made are put back.',
        confirmLabel: 'Undo them', cancelLabel: 'Keep them', destructive: true,
    });
    if (!ok) return;
    try {
        const { undoRoll } = await import('../features/plan.js');
        const r = await undoRoll(program, _ctx?.workouts || []);
        if (!r.ok) {
            showNotification(r.reason === 'logged' ? "You've logged a workout in these weeks — change them with the coach instead" : "Couldn't undo — try again", 'warning', 3500);
            return;
        }
        showNotification('Undone — your plan is paused', 'success', 2000);
        await renderBlockPage();
    } catch (e) {
        console.error('❌ Undo roll failed:', e);
        showNotification("Couldn't undo — try again", 'error');
    }
}

/**
 * TP-4 — "Save to my workouts": a copy of a plan session in the user's own
 * list (name editable). Later swaps in the plan change the plan's copy only.
 */
/** Single-flight (busy.js): a second tap while this runs is ignored. */
export function saveSessionToMyWorkouts(templateId) {
    return once(`save-copy-${templateId}`, () => saveSessionToMyWorkoutsNow(templateId));
}

async function saveSessionToMyWorkoutsNow(templateId) {
    const templates = AppState.workoutPlans || [];
    const t = templates.find(x => x.id === templateId);
    if (!t) { showNotification("Couldn't find that workout — refresh and try again", 'warning'); return; }
    const name = await promptSheet({
        title: 'Save to my workouts',
        message: "A copy goes in your list. Changes to the plan won't touch it.",
        placeholder: 'Workout name', initialValue: `${t.name || 'Workout'} (saved)`, confirmLabel: 'Save workout', cancelLabel: 'Keep it in the plan',
    });
    if (name == null) return;
    try {
        const clone = cloneForMyWorkouts(t, { name, date: AppState.getTodayDateString() });
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        await new FirebaseWorkoutManager(AppState).saveWorkoutTemplate(clone);
        AppState.workoutPlans = [...templates, clone];
        showNotification(`${clone.name} saved to your workouts`, 'success', 2000);
        // Accept the in-memory list as current and repaint the Workouts tab if it's up.
        const { acceptCoachTemplateRefresh } = await import('./template-selection.js').catch(() => ({}));
        if (typeof acceptCoachTemplateRefresh === 'function') acceptCoachTemplateRefresh();
    } catch (e) {
        console.error('❌ Save to my workouts failed:', e);
        showNotification("Couldn't save the workout — try again", 'error');
    }
}

// Self-wire handlers rendered from this module's own templates.
if (typeof window !== 'undefined') {
    window.openBlockPage = openBlockPage;
    window.planShowWeek = planShowWeek;
    window.planPutDaysBack = planPutDaysBack;
    window.openPlanMenu = openPlanMenu;
    window.closePlanMenu = closePlanMenu;
    window.openBlockSession = openBlockSession;
    window.openOrderDay = openOrderDay;
    window.closeBlockSession = closeBlockSession;
    window.blockAdjustWeek = blockAdjustWeek;
    window.blockStartSession = blockStartSession;
    window.planEnable = planEnable;
    window.planResume = planResume;
    // Loaded when it's opened; it then puts its own handlers on window.
    window.openHandPlan = async () => (await import('./hand-plan-ui.js')).openHandPlan();
    window.openPlanStart = async (from) => (await import('./plan-start-ui.js')).openPlanStart(from);
    window.openFocusSheet = async () => (await import('./plan-next-ui.js')).openFocusSheet();
    window.openPlanSettings = openPlanSettings;
    window.closePlanSettings = closePlanSettings;
    window.planSettingPick = planSettingPick;
    window.savePlanSettings = savePlanSettings;
    window.openRotateSheet = openRotateSheet;
    window.closeRotateSheet = closeRotateSheet;
    window.rotateApply = rotateApply;
    window.rotateAlternate = rotateAlternate;
    window.planApplySwaps = planApplySwaps;
    window.planUndoRoll = planUndoRoll;
    window.saveSessionToMyWorkouts = saveSessionToMyWorkouts;
    // TP-6 j — a coach / Sunday-roll write landed while the Plan page is up.
    window.addEventListener('bigsurf:data-changed', (e) => {
        const section = document.getElementById('block-section');
        if (e.detail?.what === 'plan' && section && !section.classList.contains('hidden')) renderBlockPage();
    });
}

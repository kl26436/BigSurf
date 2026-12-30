// The plan's changes: what's waiting for a yes (a card on the Plan page), and
// a sheet with what changed this week and why, and which exercises stay, change
// soon or are left alone. The words
// come from features/change-words.js, the writes from features/plan-changes.js.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, escapeAttr, escapeJsArg, showNotification } from './ui-helpers.js';
import { once } from './busy.js';
import { openSheet, sheetById } from './sheet.js';
import { debugLog } from '../utils/config.js';
import { planChanges, DEFAULT_VARIETY } from '../features/exercise-clock.js';
import { poolFor, avoidFor } from '../features/plan-pool.js';
import { loadPainNotes, painNotesNow } from '../features/pain-notes.js';
import { planTemplateIds } from '../features/plan-days.js';
import { answersFrom } from '../features/program-catalog.js';
import { mondayOf } from '../features/plan-timeline.js';
import { groupSlots, varietyLine, changeTitle, sentence, VARIETY_CHOICES } from '../features/change-words.js';

const shortDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

let _ctx = null;     // the Plan page's data
let _redraw = null;  // draws the whole page again
let _week = null;    // the newest planChanges record
let _lists = null;   // what the sheet shows; null until it's worked out
let _asked = false;  // opened from another page, or before the lists were ready
let _scrollTo = null; // where the page was before a change drew it again

const SHEET = 'plan-stays-sheet';

const words = (n) => ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'][n] || String(n);

/** Machines and gyms, from memory or read once. */
export async function loadGear() {
    const mgr = async () => new (await import('../data/firebase-workout-manager.js')).FirebaseWorkoutManager(AppState);
    if (!AppState._cachedEquipment?.length) {
        try { AppState._cachedEquipment = (await (await mgr()).getUserEquipment()) || []; } catch (e) { debugLog('plan: equipment read failed', e); }
    }
    if (!AppState._cachedLocations?.length) {
        try { AppState._cachedLocations = (await (await mgr()).getUserLocations()) || []; } catch (e) { debugLog('plan: gyms read failed', e); }
    }
    return { equipment: AppState._cachedEquipment || [], locations: AppState._cachedLocations || [] };
}

/** Everything the rules need to pick a stand-in, the same way the Sunday job does. `location`: the gym they're at now. */
export async function rulesFor(ctx, { location: at = null } = {}) {
    const { loadChangeLog } = await import('../features/plan-changes.js');
    const [gear, log, notes] = await Promise.all([loadGear(), loadChangeLog(), loadPainNotes()]);
    const settings = AppState.settings || {};
    const library = AppState.exerciseDatabase || [];
    const ids = planTemplateIds(ctx.weekPlan);
    const { pool, location, level, finds } = poolFor({ ...gear, library, workouts: ctx.workouts, plan: ctx.plan }, { today: ctx.today, location: at });
    return {
        templates: ids.map(id => (ctx.templates || []).find(t => t.id === id)).filter(t => t && !t.archived),
        workouts: ctx.workouts, pool, library, location, level, finds, today: ctx.today, log,
        variety: ctx.plan?.variety || DEFAULT_VARIETY,
        avoid: { ...avoidFor({ plan: ctx.plan, notes, settings }), likely: true, sure: true }, distinct: true,
        maxLearn: answersFrom(settings, ctx.plan).experience === 'new' ? 2 : 3,
    };
}

// ── What changed, and what's waiting ─────────────────────────────────

function changeRow(c, action = '') {
    return `
        <div class="js-row">
            <div class="js-row__info">
                <div class="js-row__name">${escapeHtml(changeTitle(c))}</div>
                <div class="js-row__meta">${escapeHtml([c.templateName, sentence(c.why)].filter(Boolean).join(' · '))}</div>
            </div>${action}
        </div>`;
}

/** A whole workout they changed with their trainer (take-offer.js). */
const daysDone = (rec) => (rec?.days || []).filter(d => d.state === 'done');

function dayRow(d, i) {
    return `
        <div class="js-row">
            <div class="js-row__info">
                <div class="js-row__name">${escapeHtml(d.what)}</div>
                <div class="js-row__meta">${escapeHtml(`${d.templateName} · ${sentence(d.why)}`)}</div>
            </div>
            <button class="btn btn-secondary btn-sm" onclick="planPutDayBack(${i})" aria-label="${escapeAttr(`Put ${d.templateName} back`)}">Put it back</button>
        </div>`;
}

/** This week's record, sorted: { waiting, done, days, ahead }, or null for old news. */
function newsOf(rec, { today, weekPlan }) {
    if (!rec || rec.week < mondayOf(today)) return null;
    const inPlan = new Set(planTemplateIds(weekPlan)); // they may have moved to another plan since
    const mine = (rec.changes || []).filter(c => !c.templateId || inPlan.has(c.templateId));
    return {
        waiting: mine.filter(c => c.state === 'waiting'), done: mine.filter(c => c.state === 'done'),
        days: daysDone(rec).filter(d => inPlan.has(d.templateId)), ahead: rec.week > today,
    };
}

function waitingHTML(n) {
    if (!n?.waiting.length) return '';
    const many = n.waiting.length;
    return `
        <div class="hero-card plan-notice">
            <div class="plan-notice__title">${words(many)} change${many === 1 ? ' is' : 's are'} ready${n.ahead ? ' for Monday' : ''}</div>
            ${n.waiting.map(c => changeRow(c)).join('')}
            <div class="plan-notice__actions">
                <button class="btn btn-secondary btn-sm" onclick="planSkipChanges()">Not this week</button>
                <button class="btn btn-primary btn-sm" onclick="planMakeChanges()">Make ${many === 1 ? 'this change' : 'these changes'}</button>
            </div>
        </div>`;
}

/** The row on the page that leads to what's new. */
function newRowHTML(n) {
    const made = (n?.done.length || 0) + (n?.days.length || 0);
    if (!made) return '';
    const title = n.days.length ? `${words(made)} change${made === 1 ? '' : 's'} ${n.ahead ? 'for next week' : 'this week'}` : `${words(made)} exercise${made === 1 ? ' is' : 's are'} new ${n.ahead ? 'next week' : 'this week'}`;
    return `
        <button type="button" class="row-card row-card--flat plan-more" onclick="openStays()">
            <span class="row-card__content"><span class="row-card__title">${title}</span><span class="row-card__detail">See why, or put ${made === 1 ? 'it' : 'them'} back</span></span>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>`;
}

function newHTML(n, rec) {
    if (!n || !(n.done.length + n.days.length)) return '';
    return `
        <div class="plan-stays"><div class="field-label">${n.ahead ? 'New for next week' : 'New this week'}</div>
        ${n.done.map(c => changeRow(c, `
            <button class="btn btn-secondary btn-sm" onclick="planPutBack(${rec.changes.indexOf(c)})" aria-label="${escapeAttr(`Put ${c.from} back`)}">Put it back</button>`)).join('')}
        ${n.days.map(d => dayRow(d, rec.days.indexOf(d))).join('')}
        ${n.done.length + n.days.length > 1 ? '<div class="plan-notice__actions"><button class="btn btn-secondary btn-sm" onclick="planPutBack()">Put them all back</button></div>' : ''}</div>`;
}

// ── What stays, what changes ─────────────────────────────────────────

function slotRow(r, soon) {
    const [label, on, call] = soon
        ? (r.change ? ['Change', true, 'null'] : ['Keep', false, "'keep'"])
        : (r.keep ? ['Keep', true, 'null'] : ['Change', false, "'change'"]);
    const said = { Keep: on ? `Stop keeping ${r.name}` : `Keep ${r.name}`, Change: on ? `Don’t change ${r.name}` : `Change ${r.name} on Sunday` }[label];
    return `
        <div class="js-row">
            <button type="button" class="js-row__info plan-stays__name" onclick="openRotateSheet('${escapeJsArg(r.templateId)}', ${r.index})">
                <span class="js-row__name">${escapeHtml(r.name)}</span>
                <span class="js-row__meta">${escapeHtml([r.main ? null : r.templateName, r.line].filter(Boolean).join(' · '))}</span>
            </button>
            <button class="btn ${on ? 'btn-primary' : 'btn-secondary'} btn-sm" aria-pressed="${on}" aria-label="${escapeAttr(said)}"
                    onclick="planMark('${escapeJsArg(r.templateId)}', '${escapeJsArg(r.name)}', ${call})">${label}</button>
        </div>`;
}

/** Exercises no rule picks any more, each with a way back. */
function leftOutHTML(names) {
    if (!names.length) return '';
    const hurts = painNotesNow().hurts;
    return `<div class="field-label">Left out</div>${names.map((n) => {
        const h = hurts.find(x => x.name.toLowerCase() === n.toLowerCase());
        const why = !h ? 'You asked to leave it out' : h.warning ? `It hurt on ${shortDate(h.date)}` : `It hurt, ${h.score} out of 10, on ${shortDate(h.date)}`;
        return `
        <div class="js-row">
            <div class="js-row__info"><div class="js-row__name">${escapeHtml(n)}</div><div class="js-row__meta">${escapeHtml(why)}</div></div>
            <button class="btn btn-secondary btn-sm" onclick="planAllowAgain('${escapeJsArg(n)}')" aria-label="${escapeAttr(`Allow ${n} again`)}">Allow again</button>
        </div>`;
    }).join('')}`;
}

function staysHTML(groups, ctx, { restOpen = false, names = [] } = {}) {
    const list = (title, rows, soon = false) => (rows.length ? `<div class="field-label">${title}</div>${rows.map(r => slotRow(r, soon)).join('')}` : '');
    const variety = ctx.plan?.variety || DEFAULT_VARIETY;
    return `
        <div class="plan-stays">
            ${ctx.plan ? `
            <div class="field-label">How much changes</div>
            <div class="segmented" role="group" aria-label="How much changes">${VARIETY_CHOICES.map(([v, label]) => `
                <button class="${v === variety ? 'active' : ''}" aria-pressed="${v === variety}" onclick="planVariety('${v}')">${label}</button>`).join('')}</div>` : ''}
            <p class="plan-settings__hint">${escapeHtml(varietyLine(variety))}</p>
            ${list('Changing soon', groups.soon, true)}
            ${list('Staying, so you can see progress', groups.staying)}
            <div class="group plan-settings__row"><button type="button" class="row-card" onclick="openPrimaryLiftsSheet()">
                <span class="row-card__content"><span class="row-card__title">Main lifts</span><span class="row-card__subtitle">Pick the two to four you want to see go up</span></span>
                <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
            </button></div>
            ${list('Still improving, so left alone', groups.improving)}
            ${groups.rest.length ? `<details class="block-rationale__more plan-stays__rest" ${restOpen ? 'open' : ''}><summary>Not due yet (${groups.rest.length})</summary>${groups.rest.map(r => slotRow(r, false)).join('')}</details>` : ''}
            ${leftOutHTML(names)}
        </div>`;
}

const NOT_READY = '<div class="skeleton skeleton-card"></div>';
const FAILED = '<div class="empty-state-compact"><p>Couldn\'t load your exercises</p><p class="empty-state-hint">Check your connection and try again.</p></div>';

/**
 * Fill the card and the row on the Plan page, and the sheet. Runs after the page
 * is on screen, because going through every machine and workout takes a moment.
 * @param {object} ctx - block-ui.js#loadContext
 * @param {() => Promise<void>} redraw
 */
export async function drawPlanChanges(ctx, redraw) {
    _ctx = ctx;
    _redraw = redraw;
    if (!sheetById(SHEET)) _lists = null; // from before
    if (_asked) { _asked = false; showStays(); }
    try {
        const { loadWeekChanges } = await import('../features/plan-changes.js');
        const [rec, rules] = await Promise.all([loadWeekChanges(), rulesFor(ctx)]);
        if (_ctx !== ctx) return; // drawn again meanwhile
        _week = rec;
        const news = newsOf(rec, ctx);
        const put = (id, html) => { const el = document.getElementById(id); if (el) el.innerHTML = html; };
        put('plan-changes', waitingHTML(news));
        put('plan-new', newRowHTML(news));
        const { slots, changes } = rules.templates.length ? planChanges(rules) : { slots: [], changes: [] };
        const sheet = sheetById(SHEET);
        _lists = newHTML(news, rec) + (rules.templates.length
            ? staysHTML(groupSlots({ slots, changes, variety: rules.variety, today: ctx.today }), ctx, { restOpen: sheet?.body.querySelector('.plan-stays__rest')?.open, names: rules.avoid.names })
            : '<div class="empty-state-compact"><p>No workouts in your plan yet</p><p class="empty-state-hint">Add one, and its exercises show up here.</p></div>');
        sheet?.setBody(_lists);
        if (_scrollTo != null) window.scrollTo(0, _scrollTo);
        _scrollTo = null;
    } catch (e) {
        console.error('❌ Plan changes failed to draw:', e);
        _lists = FAILED;
        sheetById(SHEET)?.setBody(FAILED);
    }
}

function showStays() {
    openSheet({ id: SHEET, title: 'What stays, what changes', bodyHTML: _lists || NOT_READY, size: 'full' });
}

/** From Home, the report card or the Plan page: what's new, what stays, and a way to change each. */
export async function openStays() {
    const section = document.getElementById('block-section');
    if (_ctx && section && !section.classList.contains('hidden')) { showStays(); return; }
    _asked = true;
    (await import('./navigation.js')).navigateTo('plan');
}

// ── Actions ──────────────────────────────────────────────────────────

/** Only the lists changed: draw them again and leave the rest of the page, and the scroll, alone. */
async function redrawLists() {
    const saved = AppState.workoutPlans || [];
    _ctx.templates = (_ctx.templates || []).map(t => saved.find(s => s.id === t.id) || t);
    await drawPlanChanges(_ctx, _redraw);
}

const act = (key, fn, failed, { page = true } = {}) => once(key, async () => {
    try {
        await fn(await import('../features/plan-changes.js'));
        if (!page) { await redrawLists(); return; }
        _scrollTo = window.scrollY;
        await _redraw?.();
    } catch (e) {
        console.error(`❌ ${key} failed:`, e);
        showNotification(failed, 'error');
    }
});

export function planVariety(value) {
    return act('plan-variety', async (m) => { 
        if (!(await m.setVariety(value))) throw new Error('not saved');
        if (_ctx?.plan) _ctx.plan = { ..._ctx.plan, variety: value };
    }, "Couldn't save it — try again", { page: false });
}

export function planMark(templateId, name, what) {
    return act('plan-mark', async (m) => {
        const mark = what === 'keep' ? { keep: true } : what === 'change' ? { change: 'asked' } : null;
        if (!(await m.markExercise(templateId, name, mark))) throw new Error('exercise not found');
        const t = (_ctx?.templates || []).find(x => x.id === templateId);
        const index = (t?.exercises || []).findIndex(r => (r.machine || r.name) === name);
        if (what === 'change') showNotification(`${name} changes on Sunday`, 'success', null, index >= 0 ? { label: 'Pick one now', onClick: () => window.openRotateSheet?.(templateId, index) } : null);
        else showNotification(what === 'keep' ? `${name} stays` : `${name} follows the plan again`, 'success', 1500);
    }, "Couldn't save it — try again", { page: false });
}

export function planMakeChanges() {
    return act('plan-changes', async (m) => {
        const r = await m.makeWaitingChanges(_week?.week);
        showNotification(r.missed ? `${r.made} changed. ${r.missed} left out, because the workout was edited` : r.made === 1 ? 'Changed' : `${words(r.made)} exercises changed`, 'success', 2500);
    }, "Couldn't make the changes — try again");
}

export function planSkipChanges() {
    return act('plan-changes', async (m) => {
        await m.skipWaitingChanges(_week?.week);
        showNotification('Nothing changes this week', 'success', 1500);
    }, "Couldn't save it — try again");
}

export function planAllowAgain(name) {
    return act('plan-allow', async () => {
        if (!(await (await import('../features/pain-notes.js')).allowAgain(name))) throw new Error('not saved');
        if (_ctx?.plan?.avoid) _ctx.plan = { ..._ctx.plan, avoid: { ..._ctx.plan.avoid, names: (_ctx.plan.avoid.names || []).filter(n => n.toLowerCase() !== name.toLowerCase()) } };
        showNotification(`${name} can be picked again`, 'success', 1500);
    }, "Couldn't save it — try again", { page: false });
}

/** @param {number|null} [i] - place in the week's list; none = all of them */
export function planPutBack(i = null) {
    if (i == null && daysDone(_week).length) return putAllBack();
    return act('plan-changes', async (m) => {
        const change = i == null ? null : _week?.changes?.[i];
        const r = await m.undoWeekChange(_week?.week, change || null);
        if (!r.undone) showNotification('That exercise was changed again since, so it stays', 'warning');
        else showNotification(change ? `${change.from} is back` : `${words(r.undone)} exercises are back`, 'success', 2000);
    }, "Couldn't put it back — try again");
}

/** @param {number} i - place in the week's list of changed workouts */
export function planPutDayBack(i) {
    return act('plan-changes', async () => {
        const day = _week.days[i];
        const back = await (await import('../features/take-offer.js')).putDayBack(_week.week, day);
        showNotification(back ? `${day.templateName} is back the way it was` : `${day.templateName} was changed again since, so it stays`, back ? 'success' : 'warning', back ? 2000 : undefined);
    }, "Couldn't put it back — try again");
}

function putAllBack() {
    return act('plan-changes', async (m) => {
        const { putDayBack } = await import('../features/take-offer.js');
        const left = [];
        for (const d of daysDone(_week).reverse()) if (!(await putDayBack(_week.week, d))) left.push(d);
        const r = await m.undoWeekChange(_week.week, null);
        // An exercise traded in one of those workouts afterwards had to go back first.
        let stays = r.left;
        for (const d of left) if (!(await putDayBack(_week.week, d))) stays += 1;
        showNotification(stays ? 'Some were changed again since, so those stay' : 'All back the way it was', stays ? 'warning' : 'success', stays ? undefined : 2000);
    }, "Couldn't put it back — try again");
}

if (typeof window !== 'undefined') {
    window.openStays = openStays;
    window.planVariety = planVariety;
    window.planMark = planMark;
    window.planMakeChanges = planMakeChanges;
    window.planSkipChanges = planSkipChanges;
    window.planPutBack = planPutBack;
    window.planPutDayBack = planPutDayBack;
    window.planAllowAgain = planAllowAgain;
}

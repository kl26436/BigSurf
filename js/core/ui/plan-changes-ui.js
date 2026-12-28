// The Plan page's changes: what changed this week and why, what's waiting for
// a yes, and which exercises stay, change soon or are left alone. The words
// come from features/change-words.js, the writes from features/plan-changes.js.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, escapeAttr, escapeJsArg, showNotification } from './ui-helpers.js';
import { once } from './busy.js';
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
let _open = false;   // the section stays open across redraws
let _scrollTo = null; // where the page was before a change drew it again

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

function cardsHTML(rec, { today, weekPlan }) {
    if (!rec || rec.week < mondayOf(today)) return '';
    const inPlan = new Set(planTemplateIds(weekPlan)); // they may have moved to another plan since
    const mine = (rec.changes || []).filter(c => !c.templateId || inPlan.has(c.templateId));
    const done = mine.filter(c => c.state === 'done');
    const waiting = mine.filter(c => c.state === 'waiting');
    const days = daysDone(rec).filter(d => inPlan.has(d.templateId));
    const ahead = rec.week > today;
    let html = '';
    if (waiting.length) {
        html += `
            <div class="hero-card plan-notice">
                <div class="plan-notice__title">${words(waiting.length)} change${waiting.length === 1 ? ' is' : 's are'} ready${ahead ? ' for Monday' : ''}</div>
                ${waiting.map(c => changeRow(c)).join('')}
                <div class="plan-notice__actions">
                    <button class="btn btn-secondary btn-sm" onclick="planSkipChanges()">Not this week</button>
                    <button class="btn btn-primary btn-sm" onclick="planMakeChanges()">Make ${waiting.length === 1 ? 'this change' : 'these changes'}</button>
                </div>
            </div>`;
    }
    if (done.length || days.length) {
        html += `
            <div class="hero-card plan-notice">
                <div class="plan-notice__title">${ahead ? 'New for next week' : 'New this week'}</div>
                ${done.map(c => changeRow(c, `
                    <button class="btn btn-secondary btn-sm" onclick="planPutBack(${rec.changes.indexOf(c)})" aria-label="${escapeAttr(`Put ${c.from} back`)}">Put it back</button>`)).join('')}
                ${days.map(d => dayRow(d, rec.days.indexOf(d))).join('')}
                ${done.length + days.length > 1 ? '<div class="plan-notice__actions"><button class="btn btn-secondary btn-sm" onclick="planPutBack()">Put them all back</button></div>' : ''}
            </div>`;
    }
    return html;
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
    const sum = [groups.soon.length ? `${groups.soon.length} changing soon` : null, groups.staying.length ? `${groups.staying.length} staying` : null].filter(Boolean).join(' · ');
    return `
        <details class="plan-past plan-stays" ${_open ? 'open' : ''} ontoggle="planStaysToggled(this.open)">
            <summary>What stays, what changes${sum ? ` <span class="plan-stays__sum">${sum}</span>` : ''}</summary>
            ${ctx.plan ? `
            <div class="segmented" role="group" aria-label="How much changes">${VARIETY_CHOICES.map(([v, label]) => `
                <button class="${v === variety ? 'active' : ''}" aria-pressed="${v === variety}" onclick="planVariety('${v}')">${label}</button>`).join('')}</div>` : ''}
            <p class="plan-settings__hint">${escapeHtml(varietyLine(variety))}</p>
            ${list('Changing soon', groups.soon, true)}
            ${list('Staying, so you can see progress', groups.staying)}
            <button class="row-card plan-settings__row" onclick="openPrimaryLiftsSheet()">
                <span class="row-card__content"><span class="row-card__title">Main lifts</span><span class="row-card__subtitle">Pick the two to four you want to see go up</span></span>
                <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
            </button>
            ${list('Still improving, so left alone', groups.improving)}
            ${groups.rest.length ? `<details class="block-rationale__more plan-stays__rest" ${restOpen ? 'open' : ''}><summary>Not due yet (${groups.rest.length})</summary>${groups.rest.map(r => slotRow(r, false)).join('')}</details>` : ''}
            ${leftOutHTML(names)}
        </details>`;
}

/**
 * Fill both spots on the Plan page. Runs after the page is on screen, because
 * going through every machine and workout takes a moment.
 * @param {object} ctx - block-ui.js#loadContext
 * @param {() => Promise<void>} redraw
 */
export async function drawPlanChanges(ctx, redraw) {
    _ctx = ctx;
    _redraw = redraw;
    const cards = document.getElementById('plan-changes');
    const stays = document.getElementById('plan-stays');
    if (!cards || !stays) return;
    try {
        const { loadWeekChanges } = await import('../features/plan-changes.js');
        const [rec, rules] = await Promise.all([loadWeekChanges(), rulesFor(ctx)]);
        if (_ctx !== ctx) return; // drawn again meanwhile
        _week = rec;
        cards.innerHTML = cardsHTML(rec, ctx);
        if (!rules.templates.length) { stays.innerHTML = ''; return; }
        const { slots, changes } = planChanges(rules);
        const goTo = _open === 'scroll';
        if (goTo) _open = true;
        stays.innerHTML = staysHTML(groupSlots({ slots, changes, variety: rules.variety, today: ctx.today }), ctx, { restOpen: stays.querySelector('.plan-stays__rest')?.open, names: rules.avoid.names });
        if (goTo) stays.scrollIntoView({ block: 'start', behavior: 'smooth' });
        else if (_scrollTo != null) window.scrollTo(0, _scrollTo);
        _scrollTo = null;
    } catch (e) {
        console.error('❌ Plan changes failed to draw:', e);
        stays.innerHTML = '';
    }
}

/** From Home, or the button at the bottom of the page: open the section and go to it. */
export async function openStays() {
    _open = 'scroll';
    const el = document.querySelector('.plan-stays');
    const section = document.getElementById('block-section');
    if (el && section && !section.classList.contains('hidden')) {
        el.open = true;
        _open = true;
        el.scrollIntoView({ block: 'start', behavior: 'smooth' });
        return;
    }
    (await import('./navigation.js')).navigateTo('plan');
}

export function planStaysToggled(open) { _open = open === true; }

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
    window.planStaysToggled = planStaysToggled;
    window.planVariety = planVariety;
    window.planMark = planMark;
    window.planMakeChanges = planMakeChanges;
    window.planSkipChanges = planSkipChanges;
    window.planPutBack = planPutBack;
    window.planPutDayBack = planPutDayBack;
    window.planAllowAgain = planAllowAgain;
}

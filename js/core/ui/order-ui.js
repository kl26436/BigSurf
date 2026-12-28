// The screens of a plan that runs in order (docs: "Follow your plan in order"):
// Home's strip, rest and skip, what's coming, the Plan page's list of days, and
// the sheet that changes the order. What it all means is worked out in
// features/order-view.js; features/order-actions.js saves it.

import { AppState } from '../utils/app-state.js';
import { REST, isOrderPlan } from '../features/plan-days.js';
import { loadWeekPlan } from '../features/week-plan.js';
import { orderView, afterSkip, rowsOf, countLine, orderProblem, colorOf, MAX_EDIT_DAYS } from '../features/order-view.js';
import { orderContext, restToday, skipWorkout, undoSkip, makeNext, putBack, saveRows } from '../features/order-actions.js';
import { escapeHtml, escapeAttr, escapeJsArg, showNotification } from './ui-helpers.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { once } from './busy.js';
import { planDayHTML } from './plan-week-ui.js';
import { templateType } from '../features/plan-week.js';

const nameOf = (t) => t?.name || t?.day || 'Deleted workout';
const countOf = (t) => (Array.isArray(t?.exercises) ? t.exercises : Object.values(t?.exercises || {})).length;
const failed = () => showNotification("Couldn't save that — try again", 'error');

const swatch = (d) => `<span class="order-day__color cat-txt-${d.rest ? 'none' : colorOf(d.template)}" aria-hidden="true"></span>`;

// ── Plan page ────────────────────────────────────────────────────────

const dayName = (d) => new Date(`${d}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });

/** Where they are, in place of a week's heading. `lighter`: when the next lighter week starts. */
export function orderHeadHTML(v, lighter = null) {
    const title = v.kind === 'rest' ? 'Rest day' : v.here == null ? 'Your days' : `Day ${v.here + 1} of ${v.count}`;
    const from = lighter ? ` A lighter week starts ${new Date(`${lighter}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}.` : '';
    return `
        <div class="plan-week__head">
            <h2 class="plan-week__title">${title}</h2>
            <p class="plan-week__line">${v.kind === 'rest' && v.next?.template ? `${escapeHtml(nameOf(v.next.template))} is next. ` : ''}Go in order, any day you like. After day ${v.count} it starts again.${from}</p>
        </div>`;
}

/** One time round, from day 1. Tapping a day opens it (block-ui.js#openOrderDay). */
export function orderDaysHTML(v) {
    return `<section class="plan-week__days" aria-label="Your days, in order">${v.round.map((d) => {
        const label = `Day ${d.index + 1}`;
        const here = d.index === v.here && v.kind !== 'rest';
        if (d.rest) return planDayHTML({ label, title: 'Rest', today: here });
        if (!d.template) return planDayHTML({ label, title: nameOf(null), today: here });
        const n = countOf(d.template);
        const when = d.at >= 0 && !here ? v.days[d.at].when : '';
        return planDayHTML({
            label, title: nameOf(d.template), today: here, type: templateType(d.template),
            line: d.skipped ? 'Skipped this time' : d.done ? (d.doneOn ? `Done ${dayName(d.doneOn)}` : 'Done') : [when, `${n} exercise${n === 1 ? '' : 's'}`].filter(Boolean).join(', '),
            state: d.done && !d.skipped ? 'done' : null,
            open: d.at >= 0 ? `openOrderDay(${d.at})` : `editTemplate('${escapeJsArg(d.template.id)}')`,
            start: here && v.kind === 'workout' ? `blockStartSession('${escapeJsArg(nameOf(d.template))}')` : '',
        });
    }).join('')}</section>`;
}

// ── Today's choices ──────────────────────────────────────────────────

const MENU = 'order-menu';

async function currentView() {
    if (AppState._weekPlan === undefined) await loadWeekPlan();
    const ctx = await orderContext();
    return { ctx, plan: AppState._weekPlan, view: orderView(AppState._weekPlan, ctx) };
}

/** Rest, skip, something else first, or change the order. */
export function openOrderMenu() {
    return once('order-menu', async () => {
        const { ctx, plan, view } = await currentView();
        const t = view?.next?.template;
        if (!t || view.kind !== 'workout') return;
        const { nextId, backIn } = afterSkip(plan, { id: t.id, date: ctx.today, at: ctx.nowIso }, ctx);
        const then = ctx.templates.find(x => x.id === nextId);
        const skipLine = [then && nextId !== t.id ? `${nameOf(then)} is next.` : null, backIn ? `This comes round again ${backIn === 1 ? 'tomorrow' : `in ${backIn} days`}.` : null].filter(Boolean).join(' ');
        const choice = (label, line, call) => `
            <button type="button" class="order-choice" onclick="${call}">
                <span class="order-choice__title">${label}</span>
                <span class="order-choice__line">${escapeHtml(line)}</span>
            </button>`;
        openSheet({
            id: MENU,
            title: nameOf(t),
            bodyHTML: `<div class="order-choices">
                ${choice('Rest today', 'It waits for you. Everything after it moves a day.', 'orderRestToday()')}
                ${choice('Skip it this time', skipLine || 'It comes round again next time.', 'orderSkipToday()')}
                ${choice('Do a different one first', 'This one stays next in line.', 'orderDoDifferent()')}
                ${choice('Start empty', 'Add exercises as you go.', "closeOrderMenu(); startFreestyleWorkout()")}
                ${choice('Talk to your trainer', 'Short on time, a machine is taken, or something hurts.', `closeOrderMenu(); talkAboutPlan('${escapeJsArg(t.id)}')`)}
                ${choice('Change the order', 'Move, add or remove days.', 'openOrderEditor()')}
            </div>`,
        });
    });
}

const closeOrderMenu = () => closeSheet(MENU, { immediate: true });

export function orderRestToday() {
    return once('order-day', async () => {
        const { view } = await currentView();
        if (!await restToday()) return failed();
        closeSheet(MENU);
        const name = nameOf(view?.next?.template);
        showNotification(`Resting today. ${name} waits for you`, 'success', 0, {
            label: 'Undo', onClick: () => once('order-day', async () => { if (!await restToday(false)) failed(); }),
        });
    });
}

export function orderSkipToday() {
    return once('order-day', async () => {
        const { view } = await currentView();
        const t = view?.next?.template;
        if (!t) return;
        const skip = await skipWorkout(t.id);
        if (!skip) return failed();
        closeSheet(MENU);
        showNotification(`${nameOf(t)} skipped this time`, 'success', 0, {
            label: 'Undo', onClick: () => once('order-day', async () => { if (!await undoSkip(skip)) failed(); }),
        });
    });
}

/** Any workout, now. The next one in line keeps its place. */
export function orderDoDifferent() {
    closeSheet(MENU, { immediate: true });
    window.navigateTo?.('workout-selector');
}

/** A rest day, but they'd rather train: start what's next. */
export function orderTrainAnyway() {
    return once('order-day', async () => {
        const { view } = await currentView();
        const t = view?.next?.template;
        if (!t) return;
        // They asked for this rest day themselves: take it back.
        if (view.rested && !await restToday(false)) return failed();
        await window.startWorkout?.(t.day || t.name || t.id, { templateId: t.id });
    });
}

export function orderMakeNext(index) {
    return once('order-day', async () => {
        const { ctx, plan } = await currentView();
        if (!await makeNext(index)) return failed();
        const name = nameOf(ctx.templates.find(t => t.id === plan.order[index]));
        showNotification(`${name} is next`, 'success', 0, {
            label: 'Undo', onClick: () => once('order-day', async () => {
                if (!await putBack(plan)) failed();
            }),
        });
    });
}

// ── Change the order ─────────────────────────────────────────────────

const EDITOR = 'order-editor';
const PICKER = 'order-picker';
let _edit = null; // { rows, templates, here, start }

const same = (a, b) => a.length === b.length && a.every((r, i) => r.v === b[i].v && r.from === b[i].from);

function editorBody() {
    const { rows, templates, here } = _edit;
    const byId = new Map(templates.map(t => [t.id, t]));
    const problem = orderProblem(rows.map(r => r.v));
    const btn = (i, act, icon, label, off) => `<button type="button" class="order-edit__btn" data-act="${act}" onclick="orderEdit(${i}, '${act}')" aria-label="${escapeAttr(label)}"${off ? ' disabled' : ''}><i class="fas ${icon}" aria-hidden="true"></i></button>`;
    return `
        <div class="order-note${problem ? ' order-note--problem' : ''}" role="status">${escapeHtml(problem || countLine(rows.map(r => r.v)))}</div>
        <div class="order-edit">
            ${rows.map((r, i) => {
        const rest = r.v === REST;
        const t = byId.get(r.v) || null;
        const name = rest ? 'Rest' : nameOf(t);
        return `
                <div class="row-card row-card--flat row-card--static order-day order-edit__day" data-row="${i}">
                    ${swatch({ rest, template: t })}
                    <span class="row-card__content"><span class="row-card__title">${escapeHtml(name)}</span>${r.from === here ? '<span class="order-edit__here">You’re here</span>' : ''}</span>
                    ${btn(i, 'up', 'fa-arrow-up', `Move ${name} up`, i === 0)}
                    ${btn(i, 'down', 'fa-arrow-down', `Move ${name} down`, i === rows.length - 1)}
                    ${btn(i, 'remove', 'fa-xmark', `Remove ${name}`, false)}
                </div>`;
    }).join('')}
        </div>
        <div class="order-edit__add">
            <button type="button" class="btn btn-secondary" onclick="openOrderPicker()"${rows.length >= MAX_EDIT_DAYS ? ' disabled' : ''}>Add a workout</button>
            <button type="button" class="btn btn-secondary" onclick="orderEdit(-1, 'rest')"${rows.length >= MAX_EDIT_DAYS ? ' disabled' : ''}>Add a rest day</button>
        </div>
        <button type="button" class="order-edit__week" onclick="orderToWeekdays()">Use the same days every week instead</button>`;
}

const editorFooter = () => `
    <button type="button" class="sheet__action" onclick="closeOrderEditor()">Keep as it was</button>
    <button type="button" class="sheet__action sheet__action--primary" id="order-save" onclick="saveOrderEditor()"${orderProblem(_edit.rows.map(r => r.v)) ? ' disabled' : ''}>Save</button>`;

function drawEditor() {
    const s = sheetById(EDITOR);
    if (!s) return;
    s.setBody(editorBody());
    s.setFooter(editorFooter());
}

function showEditor() {
    openSheet({
        id: EDITOR, title: 'Change the order', size: 'tall', bodyHTML: editorBody(), footerHTML: editorFooter(),
        onClose: ({ leaving } = {}) => {
            const left = _edit;
            _edit = null;
            // A stray tap outside shouldn't cost ten careful moves.
            if (left && !leaving && !left.closed && !same(left.rows, left.start)) {
                showNotification('Your changes weren’t saved', 'info', 0, { label: 'Go back', onClick: () => { _edit = left; showEditor(); } });
            }
        },
    });
}

export function openOrderEditor() {
    return once('order-editor', async () => {
        const { ctx, plan, view } = await currentView();
        if (!isOrderPlan(plan)) { window.openWeekPlanSheet?.(); return; }
        const start = rowsOf(plan.order);
        _edit = { rows: start, start, templates: ctx.templates.filter(t => !t.archived), here: view.next.index };
        closeSheet(MENU, { immediate: true });
        showEditor();
    });
}

export function closeOrderEditor() {
    if (_edit) _edit.closed = true;
    closeSheet(EDITOR);
}

/** Up, down, remove, or a rest day at the end. */
export function orderEdit(i, act) {
    if (!_edit) return;
    const rows = [..._edit.rows];
    let focus = -1;
    if (act === 'rest') { rows.push({ v: REST }); }
    else if (act === 'remove') { rows.splice(i, 1); focus = Math.min(i, rows.length - 1); }
    else {
        const to = act === 'up' ? i - 1 : i + 1;
        if (to < 0 || to >= rows.length) return;
        [rows[i], rows[to]] = [rows[to], rows[i]];
        focus = to;
    }
    _edit.rows = rows;
    drawEditor();
    // Keep the finger (or the keyboard) on the row that moved.
    const row = document.querySelector(`#${EDITOR} [data-row="${focus}"]`);
    const target = row?.querySelector(`[data-act="${act}"]:not([disabled])`) || row?.querySelector('button:not([disabled])');
    target?.focus({ preventScroll: true });
    if (act === 'rest') document.querySelector(`#${EDITOR} .order-edit__day:last-child`)?.scrollIntoView({ block: 'nearest' });
}

const pickRows = (q = '') => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const list = _edit.templates.filter(t => words.every(w => nameOf(t).toLowerCase().includes(w)));
    if (!list.length) return '<div class="empty-state-compact"><p>No workout with that name</p></div>';
    return `<div class="order-list">${list.map(t => {
        const n = countOf(t);
        return `<button type="button" class="row-card row-card--flat order-day" onclick="orderPick('${escapeJsArg(t.id)}')">${swatch({ template: t })}<span class="row-card__content"><span class="row-card__title">${escapeHtml(nameOf(t))}</span><span class="row-card__detail">${n} exercise${n === 1 ? '' : 's'}</span></span></button>`;
    }).join('')}</div>`;
};

export function openOrderPicker() {
    if (!_edit) return;
    openSheet({
        id: PICKER, title: 'Add a workout', size: 'tall', bodyHTML: pickRows(),
        search: _edit.templates.length > 8 ? { placeholder: 'Search workouts…', autofocus: false, onInput: (q, s) => s.setBody(pickRows(q)) } : null,
    });
}

export function orderPick(id) {
    if (!_edit) return;
    _edit.rows = [..._edit.rows, { v: id }];
    closeSheet(PICKER);
    drawEditor();
    document.querySelector(`#${EDITOR} .order-edit__day:last-child`)?.scrollIntoView({ block: 'nearest' });
}

export function saveOrderEditor() {
    return once('order-save', async () => {
        if (!_edit || orderProblem(_edit.rows.map(r => r.v))) return;
        if (same(_edit.rows, _edit.start)) { closeOrderEditor(); return; }
        if (!await saveRows(_edit.rows)) { failed(); return; }
        closeOrderEditor();
        showNotification('Order saved', 'success');
    }, { button: document.getElementById('order-save'), label: 'Saving…' });
}

export function orderToWeekdays() {
    closeOrderEditor();
    window.openWeekPlanSheet?.({ replaceOrder: true });
}

if (typeof window !== 'undefined') {
    window.openOrderMenu = openOrderMenu;
    window.closeOrderMenu = closeOrderMenu;
    window.orderRestToday = orderRestToday;
    window.orderSkipToday = orderSkipToday;
    window.orderDoDifferent = orderDoDifferent;
    window.orderTrainAnyway = orderTrainAnyway;
    window.orderMakeNext = orderMakeNext;
    window.openOrderEditor = openOrderEditor;
    window.closeOrderEditor = closeOrderEditor;
    window.saveOrderEditor = saveOrderEditor;
    window.orderEdit = orderEdit;
    window.openOrderPicker = openOrderPicker;
    window.orderPick = orderPick;
    window.orderToWeekdays = orderToWeekdays;
}

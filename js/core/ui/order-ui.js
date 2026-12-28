// The screens of a plan that runs in order (docs: "Follow your plan in order"):
// Home's strip, rest and skip, what's coming, the Plan page's list of days, and
// the sheet that changes the order. What it all means is worked out in
// features/order-view.js; features/order-actions.js saves it.

import { AppState } from '../utils/app-state.js';
import { getDayName } from '../utils/date-helpers.js';
import { REST, isOrderPlan } from '../features/plan-days.js';
import { loadWeekPlan } from '../features/week-plan.js';
import { orderView, afterSkip, rowsOf, countLine, orderProblem, colorOf, whenInText, MAX_EDIT_DAYS } from '../features/order-view.js';
import { orderContext, restToday, skipWorkout, undoSkip, makeNext, putBack, saveRows } from '../features/order-actions.js';
import { escapeHtml, escapeAttr, escapeJsArg, showNotification } from './ui-helpers.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { once } from './busy.js';

const nameOf = (t) => t?.name || t?.day || 'Deleted workout';
const countOf = (t) => (Array.isArray(t?.exercises) ? t.exercises : Object.values(t?.exercises || {})).length;
const failed = () => showNotification("Couldn't save that — try again", 'error');

// ── Home ─────────────────────────────────────────────────────────────

/** One mark per day of the order, today's (or the next one) picked out. */
export function orderStripHTML(v) {
    const marks = v.strip.map(s => `<span class="order-strip__day cat-txt-${s.rest ? 'none' : colorOf(s.template)}${s.here ? ' is-here' : ''}"></span>`).join('');
    return `
        <div class="order-where">
            <div class="order-strip" aria-hidden="true">${marks}</div>
            <div class="order-strip__txt">Day ${v.here + 1} of ${v.count}</div>
        </div>`;
}

/** Under Start: a day off without losing your place, and the other choices. */
export function orderHeroActionsHTML() {
    return `
        <div class="dash-hero__actions order-actions">
            <button type="button" class="dash-hero__wide" onclick="orderRestToday()">Rest today</button>
            <button type="button" class="dash-hero__icon-btn" onclick="openOrderMenu()" aria-label="More choices for today">
                <i class="fas fa-ellipsis-vertical" aria-hidden="true"></i>
            </button>
        </div>`;
}

/**
 * Home's card when there's nothing to start: a rest day, done for today, or the
 * next workout was deleted. '' on a normal workout day.
 */
export function orderCalmHeroHTML(v, headHTML, eyebrow) {
    const next = v.next.template;
    const when = whenInText(v.next.date, AppState.getTodayDateString());
    let c;
    if (!next) {
        c = { title: 'Pick what’s next', line: `Day ${v.next.index + 1} was a workout you’ve deleted.`, sub: 'Take it out or put another one there.', label: 'Change the order', call: 'openOrderEditor()' };
    } else if (v.kind === 'done') {
        c = { title: 'Done for today', line: `${v.done ? `${nameOf(v.done)} is done. ` : ''}Next up: ${nameOf(next)}, ${when}.`, sub: '', label: 'Do another', call: 'orderDoDifferent()' };
    } else if (v.kind === 'rest') {
        c = { title: 'Rest day', line: `Next up: ${nameOf(next)}, ${when}.`, sub: 'Feeling good? Train today and the plan moves up with you.', label: 'Train anyway', call: 'orderTrainAnyway()' };
    } else return '';
    return `
        <div class="dash-hero dash-hero--calm dash-rise">
            ${headHTML}
            <div class="dash-hero__eyebrow">${escapeHtml(eyebrow)}</div>
            <div class="dash-hero__title">${escapeHtml(c.title)}</div>
            <div class="dash-hero__sub">${escapeHtml(c.line)}</div>
            ${c.sub ? `<div class="order-note">${escapeHtml(c.sub)}</div>` : ''}
            ${orderStripHTML(v)}
            <div class="dash-hero__actions">
                <button type="button" class="dash-hero__wide" onclick="${c.call}">${c.label}</button>
                <button type="button" class="dash-hero__icon-btn dash-hero__icon-btn--coach" onclick="bottomNavTo('ai-coach')" aria-label="Ask coach">
                    <i class="fas fa-robot" aria-hidden="true"></i>
                </button>
            </div>
        </div>`;
}

const swatch = (d) => `<span class="order-day__color cat-txt-${d.rest ? 'none' : colorOf(d.template)}" aria-hidden="true"></span>`;

/** The next three days, in place of a single "Next up". */
export function orderComingHTML(v) {
    const row = (d) => {
        const name = d.rest ? 'Rest' : nameOf(d.template);
        const meta = d.index === 0 && d.date !== v.next.date ? `${d.when}. Day 1 again` : d.when;
        const inner = `${swatch(d)}<span class="row-card__content"><span class="row-card__title">${escapeHtml(name)}</span><span class="row-card__detail">${escapeHtml(meta)}</span></span>`;
        return d.template
            ? `<button type="button" class="row-card row-card--flat order-day" onclick="editTemplate('${escapeJsArg(d.template.id)}')">${inner}<i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i></button>`
            : `<div class="row-card row-card--flat row-card--static order-day">${inner}</div>`;
    };
    return `
        <section class="order-coming dash-rise" aria-label="What’s coming">
            <div class="sec-head sec-head--compact"><h3>What’s coming</h3><a onclick="openBlockPage()" role="button" tabindex="0">All days</a></div>
            <div class="order-list">${v.coming.map(row).join('')}</div>
        </section>`;
}

// ── Plan page ────────────────────────────────────────────────────────

/** One time round, dated. Tapping a day opens it (block-ui.js#openOrderDay). */
export function orderDaysHTML(v) {
    const row = (d, i) => {
        const name = d.rest ? 'Rest' : nameOf(d.template);
        const n = countOf(d.template);
        const meta = [d.when, d.rest ? null : `Day ${d.index + 1}`, d.template ? `${n} exercise${n === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
        const inner = `${swatch(d)}<span class="row-card__content"><span class="row-card__title">${escapeHtml(name)}</span><span class="row-card__detail">${escapeHtml(meta)}</span></span>`;
        return d.template
            ? `<button type="button" class="row-card row-card--flat order-day${d.when === 'Today' ? ' is-today' : ''}" onclick="openOrderDay(${i})">${inner}<i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i></button>`
            : `<div class="row-card row-card--flat row-card--static order-day${d.when === 'Today' ? ' is-today' : ''}">${inner}</div>`;
    };
    return `
        <section class="order-days" aria-label="Your days, in order">
            <div class="sec-head sec-head--compact">
                <h3>${v.count} days, then repeat</h3>
                <a onclick="openOrderEditor()" role="button" tabindex="0">Change</a>
            </div>
            ${v.done ? `<div class="order-note">${escapeHtml(nameOf(v.done))} is done for today.</div>` : ''}
            <div class="order-list">${v.days.map(row).join('')}</div>
            <div class="order-note">Days are in order, not tied to the calendar. Dates shift if you rest longer.</div>
        </section>`;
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
                ${choice('Change the order', 'Move, add or remove days.', 'openOrderEditor()')}
            </div>`,
        });
    });
}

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
    window.openWorkoutSelectorForDay?.(getDayName());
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

// Goals page (TP-1) — route 'goals', #goals-section.
//
// What you're training for (settings.coachGoal), how often
// (settings.weeklyGoal), each goal with where you are now, the target, the
// date and one plain sentence (goal-progress.js, the same sentence the coach quotes), and the dated events the plan aims
// at. Baselines are measured at creation, never asked for.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, escapeAttr, showNotification, escapeJsArg, unitLabel } from './ui-helpers.js';
import { navigateTo } from './navigation.js';
import { openSheet, closeSheet } from './sheet.js';
import { confirmSheet } from './confirm-sheet.js';
import { once } from './busy.js';
import { editBodyWeightGoal, updateSetting } from './settings-ui.js';
import {
    loadGoalsWithStatus, createGoal, updateGoal, deleteGoal, createEvent, deleteEvent, mainLiftNames,
} from '../features/goals.js';
import {
    daysPerWeek, goalName, measureGoal, STATUS_LABELS, shortDate, weeksUntil, normalizeGoal, goalsWithStatus,
} from '../features/goal-progress.js';
import { PATTERN_LABELS } from '../features/progress-scoreboard.js';

const ADD_GOAL_SHEET = 'goal-add-sheet';
const ADD_EVENT_SHEET = 'event-add-sheet';
const GOAL_ACTIONS_SHEET = 'goal-actions-sheet';
const PICK_SHEET = 'goal-pick-sheet';

let _state = null;     // { goals, events, data, rows }
let _draft = null;     // the add-goal sheet's draft

export function openGoalsPage() {
    navigateTo('goals');
}

const DIRECTIONS = [
    { value: 'cut', label: 'Cut' },
    { value: 'bulk', label: 'Bulk' },
    { value: 'both', label: 'Muscle and strength' },
    { value: 'recomp', label: 'Recomp' },
    { value: 'strength', label: 'Strength' },
    { value: 'general', label: 'General' },
];

const TYPE_ROWS = [
    { type: 'lift', icon: 'fa-dumbbell', title: 'A lift', sub: 'Get a main lift\'s estimated max to a number' },
    { type: 'bodyweight', icon: 'fa-weight-scale', title: 'Body weight', sub: 'Reach a weight — measured as a 7-day average' },
    { type: 'composition', icon: 'fa-person', title: 'Body composition', sub: 'Lean mass or body fat, from your DEXA scans' },
    { type: 'balance', icon: 'fa-scale-balanced', title: 'A movement', sub: 'Weekly sets for a movement, like rows or pulldowns' },
];

const BALANCE_PATTERNS = ['hip-dominant', 'knee-dominant', 'horizontal-push', 'vertical-push', 'horizontal-pull', 'vertical-pull'];

const PILL_CLASS = {
    ahead: 'goal-pill--good', 'on-track': 'goal-pill--good', met: 'goal-pill--good',
    behind: 'goal-pill--warn', missed: 'goal-pill--bad',
};

const BAR_CLASS = { behind: 'goal-bar__fill--warn', missed: 'goal-bar__fill--bad' };

function headerHTML() {
    return `
        <div class="page-header page-header--detail">
            <button class="page-header__back" onclick="navigateBack()" aria-label="Back"><i class="fas fa-chevron-left"></i></button>
            <div class="d-header-info"><div><div class="d-title">Goals</div></div></div>
        </div>`;
}

export async function renderGoalsPage() {
    const container = document.getElementById('goals-content');
    if (!container) return;
    container.innerHTML = `${headerHTML()}<div class="d-content"><div class="skeleton skeleton-card dash-skel--hero"></div></div>`;
    try {
        _state = await loadGoalsWithStatus();
        container.innerHTML = pageHTML(_state);
    } catch (e) {
        console.error('❌ Goals page failed:', e);
        container.innerHTML = `${headerHTML()}<div class="d-content"><div class="empty-state">
            <div class="empty-state-title">Couldn't load your goals</div>
            <div class="empty-state-description">Check your connection and try again.</div>
        </div></div>`;
    }
}

/**
 * Repaint from what's already loaded — after a save there's nothing new to
 * read (the change is ours), so no second trip for a year of weigh-ins,
 * scans and workouts. renderGoalsPage is the full load (opening the page).
 */
function repaint() {
    const container = document.getElementById('goals-content');
    if (!container || !_state) return;
    _state.rows = goalsWithStatus(_state.goals, { ..._state.data, events: _state.events });
    container.innerHTML = pageHTML(_state);
}

/** The primary button in a sheet's footer (for the "Saving…" state). */
const sheetButton = (sheetId) => document.querySelector(`#${sheetId} .sheet__footer .btn-primary`);

/** What to train for and how often: the two answers the plan and the coach go by. */
function directionHTML() {
    const current = DIRECTIONS.find(o => o.value === AppState.settings?.coachGoal);
    return `
        <button type="button" class="row-card row-card--flat goal-row" onclick="openTrainingForSheet()">
            <span class="row-card__content">
                <span class="row-card__title">${current ? `Training for: ${escapeHtml(current.label.toLowerCase())}` : 'What are you training for?'}</span>
                <span class="row-card__subtitle">Your plan and coach go by this</span>
            </span>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>`;
}

const barHTML = (pct, tone) => `<span class="goal-bar"><span class="goal-bar__fill ${tone}" style="--goal-pct:${Math.max(0, Math.min(100, Math.round(pct)))}%"></span></span>`;

/** The weekly goal, with a "days a week" goal the coach set folded into it. */
const weeklyTarget = () => activeConsistency()?.target || AppState.settings?.weeklyGoal || 5;
const activeConsistency = () => _state?.goals.find(g => g.type === 'consistency' && g.status === 'active') || null;

function weeklyHTML(data) {
    const target = weeklyTarget();
    const now = daysPerWeek(data.workouts, data.today);
    const good = now >= target - 0.5;
    return `
        <button type="button" class="row-card row-card--flat goal-row" onclick="openWeeklyGoalSheet()">
            <span class="row-card__content">
                <span class="goal-row__head">
                    <span class="row-card__title">${target} workout${target === 1 ? '' : 's'} a week</span>
                    ${now > 0 ? `<span class="goal-pill ${good ? 'goal-pill--good' : 'goal-pill--warn'}">${good ? 'On track' : 'Behind'}</span>` : ''}
                </span>
                ${barHTML((now / target) * 100, good ? '' : 'goal-bar__fill--warn')}
                <span class="row-card__subtitle">${now > 0 ? `${now} days a week over the last 4 weeks` : 'It fills in as you train'}</span>
            </span>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>`;
}

/** The target weight from before goals existed. A body weight goal replaces it. */
function oldTargetHTML(rows, unit) {
    const target = AppState.settings?.bodyWeightGoal;
    if (target == null || rows.some(r => r.goal.type === 'bodyweight' && r.goal.status === 'active')) return '';
    return `
        <button type="button" class="row-card row-card--flat goal-row" onclick="editTargetWeight()">
            <span class="row-card__content">
                <span class="row-card__title">Target weight ${target} ${unitLabel(unit)}</span>
                <span class="row-card__subtitle">The line on your weight chart</span>
            </span>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>`;
}

const pickRow = (label, on, call) => `
    <button type="button" class="srow srow--clickable srow--button" aria-pressed="${on}" onclick="${call}">
        <span class="srow-info"><span class="srow-name">${escapeHtml(label)}</span></span>
        ${on ? '<i class="fas fa-check" aria-hidden="true"></i>' : ''}
    </button>`;

export function openTrainingForSheet() {
    openSheet({
        id: PICK_SHEET, title: 'What are you training for?',
        bodyHTML: `<div class="group">${DIRECTIONS.map(o => pickRow(o.label, o.value === AppState.settings?.coachGoal, `goalsSetDirection('${o.value}')`)).join('')}</div>`,
    });
}

export function openWeeklyGoalSheet() {
    const now = weeklyTarget();
    openSheet({
        id: PICK_SHEET, title: 'Workouts a week',
        bodyHTML: `<div class="group">${[1, 2, 3, 4, 5, 6, 7].map(n => pickRow(String(n), n === now, `goalsSetWeekly(${n})`)).join('')}</div>`,
    });
}

export async function goalsSetWeekly(n) {
    closeSheet(PICK_SHEET);
    const goal = activeConsistency();
    if (goal && goal.target !== n) {
        if (!await updateGoal(goal.id, { target: n })) { showNotification("Couldn't save that. Try again", 'error'); return; }
        goal.target = n;
    }
    updateSetting('weeklyGoal', n);
    repaint();
}

export async function editTargetWeight() {
    await editBodyWeightGoal();
    repaint();
}

function goalRowHTML(r, events) {
    const g = r.goal;
    const pill = STATUS_LABELS[r.status] || '';
    const by = g.by ? ` · by ${shortDate(g.by)}` : '';
    const ev = g.eventId ? events.find(e => e.id === g.eventId) : null;
    return `
        <div class="row-card row-card--flat goal-row" onclick="openGoalActions('${escapeJsArg(g.id)}')">
            <div class="row-card__content">
                <div class="goal-row__head">
                    <div class="row-card__title">${escapeHtml(goalName(g, { events }))}</div>
                    ${pill ? `<span class="goal-pill ${PILL_CLASS[r.status] || ''}">${escapeHtml(pill)}</span>` : ''}
                </div>
                ${r.pct == null ? '' : barHTML(r.pct, BAR_CLASS[r.status] || '')}
                <div class="row-card__subtitle">${escapeHtml(r.sentence)}</div>
                ${by || ev ? `<div class="row-card__detail">${g.baseline ? `Started at ${escapeHtml(String(g.baseline.value))}${escapeHtml(g.unit === '%' ? '%' : g.unit === 'days/week' || g.unit === 'sets/week' ? '' : ` ${g.unit}`)}` : 'No baseline yet'}${escapeHtml(by)}${ev ? ` · for ${escapeHtml(ev.name)}` : ''}</div>` : ''}
            </div>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </div>`;
}

function eventRowHTML(e, today) {
    const weeks = weeksUntil(e.date, today);
    return `
        <div class="row-card row-card--static">
            <div class="row-card__icon"><i class="fas fa-calendar-day"></i></div>
            <div class="row-card__content">
                <div class="row-card__title">${escapeHtml(e.name)}</div>
                <div class="row-card__subtitle">${escapeHtml(shortDate(e.date))} · ${weeks === 0 ? 'this week' : `in ${weeks} week${weeks === 1 ? '' : 's'}`}</div>
            </div>
            <button class="btn-icon" onclick="openEventActions('${escapeJsArg(e.id)}')" aria-label="Remove ${escapeAttr(e.name)}"><i class="fas fa-trash"></i></button>
        </div>`;
}

function pageHTML({ events, data, rows }) {
    // The weekly goal has its own row.
    const active = rows.filter(r => ['active', 'paused'].includes(r.goal.status) && !(r.goal.type === 'consistency' && r.goal.status === 'active'));
    const done = rows.filter(r => ['met', 'missed'].includes(r.goal.status));
    const upcoming = events.filter(e => e.date > data.today);
    return `
        ${headerHTML()}
        <div class="d-content goals-page">
            ${directionHTML()}
            ${weeklyHTML(data)}
            ${oldTargetHTML(rows, data.unit)}
            ${active.map(r => goalRowHTML(r, events)).join('')}
            ${active.length ? '' : '<p class="goals-hint">Add a lift or a body weight to reach. The app measures where you are now and tracks it from there.</p>'}
            <button class="btn btn-primary btn-block" onclick="openAddGoalSheet()"><i class="fas fa-plus"></i> Add a goal</button>
            <div class="sec-head"><h3>Dates to be ready for</h3></div>
            ${upcoming.length ? upcoming.map(e => eventRowHTML(e, data.today)).join('') : `
                <div class="empty-state-compact">
                    <p>No dates yet</p>
                    <p class="empty-state-hint">A wedding, a trip, a meet — add it and your plan builds toward it.</p>
                </div>`}
            <button class="btn btn-secondary btn-block" onclick="openAddEventSheet()"><i class="fas fa-plus"></i> Add a date</button>
            ${done.length ? `<div class="sec-head"><h3>Done</h3></div>${done.map(r => goalRowHTML(r, events)).join('')}` : ''}
            <button class="chip chip--sm goals-coach" onclick="goalsAskCoach()"><i class="fas fa-robot"></i> Plan around my goals</button>
        </div>`;
}

export function goalsSetDirection(value) {
    closeSheet(PICK_SHEET);
    updateSetting('coachGoal', value);
    repaint();
}

// ── Add a goal ──────────────────────────────────────────────────────

export function openAddGoalSheet() {
    _draft = null;
    openSheet({
        id: ADD_GOAL_SHEET,
        title: 'New goal',
        subtitle: 'Pick what you want to move',
        bodyHTML: TYPE_ROWS.map(t => `
            <div class="js-row" onclick="goalPickType('${t.type}')">
                <div class="row-card__icon"><i class="fas ${t.icon}"></i></div>
                <div class="js-row__info">
                    <div class="js-row__name">${escapeHtml(t.title)}</div>
                    <div class="js-row__meta">${escapeHtml(t.sub)}</div>
                </div>
            </div>`).join(''),
    });
}

function nowLine(draft) {
    if (!_state) return '';
    const v = normalizeGoal({ ...draft, target: draft.target || 1 }, { today: _state.data.today, unit: _state.data.unit });
    if (!v.ok) return '';
    const m = measureGoal(v.goal, _state.data);
    if (m.now == null) return 'No data yet — it starts from your next session, weigh-in or scan.';
    const u = v.goal.unit === '%' ? '%' : v.goal.unit === 'days/week' ? ' days a week' : v.goal.unit === 'sets/week' ? ' sets this week' : ` ${v.goal.unit}`;
    return `Now: ${m.now}${u}${v.goal.type === 'bodyweight' ? ' (7-day average)' : v.goal.type === 'lift' ? ' estimated max' : ''}`;
}

function goalFormHTML(draft) {
    const unit = _state?.data?.unit || 'lbs';
    const lifts = _state ? mainLiftNames(_state.data) : [];
    const events = (_state?.events || []).filter(e => e.date > (_state?.data?.today || ''));
    const field = (label, inner, hint = '') => `<div class="field"><div class="field-label">${escapeHtml(label)}${hint ? `<span class="field-label__hint">${escapeHtml(hint)}</span>` : ''}</div>${inner}</div>`;
    const chips = (name, options, current) => `<div class="chips">${options.map(o => `<button class="chip chip--sm${o.value === current ? ' active' : ''}" onclick="goalDraftSet('${name}', '${escapeJsArg(o.value)}')">${escapeHtml(o.label)}</button>`).join('')}</div>`;
    const parts = [];
    if (draft.type === 'lift') {
        parts.push(field('Lift', lifts.length ? chips('exercise', lifts.map(n => ({ value: n, label: n })), draft.key?.exercise) : '<div class="field-helper">Pick your main lifts in Settings first — goals track those.</div>'));
    }
    if (draft.type === 'composition') {
        parts.push(field('Measure', chips('metric', [{ value: 'leanMass', label: 'Lean mass' }, { value: 'bodyFatPct', label: 'Body fat %' }], draft.metric || 'leanMass')));
    }
    if (draft.type === 'balance') {
        parts.push(field('Movement', chips('pattern', BALANCE_PATTERNS.map(p => ({ value: p, label: PATTERN_LABELS[p] || p })), draft.key?.pattern)));
    }
    const targetUnit = draft.type === 'consistency' ? 'days a week' : draft.type === 'balance' ? 'sets a week'
        : draft.type === 'composition' && draft.metric === 'bodyFatPct' ? '%' : unit;
    parts.push(field('Target', `<input class="field-input" id="goal-target" type="number" inputmode="decimal" min="0" step="0.5" value="${escapeAttr(draft.target ?? '')}" oninput="goalDraftTarget(this.value)">`, targetUnit));
    parts.push(`<div class="field-helper" id="goal-now">${escapeHtml(nowLine(draft))}</div>`);
    if (draft.type !== 'consistency' && draft.type !== 'balance') {
        parts.push(field('By', `<input class="field-input" id="goal-by" type="date" value="${escapeAttr(draft.by || '')}" onchange="goalDraftSet('by', this.value)">`, 'optional'));
        if (events.length) parts.push(field('For', chips('eventId', [{ value: '', label: 'Nothing in particular' }, ...events.map(e => ({ value: e.id, label: `${e.name} · ${shortDate(e.date)}` }))], draft.eventId || '')));
    }
    return parts.join('');
}

function renderGoalForm() {
    const t = TYPE_ROWS.find(x => x.type === _draft.type);
    openSheet({
        id: ADD_GOAL_SHEET,
        title: t ? t.title : 'New goal',
        subtitle: 'Where you are now comes from your data',
        bodyHTML: goalFormHTML(_draft),
        footerHTML: '<button class="btn btn-secondary" onclick="openAddGoalSheet()">Back</button><button class="btn btn-primary" onclick="goalSave()">Save goal</button>',
    });
}

export function goalPickType(type) {
    _draft = { type, metric: type === 'composition' ? 'leanMass' : undefined, key: null, target: null, by: null, eventId: null };
    if (type === 'lift') {
        const lifts = _state ? mainLiftNames(_state.data) : [];
        if (lifts.length) _draft.key = { exercise: lifts[0] };
    }
    if (type === 'balance') _draft.key = { pattern: 'hip-dominant' };
    renderGoalForm();
}

export function goalDraftSet(name, value) {
    if (!_draft) return;
    if (name === 'exercise') _draft.key = { exercise: value };
    else if (name === 'pattern') _draft.key = { pattern: value };
    else if (name === 'metric') _draft.metric = value;
    else if (name === 'eventId') _draft.eventId = value || null;
    else if (name === 'by') { _draft.by = value || null; return; }
    // Keep what was typed in the target box across the re-render.
    const t = document.getElementById('goal-target');
    if (t) _draft.target = t.value === '' ? null : Number(t.value);
    renderGoalForm();
}

export function goalDraftTarget(value) {
    if (!_draft) return;
    _draft.target = value === '' ? null : Number(value);
}

export async function goalSave() {
    if (!_draft || !_state) return;
    const byEl = document.getElementById('goal-by');
    if (byEl) _draft.by = byEl.value || null;
    if (!(Number(_draft.target) > 0)) { showNotification('Add a target', 'warning'); return; }
    // One save per tap: on gym signal the write can take seconds.
    await once('goal-save', async () => {
        const r = await createGoal({ ..._draft, unit: _state.data.unit }, _state.data, { events: _state.events, goals: _state.goals });
        if (!r.ok) {
            showNotification(r.hint ? `${r.error} ${r.hint}` : r.error, 'warning', 4000);
            return;
        }
        _state.goals.push(r.goal);
        closeSheet(ADD_GOAL_SHEET);
        showNotification('Goal set', 'success', 1500);
        repaint();
    }, { button: sheetButton(ADD_GOAL_SHEET), label: 'Saving…' });
}

// ── Goal actions ────────────────────────────────────────────────────

export function openGoalActions(id) {
    const r = _state?.rows.find(x => x.goal.id === id);
    if (!r) return;
    const g = r.goal;
    const row = (icon, label, onclick, cls = '') => `
        <div class="js-row${cls}" onclick="${onclick}">
            <div class="row-card__icon"><i class="fas ${icon}"></i></div>
            <div class="js-row__info"><div class="js-row__name">${escapeHtml(label)}</div></div>
        </div>`;
    openSheet({
        id: GOAL_ACTIONS_SHEET,
        title: goalName(g, { events: _state.events }),
        subtitle: r.sentence,
        bodyHTML: [
            g.status === 'paused' ? row('fa-play', 'Resume', `goalSetStatus('${escapeJsArg(id)}', 'active')`) : g.status === 'active' ? row('fa-pause', 'Pause', `goalSetStatus('${escapeJsArg(id)}', 'paused')`) : '',
            g.status !== 'met' ? row('fa-check', 'Mark as met', `goalSetStatus('${escapeJsArg(id)}', 'met')`) : row('fa-rotate-left', 'Track it again', `goalSetStatus('${escapeJsArg(id)}', 'active')`),
            row('fa-trash', 'Delete goal', `goalDelete('${escapeJsArg(id)}')`, ' goal-action--danger'),
        ].join(''),
    });
}

export async function goalSetStatus(id, status) {
    closeSheet(GOAL_ACTIONS_SHEET);
    await once(`goal-status-${id}`, async () => {
        if (await updateGoal(id, { status })) {
            const g = _state?.goals.find(x => x.id === id);
            if (g) g.status = status;
            showNotification(status === 'paused' ? 'Goal paused' : status === 'met' ? 'Goal marked as met' : 'Goal back on', 'success', 1500);
            repaint();
        } else showNotification("Couldn't update the goal — try again", 'error');
    });
}

export async function goalDelete(id) {
    closeSheet(GOAL_ACTIONS_SHEET);
    const r = _state?.rows.find(x => x.goal.id === id);
    const ok = await confirmSheet({
        title: `Delete ${r ? goalName(r.goal, { events: _state.events }) : 'this goal'}?`,
        message: "Its history isn't affected — your sessions and weigh-ins stay.",
        confirmLabel: 'Delete goal', cancelLabel: 'Keep goal', destructive: true,
    });
    if (!ok) return;
    await once(`goal-delete-${id}`, async () => {
        if (await deleteGoal(id)) {
            if (_state) _state.goals = _state.goals.filter(x => x.id !== id);
            showNotification('Goal deleted', 'success', 1500);
            repaint();
        } else showNotification("Couldn't delete the goal — try again", 'error');
    });
}

// ── Events ──────────────────────────────────────────────────────────

let _eventKind = 'look';
let _eventLevel = 'hotel';

export function openAddEventSheet() {
    _eventKind = 'look';
    _eventLevel = 'hotel';
    renderEventSheet();
}

function renderEventSheet() {
    const kinds = [{ value: 'look', label: 'Look my best' }, { value: 'perform', label: 'Perform' }, { value: 'travel', label: 'Travel' }, { value: 'other', label: 'Other' }];
    const name = document.getElementById('event-name')?.value || '';
    const date = document.getElementById('event-date')?.value || '';
    const end = document.getElementById('event-end')?.value || '';
    const travel = _eventKind === 'travel';
    // TP-7 c — a trip keeps the plan's sessions; it only needs dates and the gym's size.
    const levels = [['hotel', 'Hotel gym'], ['standard', 'Regular gym'], ['full', 'Big gym'], ['home', 'No gym']];
    openSheet({
        id: ADD_EVENT_SHEET,
        title: travel ? 'A trip' : 'A date to be ready for',
        subtitle: travel ? 'Your sessions stay on the plan, with what to do on the gym you have' : 'Your plan lightens the week before and holds steady through it',
        bodyHTML: `
            <div class="field"><div class="field-label">What</div><input class="field-input" id="event-name" type="text" maxlength="60" placeholder="${travel ? 'Bellagio weekend, work trip…' : 'Beach trip, wedding, meet…'}" value="${escapeAttr(name)}"></div>
            <div class="field"><div class="field-label">${travel ? 'From' : 'When'}</div><input class="field-input" id="event-date" type="date" value="${escapeAttr(date)}"></div>
            ${travel ? `<div class="field"><div class="field-label">To</div><input class="field-input" id="event-end" type="date" value="${escapeAttr(end)}"></div>` : ''}
            <div class="field"><div class="field-label">For</div><div class="chips">${kinds.map(k => `<button class="chip chip--sm${k.value === _eventKind ? ' active' : ''}" onclick="eventSetKind('${k.value}')">${escapeHtml(k.label)}</button>`).join('')}</div></div>
            ${travel ? `<div class="field"><div class="field-label">Gym there</div><div class="chips">${levels.map(([v, l]) => `<button class="chip chip--sm${v === _eventLevel ? ' active' : ''}" onclick="eventSetLevel('${v}')">${escapeHtml(l)}</button>`).join('')}</div></div>` : ''}`,
        footerHTML: '<button class="btn btn-primary btn-block" onclick="eventSave()">Save date</button>',
    });
}

export function eventSetKind(kind) {
    _eventKind = kind;
    renderEventSheet();
}

export function eventSetLevel(level) {
    _eventLevel = level;
    renderEventSheet();
}

export async function eventSave() {
    const name = document.getElementById('event-name')?.value || '';
    const date = document.getElementById('event-date')?.value || '';
    const endDate = document.getElementById('event-end')?.value || '';
    if (!name.trim()) { showNotification('Add a name', 'warning'); return; }
    if (!date) { showNotification('Pick a date', 'warning'); return; }
    await once('event-save', async () => {
        const dup = _state?.events.find(e => e.date === date && e.name.trim().toLowerCase() === name.trim().toLowerCase());
        if (dup) { closeSheet(ADD_EVENT_SHEET); showNotification(`${dup.name} is already on your plan`, 'info', 2000); return; }
        const r = await createEvent({ name, date, kind: _eventKind, ...(_eventKind === 'travel' ? { endDate: endDate || date, level: _eventLevel } : {}) }, { today: AppState.getTodayDateString() });
        if (!r.ok) { showNotification(r.error, 'warning', 3500); return; }
        if (_state) _state.events = [..._state.events, r.event].sort((a, b) => String(a.date).localeCompare(String(b.date)));
        closeSheet(ADD_EVENT_SHEET);
        showNotification(`${r.event.name} added`, 'success', 1500);
        repaint();
    }, { button: sheetButton(ADD_EVENT_SHEET), label: 'Saving…' });
}

export async function openEventActions(id) {
    const e = _state?.events.find(x => x.id === id);
    if (!e) return;
    const ok = await confirmSheet({
        title: `Remove ${e.name}?`,
        message: `${shortDate(e.date)} comes off your plan. Goals set for it stay, without the date.`,
        confirmLabel: 'Remove date', cancelLabel: 'Keep it', destructive: true,
    });
    if (!ok) return;
    await once(`event-delete-${id}`, async () => {
        if (await deleteEvent(id)) {
            for (const g of _state.goals.filter(x => x.eventId === id)) {
                await updateGoal(g.id, { eventId: null });
                g.eventId = null;
            }
            _state.events = _state.events.filter(x => x.id !== id);
            showNotification(`${e.name} removed`, 'success', 1500);
            repaint();
        } else showNotification("Couldn't remove it — try again", 'error');
    });
}

export function goalsAskCoach() {
    const lines = (_state?.rows || []).filter(r => r.goal.status === 'active').map(r => `- ${r.sentence}`);
    const prefill = lines.length
        ? `Plan my training around my goals:\n${lines.join('\n')}`
        : 'Help me set goals I can track — a lift, a body weight, days a week.';
    // AU-14: prefill, never send.
    import('../features/ai-coach-ui.js').then(m => m.showAICoach({ prefill })).catch(() => {});
}

// Self-wire handlers rendered from this module's own templates.
if (typeof window !== 'undefined') {
    window.openGoalsPage = openGoalsPage;
    window.goalsSetDirection = goalsSetDirection;
    window.goalsSetWeekly = goalsSetWeekly;
    window.openTrainingForSheet = openTrainingForSheet;
    window.openWeeklyGoalSheet = openWeeklyGoalSheet;
    window.editTargetWeight = editTargetWeight;
    window.openAddGoalSheet = openAddGoalSheet;
    window.goalPickType = goalPickType;
    window.goalDraftSet = goalDraftSet;
    window.goalDraftTarget = goalDraftTarget;
    window.goalSave = goalSave;
    window.openGoalActions = openGoalActions;
    window.goalSetStatus = goalSetStatus;
    window.goalDelete = goalDelete;
    window.openAddEventSheet = openAddEventSheet;
    window.eventSetKind = eventSetKind;
    window.eventSave = eventSave;
    window.eventSetLevel = eventSetLevel;
    window.openEventActions = openEventActions;
    window.goalsAskCoach = goalsAskCoach;
}

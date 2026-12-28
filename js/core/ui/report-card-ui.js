// Report card page: route 'reportcard', #reportcard-section. One week in
// pictures: the workouts done, what went up, the goal, and at most one idea for
// next week. The long run (muscles, trends, records) is the Progress page's.
//
// The page works the week out itself (features/week-story.js), so it's there
// for everyone, for every week they trained, with nothing to build first. The
// Sunday job still saves users/{uid}/reportCards/{weekKey} for whoever turned
// it on: its pick is the idea shown here, and the coach reads the answer. With
// no saved card the idea comes from the same rules, run on the phone.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, escapeAttr, escapeJsArg, showNotification, unitLabel, formatSet } from './ui-helpers.js';
import { navigateTo } from './navigation.js';
import { debugLog } from '../utils/config.js';
import { buildReportCard, reportWeek, optionStillValid, dayIndex, DEFAULT_TIME_ZONE } from '../features/report-card.js';
import { weekStory, weeksTrained, plannedFor, daysAfter } from '../features/week-story.js';
import { shortDate, goalsWithStatus, goalName } from '../features/goal-progress.js';
import { addDaysTo } from '../features/plan-days.js';
import { currentWeekPlan } from '../features/week-plan.js';
import { weekOverrideOf } from '../features/session-intent.js';
import { changeTitle, sentence } from '../features/change-words.js';
import { guideFor, loadGuideIndex } from '../features/exercise-guides.js';
import { once } from './busy.js';

/** Sunday counts as over from this hour, or as soon as that day's workout is done. */
const SUNDAY_EVENING = 17;

let _weekKey = null;  // the week asked for (null = the latest)
let _view = null;     // what's on screen: { week, doc, idea, answered, undo, … }
let _data = null;     // what every week is worked out from, read once per visit
let _turn = 0;        // a slower week never draws over a newer tap

export function openReportCard(weekKey = null) {
    _weekKey = typeof weekKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(weekKey) ? weekKey : null;
    navigateTo('reportcard');
}

const weekFrom = (monday) => ({ weekKey: monday, from: monday, to: addDaysTo(monday, 6) });
const localZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return null; } };

/** The week to show today: this one, or on a Monday the one that just ended. */
function latestWeek() {
    return reportWeek(new Date(), localZone() || AppState.settings?.timeZone || DEFAULT_TIME_ZONE);
}

function isOver(week, today, workouts) {
    if (today !== week.to) return today > week.to;
    return new Date().getHours() >= SUNDAY_EVENING || workouts.some(w => w.date === today);
}

// ── Reading ─────────────────────────────────────────────────────────

async function cardRef(weekKey) {
    const { db, doc } = await import('../data/firebase-config.js');
    return doc(db, 'users', AppState.currentUser.uid, 'reportCards', weekKey);
}

async function loadDoc(weekKey) {
    if (!AppState.currentUser?.uid) return null;
    try {
        const { getDoc } = await import('../data/firebase-config.js');
        const snap = await getDoc(await cardRef(weekKey));
        return snap.exists() ? { id: snap.id, ...snap.data() } : null;
    } catch (e) {
        debugLog('report card: no saved card', e); // offline: the page works without it
        return null;
    }
}

async function loadPlan() {
    try {
        if (AppState._weekPlan === undefined) await (await import('../features/week-plan.js')).loadWeekPlan();
        if (AppState._activeProgram === undefined) await (await import('../features/program-session.js')).loadActiveProgram();
    } catch (e) { debugLog('report card: plan load failed', e); }
}

async function loadData() {
    const { loadGoalData, loadGoals, loadEvents } = await import('../features/goals.js');
    const [data, goals, events] = await Promise.all([loadGoalData(), loadGoals(), loadEvents(), loadPlan(), loadGuideIndex()]);
    return { ...data, goals, events };
}

function storyOf(week, data, savedPlanned) {
    const settings = AppState.settings || {};
    const planned = savedPlanned
        ?? plannedFor(week, { weekPlan: AppState._weekPlan, program: AppState._activeProgram, settings, today: data.today });
    const o = weekOverrideOf(settings);
    const lighter = !!o?.from && o.from <= week.to && addDaysTo(o.from, 7 * (o.weeks || 1)) > week.from;
    return weekStory({
        workouts: data.workouts, week, planned, today: data.today, unit: data.unit, lighter,
        running: !isOver(week, data.today, data.workouts),
    });
}

/** The card the Sunday job would build, from what's on the phone. */
async function buildCard(week, data) {
    const { loadWeekChanges } = await import('../features/plan-changes.js');
    const weekChanges = await loadWeekChanges(addDaysTo(week.to, 1));
    const byName = new Map((AppState.exerciseDatabase || []).filter(e => e?.name).map(e => [e.name.toLowerCase(), e]));
    return buildReportCard({
        workouts: data.workouts, templates: data.templates,
        weekPlan: currentWeekPlan({ workouts: data.workouts, templates: data.templates, today: data.today }),
        program: AppState._activeProgram || null, measurements: data.measurements, dexa: data.dexa,
        goals: data.goals, events: data.events, settings: AppState.settings || {}, unit: data.unit, week, today: data.today,
        rotation: { equipment: AppState._cachedEquipment || [], location: null, lookup: (n) => byName.get(String(n || '').toLowerCase()) },
        weekChanges, builtAt: new Date().toISOString(),
    });
}

/** Is the exercise a swap would replace still where the swap thinks it is? */
function swapStillFits(p) {
    const t = (AppState.workoutPlans || []).find(x => x.id === p?.templateId);
    const row = t?.exercises?.[p.index];
    return !!row && (row.machine || row.name) === p.from;
}

/**
 * The one idea for next week: the saved card's pick while it still holds, else
 * the first change the rules offer. An answered one stays, as answered.
 */
function ideaFrom(doc, card, workouts, week) {
    if (doc?.applied && doc.chosenOption) return { idea: doc.chosenOption.kind === 'stay' ? null : doc.chosenOption, answered: doc.applied.kind };
    const saved = doc?.chosenOption;
    const newer = !!doc && workouts.some(w => w.date >= week.from && w.date <= week.to && String(w.completedAt || '') > String(doc.builtAt || ''));
    const holds = saved && (!newer || optionStillValid(saved, card)) && (saved.kind !== 'swap' || swapStillFits(saved.payload));
    const idea = holds ? saved : card.options.find(o => o.kind !== 'stay' && (o.kind !== 'swap' || swapStillFits(o.payload)));
    return { idea: idea && idea.kind !== 'stay' ? idea : null, answered: null };
}

// ── The page ────────────────────────────────────────────────────────

function headerHTML() {
    return `
        <div class="page-header page-header--detail">
            <button class="page-header__back" onclick="navigateBack()" aria-label="Back"><i class="fas fa-chevron-left"></i></button>
            <div class="d-header-info"><div class="d-title">Report card</div></div>
        </div>`;
}

export async function renderReportCardPage() {
    const container = document.getElementById('reportcard-content');
    if (!container) return;
    container.innerHTML = `${headerHTML()}<div class="d-content"><div class="skeleton skeleton-card dash-skel--hero"></div></div>`;
    const turn = ++_turn;
    try {
        const data = await loadData();
        if (turn !== _turn) return;
        _data = data;
        const latest = latestWeek();
        const weeks = weeksTrained(_data.workouts, addDaysTo(_data.today, -dayIndex(_data.today)));
        const monday = _weekKey || (weeks.includes(latest.from) ? latest.from : weeks[weeks.length - 1]);
        if (!monday) { container.innerHTML = emptyHTML(); return; }
        await showWeek(monday);
    } catch (e) {
        console.error('❌ Report card failed:', e);
        container.innerHTML = `${headerHTML()}<div class="d-content"><div class="empty-state">
            <div class="empty-state-title">Couldn't load your report card</div>
            <div class="empty-state-description">Check your connection and try again.</div>
        </div></div>`;
    }
}

async function showWeek(monday) {
    const turn = ++_turn;
    const data = _data;
    const week = weekFrom(monday);
    const thisMonday = addDaysTo(data.today, -dayIndex(data.today));
    const weeks = weeksTrained(data.workouts, thisMonday);
    const over = isOver(week, data.today, data.workouts);
    // Goals and next week are about now, so they're only on this week and the one just gone.
    const recent = week.to >= addDaysTo(data.today, -7);
    const doc = await loadDoc(monday);
    const card = recent ? await buildCard(week, data) : null;
    if (turn !== _turn) return;
    const story = storyOf(week, data, doc?.card?.showedUp?.planned ?? null);
    _view = {
        week, doc, card, story, recent, over,
        prev: weeks.filter(m => m < monday).pop() || null,
        next: weeks.find(m => m > monday) || null,
        ...(recent && over ? ideaFrom(doc, card, data.workouts, week) : { idea: null, answered: null }),
        undo: null,
    };
    const container = document.getElementById('reportcard-content');
    if (container) container.innerHTML = pageHTML(_view);
    if (over && monday === latestWeek().from) markSeen(monday);
}

/** Opened once: Home shows a row from now on instead of the pictures. */
function markSeen(weekKey) {
    if (AppState.settings?.reportCardSeen === weekKey) return;
    import('./settings-ui.js').then(m => m.updateSetting('reportCardSeen', weekKey)).catch(() => {});
}

function emptyHTML() {
    return `
        ${headerHTML()}
        <div class="d-content rc-page">
            <div class="empty-state">
                <div class="empty-state-icon"><i class="fas fa-clipboard-check"></i></div>
                <div class="empty-state-title">Your first week shows up here</div>
                <div class="empty-state-description">Finish a workout and you'll see it, with what went up and what's next.</div>
            </div>
        </div>`;
}

function pageHTML(v) {
    return `
        ${headerHTML()}
        <div class="d-content rc-page">
            ${weekBarHTML(v)}
            ${didHTML(v.story)}
            ${upHTML(v.story.up)}
            ${v.recent ? goalsHTML() : ''}
            ${v.recent ? nextHTML(v) : ''}
        </div>`;
}

const arrow = (monday, way, label) => `
    <button class="btn-icon btn-icon--filled" onclick="reportCardWeek('${escapeJsArg(monday || '')}')" aria-label="${label}" ${monday ? '' : 'disabled'}><i class="fas fa-chevron-${way}" aria-hidden="true"></i></button>`;

function weekBarHTML({ week, prev, next }) {
    return `
        <div class="rc-week">
            ${arrow(prev, 'left', 'The week before')}
            <div class="rc-week__dates">${escapeHtml(`${shortDate(week.from)} to ${shortDate(week.to)}`)}</div>
            ${arrow(next, 'right', 'The week after')}
        </div>`;
}

/** An exercise's picture, or a dumbbell where it has none. */
function picHTML(name, cls = '') {
    const g = name ? guideFor(name) : null;
    const src = g?.thumb || g?.still;
    return `<span class="rc-pic ${cls}">${src ? `<img src="${escapeAttr(src)}" alt="">` : '<i class="fas fa-dumbbell" aria-hidden="true"></i>'}</span>`;
}

/** One picture per day: that day's first exercise that has one and isn't on show already. */
function dayPictures(days) {
    const used = new Set();
    return days.map((d) => {
        const withPic = d.exercises.filter(n => guideFor(n)?.thumb || guideFor(n)?.still);
        const name = withPic.find(n => !used.has(n)) || withPic[0] || null;
        if (name) used.add(name);
        return name;
    });
}

const countWords = ({ did, of }) => (of && did <= of ? `of ${of} workouts` : `workout${did === 1 ? '' : 's'}`);

function didHTML(story) {
    const pics = dayPictures(story.days);
    return `
        <section>
            <div class="rc-count">
                <span class="rc-count__number">${story.did}</span>
                <div>
                    <div class="rc-count__of">${countWords(story)}</div>
                    <div class="rc-note">${escapeHtml(story.line)}</div>
                </div>
            </div>
            <div class="rc-days">
                ${story.days.map((d, i) => `
                    <div class="rc-day ${d.name ? 'rc-day--done' : ''}" role="img" aria-label="${escapeAttr(d.name ? `${d.day}: ${d.name}` : `${d.day}: no workout`)}">
                        ${d.name ? picHTML(pics[i]) : '<span class="rc-pic rc-pic--none"></span>'}
                        <span class="rc-day__letter" aria-hidden="true">${d.letter}</span>
                    </div>`).join('')}
            </div>
        </section>`;
}

function changeWords(r) {
    if (r.moreWeight) return `Up ${r.moreWeight} ${unitLabel(_data.unit)}`;
    if (r.moreReps) return `${r.moreReps} more rep${r.moreReps === 1 ? '' : 's'}`;
    return { new: 'First time', same: 'Same as before' }[r.kind] || '';
}

function upHTML(up) {
    if (!up.rows.length) return '';
    return `
        <section>
            <div class="sec-head"><h3>${escapeHtml(up.title)}</h3></div>
            <div class="rc-lifts">
                ${up.rows.map(r => `
                    <button type="button" class="rc-lift" onclick="openExerciseDetailFromReport('${escapeJsArg(r.name)}')">
                        ${picHTML(r.name)}
                        <span class="rc-lift__name">${escapeHtml(r.name)}</span>
                        <span class="rc-lift__set">${escapeHtml(formatSet({ reps: r.reps, weight: r.weight, originalUnit: _data.unit }, _data.unit))}</span>
                        <span class="rc-lift__change ${r.kind === 'best' || r.kind === 'up' ? 'rc-lift__change--up' : ''}">${escapeHtml(changeWords(r))}</span>
                    </button>`).join('')}
            </div>
            ${up.more > 0 ? `<button class="rc-link" onclick="showProgressPage()">${up.more} more went up <i class="fas fa-chevron-right" aria-hidden="true"></i></button>` : ''}
        </section>`;
}

function goalsHTML() {
    const rows = goalsWithStatus(_data.goals.filter(g => g.status === 'active'), _data).filter(r => r.now != null).slice(0, 3);
    if (!rows.length) return '';
    const nowWords = ({ goal, now }) => {
        const n = Math.round(now * 10) / 10;
        if (goal.type === 'consistency') return `${n} a week lately`;
        if (goal.type === 'balance') return `${n} so far`;
        const value = goal.unit === '%' ? `${n}%` : `${n} ${unitLabel(goal.unit)}`;
        // A lift goal is read as the most they could lift once, not as a set they did.
        return goal.type === 'lift' ? `About ${value} for one rep` : `${value} now`;
    };
    return `
        <section>
            <div class="sec-head"><h3>${rows.length === 1 ? 'Your goal' : 'Your goals'}</h3></div>
            ${rows.map(r => `
                <button type="button" class="rc-goal" onclick="openGoalsPage()">
                    <span class="rc-goal__line"><span>${escapeHtml(goalName(r.goal, _data))}</span><span class="rc-goal__now">${escapeHtml(nowWords(r))}</span></span>
                    ${r.pct == null ? '' : `<span class="rc-goal__bar"><span class="rc-goal__fill" style="--rc-pct: ${r.pct}%"></span></span>`}
                </button>`).join('')}
        </section>`;
}

// ── Next week ───────────────────────────────────────────────────────

function nextHTML(v) {
    const ahead = daysAfter(v.week, { weekPlan: AppState._weekPlan, workouts: _data.workouts, templates: _data.templates, today: _data.today });
    const begun = _data.today > v.week.to;
    const up = v.card?.upcoming || {};
    const o = weekOverrideOf(AppState.settings);
    const monday = addDaysTo(v.week.to, 1);
    const lighter = up.nextWeekKind === 'Lighter week' || (o?.from && o.from <= monday && addDaysTo(o.from, 7 * (o.weeks || 1)) > monday);
    let line = '';
    if (ahead.length) {
        const n = ahead.length;
        const day = ahead[0].day === 'today' ? 'today' : `on ${ahead[0].day}`;
        line = `${n} workout${n === 1 ? '' : 's'}${begun ? ' to go' : ''}, starting with ${ahead[0].name} ${day}.`;
        if (lighter) line += ' It’s a lighter week, so expect less weight.';
    }
    const planned = !!AppState._weekPlan && (ahead.length > 0 || begun);
    if (!ahead.length) line = planned ? 'Nothing left on your plan this week.' : 'Nothing planned yet.';
    return `
        <section>
            <div class="sec-head"><h3>${begun ? 'This week' : 'Next week'}</h3></div>
            <p class="rc-note">${escapeHtml(line)}</p>
            ${planned ? '' : '<button class="btn btn-primary btn-full rc-gap" onclick="openPlanStart(\'report-card\')">Make me a plan</button>'}
            ${changesHTML(v.card?.changes?.done || v.doc?.card?.changes?.done)}
            <div id="rc-idea">${ideaHTML(v)}</div>
        </section>`;
}

/** Changes already made for next week, each with its reason. */
function changesHTML(done) {
    if (!done?.length) return '';
    return `
        <div class="rc-card">
            <div class="rc-card__title">${done.length === 1 ? 'One new exercise' : `${done.length} new exercises`}</div>
            ${done.map(x => `<p class="rc-note">${escapeHtml(`${changeTitle(x)}. ${sentence(x.why)}`)}</p>`).join('')}
            <button class="btn btn-secondary btn-full" onclick="openStays()">See or undo them</button>
        </div>`;
}

/** Why, in the words of someone who never saw the rules behind it. */
function whyWords(o) {
    const reason = o.payload?.reason || '';
    const hard = reason.match(/^(\w+) hard weeks/);
    const stuck = reason.match(/stuck for (\d+)/);
    if (hard) return `You’ve had ${hard[1]} hard weeks in a row.`;
    if (stuck) return `It hasn’t gone up in ${stuck[1]} workouts. Something different often helps.`;
    if (/readiness/.test(reason)) return 'You’ve felt run down before your workouts lately.';
    if (/effort/.test(reason)) return 'Your main lifts have felt harder lately.';
    return sentence(reason || o.why || '');
}

/** The words and buttons for each kind of idea. One a newer server invented has no entry, so it gets no button. */
function ideaWords(o) {
    const p = o.payload || {};
    if (o.kind === 'swap') return { title: `Swap ${p.from} for ${p.to}?`, yes: 'Swap it', no: 'Keep it', did: `${p.to} is in`, kept: `${p.from} stays`, pair: p };
    if (o.kind === 'lighter-week' || o.kind === 'peak') {
        const title = o.kind === 'peak' ? `${o.label}?` : 'Make next week lighter?';
        return { title, yes: 'Make it lighter', no: 'Keep it as it is', did: 'Next week is lighter', kept: 'Next week stays as it is', note: `About ${Math.abs(p.weightPct ?? -10)}% less weight, for one week.` };
    }
    if (o.kind === 'week-changes') {
        const swaps = p.swaps || [];
        const one = swaps.length === 1;
        return {
            title: one ? `Swap ${swaps[0].from} for ${swaps[0].to}?` : `Change ${swaps.length} exercises?`,
            yes: one ? 'Swap it' : 'Change them', no: one ? 'Keep it' : 'Keep them',
            did: one ? `${swaps[0].to} is in` : 'The new exercises are in', kept: one ? `${swaps[0].from} stays` : 'Your exercises stay',
            pair: one ? swaps[0] : null, rows: one ? [] : swaps, why: one ? sentence(swaps[0].why) : '',
        };
    }
    return null;
}

function ideaHTML({ idea, answered, undo }) {
    if (!idea) return '';
    const w = ideaWords(idea);
    if (!w) return `<div class="rc-card"><div class="rc-card__title">${escapeHtml(idea.label || '')}</div><p class="rc-note">${escapeHtml(whyWords(idea))}</p></div>`;
    if (answered) {
        return `
            <div class="rc-card rc-card--answered" role="status">
                <div class="rc-card__title"><i class="fas fa-check" aria-hidden="true"></i> ${escapeHtml(answered === 'stay' ? w.kept : w.did)}</div>
                ${undo ? '<button class="btn btn-secondary btn-sm" onclick="reportCardUndo()">Undo</button>' : ''}
            </div>`;
    }
    const why = w.why ?? whyWords(idea);
    return `
        <div class="rc-card">
            ${w.pair ? `<div class="rc-swap" aria-hidden="true">${picHTML(w.pair.from)}<i class="fas fa-arrow-right"></i>${picHTML(w.pair.to)}</div>` : ''}
            <div class="rc-card__title">${escapeHtml(w.title)}</div>
            ${(w.rows || []).map(s => `<p class="rc-note">${escapeHtml(`${s.to}, in for ${s.from}. ${sentence(s.why)}`)}</p>`).join('')}
            ${why || w.note ? `<p class="rc-note">${escapeHtml([why, w.note].filter(Boolean).join(' '))}</p>` : ''}
            <div class="rc-card__buttons">
                <button class="btn btn-primary" onclick="reportCardApply()">${escapeHtml(w.yes)}</button>
                <button class="btn" onclick="reportCardKeep()">${escapeHtml(w.no)}</button>
            </div>
            ${idea.kind === 'swap' ? '<button class="rc-link" onclick="reportCardPickDifferent()">Pick a different one <i class="fas fa-chevron-right" aria-hidden="true"></i></button>' : ''}
        </div>`;
}

function redrawIdea() {
    const el = document.getElementById('rc-idea');
    if (el && _view) el.innerHTML = ideaHTML(_view);
}

// ── Actions ─────────────────────────────────────────────────────────

/** The arrows. Everything but that week's saved card is already here. */
export function reportCardWeek(monday) {
    if (!monday || !_data) return;
    _weekKey = monday;
    showWeek(monday).catch(e => console.error('❌ Report card week failed:', e));
}

/**
 * Keep the answer with the week. A week without a saved card gets a whole one,
 * because the Sunday job leaves a week alone once it has a card and the coach
 * reads the newest.
 */
async function saveAnswer(view, kind) {
    const { setDoc } = await import('../data/firebase-config.js');
    const now = new Date().toISOString();
    const applied = kind ? { kind, at: now } : null;
    const whole = view.doc ? {} : {
        weekKey: view.week.weekKey, card: view.card, builtAt: view.card.builtAt,
        narrative: view.card.headline, fallback: null, model: null, tokens: null, createdAt: now,
    };
    const patch = { ...whole, chosenOption: { why: '', ...view.idea }, applied };
    await setDoc(await cardRef(view.week.weekKey), patch, { merge: true });
    view.doc = { ...view.doc, ...patch };
}

async function applySwap(p) {
    const t = (AppState.workoutPlans || []).find(x => x.id === p.templateId);
    if (!t || !swapStillFits(p)) throw new Error('that workout has changed since');
    const { applyRotation } = await import('../features/exercise-rotation.js');
    const byName = new Map((AppState.exerciseDatabase || []).filter(e => e?.name).map(e => [e.name.toLowerCase(), e]));
    const before = t.exercises;
    const after = applyRotation(before, [{ index: p.index, from: p.from, to: p.to, equipment: p.equipment }], {
        lookup: (n) => byName.get(String(n || '').toLowerCase()), today: AppState.getTodayDateString(),
    });
    const { db, doc, setDoc } = await import('../data/firebase-config.js');
    const write = async (exercises) => {
        await setDoc(doc(db, 'users', AppState.currentUser.uid, 'workoutTemplates', t.id), { exercises, lastUpdated: new Date().toISOString() }, { merge: true });
        t.exercises = exercises;
    };
    await write(after);
    return async () => {
        // Only this exercise goes back, so an edit made in between is kept.
        const row = t.exercises[p.index];
        if ((row?.machine || row?.name) !== p.to) throw new Error('that workout has changed since');
        await write(t.exercises.map((r, i) => (i === p.index ? before[i] : r)));
    };
}

async function applyLighter(p) {
    const { updateSetting } = await import('./settings-ui.js');
    const before = { weekOverride: AppState.settings?.weekOverride || null, manualDeload: AppState.settings?.manualDeload || null };
    updateSetting('weekOverride', {
        from: p.from, weeks: p.weeks || 1, weightPct: p.weightPct ?? -10,
        label: p.label || 'Lighter week', ...(p.reason ? { reason: p.reason } : {}), setBy: 'report-card',
    });
    if (before.manualDeload) updateSetting('manualDeload', null);
    return async () => {
        updateSetting('weekOverride', before.weekOverride);
        if (before.manualDeload) updateSetting('manualDeload', before.manualDeload);
    };
}

/** No Undo here: the Plan page lists these with their own. */
async function applyWeekChanges(p) {
    const { makeWaitingChanges } = await import('../features/plan-changes.js');
    const { made, missed } = await makeWaitingChanges(p.week, p.swaps);
    if (!made) throw new Error(missed ? 'your workouts have changed since' : 'that was already taken care of');
    return null;
}

const APPLY = { swap: applySwap, 'lighter-week': applyLighter, peak: applyLighter, 'week-changes': applyWeekChanges };

/** Single-flight (busy.js): a second tap while one of these runs is ignored. */
export function reportCardApply() {
    return once('report-card-answer', async () => {
        const v = _view;
        const run = APPLY[v?.idea?.kind];
        if (!run || v.answered || !AppState.currentUser) return;
        try {
            const undo = await run(v.idea.payload || {});
            Object.assign(v, { answered: v.idea.kind, undo });
            redrawIdea();
            await saveAnswer(v, v.idea.kind);
        } catch (e) { answerFailed(e, v); }
    });
}

export function reportCardKeep() {
    return once('report-card-answer', async () => {
        const v = _view;
        if (!v?.idea || v.answered || !AppState.currentUser) return;
        try {
            // Said no here, so the Plan page and Home stop asking too.
            const waiting = v.idea.kind === 'week-changes';
            if (waiting) await (await import('../features/plan-changes.js')).skipWaitingChanges(v.idea.payload?.week);
            Object.assign(v, { answered: 'stay', undo: waiting ? null : async () => {} });
            redrawIdea();
            await saveAnswer(v, 'stay');
        } catch (e) { answerFailed(e, v); }
    });
}

export function reportCardUndo() {
    return once('report-card-answer', async () => {
        const v = _view;
        if (!v?.undo) return;
        try {
            await v.undo();
        } catch (e) {
            console.error('❌ Report card undo failed:', e);
            showNotification(`Couldn't put it back: ${e.message || 'try again'}`, 'error');
            return;
        }
        Object.assign(v, { answered: null, undo: null });
        redrawIdea();
        await saveAnswer(v, null).catch(e => console.error('❌ Report card answer not saved:', e));
    });
}

function answerFailed(e, view) {
    console.error('❌ Report card answer failed:', e);
    // The change itself went through and only the note about it didn't: nothing to redo.
    if (view.answered) return;
    showNotification(`Couldn't change it: ${e.message || 'try again'}`, 'error');
}

/** The swap, but their pick: the Plan page's sheet on that exercise. */
export function reportCardPickDifferent() {
    const p = _view?.idea?.payload;
    if (!p?.templateId) return;
    import('./block-ui.js').then(m => m.openRotateFromCard(p.templateId, p.index))
        .catch((e) => { console.error('❌ Open rotate failed:', e); showNotification("Couldn't open your plan. Try again", 'error'); });
}

export function openExerciseDetailFromReport(name) {
    if (typeof window.showExerciseDetail === 'function') window.showExerciseDetail(name);
}

/** Settings: the Sunday-night message. The server needs to know whose Sunday. */
export async function reportCardRemind(on) {
    const { updateSetting } = await import('./settings-ui.js');
    updateSetting('reportCard', on);
    if (on && !AppState.settings?.timeZone && localZone()) updateSetting('timeZone', localZone());
}

// ── Home ────────────────────────────────────────────────────────────

/**
 * Home's way in, Sunday evening and Monday, for any week with a workout in it:
 * the week in pictures until it's been opened, then one row.
 * @returns {Promise<{fresh: string, seen: string}>} at most one is filled
 */
export async function reportCardEntryHTML() {
    const none = { fresh: '', seen: '' };
    try {
        const week = latestWeek();
        const dow = dayIndex(week.today);
        if (dow !== 6 && dow !== 0) return none;
        const { loadAllWorkouts } = await import('../data/data-manager.js');
        const workouts = (await loadAllWorkouts(AppState)).filter(w => w?.completedAt && !w.cancelledAt);
        if (!isOver(week, week.today, workouts) || !workouts.some(w => w.date >= week.from && w.date <= week.to)) return none;
        await Promise.all([loadPlan(), loadGuideIndex()]);
        const story = storyOf(week, { workouts, today: week.today, unit: AppState.globalUnit === 'kg' ? 'kg' : 'lbs' }, null);
        const count = `${story.did} ${countWords(story)}`;
        const open = `onclick="openReportCard('${escapeJsArg(week.weekKey)}')"`;
        if (AppState.settings?.reportCardSeen === week.weekKey) {
            return { ...none, seen: `
                <div class="row-card" ${open}>
                    <div class="row-card__icon"><i class="fas fa-clipboard-check"></i></div>
                    <div class="row-card__content">
                        <div class="row-card__title">Report card</div>
                        <div class="row-card__subtitle">${escapeHtml(`${count}. ${story.line}`)}</div>
                    </div>
                    <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
                </div>` };
        }
        const pics = dayPictures(story.days).filter(Boolean).slice(0, 4);
        return { ...none, fresh: `
            <button type="button" class="rc-home" ${open}>
                <span class="rc-home__title">Your report card</span>
                ${pics.length ? `<span class="rc-home__pics">${pics.map(n => picHTML(n)).join('')}</span>` : ''}
                <span class="rc-home__line"><span>${escapeHtml(`${count}. ${story.line}`)}</span><i class="fas fa-chevron-right" aria-hidden="true"></i></span>
            </button>` };
    } catch (e) {
        debugLog('report card entry skipped', e);
        return none;
    }
}

// Self-wire handlers rendered from this module's own templates.
if (typeof window !== 'undefined') {
    window.openReportCard = openReportCard;
    window.reportCardWeek = reportCardWeek;
    window.reportCardApply = reportCardApply;
    window.reportCardKeep = reportCardKeep;
    window.reportCardUndo = reportCardUndo;
    window.reportCardPickDifferent = reportCardPickDifferent;
    window.reportCardRemind = reportCardRemind;
    window.openExerciseDetailFromReport = openExerciseDetailFromReport;
}

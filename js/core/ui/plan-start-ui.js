// Get a plan from a few questions: how you train, three types to pick from,
// the plan day by day, and Use this plan. Opened from the Plan page, Home and
// the setup screen. What's asked, offered and checked is worked out in
// features/plan-start.js; features/plan-use.js saves it.

import { AppState } from '../utils/app-state.js';
import { debugLog } from '../utils/config.js';
import {
    firstAnswers, gymQuestion, rulesFrom, threeChoices, everyType, draftOf, checkAgain, restChoices, withOrder, swapOptions, swapIn,
    byDay, setsLine, afterThis, problemsOf, notesOf, answersToSave, goalFor, trainedOn, DAY_CHOICES, MINUTE_CHOICES, BRING_UP, JOINTS, GYM_SIZES, HOME_GEAR, PROFILE_LEVEL,
} from '../features/plan-start.js';
import { NEW_LIFTER_WEEKS, MINUTES_PER_SET, PROGRAMS } from '../features/program-catalog.js';
import { LEVEL_LABELS } from '../features/gym-profile.js';
import { VARIETY_CHOICES, fromOldPlan } from '../features/change-words.js';
import { colorOf } from '../features/order-view.js';
import { typeCard, daysStrip, roundLine, count } from './plan-type-card.js';
import { planTemplateIds } from '../features/plan-days.js';
import { escapeHtml, escapeAttr, escapeJsArg, showNotification } from './ui-helpers.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { once } from './busy.js';

const SHEET = 'plan-start';
const SWAP = 'plan-start-swap';
let _s = null; // { from, data, notes, settings, today, gym, answers, step, rules, found, draft, rests, back, saved }

const GOAL_WORDS = [['muscle', 'Muscle'], ['strength', 'Strength'], ['both', 'Both'], ['health', 'Health']];
const LIFTING_WORDS = [['new', 'New'], ['some', 'A year or so'], ['years', 'Years']];
const GEAR_WORDS = { dumbbell: 'Dumbbells', band: 'Bands', bar: 'Pull-up bar', bench: 'Bench', kettlebell: 'Kettlebell' };
const GYM_WORDS = { ...LEVEL_LABELS, hotel: 'Hotel or small', home: 'Home' };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const shortDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: d.slice(0, 4) === _s.today.slice(0, 4) ? undefined : 'numeric' });

// ── Opening ──────────────────────────────────────────────────────────

/** @param {'setup'|'home'|'plan'} from - where Skip leads back to, and where a new plan is shown */
export function openPlanStart(from = 'plan') {
    return once('plan-start', async () => {
        if (!AppState.currentUser) return;
        openSheet({
            id: SHEET, size: 'full', className: 'plan-start', title: 'How do you train?', subtitle: 'Skip any you like. You can change them later.',
            bodyHTML: '<div class="skeleton skeleton-card dash-skel--hero"></div><div class="skeleton skeleton-card dash-skel--hero"></div>',
            actions: [{ label: from === 'plan' ? 'Close' : 'Skip, I just want to log', onClick: 'closePlanStart()' }],
        });
        try {
            _s = await load(from);
        } catch (e) {
            console.error('❌ Plan questions failed to load:', e);
            sheetById(SHEET)?.setBody('<div class="empty-state-compact"><p>Couldn’t load your gym and workouts</p><p class="empty-state-hint">Check your connection and try again.</p></div>');
            return;
        }
        if (sheetById(SHEET)) show('questions');
    });
}

/**
 * The plan a suggestion card is about, ready to look through. When it can't be
 * made for this gym after all, or they'd like something else, the choices.
 * @param {object} s - openSuggestion()
 */
export function openSuggestedPlan(s, { other = false } = {}) {
    return once('plan-start', async () => {
        if (!AppState.currentUser) return;
        openSheet({
            id: SHEET, size: 'full', className: 'plan-start', title: other ? 'Something else' : s.name || 'Your plan', bodyHTML: '<div class="skeleton skeleton-card dash-skel--hero"></div>',
            actions: [{ label: 'Close', onClick: 'closePlanStart()' }],
        });
        try {
            _s = await load('home');
        } catch (e) {
            console.error('❌ The suggested plan failed to load:', e);
            sheetById(SHEET)?.setBody('<div class="empty-state-compact"><p>Couldn’t load your gym and workouts</p><p class="empty-state-hint">Check your connection and try again.</p></div>');
            return;
        }
        if (s.days) _s.answers.days = s.days;
        const lead = s.programId ? [{ id: s.programId, why: s.why }] : [];
        makeChoices(other ? { without: s.programId } : { lead });
        const plan = other || !s.programId ? null : draftOf(s.programId, _s.answers, _s.rules);
        if (!sheetById(SHEET)) return;
        if (!plan?.check.ok) { show('choices'); return; }
        _s.why = s.why;
        see(plan, 'choices');
    });
}

/** A plan the coach made, day by day. */
export function openPlanDraft(draftId) {
    return once('plan-start', async () => {
        if (!AppState.currentUser) return;
        const actions = [{ label: 'Close', onClick: 'closePlanStart()' }];
        openSheet({ id: SHEET, size: 'full', className: 'plan-start', title: 'Your plan from the coach', bodyHTML: '<div class="skeleton skeleton-card dash-skel--hero"></div>', actions });
        const say = (title, hint) => sheetById(SHEET)?.setBody(`<div class="empty-state-compact"><p>${title}</p><p class="empty-state-hint">${hint}</p></div>`);
        try {
            const { readDraft } = await import('../features/plan-use.js');
            const [s, saved] = await Promise.all([load('coach'), readDraft(draftId)]);
            if (!saved) { say('This plan isn’t here any more', 'Ask the coach to make it again.'); return; }
            const told = Object.fromEntries(Object.entries(saved.answers || {}).filter(([, v]) => v !== null));
            const answers = { ...s.answers, ...told, ...(saved.gym ? { gymLevel: saved.gym.level } : {}) };
            const rules = { ...rulesFrom(s.data, answers, s.gym, { today: s.today, notes: s.notes, settings: s.settings }), mains: s.mains, stale: s.stale };
            _s = { ...s, saved, answers, rules, rests: [], found: { choices: [], closest: null }, draft: checkAgain(saved, answers, rules) };
        } catch (e) {
            console.error('❌ The coach’s plan failed to load:', e);
            say('Couldn’t load this plan', 'Check your connection and try again.');
            return;
        }
        if (sheetById(SHEET)) show('preview');
    });
}

export function closePlanStart() {
    closeSheet(SHEET);
}

async function load(from) {
    const [{ loadGear, rulesFor }, { loadPlan }, { loadAllWorkouts }, { loadPainNotes }] = await Promise.all([
        import('./plan-changes-ui.js'), import('../features/plan.js'), import('../data/data-manager.js'), import('../features/pain-notes.js'),
    ]);
    if (AppState._weekPlan === undefined) await (await import('../features/week-plan.js')).loadWeekPlan();
    const [gear, plan, workouts, notes] = await Promise.all([loadGear(), loadPlan(), loadAllWorkouts(AppState), loadPainNotes()]);
    if (!AppState.exerciseDatabase?.length) {
        const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
        AppState.exerciseDatabase = await new FirebaseWorkoutManager(AppState).getExerciseLibrary();
    }
    const today = AppState.getTodayDateString();
    const templates = AppState.workoutPlans || [];
    const inPlan = planTemplateIds(AppState._weekPlan);
    const data = { ...gear, library: AppState.exerciseDatabase, workouts: workouts || [], plan };
    const gym = gymQuestion(data, { today });
    const answers = firstAnswers({ settings: AppState.settings || {}, plan, workouts: data.workouts, templates, today });
    const sore = rulesFrom(data, {}, gym, { today, notes, settings: AppState.settings || {} }).avoid.joints || [];
    return {
        from, data, notes, today, gym, answers, sore, settings: AppState.settings || {},
        ...(inPlan.length ? fromOldPlan(await rulesFor({ weekPlan: AppState._weekPlan, templates, workouts: data.workouts, plan, today })) : { mains: [], stale: [] }),
        hasPlan: inPlan.length > 0, current: plan?.paused === true && !inPlan.length ? null : plan?.programId || null,
    };
}

const SCREENS = { questions: questionsScreen, choices: choicesScreen, types: typesScreen, preview: previewScreen };

function show(step) {
    _s.step = step;
    openSheet({ id: SHEET, size: 'full', className: 'plan-start', ...SCREENS[step]() });
}

// ── The questions ────────────────────────────────────────────────────

function pickOne(key, label, options, hint = '') {
    return `
        <div class="plan-ask">
            <div class="field-label" id="plan-ask-${key}">${escapeHtml(label)}</div>
            <div class="segmented" role="group" aria-labelledby="plan-ask-${key}">${options.map(([v, text]) => `
                <button type="button" class="${_s.answers[key] === v ? 'active' : ''}" aria-pressed="${_s.answers[key] === v}"
                        onclick="planStartPick('${key}', ${typeof v === 'number' ? v : `'${v}'`}, this)">${escapeHtml(text)}</button>`).join('')}</div>
            ${hint}
        </div>`;
}

function pickMany(key, label, options, isOn, hint = '') {
    return `
        <div class="plan-ask" ${key === 'gear' ? `id="plan-ask-home" ${homeNow() ? '' : 'hidden'}` : ''}>
            <div class="field-label" id="plan-ask-${key}">${escapeHtml(label)}</div>
            <div class="plan-ask__chips" role="group" aria-labelledby="plan-ask-${key}">${options.map(([v, text]) => `
                <button type="button" class="chip${isOn(v) ? ' active' : ''}" aria-pressed="${isOn(v)}" onclick="planStartToggle('${key}', '${v}', this)">${escapeHtml(text)}</button>`).join('')}</div>
            ${hint ? `<p class="plan-ask__hint">${escapeHtml(hint)}</p>` : ''}
        </div>`;
}

const homeNow = () => (_s.gym.ask ? _s.answers.gymLevel : _s.gym.level) === 'home';
const hasGear = (g) => (g === 'dumbbell' ? !_s.answers.noDumbbells : (_s.answers.gear || []).includes(g));
const isSore = (j) => (_s.answers.joints || _s.sore).includes(j);

function questionsScreen() {
    const a = _s.answers;
    const more = (a.bringUp || []).length || (a.joints || _s.sore).length;
    return {
        title: 'How do you train?', subtitle: 'Skip any you like. You can change them later.',
        bodyHTML: `
            ${pickOne('days', 'Days you really get to the gym', DAY_CHOICES.map(d => [d, String(d)]))}
            ${pickOne('minutes', 'Time for each workout', MINUTE_CHOICES.map(m => [m, m === 75 ? '75+' : `${m} min`]))}
            ${pickOne('goal', 'What you want most', GOAL_WORDS)}
            ${pickOne('experience', 'Lifting for', LIFTING_WORDS)}
            ${pickOne('variety', 'Changing exercises', VARIETY_CHOICES)}
            ${_s.gym.ask ? pickOne('gymLevel', _s.gym.location ? `What’s ${_s.gym.location} like?` : 'What’s your gym like?', GYM_SIZES.map(g => [g, GYM_WORDS[g]])) : ''}
            ${pickMany('gear', 'What do you have at home?', HOME_GEAR.map(g => [g, GEAR_WORDS[g]]), hasGear, 'Your plan only uses what you pick here, plus the floor.')}
            <details class="plan-past plan-ask__more" ${more ? 'open' : ''}>
                <summary>Anything else? Optional</summary>
                ${pickMany('bringUp', 'Anything you want to bring up?', BRING_UP.map(m => [m, cap(m)]), m => (a.bringUp || []).includes(m))}
                ${pickMany('joints', 'Is anything sore?', JOINTS.map(j => [j, cap(j)]), isSore,
        'We’ll leave out new exercises that are hard on it. What you already do stays, unless you tell us it hurts.')}
            </details>`,
        actions: [
            { label: _s.from === 'plan' ? 'Close' : 'Skip, I just want to log', onClick: 'closePlanStart()' },
            { label: 'Show my plan', onClick: 'planStartChoices()', primary: true },
        ],
    };
}

const press = (btn, on) => { btn?.classList.toggle('active', on); btn?.setAttribute('aria-pressed', String(on)); };

export function planStartPick(key, value, btn) {
    if (!_s) return;
    _s.answers[key] = value;
    btn?.parentElement?.querySelectorAll('button').forEach(b => press(b, b === btn));
    const home = document.getElementById('plan-ask-home');
    if (home) home.hidden = !homeNow();
}

export function planStartToggle(key, value, btn) {
    if (!_s) return;
    const a = _s.answers;
    if (key === 'gear' && value === 'dumbbell') a.noDumbbells = !a.noDumbbells;
    else {
        const now = key === 'joints' ? (a.joints || _s.sore) : (a[key] || []);
        a[key] = now.includes(value) ? now.filter(x => x !== value) : [...now, value];
    }
    press(btn, key === 'gear' ? hasGear(value) : key === 'joints' ? isSore(value) : a[key].includes(value));
}

// ── Three types to pick from ─────────────────────────────────────────

export function planStartChoices() {
    if (!_s) return;
    _s.why = null;
    makeChoices();
    show('choices');
}

/** lead: a type to put first, with its reason · without: one they've just passed on */
function makeChoices({ lead = [], without = null } = {}) {
    _s.rules = { ...rulesFrom(_s.data, _s.answers, _s.gym, { today: _s.today, notes: _s.notes, settings: _s.settings }), mains: _s.mains, stale: _s.stale };
    const answers = without ? { ..._s.answers, disliked: [...(_s.answers.disliked || []), without] } : _s.answers;
    _s.found = threeChoices(answers, _s.rules, { current: _s.current, lead });
}

/** The round as workout names, null for a day off. */
const namesOf = (plan) => plan.order.map(k => plan.days.find(d => d.key === k)?.name || null);

const choiceCard = (c) => typeCard({ ...c, days: namesOf(c.plan) }, { pick: c.pick ? 'Our pick' : '', onClick: `planStartSee('${c.id}')` });

function choicesScreen() {
    const { choices, closest } = _s.found;
    const n = choices.length;
    const none = closest ? `
        <section class="hero-card plan-type">
            <h3 class="plan-type__name">${escapeHtml(closest.name)} comes closest</h3>
            <p class="plan-type__about">Nothing fits these answers well. With this one:</p>
            <ul class="plan-list">${problemsOf(closest.check).map(p => `<li>${escapeHtml(p)}</li>`).join('')}</ul>
            ${homeNow() && !hasGear('dumbbell') && !hasGear('bar') && !hasGear('band') ? '<p class="plan-type__about">There’s nothing to pull on. A band or a pull-up bar fixes that.</p>' : ''}
            <button type="button" class="btn btn-primary btn-block" onclick="planStartBack('questions')">Change my answers</button>
            <button type="button" class="btn btn-secondary btn-block" onclick="planStartSee('${closest.programId}')">See it anyway</button>
        </section>` : `
        <div class="empty-state-compact"><p>Nothing fits these answers</p><p class="empty-state-hint">Try a different number of days, or a bit more time.</p></div>`;
    return {
        title: n > 1 ? `${n === 3 ? 'Three' : 'Two'} that suit you` : n ? 'The one that suits you' : 'Not quite there',
        subtitle: `${_s.answers.days} days a week, ${_s.answers.minutes === 75 ? '75 minutes or more' : `${_s.answers.minutes} minutes`}`,
        bodyHTML: `${n ? choices.map(choiceCard).join('') : none}
            <button type="button" class="btn btn-text btn-block" onclick="planStartAsk()">Ask the coach for something else</button>`,
        actions: [{ label: 'Back', onClick: "planStartBack('questions')" }, { label: 'See every type', onClick: 'planStartTypes()' }],
    };
}

/** Over to the coach, with the words typed in and not sent. */
export async function planStartAsk() {
    closeSheet(SHEET, { immediate: true });
    (await import('../features/ai-coach-ui.js')).showAICoach({ prefill: 'I’d like a different plan: ' });
}

export function planStartBack(step) {
    if (_s) show(step);
}

export function planStartTypes() {
    if (_s) show('types');
}

function typesScreen() {
    const rows = everyType(_s.answers, { current: _s.current }).map((t) => {
        const under = t.current ? 'You’re on this one' : t.whyNot || t.suits;
        const inner = `<span class="row-card__content"><span class="row-card__title">${escapeHtml(t.name)}</span><span class="row-card__detail">${escapeHtml(under)}</span></span>`;
        return t.fits && !t.current
            ? `<button type="button" class="row-card row-card--flat order-day" onclick="planStartSee('${t.id}')">${inner}<i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i></button>`
            : `<div class="row-card row-card--flat row-card--static order-day plan-type--off">${inner}</div>`;
    });
    return {
        title: 'Every type', subtitle: 'The ones you can’t pick say why',
        bodyHTML: `<div class="order-list">${rows.join('')}
            <button type="button" class="row-card row-card--flat order-day" onclick="planStartOwn()">
                <span class="row-card__content"><span class="row-card__title">Build my own</span><span class="row-card__detail">Put your saved workouts on the days you want</span></span>
                <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
            </button></div>`,
        actions: [{ label: 'Back', onClick: "planStartBack('choices')" }],
    };
}

export function planStartOwn() {
    closeSheet(SHEET, { immediate: true });
    window.openWeekPlanSheet?.();
}

// ── The plan, day by day ─────────────────────────────────────────────

export function planStartSee(id) {
    if (!_s?.rules) return;
    const ready = _s.found.choices.find(c => c.id === id)?.plan || (_s.found.closest?.programId === id ? _s.found.closest : null) || draftOf(id, _s.answers, _s.rules);
    if (!ready) return;
    _s.why = null;
    see(ready, _s.step === 'types' ? 'types' : 'choices');
}

function see(plan, back) {
    _s.back = back;
    _s.draft = plan;
    _s.rests = restChoices(plan.programId, _s.answers.days);
    show('preview');
}

const sameOrder = (a, b) => a.join() === b.join();
const minutesOf = (exercises) => Math.max(5, Math.round((exercises.reduce((n, r) => n + r.sets, 0) * MINUTES_PER_SET) / 5) * 5);

function dayHTML(d, open) {
    if (d.rest) return `<div class="plan-day plan-day--rest"><span class="order-day__color cat-txt-none" aria-hidden="true"></span><span>Day ${d.n} · Day off</span></div>`;
    return `
        <details class="plan-day" data-day="${escapeAttr(d.key)}" ${open ? 'open' : ''}>
            <summary>
                <span class="order-day__color cat-txt-${colorOf({ name: d.name })}" aria-hidden="true"></span>
                <span class="plan-day__txt"><span class="plan-day__name">Day ${d.n} · ${escapeHtml(d.name)}</span>
                <span class="plan-day__meta">${count(d.exercises.length, 'exercise')} · about ${minutesOf(d.exercises)} min</span></span>
            </summary>
            <div class="order-list">${d.exercises.map((r, i) => `
                <button type="button" class="row-card row-card--flat order-day" onclick="planStartSwap('${escapeJsArg(d.key)}', ${i})" aria-label="${escapeAttr(`${r.name}, ${setsLine(r)}. Change it`)}">
                    <span class="row-card__content"><span class="row-card__title">${escapeHtml(r.name)}</span>
                    <span class="row-card__detail">${escapeHtml([setsLine(r), r.equipment].filter(Boolean).join(' · '))}</span></span>
                    <i class="fas fa-arrow-right-arrow-left row-card__action" aria-hidden="true"></i>
                </button>`).join('')}</div>
        </details>`;
}

function previewScreen() {
    const plan = _s.draft;
    const p = PROGRAMS[plan.programId];
    const workouts = plan.order.filter(k => k !== 'rest').length;
    const problems = problemsOf(plan.check);
    const notes = notesOf(plan.check);
    const isNew = _s.answers.experience === 'new';
    const next = p ? afterThis(plan.programId, _s.answers, { today: _s.today, tried: _s.data.plan?.tried || [] }) : [];
    const open = _s.openDay || plan.order.find(k => k !== 'rest');
    const tomorrow = trainedOn(_s.data.workouts, _s.today);
    return {
        title: plan.name, subtitle: roundLine(namesOf(plan)),
        bodyHTML: `
            ${daysStrip(namesOf(plan))}
            <p class="plan-type__about">${escapeHtml(_s.saved?.why || _s.why || p?.about || '')}</p>
            ${_s.rests.length ? `
                <div class="plan-ask"><div class="field-label" id="plan-ask-rest">Day off</div>
                <div class="segmented" role="group" aria-labelledby="plan-ask-rest">${_s.rests.map((r, i) => {
        const on = sameOrder(r.order, plan.order);
        return `<button type="button" class="${on ? 'active' : ''}" aria-pressed="${on}" onclick="planStartRest(${i})">After ${r.after === workouts ? 'all ' : ''}${r.after} workouts</button>`;
    }).join('')}</div></div>` : ''}
            ${problems.length ? `<div class="plan-notes plan-notes--problem"><b>Worth fixing first</b><ul class="plan-list">${problems.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>` : ''}
            ${notes.length ? `<div class="plan-notes"><b>Good to know</b><ul class="plan-list">${notes.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>` : ''}
            ${_s.saved?.usedAt ? '' : '<p class="plan-ask__hint">Tap an exercise to change it.</p>'}
            <div class="plan-days">${byDay(plan).filter(d => !d.again).map(d => dayHTML(d, d.key === open)).join('')}</div>
            ${isNew ? `<p class="plan-type__about">Same exercises for the first ${NEW_LIFTER_WEEKS === 8 ? 'two months' : `${NEW_LIFTER_WEEKS} weeks`}. That’s how you learn them.</p>` : ''}
            ${next.length ? `
                <div class="field-label">What probably comes next</div>
                <ul class="plan-list">${next.map(n => `<li>Around ${escapeHtml(shortDate(n.from))}: ${escapeHtml(n.name)}</li>`).join('')}</ul>
                <p class="plan-ask__hint">A guess for now. It’s worked out again as you go.</p>` : ''}
            <p class="plan-ask__hint">${_s.saved?.usedAt ? 'You’re on this plan now.' : `${tomorrow ? 'You’ve trained today, so this starts tomorrow.' : 'This starts today.'}${_s.hasPlan ? ' Your old plan is kept for 30 days, so you can go back.' : ''}`}</p>`,
        actions: [
            _s.saved ? { label: 'Close', onClick: 'closePlanStart()' } : { label: 'Back', onClick: `planStartBack('${_s.back}')` },
            ...(_s.saved?.usedAt ? [] : [{ label: 'Use this plan', onClick: 'planStartUse()', primary: true }]),
        ],
    };
}

/** Draw the preview again where they were, not from the top. */
function redrawPreview() {
    const at = sheetById(SHEET)?.body.scrollTop || 0;
    show('preview');
    const body = sheetById(SHEET)?.body;
    if (body) body.scrollTop = at;
}

export function planStartRest(i) {
    const r = _s?.rests?.[i];
    if (!r) return;
    _s.draft = withOrder(_s.draft, r.order, _s.answers, _s.rules);
    redrawPreview();
}

export function planStartSwap(dayKey, index) {
    const row = _s?.draft?.days.find(d => d.key === dayKey)?.exercises[index];
    if (!row || _s.saved?.usedAt) return;
    const options = swapOptions(_s.draft, dayKey, index, _s.answers, _s.rules);
    _s.swap = { dayKey, index, options };
    const last = (o) => (o.last ? `Last done ${new Date(`${o.last}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : 'New for you');
    openSheet({
        id: SWAP, title: `Change ${row.name}`, subtitle: 'These train the same thing',
        bodyHTML: options.length ? `<div class="order-list">${options.map((o, i) => `
            <button type="button" class="row-card row-card--flat order-day" onclick="planStartSwapTo(${i})">
                <span class="row-card__content"><span class="row-card__title">${escapeHtml(o.name)}</span><span class="row-card__detail">${escapeHtml([o.equipment, last(o)].filter(Boolean).join(' · '))}</span></span>
            </button>`).join('')}</div>` : '<div class="empty-state-compact"><p>Nothing else here does this</p></div>',
        actions: [{ label: 'Keep it', onClick: 'closePlanStartSwap()' }],
    });
}

export function closePlanStartSwap() {
    closeSheet(SWAP);
}

export function planStartSwapTo(i) {
    const { dayKey, index, options } = _s?.swap || {};
    const to = options?.[i];
    if (!to) return;
    _s.draft = swapIn(_s.draft, dayKey, index, to, _s.answers, _s.rules);
    _s.openDay = dayKey;
    closeSheet(SWAP, { immediate: true });
    redrawPreview();
    if (!_s.saved) return;
    const { id, days } = { id: _s.saved.id, days: _s.draft.days };
    import('../features/plan-use.js').then(m => m.saveDraftDays(id, days)).catch((e) => {
        console.error('❌ Saving the change to the plan failed:', e);
        showNotification("Couldn't save that change — try again", 'error');
    });
}

// ── Using it, and going back ─────────────────────────────────────────

const RUNNING = 'Finish or cancel your workout first';

/** Their weekly goal follows the days they just told us, and goes back with the plan. */
async function setSetting(key, value) {
    if (value == null || AppState.settings?.[key] === value) return;
    (await import('./settings-ui.js')).updateSetting(key, value);
}

const NOT_USED = { running: RUNNING, used: 'You’re already on this plan', 'signed-out': 'Sign in to save a plan' };

/**
 * Save it, set what they told us along with it, and offer the way back.
 * @returns {Promise<boolean>} is it their plan now
 */
async function startPlan(draft, { workouts, gym, settings, hadPlan }) {
    const { usePlan, goBackToOldPlan } = await import('../features/plan-use.js');
    let r;
    try {
        r = await usePlan(draft, { workouts, gym, weeklyGoal: AppState.settings?.weeklyGoal ?? null });
    } catch (e) {
        console.error('❌ Using the plan failed:', e);
        showNotification("Couldn't save your plan — try again", 'error');
        return false;
    }
    if (!r.ok) { showNotification(NOT_USED[r.reason], 'warning'); return false; }
    try {
        for (const [key, value] of Object.entries(settings)) await setSetting(key, value);
    } catch (e) { debugLog('plan: settings not updated', e); }
    await markCard(draft.id, r.beforeId);
    showNotification(`Your new plan starts ${r.startsTomorrow ? 'tomorrow' : 'today'}`, 'success', 6000, {
        label: 'Undo',
        onClick: () => bringBack(() => goBackToOldPlan(r.beforeId), hadPlan ? 'Your old plan is back' : 'Plan removed'),
    });
    return true;
}

/** The coach's card for it, if the chat is there. */
async function markCard(draftId, beforeId = null) {
    if (draftId) (await import('./coach-plan-cards.js')).markPlanCard(draftId, beforeId);
}

export function planStartUse() {
    return once('plan-use', async () => {
        if (!_s?.draft) return;
        const { draft, answers, gym, from, data, saved, hasPlan } = _s;
        const why = saved?.why || _s.why || _s.found.choices.find(c => c.id === draft.programId)?.why || PROGRAMS[draft.programId].about;
        const used = await startPlan({
            ...(saved ? { id: saved.id } : {}), source: saved ? 'coach' : 'questions', name: draft.name, programId: draft.programId, order: draft.order, days: draft.days, why,
            answers: saved ? saved.answers : answersToSave(answers, gym),
        }, {
            workouts: data.workouts, hadPlan: hasPlan,
            gym: saved ? saved.gym || null : gym.ask && gym.locationId && answers.gymLevel ? { locationId: gym.locationId, level: answers.gymLevel } : null,
            settings: saved ? saved.settings || {} : { weeklyGoal: goalFor(draft, answers), profileExperience: PROFILE_LEVEL[answers.experience] },
        });
        if (!used) return;
        closeSheet(SHEET);
        if (from === 'coach') return; // back to the chat, where the card says they're on it
        if (from !== 'plan') (await import('./navigation.js')).navigateTo('dashboard');
        window.scrollTo(0, 0);
    }, { button: document.querySelector(`#${SHEET} .sheet__action--primary`), label: 'Saving…' });
}

/** Use this plan, straight from the coach's card. */
export function usePlanDraft(draftId, button = null) {
    return once('plan-use', async () => {
        if (!AppState.currentUser) return;
        let saved;
        let workouts;
        try {
            const [{ readDraft }, { loadAllWorkouts }] = await Promise.all([import('../features/plan-use.js'), import('../data/data-manager.js')]);
            if (AppState._weekPlan === undefined) await (await import('../features/week-plan.js')).loadWeekPlan();
            [saved, workouts] = await Promise.all([readDraft(draftId), loadAllWorkouts(AppState)]);
        } catch (e) {
            console.error('❌ The coach’s plan failed to load:', e);
            showNotification("Couldn't load this plan — try again", 'error');
            return;
        }
        if (!saved) { showNotification('This plan isn’t here any more. Ask the coach to make it again.', 'warning'); return; }
        await startPlan(saved, { workouts: workouts || [], gym: saved.gym || null, settings: saved.settings || {}, hadPlan: planTemplateIds(AppState._weekPlan).length > 0 });
    }, { button, label: 'Saving…' });
}

/** Back to the old plan, from the coach's card. It asks nothing, because the plan can be used again. */
export function undoPlanDraft(draftId, beforeId) {
    return bringBack(async () => (await import('../features/plan-use.js')).goBackToOldPlan(beforeId), 'Your old plan is back');
}

function bringBack(run, said) {
    return once('plan-use', async () => {
        try {
            const r = await run();
            if (!r.ok) { showNotification(r.reason === 'running' ? RUNNING : 'That plan can’t be found any more', 'warning'); return; }
            await setSetting('weeklyGoal', r.weeklyGoal);
            await markCard(r.draftId);
            showNotification(said, 'success', 2500);
        } catch (e) {
            console.error('❌ Going back failed:', e);
            showNotification("Couldn't go back — try again", 'error');
        }
    });
}

/** The Plan page's row: the plan before this one, for thirty days. */
export async function drawGoBack(plan) {
    const spot = document.getElementById('plan-go-back');
    if (!spot) return;
    try {
        const before = await (await import('../features/plan-use.js')).oldPlan(plan);
        if (!before || !spot.isConnected) return;
        spot.innerHTML = `
            <button type="button" class="row-card row-card--flat order-day" onclick="planGoBack('${escapeJsArg(before.id)}')">
                <span class="row-card__content"><span class="row-card__title">Go back to my old plan</span><span class="row-card__detail">${escapeHtml(before.name || 'My old plan')}</span></span>
                <i class="fas fa-rotate-left row-card__action" aria-hidden="true"></i>
            </button>`;
    } catch (e) { debugLog('plan: old plan not read', e); }
}

export async function planGoBack(beforeId) {
    const { confirmSheet } = await import('./confirm-sheet.js');
    const yes = await confirmSheet({ title: 'Go back to your old plan?', message: 'Its days and workouts come back. What you’ve logged stays in History.', confirmLabel: 'Go back to it', cancelLabel: 'Keep this plan' });
    if (!yes) return undefined;
    const { goBackToOldPlan } = await import('../features/plan-use.js');
    return bringBack(() => goBackToOldPlan(beforeId), 'Your old plan is back');
}

if (typeof window !== 'undefined') {
    window.openPlanStart = openPlanStart;
    window.closePlanStart = closePlanStart;
    window.planStartPick = planStartPick;
    window.planStartToggle = planStartToggle;
    window.planStartChoices = planStartChoices;
    window.planStartBack = planStartBack;
    window.planStartTypes = planStartTypes;
    window.planStartOwn = planStartOwn;
    window.planStartSee = planStartSee;
    window.planStartRest = planStartRest;
    window.planStartSwap = planStartSwap;
    window.closePlanStartSwap = closePlanStartSwap;
    window.planStartSwapTo = planStartSwapTo;
    window.planStartUse = planStartUse;
    window.planGoBack = planGoBack;
    window.planStartAsk = planStartAsk;
    window.openPlanDraft = openPlanDraft;
    window.usePlanDraft = usePlanDraft;
    window.undoPlanDraft = undoPlanDraft;
}

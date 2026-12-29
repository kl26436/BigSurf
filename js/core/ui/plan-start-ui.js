// Get a plan from a few questions: how you train, three types to pick from,
// the plan day by day, and Use this plan. Opened from the Plan page, Home and
// the setup screen. What's asked and checked is worked out in
// features/plan-start.js, which three to show in features/plan-shape.js;
// features/plan-use.js saves the one they pick.

import { coachAnswer } from '../data/agreements.js';
import { AppState } from '../utils/app-state.js';
import { debugLog } from '../utils/config.js';
import {
    firstAnswers, gymQuestion, rulesFrom, everyType, checkAgain, restChoices, withOrder, swapOptions, swapIn,
    byDay, setsLine, afterThis, problemsOf, notesOf, answersToSave, goalFor, trainedOn, DAY_CHOICES, MINUTE_CHOICES, JOINTS, GYM_SIZES, HOME_GEAR, PROFILE_LEVEL,
} from '../features/plan-start.js';
import { dealThree, rebuildThree, shapedDraft, dayThemes, whyThisPlan, screenRules } from '../features/plan-shape.js';
import { minutesOf, minutesPerSet, whatChanged } from '../features/plan-diff.js';
import { NEW_LIFTER_WEEKS, MINUTES_PER_SET, PROGRAMS } from '../features/program-catalog.js';
import { LEVEL_LABELS } from '../features/gym-profile.js';
import { VARIETY_CHOICES, fromOldPlan } from '../features/change-words.js';
import { inDoubt, worthLooking } from '../features/worth-finding.js';
import { gearNoteHTML, goesIn, gotIt, rememberFind, unsureLine } from './gear-note.js';
import { askAbout, dockCoach, talkIsBusy, tapped, undockCoach } from './coach-panel.js';
import { chatPage } from '../features/ai-coach-ui.js';
import { placeWords } from '../features/coach-pick.js';
import { talkScreen, turnsFor, withChange, tryAsking, quickChange } from '../features/plan-talk.js';
import { colorOf } from '../features/order-view.js';
import { typeCard, daysStrip, roundLine, count } from './plan-type-card.js';
import { planTemplateIds } from '../features/plan-days.js';
import { escapeHtml, escapeAttr, escapeJsArg, showNotification } from './ui-helpers.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';
import { once } from './busy.js';

const SHEET = 'plan-start';
const SWAP = 'plan-start-swap';
let _s = null; // { from, data, notes, settings, today, gym, answers, step, rules, found, news, draft, draftAnswers, rests, themes, tips, back, saved }

const GOAL_WORDS = [['muscle', 'Muscle'], ['strength', 'Strength'], ['both', 'Both'], ['health', 'Health']];
const LIFTING_WORDS = [['new', 'New'], ['some', 'A year or so'], ['years', 'Years']];
const GEAR_WORDS = { dumbbell: 'Dumbbells', band: 'Bands', bar: 'Pull-up bar', bench: 'Bench', kettlebell: 'Kettlebell' };
const GYM_WORDS = { ...LEVEL_LABELS, hotel: 'Hotel or small', home: 'Home' };
/** What they can ask for more of. One word can be several muscles. */
const MORE_OF = {
    shoulders: ['shoulders'], arms: ['biceps', 'triceps'], chest: ['chest'], back: ['back'], legs: ['quads', 'hamstrings'], glutes: ['glutes'], calves: ['calves'], core: ['core'],
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const listed = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);
const shortDate = (d) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: d.slice(0, 4) === _s.today.slice(0, 4) ? undefined : 'numeric' });

// ── Opening ──────────────────────────────────────────────────────────

/** @param {'setup'|'home'|'plan'} from - where Skip leads back to, and where a new plan is shown */
export function openPlanStart(from = 'plan') {
    return once('plan-start', async () => {
        if (!AppState.currentUser) return;
        openSheet({
            id: SHEET, size: 'full', closeButton: false, className: 'plan-start', title: 'How do you train?', subtitle: 'Skip any you like. You can change them later.',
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
        if (!sheetById(SHEET)) return;
        if (from === 'plan' && _s.data.plan?.answers?.days && !(_s.gym.ask && !_s.answers.gymLevel)) { showThree(); show('choices'); } else show('questions');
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
            id: SHEET, size: 'full', closeButton: false, className: 'plan-start', title: other ? 'Something else' : s.name || 'Your plan', bodyHTML: '<div class="skeleton skeleton-card dash-skel--hero"></div>',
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
        deal(other ? { without: s.programId } : { lead: s.programId ? [{ id: s.programId, why: s.why }] : [] });
        const plan = other || !s.programId ? null : _s.found.choices.find(c => c.id === s.programId)?.plan;
        if (!sheetById(SHEET)) return;
        if (!plan) { show('choices'); return; }
        _s.why = s.why;
        see(plan, 'choices');
    });
}

/** A plan the coach made, day by day. */
export function openPlanDraft(draftId) {
    return once('plan-start', async () => {
        if (!AppState.currentUser) return;
        const actions = [{ label: 'Close', onClick: 'closePlanStart()' }];
        openSheet({ id: SHEET, size: 'full', closeButton: false, className: 'plan-start', title: 'Your plan from the coach', bodyHTML: '<div class="skeleton skeleton-card dash-skel--hero"></div>', actions });
        const say = (title, hint) => sheetById(SHEET)?.setBody(`<div class="empty-state-compact"><p>${title}</p><p class="empty-state-hint">${hint}</p></div>`);
        try {
            const { readDraft } = await import('../features/plan-use.js');
            const [s, saved] = await Promise.all([load('coach'), readDraft(draftId)]);
            if (!saved) { say('This plan isn’t here any more', 'Ask the coach to make it again.'); return; }
            const told = Object.fromEntries(Object.entries(saved.answers || {}).filter(([, v]) => v !== null));
            const answers = { ...s.answers, ...told, ...(saved.gym ? { gymLevel: saved.gym.level } : {}) };
            const rules = { ...screenRules(rulesFrom(s.data, answers, s.gym, { today: s.today, notes: s.notes, settings: s.settings })), mains: s.mains, stale: s.stale };
            _s = { ...s, saved, answers, draftAnswers: answers, rules, rests: [], found: { choices: [], closest: null }, draft: checkAgain(saved, answers, rules) };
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
    const handle = openSheet({ id: SHEET, size: 'full', closeButton: false, className: 'plan-start', onClose: undockCoach, ...SCREENS[step]() });
    // The coach stays within reach: open under a plan, folded under the questions and the cards.
    dockCoach(handle, step === 'preview' && !_s.saved?.usedAt ? talkingAbout(_s) : { ...chatPage({ view: 'plan-start', on: placeWords('plan-start') }), quiet: true });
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
const MORE_CHOICES = Object.keys(MORE_OF).map(k => [k, cap(k)]);
const wantsMore = (k) => MORE_OF[k].some(m => (_s.answers.bringUp || []).includes(m));

function questionsScreen() {
    const a = _s.answers;
    _s.asked = true;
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
                ${pickMany('bringUp', 'Anything you want to bring up?', MORE_CHOICES, wantsMore)}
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
    if (_s.step === 'choices') showOthers(key);
}

export function planStartToggle(key, value, btn) {
    if (!_s) return;
    const a = _s.answers;
    if (key === 'gear' && value === 'dumbbell') a.noDumbbells = !a.noDumbbells;
    else if (key === 'bringUp') {
        const others = (a.bringUp || []).filter(m => !MORE_OF[value].includes(m));
        a.bringUp = wantsMore(value) ? others : [...others, ...MORE_OF[value]];
    } else {
        const now = key === 'joints' ? (a.joints || _s.sore) : (a[key] || []);
        a[key] = now.includes(value) ? now.filter(x => x !== value) : [...now, value];
    }
    press(btn, { gear: hasGear, joints: isSore, bringUp: wantsMore }[key](value));
    if (_s.step === 'choices') showOthers(key);
}

// ── Three types to pick from ─────────────────────────────────────────

/**
 * What has been shown since the app was opened, so an answer changed and changed
 * back brings new plans and not the same three. Kept when the sheet closes, and
 * gone once a plan is used. seen: types, oldest first · had: the exercises of each ·
 * last: the cards showing now · earlier: the ones before, newest first
 */
let _shown = null;
const MOST_EARLIER = 12;

function shown() {
    const uid = AppState.currentUser?.uid;
    if (_shown?.uid !== uid) _shown = { uid, seen: [], had: {}, last: [], earlier: [] };
    return _shown;
}

export function forgetShownPlans() {
    _shown = null;
}

const exercisesOf = (plan) => [...new Set(plan.days.flatMap(d => d.exercises.map(e => e.name)))];

/** Put these cards up, and remember them. */
function put(found, answers) {
    const m = shown();
    _s.found = found;
    m.last = found.choices.map(c => ({ ...c, answers }));
    for (const c of found.choices) m.had[c.id] = exercisesOf(c.plan);
}

/** Three they haven't seen. lead: a type to put first, with its reason · without: one they've just passed on */
function deal({ lead = [], without = null, said = '' } = {}) {
    const m = shown();
    const answers = { ..._s.answers };
    if (without) answers.disliked = [...(answers.disliked || []), without];
    setRules();
    const found = dealThree(answers, _s.rules, { current: _s.current, lead, seen: m.seen, had: m.had });
    const now = found.choices.map(c => c.id);
    m.earlier = [...m.last, ...m.earlier].filter((e, i, all) => !now.includes(e.id) && all.findIndex(x => x.id === e.id) === i).slice(0, MOST_EARLIER);
    m.seen = [...m.seen.filter(id => !now.includes(id)), ...now];
    put(found, { ..._s.answers });
    _s.dealt = keysOf(_s.answers);
    _s.news = said ? `${said} ${newsOf(found)}`.trim() : 'Look inside one, or change an answer.';
}

function setRules() {
    _s.rules = { ...screenRules(rulesFrom(_s.data, _s.answers, _s.gym, { today: _s.today, notes: _s.notes, settings: _s.settings })), mains: _s.mains, stale: _s.stale };
}

/** `kinds`: answers that call for other plans. `fit`: ones the same plans can be built again for. */
const keysOf = (a) => ({
    kinds: JSON.stringify([a.days, a.goal, a.experience, [...(a.bringUp || [])].sort(), a.disliked || []]),
    fit: JSON.stringify([a.minutes, [...(a.joints || _s.sore)].sort(), [...(a.gear || [])].sort(), Boolean(a.noDumbbells), a.gymLevel]),
});

function newsOf({ choices }) {
    const back = choices.filter(c => !c.isNew);
    const other = back.some(c => c.changed) ? (one) => (one ? 'it has different exercises this time' : 'they have different exercises this time') : null;
    if (!choices.length) return '';
    if (!back.length) return `You haven’t seen ${choices.length === 1 ? 'this' : 'any of these'} yet.`;
    if (back.length === choices.length) return `You’ve seen every kind that fits, so these come round again${other ? ' with different exercises' : ''}.`;
    return `You’ve seen ${back.length === 1 ? 'one' : back.length} of these before${other ? `, so ${other(back.length === 1)}` : ''}.`;
}

/** The cards for the answers as they are now: the same three, the same three built again, or three others. */
function showThree(said = 'for your new answers') {
    const now = keysOf(_s.answers);
    if (!_s.dealt || now.kinds !== _s.dealt.kinds) { deal({ said: _s.dealt ? sayThree(said) : '' }); return; }
    if (now.fit === _s.dealt.fit) return;
    setRules();
    const old = _s.found.choices;
    const next = old.length ? rebuildThree(old, _s.answers, _s.rules) : null;
    if (!next) { deal({ said: sayThree(said) }); return; }
    const size = (c) => c.plan.days.reduce((n, d) => n + d.exercises.length, 0);
    const change = next.map((c, i) => size(c) - size(old[i]));
    const [lo, hi] = [Math.min(...change.map(Math.abs)), Math.max(...change.map(Math.abs))];
    const oneWay = change.every(n => n >= 0) || change.every(n => n <= 0);
    const same = old.length === 1 ? 'The same plan' : `The same ${NUMBERS[old.length].toLowerCase()}`;
    put({ ..._s.found, choices: next }, { ..._s.answers });
    _s.dealt = now;
    _s.news = [
        `${same}, built again for ${said.startsWith('for ') ? said.slice(4) : said}${hi && oneWay ? `: ${lo === hi ? hi : `${lo} to ${hi}`} ${change.some(n => n > 0) ? 'more' : 'fewer'} exercises${old.length > 1 ? ' in each' : ''}` : ''}.`,
        moreToCome() ? 'Tap “Show me three more” for different ones.' : '',
    ].join(' ').trim();
}

const NUMBERS = ['None', 'One', 'Two', 'Three'];
/** Counted once they're dealt, so the words match what's there. */
const sayThree = (what) => `# ${what}.`;
const GOAL_NEWS = { muscle: 'for building muscle', strength: 'for getting stronger', both: 'for muscle and strength together', health: 'for staying healthy' };

/** An answer changed on this page. */
function showOthers(key) {
    const a = _s.answers;
    const more = Object.keys(MORE_OF).filter(wantsMore);
    showThree({
        days: `for ${a.days} days a week`, minutes: a.minutes === 75 ? 'for 75 minutes or more' : `for ${a.minutes} minutes`, goal: GOAL_NEWS[a.goal],
        bringUp: more.length ? `with more for ${listed(more)}` : 'that spread the work evenly',
    }[key]);
    redrawChoices();
}

export function planStartChoices() {
    if (!_s) return;
    _s.why = null;
    showThree();
    show('choices');
    document.getElementById('plan-said')?.scrollIntoView({ block: 'start' }); // the answers above are the ones they just gave
}

export function planStartMore() {
    if (!_s?.found) return;
    deal({ said: '# more.' });
    redrawChoices();
    document.getElementById('plan-said')?.scrollIntoView({ block: 'start' });
}

/** The round as workout names, null for a day off. */
const namesOf = (plan) => plan.order.map(k => plan.days.find(d => d.key === k)?.name || null);

/** "6 workouts and 2 days off, then it starts again. That's about 5.5 workouts a week." */
function runsLine(plan) {
    const n = plan.order.filter(k => k !== 'rest').length;
    return `${roundLine(namesOf(plan))}.${plan.order.length === 7 ? '' : ` That’s about ${Math.round((n * 14) / plan.order.length) / 2} workouts a week.`}`;
}


function choiceCard(c) {
    const longest = Math.max(...c.plan.days.map(d => minutesOf(d.exercises, minutesPerSet(_s.answers.goal))));
    const others = _s.found.choices.length - 1;
    return typeCard({ ...c, days: namesOf(c.plan) }, {
        pick: c.pick ? 'Our pick' : '', note: c.isNew || !c.changed ? '' : `You’ve seen this kind. ${count(c.changed, 'exercise')} ${c.changed === 1 ? 'is' : 'are'} different this time.`,
        facts: [
            ['What you want more of', c.wanted.length ? `${cap(listed(c.wanted.map((w, i) => `${w.muscle} ${w.sets}${i ? '' : ' sets a week'}`)))}.` : ''],
            ['Each workout', `${c.least === c.most ? c.most : `${c.least} to ${c.most}`} exercises, up to ${longest} minutes.${others && c.own ? ` ${c.own} of its ${c.exercises} exercises ${c.own === 1 ? 'isn’t' : 'aren’t'} in the other ${others === 1 ? 'one' : 'two'}.` : ''}`],
            ['How it runs', runsLine(c.plan)],
        ],
        onClick: `planStartSee('${c.id}')`,
    });
}

const moreToCome = () => _s.found.fits > _s.found.choices.length;

/** The cards, three more, and the ones before. */
function cardsHTML() {
    const { choices, closest, fits } = _s.found;
    const n = choices.length;
    if (!n) {
        return closest ? `
        <section class="hero-card plan-type">
            <h3 class="plan-type__name">${escapeHtml(closest.name)} comes closest</h3>
            <p class="plan-type__about">Nothing fits these answers well. With this one:</p>
            <ul class="plan-list">${problemsOf(closest.check).map(p => `<li>${escapeHtml(p)}</li>`).join('')}</ul>
            ${homeNow() && !hasGear('dumbbell') && !hasGear('bar') && !hasGear('band') ? '<p class="plan-type__about">There’s nothing to pull on. A band or a pull-up bar fixes that.</p>' : ''}
            <button type="button" class="btn btn-primary btn-block" onclick="planStartBack('questions')">Change my answers</button>
            <button type="button" class="btn btn-secondary btn-block" onclick="planStartSee('${closest.programId}')">See it anyway</button>
        </section>` : `
        <div class="empty-state-compact"><p>Nothing fits these answers</p><p class="empty-state-hint">Try a different number of days, or a bit more time.</p></div>`;
    }
    const on = PROGRAMS[_s.current]?.order[_s.answers.days] ? ` You’re on ${PROGRAMS[_s.current].name}, so that one is left out.` : '';
    const { earlier } = shown();
    return `${choices.map(choiceCard).join('')}
        ${moreToCome() ? '<button type="button" class="btn btn-secondary btn-block" onclick="planStartMore()">Show me three more</button>' : ''}
        <p class="plan-ask__hint">${escapeHtml(`${fits === 1 ? 'This is the only kind that fits these answers.' : `${fits} kinds of plan fit these answers.`}${on}`)}</p>
        ${earlier.length ? `
            <div class="plan-ask plan-seen"><div class="field-label" id="plan-seen-label">Ones you’ve seen</div>
            <div class="plan-ask__chips" id="plan-seen" role="group" aria-labelledby="plan-seen-label">${earlier.map((e, i) => `
                <button type="button" class="chip" onclick="planStartSeen(${i})">${escapeHtml(`${e.name}, ${e.answers.days} days`)}</button>`).join('')}</div></div>` : ''}`;
}

const choicesTitle = () => { const n = _s.found.choices.length; return n > 1 ? `${NUMBERS[n]} that suit you` : n ? 'The one that suits you' : 'Not quite there'; };
const choicesUnder = () => `${_s.answers.days} days a week, ${_s.answers.minutes === 75 ? '75 minutes or more' : `${_s.answers.minutes} minutes`}`;
const newsText = () => _s.news.replace(/^# more/, `${NUMBERS[_s.found.choices.length]} more`).replace(/^#/, NUMBERS[_s.found.choices.length]);

function choicesScreen() {
    return {
        title: choicesTitle(), subtitle: choicesUnder(),
        bodyHTML: `
            <div class="plan-answers">
                ${pickOne('days', 'Days a week', DAY_CHOICES.map(d => [d, String(d)]))}
                ${pickOne('minutes', 'Time for each workout', MINUTE_CHOICES.map(m => [m, m === 75 ? '75+' : `${m} min`]))}
                ${pickOne('goal', 'What you want most', GOAL_WORDS)}
                ${pickMany('bringUp', 'What you want more of', MORE_CHOICES, wantsMore)}
                <button type="button" class="btn btn-text btn-block" onclick="planStartBack('questions')">Your gym, experience and anything sore</button>
            </div>
            <div class="plan-said" id="plan-said" role="status">${escapeHtml(newsText())}</div>
            <div id="plan-cards">${cardsHTML()}</div>`,
        actions: [_s.asked ? { label: 'Change answers', onClick: "planStartBack('questions')" } : { label: 'Close', onClick: 'closePlanStart()' }, { label: 'See every type', onClick: 'planStartTypes()' }],
    };
}

/** New cards in the page that's open, so the place and the button they tapped stay put. */
function redrawChoices() {
    const sheet = sheetById(SHEET);
    if (!sheet) return;
    sheet.el.querySelector('.sheet__title').textContent = choicesTitle();
    sheet.el.querySelector('.sheet__subtitle').textContent = choicesUnder();
    document.getElementById('plan-said').textContent = newsText();
    document.getElementById('plan-cards').innerHTML = cardsHTML();
}

/** One of the earlier ones, with the answers it was made for. */
export function planStartSeen(i) {
    const e = _s?.rules && shown().earlier[i];
    if (!e) return;
    _s.why = e.why;
    see(e.plan, 'choices', e.answers);
}

export function planStartBack(step) {
    if (!_s) return;
    if (_s.step === 'preview') keepLook();
    show(step);
}

/** What they changed and talked about, for when they open the same plan again. */
function keepLook() {
    if (_s.original) (_s.looks ||= new Map()).set(_s.original, { draft: _s.draft, rests: _s.rests, seen: _s.seen, openDay: _s.openDay });
}

export function planStartTypes() {
    if (_s) show('types');
}

function typesScreen() {
    const can = (t) => t.fits && !t.current;
    const rows = everyType(_s.answers, { current: _s.current, more: true }).sort((x, y) => can(y) - can(x)).map((t) => {
        const under = t.current ? 'You’re on this one' : t.whyNot || t.suits;
        const inner = `<span class="row-card__content"><span class="row-card__title">${escapeHtml(t.name)}</span><span class="row-card__detail">${escapeHtml(under)}</span></span>`;
        return can(t)
            ? `<button type="button" class="row-card row-card--flat order-day" onclick="planStartSee('${t.id}')">${inner}<i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i></button>`
            : `<div class="row-card row-card--flat row-card--static order-day plan-type--off">${inner}</div>`;
    });
    return {
        title: 'Every type', subtitle: 'The ones you can’t pick say why',
        bodyHTML: `<div class="order-list">${rows.join('')}
            <button type="button" class="row-card row-card--flat order-day" onclick="planStartOwn()">
                <span class="row-card__content"><span class="row-card__title">Build my own</span><span class="row-card__detail">Pick the workouts and the days yourself</span></span>
                <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
            </button></div>`,
        actions: [{ label: 'Back', onClick: "planStartBack('choices')" }],
    };
}

export function planStartOwn() {
    closeSheet(SHEET, { immediate: true });
    window.openHandPlan();
}

// ── The plan, day by day ─────────────────────────────────────────────

export function planStartSee(id) {
    if (!_s?.rules) return;
    const ready = _s.found.choices.find(c => c.id === id)?.plan || (_s.found.closest?.programId === id ? _s.found.closest : null) || shapedDraft(id, _s.answers, _s.rules);
    if (!ready) return;
    _s.why = null;
    see(ready, _s.step === 'types' ? 'types' : 'choices');
}

/** @param {object} [answers] - what it was made for, when that isn't what's picked now */
function see(plan, back, answers = _s.answers) {
    const had = _s.looks?.get(plan);
    Object.assign(_s, { back, original: plan, draft: plan, draftAnswers: answers, openDay: null, rests: restChoices(plan.programId, answers.days), seen: null, themes: null, ...had });
    if (had) _s.draft = checkAgain(had.draft, answers, _s.rules);
    show('preview');
}

const sameOrder = (a, b) => a.join() === b.join();

/** Someone new, on easy weeks, or looking at the coach's plan takes the days as they are. */
const canRetheme = () => !_s.saved && _s.draftAnswers.experience !== 'new' && PROGRAMS[_s.draft.programId] && !_s.draft.gentle;

function dayHTML(d, open) {
    if (d.rest) return `<div class="plan-day plan-day--rest">Day ${d.n} · Day off</div>`;
    const rows = d.exercises;
    const few = `${rows.slice(0, 3).map(r => r.name).join(', ')}${rows.length > 3 ? `, ${rows.length - 3} more` : ''}`;
    return `
        <details class="plan-day plan-day--${colorOf(_s.draft.days.find(x => x.key === d.key) || d)}" data-day="${escapeAttr(d.key)}" ${open ? 'open' : ''} ${canRetheme() ? `ontoggle="planStartDay('${escapeJsArg(d.key)}', this)"` : ''}>
            <summary>
                <span class="plan-day__name">Day ${d.n} · ${escapeHtml(d.name)}</span>
                <span class="plan-day__time">${minutesOf(rows, _s.saved ? MINUTES_PER_SET : minutesPerSet(_s.draftAnswers.goal))} min</span>
                <span class="plan-day__meta">${escapeHtml(few)}</span>
            </summary>
            <div class="order-list">${rows.map((r, i) => `
                <button type="button" class="row-card row-card--flat order-day" onclick="planStartSwap('${escapeJsArg(d.key)}', ${i})" aria-label="${escapeAttr(`${r.name}, ${setsLine(r)}. Change it`)}">
                    <span class="row-card__content"><span class="row-card__title">${escapeHtml(r.name)}</span>
                    <span class="row-card__detail">${escapeHtml([setsLine(r), r.equipment].filter(Boolean).join(' · '))}</span></span>
                    <i class="fas fa-arrow-right-arrow-left row-card__action" aria-hidden="true"></i>
                </button>`).join('')}</div>
            ${gearNoteHTML(_s.tips[d.key], rows, { gym: _s.gym.location, saved: Boolean(_s.gym.locationId), call: (a) => `planStartGear('${escapeJsArg(d.key)}', '${a}')` })}
            <div class="plan-day__else"></div>
        </details>`;
}

/** A day was opened: what it could be about instead. Worked out then, because it means building the day some twenty ways. */
export function planStartDay(dayKey, el) {
    const spot = el?.querySelector('.plan-day__else');
    if (!spot || !el.open || spot.childElementCount || !_s?.draft || !canRetheme()) return;
    const { fit, not } = dayThemes(_s.draft, dayKey, _s.draftAnswers, _s.rules);
    _s.themes = { ..._s.themes, [dayKey]: fit };
    if (!fit.length) return;
    spot.innerHTML = `
        <div class="field-label" id="plan-else-${escapeAttr(dayKey)}">Make this day about something else</div>
        <div class="plan-ask__chips" role="group" aria-labelledby="plan-else-${escapeAttr(dayKey)}">${fit.map((t, i) => `
            <button type="button" class="chip" onclick="planStartTheme('${escapeJsArg(dayKey)}', ${i})">${escapeHtml(t.name)}</button>`).join('')}</div>
        ${not.length ? `<p class="plan-ask__hint">Left out, because they’d work the same muscles two days running or leave something short: ${escapeHtml(listed(not.map(n => n.toLowerCase())))}.</p>` : ''}`;
}

export function planStartTheme(dayKey, i) {
    const to = _s?.themes?.[dayKey]?.[i];
    if (!to || waiting()) return;
    const before = _s.draft;
    const was = before.days.find(d => d.key === dayKey).name;
    const redraw = (plan) => { Object.assign(_s, { draft: plan, openDay: dayKey, themes: null }); redrawPreview(); };
    redraw(to.plan);
    showNotification(`“${was}” is now “${to.name}”`, 'success', 6000, {
        label: 'Undo',
        onClick: () => { if (_s?.draft === to.plan && _s.step === 'preview' && sheetById(SHEET)) redraw(before); },
    });
}

/**
 * Gear nobody knows the gym has, by day. Every exercise that needs some is
 * asked about; what else is worth looking for is said once in a plan.
 */
function gearTips() {
    if (_s.saved?.usedAt) return {};
    const { days } = _s.draft;
    const isNew = _s.draftAnswers.experience === 'new';
    const rules = { ..._s.rules, logged: _s.data.workouts, maxLearn: isNew ? 2 : 3 };
    const tips = Object.fromEntries(days.map(d => [d.key, inDoubt(d.exercises, rules)]));
    const look = isNew ? null : worthLooking(days.map(d => (tips[d.key] ? [] : d.exercises)), rules);
    if (look) tips[days[look.at].key] = look;
    return tips;
}

/** "Found it" or "Not here", remembered for the gym. The plan changes with it. */
export function planStartGear(dayKey, answer) {
    const tip = _s?.tips?.[dayKey];
    if (!tip || waiting()) return null;
    return once('gear-note', async () => {
        const s = _s;
        const { draft: before, gym } = s;
        const row = before.days.find(d => d.key === dayKey).exercises[tip.index];
        const keep = async (value) => { const was = await rememberFind(gym.locationId, tip.thing, value); setRules(); return was; };
        const redraw = (plan) => { Object.assign(s, { draft: plan, openDay: dayKey, themes: null }); redrawPreview(); keepDraftDays(); };
        const failed = (e) => { console.error('❌ Gym answer failed:', e); showNotification("Couldn't save that — try again", 'error'); };
        let was;
        try { was = await keep(answer); } catch (e) { failed(e); return; }
        if (_s !== s) return;
        const to = goesIn(tip, answer);
        const after = to ? swapIn(before, dayKey, tip.index, to, s.draftAnswers, s.rules) : before;
        redraw(after);
        showNotification(to ? `${to.name} is in for ${row.name}` : gotIt(tip, answer, gym.location), 'success', 6000, {
            label: 'Undo',
            onClick: async () => {
                try { await keep(was); } catch (e) { failed(e); return; }
                if (_s === s && s.draft === after && s.step === 'preview' && sheetById(SHEET)) redraw(before);
            },
        });
    });
}

function previewScreen() {
    const plan = _s.draft;
    _s.tips = gearTips();
    const p = PROGRAMS[plan.programId];
    const workouts = plan.order.filter(k => k !== 'rest').length;
    const problems = problemsOf(plan.check);
    const notes = notesOf(plan.check);
    const answers = _s.draftAnswers;
    const isNew = answers.experience === 'new';
    const next = p ? afterThis(plan.programId, answers, { today: _s.today, tried: _s.data.plan?.tried || [] }) : [];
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
            ${_s.saved?.usedAt ? '' : `<p class="plan-ask__hint">Tap an exercise to change it<span id="plan-coach-hint"${coachAnswer() === false ? ' hidden' : ''}>, or tell your coach below</span>.</p>`}
            <div class="plan-days">${byDay(plan).filter(d => !d.again).map(d => dayHTML(d, d.key === open)).join('')}</div>
            ${_s.saved ? '' : `<div class="plan-notes"><b>Why it looks like this</b><ul class="plan-list">${whyThisPlan(plan, _s.rules).map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul></div>`}
            ${isNew ? `<p class="plan-type__about">Same exercises for the first ${NEW_LIFTER_WEEKS === 8 ? 'two months' : `${NEW_LIFTER_WEEKS} weeks`}. That’s how you learn them.</p>` : ''}
            ${next.length ? `
                <div class="field-label">What probably comes next</div>
                <ul class="plan-list">${next.map(n => `<li>Around ${escapeHtml(shortDate(n.from))}: ${escapeHtml(n.name)}</li>`).join('')}</ul>
                <p class="plan-ask__hint">A guess for now. It’s worked out again as you go.</p>` : ''}
            <p class="plan-ask__hint">${_s.saved?.usedAt ? 'You’re on this plan now.' : `${tomorrow ? 'You’ve trained today, so this starts tomorrow.' : 'This starts today.'}${_s.hasPlan ? ' Your old plan is kept for 30 days, so you can go back.' : ''}`}</p>`,
        actions: [
            _s.saved ? { label: 'Close', onClick: 'closePlanStart()' } : { label: _s.back === 'types' ? 'Back to the list' : 'Back to the plans', onClick: `planStartBack('${_s.back}')` }, // a chip here can say just "Back"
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
    if (!r || waiting()) return;
    _s.draft = withOrder(_s.draft, r.order, _s.draftAnswers, _s.rules);
    redrawPreview();
}

const atHome = () => _s.rules.level === 'home';

export function planStartSwap(dayKey, index) {
    const row = _s?.draft?.days.find(d => d.key === dayKey)?.exercises[index];
    if (!row || _s.saved?.usedAt || waiting()) return;
    const options = swapOptions(_s.draft, dayKey, index, _s.draftAnswers, _s.rules);
    _s.swap = { dayKey, index, options };
    const last = (o) => (o.last ? `Last done ${new Date(`${o.last}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : 'New for you');
    openSheet({
        id: SWAP, title: `Change ${row.name}`,
        bodyHTML: `
            <div class="plan-ask"><div class="plan-ask__chips" role="group" aria-label="What’s wrong with it">
                <button type="button" class="chip" onclick="planStartTap('same')">Too similar</button>
                ${row.equipment ? '' : `<button type="button" class="chip" onclick="planStartTap('gone')">${atHome() ? 'I don’t have this' : 'Not at my gym'}</button>`}
            </div></div>${options.length ? `<div class="field-label">Or pick one that trains the same thing</div><div class="order-list">${options.map((o, i) => `
            <button type="button" class="row-card row-card--flat order-day" onclick="planStartSwapTo(${i})">
                <span class="row-card__content"><span class="row-card__title">${escapeHtml(o.name)}</span><span class="row-card__detail">${escapeHtml([o.equipment, last(o), unsureLine(o)].filter(Boolean).join(' · '))}</span></span>
            </button>`).join('')}</div>` : '<div class="empty-state-compact"><p>Nothing else here does this</p></div>'}`,
        actions: [...(coachAnswer() === false ? [] : [{ label: 'Ask your coach', onClick: 'planStartAskAbout()' }]), { label: 'Keep it', onClick: 'closePlanStartSwap()' }],
    });
}

/** Something to say about this exercise: over to the box under the plan. */
export function planStartAskAbout() {
    const { dayKey, index } = _s?.swap || {};
    const row = _s?.draft?.days.find(d => d.key === dayKey)?.exercises[index];
    closeSheet(SWAP, { immediate: true });
    if (row) askAbout({ day: dayKey, name: row.name });
}

/** What's wrong with it in one tap: the app picks something else, and it shows in the talk with an Undo. */
export function planStartTap(kind) {
    const { dayKey, index } = _s?.swap || {};
    const row = _s?.draft?.days.find(d => d.key === dayKey)?.exercises[index];
    closeSheet(SWAP, { immediate: true });
    if (!row || waiting()) return;
    const { days, finds, left } = quickChange(kind, _s.draft, dayKey, index, _s.draftAnswers, _s.rules);
    const { locationId, location } = _s.gym;
    const said = [
        ...(finds && locationId ? [`Got it. I’ll remember that for ${location || 'your gym'}.`] : []),
        ...(left.length ? [`Nothing else here ${kind === 'same' ? 'feels different enough' : `does the same job as ${listed(left)}`}, so tell me what you’d rather do.`] : []),
    ];
    tapped(kind === 'same' ? `${row.name} is too similar` : `${atHome() ? 'I don’t' : 'My gym doesn’t'} have this: ${row.name}`, {
        text: said.join(' '),
        change: () => (days.length || (finds && locationId) ? talkingAbout(_s).change({ days, finds, locationId }) : null),
    });
}

export function closePlanStartSwap() {
    closeSheet(SWAP);
}

export function planStartSwapTo(i) {
    const { dayKey, index, options } = _s?.swap || {};
    const to = options?.[i];
    if (!to) return;
    _s.draft = swapIn(_s.draft, dayKey, index, to, _s.draftAnswers, _s.rules);
    _s.openDay = dayKey;
    closeSheet(SWAP, { immediate: true });
    redrawPreview();
    keepDraftDays();
}

// ── Talking about it ─────────────────────────────────────────────────

/** A change made now would be lost under the one the trainer is making. */
function waiting() {
    if (!talkIsBusy()) return false;
    showNotification('Your coach is answering. Give it a moment.', 'info', 2500);
    return true;
}

/** The day in view: the first open one that hasn't scrolled away. */
function dayInView() {
    const body = sheetById(SHEET)?.body;
    const open = [...(body?.querySelectorAll('.plan-day[open]') || [])];
    const top = body?.getBoundingClientRect().top || 0;
    return (open.find(el => el.getBoundingClientRect().bottom > top) || open.at(-1))?.dataset.day || null;
}

/** What the coach needs from this page (coach-panel.js). */
function talkingAbout(s) {
    const perSet = () => (s.saved ? MINUTES_PER_SET : minutesPerSet(s.draftAnswers.goal));
    const here = () => _s === s && s.step === 'preview' && Boolean(sheetById(SHEET));
    const put = (look, day) => {
        Object.assign(s, look, { openDay: day || s.openDay, themes: null });
        if (!here()) return;
        redrawPreview();
        keepDraftDays();
        if (day) [...sheetById(SHEET).body.querySelectorAll('[data-day]')].find(el => el.dataset.day === day)?.scrollIntoView({ block: 'start' });
    };
    const remember = async (finds, locationId) => {
        const was = {};
        for (const [thing, value] of Object.entries(finds)) was[thing] = await rememberFind(locationId, thing, value);
        setRules();
        return was;
    };
    return {
        via: 'plan', on: `on ${s.draft.name}`, about: null,
        hello: () => 'Tell me what you’d like different. The plan above changes as we talk, and it’s only yours once you tap “Use this plan”.',
        /** The plan as it was after the last answer: what's different since, they changed by hand. */
        get seen() { return s.seen; },
        set seen(plan) { s.seen = plan; },
        turns(lines, words) { return turnsFor(lines, words, s.seen ? this.since(s.seen) : []); },
        plan: () => s.draft,
        screen: (picked) => talkScreen({ plan: s.draft, answers: s.draftAnswers, openDay: dayInView(), picked, fromCards: !s.saved }),
        asks: () => tryAsking(s.draft, s.tips),
        since: (before) => whatChanged(before, s.draft, { perSet: perSet() }),
        /** @returns {{after: object, undo: () => void}|null} null when the change can't be used */
        change(card) {
            const before = { draft: s.draft, rests: s.rests };
            const after = withChange(s.draft, card, s.draftAnswers, s.rules);
            if (!after) return null;
            // A day off "after 3 workouts" is about the days it came with.
            const sameDays = [...new Set(after.order)].sort().join() === [...new Set(s.draft.order)].sort().join();
            const kept = card.finds && card.locationId ? remember(card.finds, card.locationId) : null;
            kept?.catch((e) => { console.error('❌ Gym answer failed:', e); showNotification('Couldn’t save what your gym has. Tell your coach again later.', 'error'); });
            put({ draft: after, rests: sameDays ? s.rests : [] }, card.days?.[0]?.key);
            return {
                after,
                undo: () => {
                    kept?.then(was => remember(was, card.locationId)).catch((e) => console.error('❌ Undoing the gym answer failed:', e));
                    put(before, null);
                },
            };
        },
    };
}

/** The coach's plan is kept as they change it. */
function keepDraftDays() {
    if (!_s.saved) return;
    const { id, days, order } = { id: _s.saved.id, days: _s.draft.days, order: _s.draft.order };
    import('../features/plan-use.js').then(m => m.saveDraftDays(id, days, order)).catch((e) => {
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
export async function startPlan(draft, { workouts, gym, settings, hadPlan }) {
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
        if (!_s?.draft || waiting()) return;
        const { draft, draftAnswers: answers, gym, from, data, saved, hasPlan } = _s;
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
        forgetShownPlans();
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
        if (await startPlan(saved, { workouts: workouts || [], gym: saved.gym || null, settings: saved.settings || {}, hadPlan: planTemplateIds(AppState._weekPlan).length > 0 })) closePlanStart(); // the card can be tapped in the talk under the plan itself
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
    window.closePlanMenu?.(); // it lists the plan they're leaving
    const { goBackToOldPlan } = await import('../features/plan-use.js');
    return bringBack(() => goBackToOldPlan(beforeId), 'Your old plan is back');
}

if (typeof window !== 'undefined') {
    window.openPlanStart = openPlanStart;
    window.closePlanStart = closePlanStart;
    document.addEventListener('bigsurf:coach-answer', () => { const hint = document.getElementById('plan-coach-hint'); if (hint) hint.hidden = coachAnswer() === false; });
    window.planStartPick = planStartPick;
    window.planStartToggle = planStartToggle;
    window.planStartChoices = planStartChoices;
    window.planStartMore = planStartMore;
    window.planStartSeen = planStartSeen;
    window.planStartDay = planStartDay;
    window.planStartTheme = planStartTheme;
    window.planStartBack = planStartBack;
    window.planStartTypes = planStartTypes;
    window.planStartOwn = planStartOwn;
    window.planStartSee = planStartSee;
    window.planStartRest = planStartRest;
    window.planStartGear = planStartGear;
    window.planStartSwap = planStartSwap;
    window.closePlanStartSwap = closePlanStartSwap;
    window.planStartSwapTo = planStartSwapTo;
    window.planStartAskAbout = planStartAskAbout;
    window.planStartTap = planStartTap;
    window.planStartUse = planStartUse;
    window.planGoBack = planGoBack;
    window.openPlanDraft = openPlanDraft;
    window.usePlanDraft = usePlanDraft;
    window.undoPlanDraft = undoPlanDraft;
}

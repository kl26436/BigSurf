// Home: reads what the page needs, decides what today is, and keeps it current.
// What it looks like is in home-ui.js, what it says in features/home-day.js.

import { showNotification, setHeaderMode, escapeHtml, convertWeight, displayWeight, unitLabel, escapeJsArg } from './ui-helpers.js';
import { once } from './busy.js';
import { setBottomNavVisible, updateBottomNavActive } from './navigation.js';
import { PRTracker } from '../features/pr-tracker.js';
import { keepPictures, prepareGuides } from '../features/exercise-guides.js';
import { AppState } from '../utils/app-state.js';
import { getDateString, getDayName } from '../utils/date-helpers.js';
import { debugLog, perfMark, perfReport } from '../utils/config.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { loadAllWorkouts } from '../data/data-manager.js';
import { decideShowMachines } from './settings-ui.js';
import { orderView } from '../features/order-view.js';
import { todaysVersion } from '../features/just-today.js';
import { setThisWeek, weekChangeNow } from '../features/lighter-week.js';
import { drawMarks } from './coach-marks.js';
import { showFirstUseTip } from '../features/first-use-tips.js';
import { loadWeekPlan, currentWeekPlan } from '../features/week-plan.js';
import { buildWeekStrip } from '../features/home-model.js';
import { planTemplateIds } from '../features/plan-days.js';
import { countSet, weekLine } from '../features/own-week.js';
import { stopPicking, weekIsTheirs, weekNow } from './own-week-ui.js';
import { unfinishedWorkout, loggedSets, finishedVersion } from '../features/next-workout.js';
import { newSinceLast } from '../features/change-words.js';
import { exerciseTrends, setsByMuscle } from '../features/exercise-trends.js';
import { dayAhead, planRows, progressLine, resultRows, setsIn, sizeLine } from '../features/home-day.js';
import {
    loadActiveProgram, programSessionForToday,
    programNoticeForToday, programCompletionForToday,
    programBlockStats, trailingWeekLight,
} from '../features/program-session.js';
import { aggregateExerciseStats, findPRProximity } from '../features/metrics/aggregators.js';
import { homeScreenRowHtml } from './home-screen.js';
import {
    buttonsHtml, duringHtml, fillPicture, homeRowHtml, newcomerHtml, pictureHtml, picksHtml, rowsHtml,
    startHomeClock, stopHomeClock, titleHtml, weekHtml,
} from './home-ui.js';

// ===================================================================
// DASHBOARD DISPLAY
// ===================================================================

export async function showDashboard() {
    const dashboardSection = document.getElementById('dashboard');
    if (!dashboardSection) {
        console.error('Dashboard section not found');
        return;
    }

    const workoutSelector = document.getElementById('workout-selector');
    const activeWorkout = document.getElementById('active-workout');
    const historySection = document.getElementById('workout-history-section');
    if (workoutSelector) workoutSelector.classList.add('hidden');
    if (activeWorkout) activeWorkout.classList.add('hidden');
    if (historySection) historySection.classList.add('hidden');

    dashboardSection.classList.remove('hidden');
    setHeaderMode(true);
    // HOME.md header (logo left, settings avatar right). The cold-start path
    // (app-initialization → showDashboard) never goes through navigation's
    // applyHeaderMode, so launch painted the plain centered bar until the
    // first route change (11/17 bug log: "logo moves after a workout").
    document.getElementById('main-header')?.classList.add('header--home');
    setBottomNavVisible(true);
    updateBottomNavActive('dashboard');
    stopPicking(); // a ready-made workout opened from here is for now, not for a day in their week

    await renderDashboard();
}

// ===================================================================
// MAIN RENDER
// ===================================================================

// A render that started earlier must not paint over a newer one.
let _dashRenderSeq = 0;

// Exported: program-session.js#dismissProgramComplete repaints Home after the
// write. It imported this for months while it wasn't exported, so dismissing
// the finished-plan banner saved and then threw — the banner stayed up.
export async function renderDashboard() {
    const container = document.getElementById('dashboard-content');
    if (!container) return;
    perfMark('dashboard:start');
    const seq = ++_dashRenderSeq;

    // PF-3 — the skeleton only before the session's first paint. After that
    // the previous dashboard stays up while the (cached) reads run, and the
    // swap happens in one go — no flash on tab switches or back from a page.
    if (container.dataset.rendered !== '1') {
        container.innerHTML = `
            <div class="skeleton skeleton-card dash-skel--hero"></div>
            <div class="skeleton skeleton-card dash-skel--strip"></div>
            <div class="skeleton skeleton-card dash-skel--row"></div>
        `;
    }

    try {
        // PF-2 — ONE parallel batch for everything the page shows. Each is
        // session-cached or loaded once, so a warm return makes no network trip.
        const [allWorkouts, weight, reportEntry, planSummary] = await Promise.all([
            loadAllWorkouts(AppState),
            loadWeight(),
            reportCardEntry(),
            import('../features/plan.js').then(m => m.loadPlanSummary()).catch(() => null),
            PRTracker.loadPRData(),
            // Hydrated once per session (null = none set).
            AppState._weekPlan === undefined ? loadWeekPlan().catch(() => null) : Promise.resolve(),
            AppState._activeProgram === undefined ? loadActiveProgram().catch(() => null) : Promise.resolve(),
        ]);
        perfMark('dashboard:data');
        if (seq !== _dashRenderSeq) return;
        decideShowMachines(allWorkouts);
        paintHeaderAvatar();
        AppState.workouts = allWorkouts;
        AppState.templates = AppState.workoutPlans || [];

        const running = Boolean(AppState.currentWorkout || window.inProgressWorkout);
        const hasWorkouts = allWorkouts.some(w => w.completedAt && !w.cancelledAt);
        // A plan made before the first workout: Home shows the plan, not "pick your first workout".
        const isNew = !hasWorkouts && !planTemplateIds(AppState._weekPlan).length;
        const about = readDay(allWorkouts);
        about.week.own = weekIsTheirs();
        if (!running && !isNew) about.start = await startingOut(about);
        const html = running ? `${isNew ? '' : weekHtml(about.week)}${await duringHtml(allWorkouts)}`
            : isNew ? `${await newcomerHtml()}${unfinishedHtml() || homeScreenRowHtml()}`
                : `${weekHtml(about.week)}${todayHtml(about)}${await extraHtml(about, planSummary?.plan, reportEntry)}${underHtml(about, weight)}`;
        if (seq !== _dashRenderSeq) return;
        const firstPaint = container.dataset.rendered !== '1';
        container.innerHTML = html;
        drawMarks();
        fillPicture(container);
        if (running) startHomeClock(container); else stopHomeClock();
        // The nav's workout button glows while there's something to do today
        // (nothing logged yet, nothing running), not as constant noise.
        document.body.classList.toggle('fab-glow', !isNew && !running && !about.day.did);
        container.dataset.rendered = '1';
        if (firstPaint) playEntrance(container);
        perfMark('dashboard:painted');
        perfReport();

        // The whole plan's, not only today's: the gym may have no signal on any day.
        const inPlan = new Set(planTemplateIds(AppState._weekPlan));
        keepPictures(AppState.templates.filter(t => inPlan.has(t.id)).flatMap(t => (t.exercises || []).map(e => e.name || e.machine))).catch(() => {});

        showFirstUseTip('more-menu');
    } catch (error) {
        console.error('❌ Error rendering dashboard:', error);
        container.innerHTML = `
            <div class="dashboard-error">
                <i class="fas fa-exclamation-triangle"></i>
                <p>Couldn't load your home page</p>
                <button class="btn btn-primary" onclick="navigateTo('dashboard')">
                    <i class="fas fa-redo"></i> Try again
                </button>
            </div>
        `;
    }
}

// ===================================================================
// BODY WEIGHT HELPER
// ===================================================================

/** The last weigh-in, in the person's unit, and how it moved in 30 days. null for someone who doesn't weigh in. */
async function loadWeight() {
    try {
        const { loadBodyWeightHistory } = await import('../features/body-measurements.js');
        const entries = (await loadBodyWeightHistory(90)) || [];
        if (!entries.length) return null;
        const unit = AppState.globalUnit || 'lbs';
        const valueOf = (e) => displayWeight(e.weight, e.unit || 'lbs', unit).value;
        const from = new Date();
        from.setDate(from.getDate() - 30);
        const month = entries.filter(e => e.date >= getDateString(from));
        const now = valueOf(entries.at(-1));
        return { now, change: month.length > 1 ? Math.round((now - valueOf(month[0])) * 10) / 10 : null, unit: unitLabel(unit) };
    } catch {
        return null;
    }
}

// ===================================================================
// HEADER AVATAR · ENTRANCE MOTION · THE TODAY HERO'S HEAD
// ===================================================================

/** The settings door lives in the logo bar now (HOME.md header), Home only. */
function paintHeaderAvatar() {
    const el = document.getElementById('header-avatar');
    if (!el) return;
    const displayName = AppState.currentUser?.displayName || AppState.currentUser?.email || '';
    el.textContent = (displayName.trim().charAt(0) || '?').toUpperCase();
}

// The logo bar's hairline fades in once the page scrolls (HOME.md header).
let _headerScrollWired = false;
function wireHeaderScroll() {
    if (_headerScrollWired || typeof window === 'undefined') return;
    _headerScrollWired = true;
    let raf = 0;
    window.addEventListener('scroll', () => {
        if (raf) return;
        raf = requestAnimationFrame(() => {
            raf = 0;
            document.getElementById('main-header')?.classList.toggle('header--scrolled', window.scrollY > 60);
        });
    }, { passive: true });
}

const motionOK = () => typeof window !== 'undefined'
    && !!window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches;

/**
 * First paint of the session only: the hero, tiles, All workouts and the lift
 * tiles rise in, and the streak / "N up" / lift weights count up from 0.
 * Re-renders (tab switches, data refreshes) paint still.
 */
function playEntrance(container) {
    wireHeaderScroll();
    if (!motionOK()) return;
    container.querySelectorAll('.dash-rise').forEach((el, i) => el.style.setProperty('--rise-i', String(i)));
    container.classList.add('is-entering');
    setTimeout(() => container.classList.remove('is-entering'), 1400);
}

// ===================================================================
// TODAY
// ===================================================================

const nameOf = (t) => t?.name || t?.day || 'Workout';
const lower = (t) => t.charAt(0).toLowerCase() + t.slice(1);

/** Everything the page says about today, worked out once. */
function readDay(workouts) {
    const today = AppState.getTodayDateString();
    const templates = AppState.templates;
    const weekPlan = currentWeekPlan({ workouts });
    const inOrder = orderView(AppState._weekPlan, { workouts, templates, today });
    const days = buildWeekStrip({ workouts, weekPlan, templates, today });
    const goal = Math.min(7, Math.max(1, AppState.settings?.weeklyGoal || 5));
    const done = days.filter(d => d.state === 'done').length;
    // Their own week is its own goal, however few days that is.
    const set = weekPlan?.byHand ? countSet(weekNow()) : 0;
    // On a day off `here` is the workout after it.
    const at = inOrder?.kind === 'rest' && inOrder.strip[inOrder.here - 1]?.rest ? inOrder.here : (inOrder?.here ?? 0) + 1;
    const count = inOrder ? `Day ${at} of ${inOrder.count}` : done > (set || goal) ? `${done} this week` : `${done} of ${set || goal} this week`;
    return { today, workouts, weekPlan, inOrder, week: { days, count }, day: dayAhead({ workouts, templates, weekPlan, inOrder, today }) };
}

const facts = (workouts) => ({
    workouts, library: AppState.exerciseDatabase || [],
    today: AppState.getTodayDateString(), unit: AppState.globalUnit === 'kg' ? 'kg' : 'lbs',
});

function todayHtml(about) {
    const { day } = about;
    if (day.kind === 'workout') return workoutHtml(about);
    if (day.kind === 'pick') {
        return `${titleHtml('Pick what’s next', 'The next workout in your plan was deleted. Take it out or put another one there.')}${buttonsHtml([{ label: 'Change the order', call: 'openOrderEditor()', primary: true }])}`;
    }
    if (day.did) return didHtml(about);
    if (day.kind === 'open' && about.start) return startingHtml(about);
    if (day.kind === 'open' && weekIsTheirs()) return openHtml(about);
    if (day.kind === 'open') {
        return `${titleHtml('Nothing planned today', 'Start now and add exercises as you go, or pick a workout.')}${buttonsHtml([
            { label: 'Start empty, add as I go', call: 'startFreestyleWorkout()', primary: true }, { label: 'Choose a workout', call: "navigateTo('workout-selector')" }])}`;
    }
    return restHtml(about);
}

/** Before the gym: what today is, then Start, which applies this plan week's changes on its own. */
function workoutHtml(about) {
    const { workouts, day, weekPlan, today } = about;
    const { template } = day;
    const just = todaysVersion(template, AppState.settings, today);
    const its = just ? { ...template, exercises: just.rows } : template;
    // Only ever a JS string argument.
    const arg = escapeJsArg(template.day || template.name || template.id);
    const ownWeek = weekChangeNow(AppState.settings, today); // a week they made lighter goes before the plan's
    const program = day.planned && weekPlan && !ownWeek ? AppState._activeProgram : null;
    const session = program ? programSessionForToday(program, today) : null;
    const notice = program && !session ? programNoticeForToday(program, today) : null;
    const target = session || notice || ownWeek;
    about.target = target;
    const { unit, library } = facts(workouts);
    const rows = planRows(its, { workouts, library, unit, target, close: findPRProximity(buildProximityCandidates(its, workouts)) });
    // The steps are on the phone before the gym's signal is all there is.
    prepareGuides(rows.map(r => r.name));
    const startCall = session ? `startProgramSession('${arg}')` : notice ? `applyProgramWeekAndStart('${arg}')` : `startWorkout('${arg}')`;
    return `
        ${titleHtml(nameOf(template), [sizeLine(its, workouts, { asUsual: !just }), just ? 'changed just for today' : '', target?.label ? `${lower(target.label)} targets` : ''].filter(Boolean).join(', '))}
        ${pictureHtml(rows[0]?.name)}
        ${rowsHtml(rows, template.id)}
        ${buttonsHtml([{ label: 'Start', call: startCall, primary: true }, { label: 'Change', call: about.inOrder ? 'openOrderMenu()' : `openHomeChange('${escapeJsArg(template.id)}')`, small: true }])}`;
}

/** After: the same list, with what was done. */
function didHtml({ workouts, day, today, inOrder }) {
    const w = day.did;
    const { unit } = facts(workouts);
    const records = new Set(PRTracker.getRecentPRs(50).filter(pr => pr.date === today).map(pr => pr.exercise.trim().toLowerCase()));
    const sets = setsIn(w);
    const mins = Math.round((w.totalDuration || 0) / 60);
    return `
        ${titleHtml(`${w.workoutType || 'Workout'} is done`, [`${sets} set${sets === 1 ? '' : 's'}`, mins ? `${mins} min` : ''].filter(Boolean).join(', '))}
        ${rowsHtml(resultRows(w, { workouts, unit, records }))}
        ${buttonsHtml([{ label: 'See the workout', call: `viewWorkout('${escapeJsArg(w.id)}')` }])}
        <button type="button" class="home-link" onclick="${inOrder ? 'orderDoDifferent()' : "navigateTo('workout-selector')"}">Do another workout</button>`;
}

/** A day off, or a day whose workout was done earlier in the week. */
function restHtml({ workouts, day, inOrder }) {
    const about = facts(workouts);
    const up = exerciseTrends(about).filter(t => t.kind === 'up').sort((a, b) => b.delta - a.delta).slice(0, 3)
        .map(t => ({ name: t.name, line: `up ${t.delta} ${unitLabel(about.unit)}`, tone: 'up' }));
    const line = day.kind === 'done' ? 'You already did today’s workout this week.' : 'Muscles grow while you rest.';
    return `
        ${titleHtml('Rest day', line)}
        ${missedHtml(day)}
        ${up.length ? `<h2 class="home-sub">Going up this month, estimated max</h2>${rowsHtml(up)}` : ''}
        ${buttonsHtml([{ label: 'Train anyway', call: inOrder?.kind === 'rest' ? 'orderTrainAnyway()' : "navigateTo('workout-selector')" }])}`;
}

/** A day in their own week with nothing on it: the easiest place to add to it. */
function openHtml({ day }) {
    const today = new Date(`${AppState.getTodayDateString()}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });
    return `
        ${titleHtml(`${today} is open`, `Do something and you can keep it for every ${today}. Or take the day off.`)}
        ${missedHtml(day)}
        ${buttonsHtml([
        { label: 'Start empty, add as I go', call: 'startFreestyleWorkout()', primary: true }, { label: 'Choose a workout', call: "navigateTo('workout-selector')" }])}`;
}

/** The first few workouts, with no plan and no days set: what to do next, or null for everyone else. */
async function startingOut({ day, workouts }) {
    if (day.kind !== 'open' || day.did || planTemplateIds(AppState._weekPlan).length || workouts.filter(w => w.completedAt && !w.cancelledAt).length > 5) return null;
    try {
        return { picks: await (await import('./ready-workouts-ui.js')).nextReadyWorkouts() };
    } catch (e) {
        debugLog('dashboard: no workouts to offer', e);
        return null;
    }
}

/** They came back. An empty workout was the main button here, whatever they'd done the first time. */
function startingHtml({ start: { picks } }) {
    return `
        ${picks ? titleHtml('What’s next?', picks.length ? 'These suit today, after what you did last.' : '') : titleHtml('A good day to rest', 'You trained everything yesterday. Muscles grow while you rest.')}
        ${picksHtml(picks || [])}
        <button type="button" class="home-link" onclick="openReadyWorkouts()">See all ready-made workouts</button>
        ${buttonsHtml([
        { label: 'Make me a plan', call: "openPlanStart('home')", primary: true },
        { label: 'Start empty, add as I go', call: 'startFreestyleWorkout()' }])}`;
}

/** An earlier day's workout, offered and never moved on its own. */
const missedHtml = ({ missed }) => (missed
    ? `<div class="dash-rise">${homeRowHtml(`Do ${missed.day}’s ${nameOf(missed.template)}`, 'You haven’t done it this week', `editTemplate('${escapeJsArg(missed.template.id)}')`)}</div>` : '');

/** Under today: the next workout, one line of progress, and weight for people who weigh in. */
function underHtml({ workouts, day }, weight) {
    const about = facts(workouts);
    const progress = progressLine(exerciseTrends(about), setsByMuscle(about));
    const { next } = day;
    const change = !weight?.change ? '' : `${weight.change > 0 ? 'Up' : 'Down'} ${Math.abs(weight.change)} in 30 days`;
    return `<div class="home-under dash-rise">
        ${next ? homeRowHtml(`Next: ${nameOf(next.template)}`, next.when, `editTemplate('${escapeJsArg(next.template.id)}')`) : ''}
        ${weekIsTheirs() && planTemplateIds(AppState._weekPlan).length ? homeRowHtml('Your week', weekLine(weekNow()), 'openOwnWeek()') : ''}
        ${progress ? homeRowHtml(progress.title, progress.line, 'showProgressPage()') : ''}
        ${weight ? homeRowHtml(`${weight.now} ${weight.unit}`, change || 'Your weight', "openMetricDetail('body-weight')") : ''}
    </div>`;
}

/**
 * At most one thing that isn't today's workout, always under Start: the one
 * that would be missed most.
 */
async function extraHtml(about, plan, report) {
    return unfinishedHtml() || homeScreenRowHtml() || planDoneHtml(about.workouts, plan) || lightWeekHtml(about) || newTodayHtml(about)
        || await suggestionHtml(plan, about.workouts) || report.fresh || report.seen || setupHtml(plan);
}

/** A heavier week right after a light one: say so before Start does it. */
function lightWeekHtml({ target, weekPlan, workouts, today }) {
    const light = target?.weightPct > 0 && weekPlan ? trailingWeekLight(weekPlan, workouts, today) : null;
    return light?.light ? homeRowHtml('Last week was a light one', `You trained ${light.trained} of ${light.planned} planned days. Tap to keep this week’s weights the same.`, 'dashEaseBack()') : '';
}

/** What's different since this workout was last done; opens the plan's list. */
function newTodayHtml({ day, workouts, today }) {
    const news = day.kind === 'workout' ? newSinceLast(day.template, workouts, today) : [];
    if (!news.length) return '';
    return homeRowHtml('New today', `${news[0].title}${news.length > 1 ? `, and ${news.length - 1} more` : ''}`, 'openStays()');
}

/** The plan's weeks ran out and nothing follows them: offer to keep going. With a plan the next weeks roll on their own. */
function planDoneHtml(workouts, plan) {
    const program = AppState._activeProgram;
    const today = AppState.getTodayDateString();
    const done = !plan && program ? programCompletionForToday(program, today) : null;
    if (!done) return '';
    const stats = programBlockStats(program, workouts, PRTracker.getRecentPRs(200), today);
    const trained = stats?.planned > 0 ? `You trained ${stats.daysTrained} of ${stats.planned} planned days. ` : '';
    return `
        <div class="home-extra">
            <div class="home-extra__title">${escapeHtml(done.name)} is finished</div>
            <div class="home-extra__line">${escapeHtml(trained)}Turn on your plan so the next weeks are set up on their own.</div>
            <div class="home-extra__actions">
                <button type="button" class="btn btn-secondary btn-small" onclick="dismissProgramComplete('${escapeJsArg(done.id)}')">Not now</button>
                <button type="button" class="btn btn-secondary btn-small" onclick="dashEnablePlan()">Keep my plan going</button>
            </div>
        </div>`;
}

/** Another plan, when this one has stopped fitting. The Plan page has the whole card. */
async function suggestionHtml(plan, workouts) {
    if (!plan || plan.paused) return '';
    try {
        const { planNextWords } = await import('./plan-next-ui.js');
        const words = planNextWords({ plan, weekPlan: AppState._weekPlan, workouts, today: AppState.getTodayDateString() });
        return words ? homeRowHtml(words.title, words.line, 'openBlockPage()') : '';
    } catch (e) {
        debugLog('dashboard: plan suggestion not drawn', e);
        return '';
    }
}

/** One quiet way into a plan for someone without one. Dismissed for good. */
function setupHtml(plan) {
    if (!AppState.templates.length) return '';
    const hint = (id, text, call, dismiss) => `
        <div class="home-hint" id="${id}">
            ${homeRowHtml(text, '', call)}
            <button type="button" class="home-hint__close" onclick="${dismiss}(event)" aria-label="Dismiss"><i class="fas fa-times" aria-hidden="true"></i></button>
        </div>`;
    if (AppState._weekPlan === null && !AppState.settings?.weekPlanSetupDismissed) return hint('week-plan-setup-row', 'Plan your week, one workout per day', 'openOwnWeek()', 'dismissWeekPlanSetup');
    const ownDays = weekIsTheirs() && planTemplateIds(AppState._weekPlan).length; // they're building it themselves
    if (!plan && !ownDays && !AppState._activeProgram && !AppState.settings?.programStarterDismissed) return hint('program-starter-row', 'Get a plan built around you', "openPlanStart('home')", 'dismissProgramStarter');
    return '';
}

/** Last week was a light one: no heavier weights this week, with a way back. */
export function dashEaseBack() {
    return once('ease-back', async () => {
        const undo = await setThisWeek({ from: AppState.getTodayDateString(), weightPct: 0, label: 'Same weights', reason: 'last week was a light one', setBy: 'home' });
        renderDashboard();
        showNotification('Your weights stay the same this week', 'success', 6000, { label: 'Undo', onClick: () => { undo(); renderDashboard(); } });
    });
}

/** TP-6 c — "these weeks are done" without a plan: turn it on, right here. */
export function dashEnablePlan() {
    return once('plan-enable', async () => {
        const { enablePlanFromProgram } = await import('../features/plan.js');
        if (await enablePlanFromProgram(AppState._activeProgram || {})) {
            showNotification('Plan on — the next weeks are set up on their own', 'success', 2000);
            await renderDashboard();
        } else showNotification("Couldn't turn the plan on — try again", 'error');
    });
}

/** A workout from an earlier day that was never finished: save it or let it go. */
function unfinishedHtml() {
    const w = unfinishedWorkout(AppState.unfinishedWorkouts, AppState.getTodayDateString());
    if (!w) return '';
    const sets = loggedSets(w);
    const day = getDayName(new Date(`${w.date}T12:00:00`));
    return `
        <div class="home-extra" id="dash-unfinished">
            <div class="home-extra__title">${escapeHtml(day)}’s workout wasn’t finished</div>
            <div class="home-extra__line">${escapeHtml(w.workoutType || 'Workout')}, ${sets} ${sets === 1 ? 'set' : 'sets'} logged</div>
            <div class="home-extra__actions">
                <button type="button" class="btn btn-danger btn-small" onclick="settleUnfinished('${escapeJsArg(w.id)}', false)">Discard</button>
                <button type="button" class="btn btn-secondary btn-small" onclick="settleUnfinished('${escapeJsArg(w.id)}', true)">Save it</button>
            </div>
        </div>`;
}

/** Save an earlier day's unfinished workout with the sets that were ticked, or cancel it. */
export function settleUnfinished(id, keep) {
    return once('settle-unfinished', async () => {
        const w = (AppState.unfinishedWorkouts || []).find(x => x.id === id);
        if (!w) return;
        const change = keep ? finishedVersion(w) : { cancelledAt: new Date().toISOString() };
        const write = async (fields) => {
            const { doc, db, updateDoc } = await import('../data/firebase-config.js');
            await updateDoc(doc(db, 'users', AppState.currentUser.uid, 'workouts', id), { ...fields, lastUpdated: new Date().toISOString() });
        };
        const redraw = async () => {
            const { historyChanged } = await import('../data/data-manager.js');
            await historyChanged(AppState);
            await renderDashboard();
        };
        try {
            await write(change);
            if (keep) await PRTracker.processWorkoutForPRs({ ...w, ...change });
        } catch (e) {
            console.error('❌ Settling an unfinished workout failed:', e);
            showNotification("Couldn't save that — try again", 'error');
            return;
        }
        showNotification(keep ? 'Workout saved' : 'Workout discarded', 'success', null, keep ? null : {
            label: 'Undo',
            onClick: () => write({ cancelledAt: null }).then(redraw).catch((e) => {
                console.error('❌ Bringing back an unfinished workout failed:', e);
                showNotification("Couldn't bring it back — try again", 'error');
            }),
        });
        await redraw();
    });
}
if (typeof window !== 'undefined') {
    window.settleUnfinished = settleUnfinished;
    window.dashEnablePlan = dashEnablePlan;
}

/** Dismiss the week-plan setup hint forever (quiet, no confirm). */
export function dismissWeekPlanSetup(event) {
    event?.stopPropagation?.();
    document.getElementById('week-plan-setup-row')?.remove();
    import('./settings-ui.js').then(m => m.updateSetting('weekPlanSetupDismissed', true)).catch(() => {});
}
if (typeof window !== 'undefined') {
    window.dismissWeekPlanSetup = dismissWeekPlanSetup;
}

/** Dismiss the program starter hint forever (quiet, no confirm). */
export function dismissProgramStarter(event) {
    event?.stopPropagation?.();
    document.getElementById('program-starter-row')?.remove();
    import('./settings-ui.js').then(m => m.updateSetting('programStarterDismissed', true)).catch(() => {});
}
if (typeof window !== 'undefined') {
    window.dismissProgramStarter = dismissProgramStarter;
    window.dashEaseBack = dashEaseBack;
}

/**
 * Build PR-proximity candidates for a template's exercises (UX-2). Uses the
 * unit-safe aggregateExerciseStats for recent bests and PRTracker for the
 * per-exercise PR (max across equipment), both normalized to the display
 * unit. Returns the array findPRProximity consumes.
 */
function buildProximityCandidates(template, allWorkouts) {
    const unit = AppState.globalUnit || 'lbs';
    const exercises = Array.isArray(template.exercises)
        ? template.exercises
        : Object.values(template.exercises || {});
    if (exercises.length === 0) return [];

    // Best PR weight per exercise (across equipment), in the display unit.
    const prByExercise = new Map();
    for (const pr of PRTracker.getRecentPRs(200)) {
        const w = convertWeight(pr.weight, pr.unit || 'lbs', unit);
        const cur = prByExercise.get(pr.exercise);
        if (!cur || w > cur.prWeight) {
            prByExercise.set(pr.exercise, { prWeight: w, equipment: pr.equipment });
        }
    }

    const candidates = [];
    for (const ex of exercises) {
        const name = ex.name || ex.machine;
        if (!name) continue;
        const pr = prByExercise.get(name);
        if (!pr) continue;
        // Recent best over the exercise's last 2 sessions (sessions are
        // date-desc since allWorkouts is), already in the display unit.
        const s = aggregateExerciseStats(allWorkouts, name, 'M');
        if (!s.sessions.length) continue;
        const recentBest = Math.max(
            ...s.sessions.slice(0, 2).flatMap(sess => sess.sets.map(x => x.weight))
        );
        candidates.push({ exercise: name, equipment: pr.equipment, unit, prWeight: pr.prWeight, recentBest });
    }
    return candidates;
}

// PF-3 — data changed behind the page (another device's workout landed in the
// background refresh, a Withings sync wrote weigh-ins): repaint in place if
// the dashboard is what's on screen.
if (typeof window !== 'undefined') {
    window.addEventListener('bigsurf:data-changed', () => {
        const section = document.getElementById('dashboard');
        if (section && !section.classList.contains('hidden')) renderDashboard();
    });
}

/** Sunday evening and Monday: the week's report card. */
async function reportCardEntry() {
    try {
        const { reportCardEntryHTML } = await import('./report-card-ui.js');
        return await reportCardEntryHTML();
    } catch {
        return { fresh: '', seen: '' };
    }
}

// ===================================================================
// EXPORTED FUNCTIONS (window-bound in main.js)
// ===================================================================

export function resumeActiveWorkout() {
    stopHomeClock();
    if (window.continueInProgressWorkout) {
        window.continueInProgressWorkout();
    } else {
        window.bottomNavTo?.('workout');
    }
}

export async function confirmCancelActiveWorkout() {
    // cancelWorkout() owns the confirm and its one sentence (UD-2).
    const cancelled = await window.cancelWorkout?.();
    if (!cancelled) return;
    stopHomeClock();
    await renderDashboard();
}

export async function startWorkoutFromHistory(workoutId) {
    try {
        const { getDoc, doc, db } = await import('../data/firebase-config.js');
        const workoutRef = doc(db, 'users', AppState.currentUser.uid, 'workouts', workoutId);
        const snap = await getDoc(workoutRef);
        if (!snap.exists()) {
            showNotification('Workout not found', 'warning');
            return;
        }
        const workout = snap.data();
        const workoutType = workout.workoutType;

        const wm = new FirebaseWorkoutManager(AppState);
        const templates = await wm.getUserWorkoutTemplates();
        const match = templates.find(t => (t.name || t.day) === workoutType);

        if (match) {
            const { selectTemplate } = await import('./template-selection.js');
            await selectTemplate(match.id || match.name, match.isDefault || false);
        } else {
            const { startWorkoutFromExercises } = await import('../workout/workout-core.js');
            if (typeof startWorkoutFromExercises === 'function') {
                await startWorkoutFromExercises(workoutType, workout.exercises);
            } else {
                showNotification(`Workout "${workoutType}" not found — pick from your list`, 'info');
                const { bottomNavTo } = await import('./navigation.js');
                bottomNavTo('workout');
            }
        }
    } catch (error) {
        console.error('❌ Error starting workout from history:', error);
        showNotification('Error starting workout', 'error');
    }
}

// ===================================================================
// HELPERS
// ===================================================================


// Pull-to-refresh (owner's gym bug log): re-pull plan/program/workout caches.
import('../utils/pull-to-refresh.js').then(({ registerPullToRefresh }) => {
    registerPullToRefresh(
        () => {
            const section = document.getElementById('dashboard');
            return !!section && !section.classList.contains('hidden');
        },
        async () => {
            AppState._weekPlan = undefined;
            AppState._activeProgram = undefined;
            await import('../features/plan.js').then(m => m.clearPlanCache()).catch(() => {});
            const { clearAllWorkoutsCache } = await import('../data/data-manager.js');
            clearAllWorkoutsCache();
            await renderDashboard();
        }
    );
}).catch(() => { /* non-critical enhancement */ });

// Progress — core/ui/progress-ui.js
//
// The library's Progress tab: sets per muscle in the last 7 days, then what's
// going up, stuck or not done lately, then goals, report card and records.
// Tapping a muscle opens its own page. The sums are in features/exercise-trends.js.

import { AppState } from '../utils/app-state.js';
import { formatDateShort, formatDuration, formatRelativeDate } from '../utils/date-helpers.js';
import { chartSparkline } from '../features/charts/chart-sparkline.js';
import { isLessCommon, labelsFor, namesDone } from '../features/exercise-taxonomy.js';
import { exerciseTrends, setsByMuscle } from '../features/exercise-trends.js';
import { loadGuideIndex, guidesLoaded } from '../features/exercise-guides.js';
import { goalName } from '../features/goal-progress.js';
import { loadEvents, loadGoals } from '../features/goals.js';
import { aggregateConditioning } from '../features/metrics/aggregators.js';
import { getRangeBounds } from '../features/metrics/range-filter.js';
import { muscleKey, muscleName } from '../features/muscle-map.js';
import { PRTracker } from '../features/pr-tracker.js';
import { shiftDay } from '../features/training-rules.js';
import { loadAllWorkouts } from '../data/data-manager.js';
import { addButtonHtml } from './add-to-workout.js';
import { exerciseGridHtml, exercisePicHtml, exerciseTileHtml } from './exercise-grid.js';
import { mainLiftsHtml } from './main-lifts-ui.js';
import { musclePicHtml } from './muscle-pictures.js';
import { convertWeight, escapeHtml, escapeJsArg, unitLabel } from './ui-helpers.js';

/** Always on the board. The smaller ones join once there's a set for them. */
const MAIN_MUSCLES = ['chest', 'shoulders', 'side-shoulders', 'rear-shoulders', 'lats', 'upper-back', 'traps', 'lower-back',
    'biceps', 'triceps', 'quads', 'hamstrings', 'calves', 'glutes', 'abs'];
const OTHER_MUSCLES = ['back', 'forearms', 'obliques', 'inner-thighs', 'outer-glutes', 'shins'];
const SHOWN = 4; // of each list, until "Show all"

const KINDS = [
    { kind: 'up', title: 'Going up', color: 'var(--success)' },
    { kind: 'stuck', title: 'Stuck', color: 'var(--warning)' },
    { kind: 'down', title: 'Going down', color: 'var(--danger)' },
    { kind: 'away', title: 'Not done lately', color: 'var(--text-muted)' },
];

const opened = new Set(); // lists shown whole

const facts = () => ({
    workouts: AppState.workouts || [], library: AppState.exerciseDatabase || [],
    today: AppState.getTodayDateString(), unit: AppState.globalUnit === 'kg' ? 'kg' : 'lbs',
});

/** The log and the pictures, if no other page has read them yet. */
async function ready() {
    const [workouts] = await Promise.all([
        AppState.workouts?.length ? null : loadAllWorkouts(AppState),
        guidesLoaded() ? null : loadGuideIndex(),
    ]);
    if (workouts) AppState.workouts = workouts;
}

// ── One exercise as a row ────────────────────────────────────────────

function trendLine(t) {
    const unit = unitLabel(AppState.globalUnit);
    if (t.kind === 'up') return `Estimated max up ${t.delta} ${unit} in 4 weeks`;
    if (t.kind === 'down') return `Estimated max down ${-t.delta} ${unit} in 4 weeks`;
    if (t.kind === 'stuck') return `Same weight ${t.run} workouts in a row`;
    return `Last done ${formatRelativeDate(t.last)}`;
}

function rowHtml(name, line, right = '') {
    return `
        <button type="button" class="ex-row" onclick="showExerciseDetail('${escapeJsArg(name)}')">
            ${exercisePicHtml(name)}
            <span class="ex-row__text"><span class="ex-row__name">${escapeHtml(name)}</span><span class="ex-row__line">${escapeHtml(line)}</span></span>
            ${right}
        </button>`;
}

const trendRow = (t, color) => rowHtml(t.name, trendLine(t),
    t.points.length > 1 ? `<span class="ex-row__spark">${chartSparkline({ points: t.points, color, width: 72, height: 32, strokeWidth: 2.5 })}</span>` : '');

/** A titled list, four long until "Show all". */
function listHtml(id, title, rows) {
    if (!rows.length) return '';
    const all = opened.has(id) || rows.length <= SHOWN + 1;
    return `
        <h3 class="prog-title">${title} <span>${rows.length}</span></h3>
        ${(all ? rows : rows.slice(0, SHOWN)).join('')}
        ${all ? '' : `<button type="button" class="btn btn-secondary btn-full" onclick="showWholeList('${id}')">Show all ${rows.length}</button>`}`;
}

const byKind = {
    up: (a, b) => b.delta - a.delta, down: (a, b) => a.delta - b.delta, stuck: (a, b) => b.run - a.run, away: (a, b) => b.times - a.times,
};

const trendLists = (trends, where) => KINDS.map(({ kind, title, color }) => listHtml(`${where}:${kind}`, title,
    trends.filter(t => t.kind === kind).sort(byKind[kind]).map(t => trendRow(t, color)))).join('');

/** "Show all 12" under a list. */
export function showWholeList(id) {
    opened.add(id);
    if (id.startsWith('all:')) drawProgress();
    else drawMuscle(id.split(':')[0]);
}

// ── The page ─────────────────────────────────────────────────────────

function boardHtml(sets) {
    const thisWeek = (m) => sets.get(m)?.at(-1) || 0;
    const muscles = [...MAIN_MUSCLES, ...OTHER_MUSCLES.filter(m => sets.has(m))];
    const missed = MAIN_MUSCLES.filter(m => !thisWeek(m)).length;
    const line = missed === MAIN_MUSCLES.length ? 'Each muscle lights up here as you train it.'
        : missed ? `${missed} muscle${missed === 1 ? '' : 's'} had no sets. Tap one for exercises.`
            : 'Every muscle got some work.';
    return `
        <h3 class="prog-title">Sets in the last 7 days</h3>
        <p class="prog-note">${line} Each exercise counts for its main muscle.</p>
        <div class="muscle-board">${muscles.map(m => `
            <button type="button" class="muscle-board__one${thisWeek(m) ? '' : ' is-empty'}" onclick="showMuscleGroupDetail('${m}')"
                    aria-label="${muscleName(m)}, ${thisWeek(m)} set${thisWeek(m) === 1 ? '' : 's'}">
                ${musclePicHtml(m)}<span class="muscle-board__name">${muscleName(m)}</span><span class="muscle-board__sets">${thisWeek(m)}</span>
            </button>`).join('')}
        </div>`;
}

/** Cardio has no muscle: its own line, and only for someone who does some. */
function cardioHtml(c) {
    if (!c?.lastDate) return '';
    const time = c.sessions && c.minutesComplete && c.minutes > 0 ? `, ${formatDuration(c.minutes * 60)}` : '';
    const line = c.sessions ? `${c.sessions} time${c.sessions === 1 ? '' : 's'} in the last 7 days${time}` : `Last done ${formatRelativeDate(c.lastDate)}`;
    return `
        <div class="ex-row ex-row--static">
            <span class="ex-row__icon"><i class="fas fa-heart-pulse" aria-hidden="true"></i></span>
            <span class="ex-row__text"><span class="ex-row__name">Cardio</span><span class="ex-row__line">${escapeHtml(line)}</span></span>
        </div>`;
}

const linkRow = (title, line, call, id = '') => `
    <button type="button" class="prog-link" onclick="${call}">
        <span class="prog-link__title">${title}</span><span class="prog-link__line"${id ? ` id="${id}"` : ''}>${escapeHtml(line)}</span>
        <i class="fas fa-chevron-right" aria-hidden="true"></i>
    </button>`;

function recordRow(pr) {
    const at = `${convertWeight(pr.weight, pr.unit || 'lbs', AppState.globalUnit)} ${unitLabel(AppState.globalUnit)}`;
    const machine = pr.equipment && pr.equipment !== 'Unknown Equipment' ? `, ${pr.equipment.split(' — ')[0].trim()}` : ''; // copy-ok: stored fallback key
    return rowHtml(pr.exercise, `${pr.reps} reps, ${formatRelativeDate(pr.date, { daysAgo: true })}${machine}`, `<span class="ex-row__value">${at}</span>`);
}

let goalLine = '';

function drawProgress() {
    const container = document.getElementById('progress-content');
    if (!container) return;
    const about = facts();
    container.innerHTML = `
        ${boardHtml(setsByMuscle(about))}
        ${cardioHtml(aggregateConditioning(about.workouts, getRangeBounds('W')))}
        ${mainLiftsHtml(about.workouts)}
        ${trendLists(exerciseTrends(about), 'all')}
        <h3 class="prog-title">Goals and records</h3>
        ${linkRow('Goals', goalLine, 'openGoalsPage()', 'progress-goal-line')}
        ${linkRow('Report card', 'Your week, every Sunday', 'openReportCard()')}
        ${listHtml('all:records', 'Records', PRTracker.getRecentPRs(15).map(recordRow))}`;
}

export async function renderProgressPage() {
    const container = document.getElementById('progress-content');
    if (!container) return;
    if (!container.childElementCount) container.innerHTML = '<div class="skeleton skeleton-card"></div>';
    await Promise.all([ready(), PRTracker.loadPRData()]);
    drawProgress();
    try {
        const [goals, events] = await Promise.all([loadGoals(), loadEvents()]);
        const active = goals.filter(g => g.status === 'active');
        goalLine = active.length === 1 ? goalName(active[0], { events }) : active.length ? `${active.length} going` : 'Set one';
        const line = document.getElementById('progress-goal-line');
        if (line) line.textContent = goalLine;
    } catch { /* offline: the row still opens the page */ }
}

// ── One muscle ───────────────────────────────────────────────────────

function drawMuscle(muscle) {
    const container = document.getElementById('muscle-group-detail-content');
    if (!container || !muscle) return;
    const about = facts();
    const weeks = setsByMuscle(about).get(muscle) || new Array(8).fill(0);
    const most = Math.max(1, ...weeks);
    const mine = exerciseTrends(about).filter(t => t.muscle === muscle);
    const steady = mine.filter(t => !t.kind);

    const names = namesDone(about.workouts);
    const isDone = new Set(mine.map(t => t.name.toLowerCase()));
    const fresh = about.library
        .filter(ex => ex.name && !isDone.has(ex.name.toLowerCase()) && !isLessCommon(ex, names) && muscleKey(ex.name, labelsFor(ex).bodyPart) === muscle)
        .slice(0, 4);

    container.innerHTML = `
        <div class="page-header page-header--detail">
            <button class="page-header__back" onclick="navigateBack()" aria-label="Back"><i class="fas fa-chevron-left"></i></button>
            <div class="d-header-info"><div class="d-title">${muscleName(muscle)}</div></div>
            <div class="muscle-page__pic">${musclePicHtml(muscle)}</div>
        </div>
        <div class="d-content muscle-page">
            <h3 class="prog-title">Sets each week</h3>
            ${weeks.some(Boolean) ? `
            <div class="week-bars" role="img" aria-label="Sets each week, oldest first: ${weeks.join(', ')}">
                ${weeks.map((n, i) => `<div class="week-bars__one${i === weeks.length - 1 ? ' is-now' : ''}"><span>${n}</span><div style="height:${Math.max(2, Math.round((n / most) * 76))}px"></div></div>`).join('')}
            </div>
            <div class="week-bars__ends"><span>${formatDateShort(shiftDay(about.today, -55))}</span><span>Last 7 days</span></div>` : '<p class="prog-note">No sets in the last 8 weeks.</p>'}
            ${trendLists(mine, muscle)}
            ${listHtml(`${muscle}:others`, mine.length > steady.length ? 'Others you’ve done' : 'Ones you’ve done', steady.map(t => rowHtml(t.name, `Last done ${formatDateShort(t.last)}`)))}
            ${fresh.length ? `
                <h3 class="prog-title">More to try</h3>
                ${exerciseGridHtml(fresh.map(ex => exerciseTileHtml(ex.name, { attrs: `onclick="showExerciseDetail('${escapeJsArg(ex.name)}', 'how')"`, corner: addButtonHtml(ex.name) })))}` : ''}
            <button type="button" class="btn btn-secondary btn-full muscle-page__all" onclick="showMuscleExercises('${muscle}')">See every exercise for this muscle</button>
        </div>`;
}

export async function renderMusclePage(muscle) {
    await ready();
    drawMuscle(muscle);
}

window.showWholeList = showWholeList;

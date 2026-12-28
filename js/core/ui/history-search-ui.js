// Find an exercise in the log — core/ui/history-search-ui.js, #history-search-section
//
// "When did I last do this, and at what weight?" The best match large, with the
// last time beside it, then every time before. A muscle shows its exercises, and
// a workout's name shows those workouts. Words and matching: features/history-view.js.

import { AppState } from '../utils/app-state.js';
import { formatDateShort } from '../utils/date-helpers.js';
import { exerciseLog, findExercises, setsLine } from '../features/history-view.js';
import { guideNameMatches, guidesLoaded, loadGuideIndex } from '../features/exercise-guides.js';
import { topOf } from '../features/home-day.js';
import { exerciseGridHtml, exerciseTileHtml } from './exercise-grid.js';
import { navigateTo } from './navigation.js';
import { escapeAttr, escapeHtml, escapeJsArg, unitLabel } from './ui-helpers.js';

const TILES = 24;
const TIMES = 8;
const OTHERS = 8;

let picked = ''; // an exercise tapped among the matches
let allTimes = false;

const unit = () => AppState.globalUnit || 'lbs';
const input = () => document.getElementById('history-find-input');

export function openHistorySearch() {
    if (input()) input().value = '';
    picked = '';
    allTimes = false;
    navigateTo('history-search');
    draw();
    input()?.focus({ preventScroll: true });
    if (!guidesLoaded()) loadGuideIndex().then((ok) => { if (ok) draw(); }).catch(() => { /* the pictures are an extra */ });
}

/** "10 reps", or "145 lb" when there was a load. */
const loadOf = (top) => (top.load ? `${top.load} ${unitLabel(unit())}` : `${top.reps} rep${top.reps === 1 ? '' : 's'}`);

function tileHtml(entry) {
    const { workout, ex } = entry.times[0];
    return exerciseTileHtml(entry.name, {
        line: `${loadOf(topOf(ex, unit()))}, ${formatDateShort(workout.date)}`,
        attrs: `onclick="pickInHistory('${escapeJsArg(entry.name)}')"`,
    });
}

function timeRowHtml({ workout, ex }, namesMachine) {
    return `
        <button type="button" class="row-card row-card--flat history-workout" onclick="viewWorkout('${escapeJsArg(workout.docId || workout.id)}')">
            <span class="row-card__content">
                <span class="row-card__title">${escapeHtml(formatDateShort(workout.date))}</span>
                <span class="row-card__subtitle">${escapeHtml([setsLine(ex, unit()), namesMachine ? ex.equipment : ''].filter(Boolean).join(', '))}</span>
            </span>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>`;
}

function exerciseHtml(entry, others) {
    const { workout, ex } = entry.times[0];
    const top = topOf(ex, unit());
    const several = new Set(entry.times.map((t) => t.ex.equipmentId || t.ex.equipment || '')).size > 1;
    const shown = allTimes ? entry.times : entry.times.slice(0, TIMES);
    const open = `onclick="showExerciseDetail('${escapeJsArg(entry.name)}')"`;
    return `
        ${others.length ? `<div class="find-others">${others.slice(0, OTHERS).map((e) => `<button type="button" class="chip" onclick="pickInHistory('${escapeJsArg(e.name)}')">${escapeHtml(e.name)}</button>`).join('')}</div>` : ''}
        <div class="find-top">
            ${exerciseTileHtml(entry.name, { attrs: `${open} aria-label="${escapeAttr(entry.name)}"` })}
            <div>
                <h2 class="find-top__name">${escapeHtml(entry.name)}, last time</h2>
                <p class="find-top__weight">${escapeHtml(loadOf(top))}</p>
                <p class="find-top__when">${escapeHtml([top.load ? `${top.reps} rep${top.reps === 1 ? '' : 's'}` : '', formatDateShort(workout.date)].filter(Boolean).join(', '))}</p>
            </div>
        </div>
        ${shown.map((t) => timeRowHtml(t, several)).join('')}
        ${shown.length < entry.times.length ? `<button type="button" class="btn btn-secondary btn-block" onclick="showAllInHistory()">Show all ${entry.times.length} times</button>` : ''}
        <button type="button" class="btn btn-secondary btn-block" ${open}>See its progress</button>`;
}

const none = (title, hint) => `<div class="empty-state-compact"><p>${title}</p><p class="empty-state-hint">${hint}</p></div>`;

function draw() {
    const el = document.getElementById('history-find-results');
    if (!el) return;
    const wh = window.workoutHistory;
    const workouts = wh?.allWorkouts() || [];
    const query = (input()?.value || '').trim();
    const log = exerciseLog(workouts, AppState.exerciseDatabase || []);
    if (!log.length) {
        el.innerHTML = none('Nothing logged yet', 'Every exercise you do shows up here, with the weight you used.');
        return;
    }
    const { found, byMuscle } = findExercises(log, query, guideNameMatches);
    const one = picked && log.find((e) => e.name === picked);
    if (one) {
        el.innerHTML = exerciseHtml(one, found.length > 1 && query ? found.filter((e) => e !== one) : []);
        return;
    }
    const named = query ? workouts.filter((w) => wh.resolveWorkoutDisplayName(w).toLowerCase().includes(query.toLowerCase())).slice(0, TIMES) : [];
    const workoutsHtml = named.length ? `<h3 class="history-week">Workouts</h3>${named.map((w) => wh.workoutRowHtml(w)).join('')}` : '';
    if (!found.length) {
        el.innerHTML = workoutsHtml || none('No exercises match', 'Try another name for it, or a muscle.');
        return;
    }
    // Half a name that fits several exercises is a choice, not an answer.
    const sure = found.length === 1 || found[0].name.toLowerCase().startsWith(query.toLowerCase());
    el.innerHTML = !query || byMuscle || !sure
        ? exerciseGridHtml(found.slice(0, TILES).map(tileHtml)) + workoutsHtml
        : exerciseHtml(found[0], found.slice(1)) + workoutsHtml;
}

export function findInHistory() {
    picked = '';
    allTimes = false;
    draw();
}

export function pickInHistory(name) {
    picked = name;
    allTimes = false;
    draw();
    document.querySelector('#history-search-section .content-section-body')?.scrollTo?.(0, 0);
}

export function showAllInHistory() {
    allTimes = true;
    draw();
}

if (typeof window !== 'undefined') {
    window.openHistorySearch = openHistorySearch;
    window.findInHistory = findInHistory;
    window.pickInHistory = pickInHistory;
    window.showAllInHistory = showAllInHistory;
}

if (typeof document !== 'undefined') {
    // Workout rows here carry the same data-action as History's.
    document.addEventListener('click', (e) => {
        if (e.target.closest?.('#history-find-results [data-action]')) window.workoutHistory?._actionHandler?.(e);
    });
}

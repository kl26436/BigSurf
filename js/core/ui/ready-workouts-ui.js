// The ready-made workouts: pick a body part, how hard, how long and with what.
// What's in them comes from features/ready-workouts.js; opening one shows the
// same page as a saved workout (template-selection.js), where it can be changed
// before it's started or saved.

import { AppState } from '../utils/app-state.js';
import { debugLog } from '../utils/config.js';
import { escapeAttr, escapeHtml, escapeJsArg } from './ui-helpers.js';
import { workoutCardHTML, workoutGroupHTML } from './workout-card.js';
import { musclePicHtml } from './muscle-pictures.js';
import { pickingFor } from './own-week-ui.js';
import { loadGuideIndex } from '../features/exercise-guides.js';
import { rowName, standIns } from '../features/exercise-pool.js';
import { addDaysTo } from '../features/plan-days.js';
import { avoidFor, poolFor } from '../features/plan-pool.js';
import { answersFrom } from '../features/program-catalog.js';
import { toldLevel } from '../features/plan-start.js';
import { GEAR, LEVELS, MINUTES, PARTS, loggedRows, readyList, readyPool, readyWorkout, trainsEverything } from '../features/ready-workouts.js';
import { currentWeekPlan } from '../features/week-plan.js';
import { workoutsList } from '../features/workouts-list.js';
import { normalizeExercisesToArray } from '../utils/template-helpers.js';

let _pick = null;  // { part, level, minutes, gear }
let _ctx = null;

/** Everything a pick depends on: what's at their gym, what hurts, what they know, and the days around today. */
async function loadContext() {
    const [{ loadGear }, { loadPlan }, { loadPainNotes }, { loadAllWorkouts }] = await Promise.all([
        import('./plan-changes-ui.js'), import('../features/plan.js'), import('../features/pain-notes.js'), import('../data/data-manager.js'),
    ]);
    const quiet = (what, p) => p.catch((e) => { debugLog(`ready-made: no ${what}`, e); return null; });
    const [gear, plan, notes, workouts] = await Promise.all([
        loadGear(), quiet('plan', loadPlan()), quiet('pain notes', loadPainNotes()), quiet('history', loadAllWorkouts(AppState)),
    ]);
    if (AppState._weekPlan === undefined) await quiet('week plan', import('../features/week-plan.js').then(m => m.loadWeekPlan()));
    const settings = AppState.settings || {};
    const library = AppState.exerciseDatabase || [];
    const today = AppState.getTodayDateString();
    const { pool: mine } = poolFor({ ...gear, library, workouts: workouts || [], plan }, { today });
    const known = answersFrom(settings, plan);
    return {
        library, today, mine, workouts: workouts || [], known, told: toldLevel(settings, plan),
        avoid: { ...avoidFor({ plan, notes, settings }), likely: true, sure: true },
        maxLearn: known.experience === 'new' ? 2 : 3,
        days: daysAround(workouts || [], today),
    };
}

/** The exercises trained today and yesterday, and the ones planned for tomorrow. */
function daysAround(workouts, today) {
    const templates = AppState.workoutPlans || [];
    const trained = (date) => workouts.filter(w => w?.date === date && w.completedAt && !w.cancelledAt).flatMap(loggedRows);
    const tomorrow = addDaysTo(today, 1);
    const planned = workoutsList({ templates, workouts, weekPlan: currentWeekPlan({ workouts, templates, today }), today })
        .comingUp.find(x => x.date === tomorrow)?.template;
    return { today: trained(today), yesterday: trained(addDaysTo(today, -1)), tomorrow: normalizeExercisesToArray(planned?.exercises) };
}

const poolOf = (gear, ctx) => readyPool(gear, ctx);

function firstPick({ known, told, workouts }) {
    const isNew = told ? known.experience === 'new' : !workouts.some(w => w?.completedAt && !w.cancelledAt);
    const time = known.minutes ? [...MINUTES].reverse().find(m => m <= known.minutes) || MINUTES[0] : 45;
    return { part: '', level: isNew ? 'easy' : 'medium', minutes: time, gear: 'gym' };
}

// ── The page ─────────────────────────────────────────────────────────

/** @param {{keep?: boolean}} [opts] - keep: coming back from one of them, so the choices stay */
export async function renderReadyWorkouts({ keep = false } = {}) {
    const container = document.getElementById('ready-workouts-content');
    if (!container) return;
    if (!keep || !_pick) {
        _pick = null;
        container.innerHTML = '<div class="skeleton skeleton-card"></div>';
    }
    // Opened from a day in their week: it's for that day.
    const forDay = pickingFor();
    const title = document.getElementById('ready-workouts-title');
    if (title) title.textContent = forDay ? `For ${forDay.label}` : 'Ready-made workouts';
    try {
        _ctx = await loadContext();
        _pick = _pick || { ...firstPick(_ctx), ...(forDay?.part ? { part: forDay.part } : {}) };
        draw();
        if (await loadGuideIndex()) draw();
    } catch (e) {
        console.error('❌ Ready-made workouts failed:', e);
        container.innerHTML = `<div class="empty-state">
            <div class="empty-state-title">Couldn't load the workouts</div>
            <div class="empty-state-description">Check your connection and try again.</div>
        </div>`;
    }
}

function partsHTML() {
    const one = (value, label, pic) => {
        const on = _pick.part === value;
        return `<button type="button" class="muscle-pick${on ? ' active' : ''}" aria-pressed="${on}" onclick="readyPick('part', '${value}')">${pic}${label}</button>`;
    };
    const word = (w) => `<span class="muscle-pic muscle-pic--word">${w}</span>`;
    return one('', 'Everything', word('All')) + PARTS.map(p => one(p, p, p === 'Full body' ? word('Full') : musclePicHtml(p === 'Glutes' ? 'glutes' : p))).join('');
}

const selectHTML = (key, label, options) => `
    <select class="field-input" aria-label="${label}" onchange="readyPick('${key}', this.value)">
        ${options.map(([v, text]) => `<option value="${v}"${v === _pick[key] ? ' selected' : ''}>${text}</option>`).join('')}
    </select>`;

const namesLine = (rows) => {
    const names = rows.map(rowName);
    return names.length > 3 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(', ');
};

const openJs = (w) => `openReadyWorkout('${escapeJsArg(w.id)}', '${w.level}', ${w.asked || w.minutes}, '${w.gear}')`;

function draw() {
    const container = document.getElementById('ready-workouts-content');
    if (!container || !_pick) return;
    const scrolled = container.querySelector('.muscle-row')?.scrollLeft || 0;
    const forDay = pickingFor(); // then what was trained today says nothing
    const found = readyList({ ..._pick, pool: poolOf(_pick.gear, _ctx), avoid: _ctx.avoid, days: forDay ? {} : _ctx.days, library: _ctx.library });
    const card = (w) => workoutCardHTML(w.name, namesLine(w.rows), { right: `${w.minutes} min`, note: w.fit.line, onclick: escapeAttr(openJs({ ...w, asked: _pick.minutes })) });
    const good = found.filter(w => !w.fit.bad);
    const other = found.filter(w => w.fit.bad);
    let list;
    if (!found.length) {
        list = `<div class="empty-state"><div class="empty-state-title">Nothing for ${escapeHtml(_pick.part.toLowerCase() || 'this')} with this gear</div><div class="empty-state-description">Try another level or other gear.</div></div>`;
    } else if (_pick.part || forDay) {
        list = workoutGroupHTML('', found.map(card));
    } else {
        list = workoutGroupHTML('Good for today', good.map(card)) + workoutGroupHTML(good.length ? 'Better another day' : '', other.map(card));
    }
    container.innerHTML = `
        <div class="muscle-row" role="group" aria-label="Body part">${partsHTML()}</div>
        <div class="segmented ready-level" role="group" aria-label="How hard">${LEVELS.map(l => `
            <button type="button" class="${l.key === _pick.level ? 'active' : ''}" aria-pressed="${l.key === _pick.level}" onclick="readyPick('level', '${l.key}')">${l.label}</button>`).join('')}
        </div>
        <p class="ready-what">${LEVELS.find(l => l.key === _pick.level).what}</p>
        <div class="ready-selects">
            ${selectHTML('minutes', 'How long', MINUTES.map(m => [m, `${m} minutes`]))}
            ${selectHTML('gear', 'What you have', GEAR)}
        </div>
        ${list}`;
    container.querySelector('.muscle-row').scrollLeft = scrolled;
}

export function readyPick(key, value) {
    if (!_pick) return;
    _pick = { ..._pick, [key]: key === 'minutes' ? Number(value) : value };
    draw();
}

// ── One of them ──────────────────────────────────────────────────────

/** Open one on the workout page. */
export async function openReady(id, level, minutes, gear) {
    _ctx = _ctx?.today === AppState.getTodayDateString() ? _ctx : await loadContext();
    const ctx = _ctx;
    const at = (lv) => readyWorkout(id, { level: lv, minutes, gear, pool: poolOf(gear, ctx), avoid: ctx.avoid });
    const w = at(level);
    const page = await import('./template-selection.js');
    if (!w) { page.showWorkoutSelector(); return; }
    page.showReadyWorkout({
        id, name: w.name, level: w.level, gear, rows: w.rows,
        levels: LEVELS.map(l => ({ key: l.key, label: l.label, there: Boolean(at(l.key)) })),
        rowsAt: (lv) => at(lv)?.rows || null,
    });
}

/**
 * Up to four to use instead of a row: the same movement, at this gym, nothing
 * that hurts, nothing that feels like the rest of the workout.
 * @param {Array} rows
 * @param {number} index
 * @param {{gear?: string, level?: string}} [ready] - a ready-made workout keeps to its gear and level
 */
export async function similarFor(rows, index, { gear = 'gym', level = null } = {}) {
    const ctx = await loadContext();
    const others = rows.filter((_, i) => i !== index);
    const found = standIns(rows[index], poolOf(gear, ctx), {
        usedNames: others.map(rowName), unlike: others, avoid: ctx.avoid, today: ctx.today, library: ctx.library, newExercise: true, extras: 'last',
        maxLearn: LEVELS.find(l => l.key === level)?.learn || ctx.maxLearn,
    });
    return found.filter((o, i) => found.findIndex(x => x.name === o.name) === i).slice(0, 4);
}

/**
 * Two to start with, for someone new: one at a gym, one with only dumbbells.
 * @returns {Promise<Array<{name: string, line: string, minutes: number, open: string}>>} open: an onclick
 */
export async function firstWorkouts() {
    const ctx = await loadContext();
    return [['gym', 45], ['dumbbells', 30]].map(([gear, minutes]) => {
        const w = readyWorkout('full', { level: 'easy', minutes, gear, pool: poolOf(gear, ctx), avoid: ctx.avoid });
        return w && { name: gear === 'gym' ? w.name : `${w.name}, dumbbells only`, line: namesLine(w.rows), minutes: w.minutes, open: openJs({ ...w, asked: minutes }) };
    }).filter(Boolean);
}

/**
 * Up to two ready-made workouts that suit today, for someone without a plan who
 * has only trained a few times. As hard as their last one.
 * @returns {Promise<Array|null>} null: they trained everything yesterday, so rest
 */
export async function nextReadyWorkouts() {
    const ctx = await loadContext();
    // Two or three sets of everything is little for each muscle, but nobody new does the whole body two days running.
    if (trainsEverything(ctx.days.yesterday, ctx.library)) return null;
    const last = [...ctx.workouts].filter(w => w?.completedAt && !w.cancelledAt).sort((a, b) => String(b.completedAt).localeCompare(String(a.completedAt)))[0];
    const level = LEVELS.find(l => String(last?.workoutType || '').startsWith(`${l.label} `))?.key || firstPick(ctx).level;
    const found = readyList({ level, minutes: 45, pool: poolOf('gym', ctx), avoid: ctx.avoid, days: ctx.days, library: ctx.library }).filter(w => !w.fit.bad);
    return found.sort((a, b) => (b.id === 'full') - (a.id === 'full')).slice(0, 2)
        .map(w => ({ name: w.name, line: namesLine(w.rows), minutes: w.minutes, level: LEVELS.find(l => l.key === w.level).label, open: openJs({ ...w, asked: 45 }) }));
}

if (typeof window !== 'undefined') window.readyPick = readyPick;

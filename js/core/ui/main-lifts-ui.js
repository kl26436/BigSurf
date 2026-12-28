// The main lifts, on the Progress page: "is it working?" in one look.

import { AppState } from '../utils/app-state.js';
import { Config, debugLog } from '../utils/config.js';
import { chartSparkline } from '../features/charts/chart-sparkline.js';
import { liftBadge, weeklyE1rmSeries } from '../features/home-model.js';
import { capitalize } from '../features/metrics/aggregators.js';
import { describeStuck } from '../features/plain-language.js';
import { weightIncrement } from '../features/progression.js';
import { buildScoreboard } from '../features/progress-scoreboard.js';
import { escapeAttr, escapeHtml, escapeJsArg, formatSet, unitLabel } from './ui-helpers.js';

const TREND_WORDS = {
    up: 'Up', down: 'Down', flat: 'Holding', new: 'New this month', idle: 'Not trained in 4 weeks',
};
const LIFT_TONE_COLOR = {
    up: 'var(--success)', stuck: 'var(--warning)', down: 'var(--danger)', flat: 'var(--text-muted)', new: 'var(--primary)',
};

/**
 * Best estimated max per main lift, this 4 weeks against the 4 before
 * (progress-scoreboard.js, which the coach and the weekly review quote too).
 * The first lift spans both columns; each has its change, or Stuck, and six weeks as a line.
 */
export function mainLiftsHtml(allWorkouts) {
    const unit = AppState.globalUnit || 'lbs';
    const today = AppState.getTodayDateString();
    let sb;
    try {
        const plates = unit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs;
        const templates = AppState.workoutPlans || [];
        sb = buildScoreboard({
            workouts: allWorkouts,
            templates,
            unit,
            today,
            config: { patternTarget: Config.PATTERN_TARGET_SETS, mrv: Config.VOLUME_MRV, increment: weightIncrement(unit, plates) },
            library: AppState.exerciseDatabase || [],
        });
    } catch (e) {
        debugLog('scoreboard failed', e);
        return '';
    }

    const trended = sb.primaries.filter(p => p.trend === 'up' || p.trend === 'flat' || p.trend === 'down');
    const up = trended.filter(p => p.trend === 'up').length;
    const meta = trended.length
        ? `<span class="sec-head__meta dash-lifts__meta">${up} of ${trended.length} up · 4 weeks</span>`
        : '';
    const head = `
        <div class="sec-head sec-head--compact dash-lifts__head">
            <h3>Main lifts</h3>
            ${meta}
            <a onclick="openPrimaryLiftsSheet()">Edit</a>
        </div>`;

    if (!sb.primaries.length) {
        return `<div class="dash-lifts">${head}
            <div class="dash-lifts__empty">
                    <b>No main-lift trend yet</b>
                    Log your compound lifts for a few weeks and the 4-week trend shows up here.
            </div></div>`;
    }

    // The "N of M up" count rides the head; a warning headline (a lift down
    // two windows running, a pattern under target) or "still building" says
    // itself under it.
    const note = sb.headlineKind !== 'up' && sb.headline
        ? `<div class="dash-lifts__note dash-lifts__note--${sb.headlineKind}">${escapeHtml(sb.headline)}</div>`
        : '';

    const tiles = sb.primaries.map((p, i) => {
        const trend = p.trend || 'idle';
        const badge = liftBadge(p);
        const value = p.e1rmNow ?? p.e1rmPrev;
        const valueStr = value != null ? `${value} ${unitLabel(unit)}` : '—';
        const wide = i === 0;
        const series = weeklyE1rmSeries(allWorkouts, p, unit, today, 6);
        const spark = series.length >= 2
            ? chartSparkline({
                points: series.map((y, x) => ({ x, y })), color: LIFT_TONE_COLOR[badge.tone],
                width: wide ? 120 : 52, height: 20, strokeWidth: 1.75, dot: true,
            })
            : '';
        const hint = p.rung > 0
            ? capitalize(describeStuck({ rung: p.rung }).split(' — ').pop())
            // AP-22 — effort climbing at the same load: a leading fatigue sign.
            : (p.fatigue ? 'Effort rising at the same weight' : '');
        const repPR = p.repPR
            ? `<div class="dash-lift__rep">Rep PR ${formatSet({ reps: p.repPR.reps, weight: p.repPR.weight, originalUnit: unit }, unit, { effort: false })}</div>`
            : '';
        const valueHTML = value != null
            ? `${value}<span class="dash-lift__unit">${unitLabel(unit)}</span>`
            : '—';
        return `
            <div class="dash-lift${wide ? ' dash-lift--wide' : ''}${p.rung > 0 ? ' dash-lift--stuck' : ''}" onclick="showExerciseDetail('${escapeJsArg(p.name)}')" role="button" tabindex="0"
                 aria-label="${escapeAttr(`${p.name}: ${p.rung > 0 ? 'Stuck' : TREND_WORDS[trend]}, estimated max ${valueStr}`)}">
                <div class="dash-lift__top">
                    <span class="dash-lift__name">${escapeHtml(p.name)}</span>
                    <span class="dash-lift__badge dash-lift__badge--${badge.tone}">${badge.text}</span>
                </div>
                <div class="dash-lift__bottom">
                    <span class="dash-lift__value">${valueHTML}</span>
                    ${spark}
                </div>
                ${hint ? `<div class="dash-lift__hint">${escapeHtml(hint)}</div>` : ''}
                ${repPR}
            </div>`;
    }).join('');

    return `
        <div class="dash-lifts">
            ${head}
            <div class="dash-lifts__note">Your estimated max for each, worked out from your sets</div>
            ${note}
            <div class="dash-lifts__grid">${tiles}</div>
        </div>`;
}

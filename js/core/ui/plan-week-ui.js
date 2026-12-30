// The Plan page's week: bars to pick one, its days, and the row a day gets
// (the days of a plan in order use the same row). What it says is worked out in
// features/plan-week.js.

import { escapeHtml, escapeAttr, escapeJsArg, unitLabel } from './ui-helpers.js';
import { workoutTypePicHtml } from './workout-type-picture.js';
import { DAY_LABELS } from '../features/week-plan.js';
import { weekBars, weekSays, weekDays, templateType } from '../features/plan-week.js';

/** One bar per week. The one on screen is filled; tapping another shows it. */
export function weekBarsHTML(weeks, picked) {
    if (weeks.length < 2) return '';
    return `<div class="plan-bars" role="group" aria-label="Your weeks">${weekBars(weeks).map(b => `
        <button type="button" class="plan-bar${b.past ? ' plan-bar--past' : ''}" aria-pressed="${b.index === picked}" aria-label="${escapeAttr(b.says)}" onclick="planShowWeek(${b.index})">
            <span class="plan-bar__room"><span class="plan-bar__fill" style="height: ${b.height}%"></span></span>
            <span class="plan-bar__label">${escapeHtml(b.label)}</span>
        </button>`).join('')}</div>`;
}

/** Brings the bar on screen into view, with the one before it showing when there is one. */
export function showBar(root) {
    const strip = root?.querySelector('.plan-bars');
    const bar = strip?.querySelector('[aria-pressed="true"]');
    if (!bar) return;
    const from = (bar.previousElementSibling || bar).offsetLeft - strip.offsetLeft;
    const seen = bar.offsetLeft >= strip.scrollLeft && bar.offsetLeft + bar.offsetWidth <= strip.scrollLeft + strip.clientWidth;
    if (!seen || !strip.scrollLeft) strip.scrollLeft = from;
}

/**
 * A day of the plan. `type` null = no workout, so no picture and nothing to open.
 * @param {{label: string, title: string, line?: string, today?: boolean, type?: string|null, state?: 'done'|null, open?: string, start?: string, workoutId?: string|null}} d - workoutId: so the coach can mark what would change · `open` and `start` are what a tap calls
 */
export function planDayHTML({ label, title, line = '', today = false, type = null, state = null, open = '', start = '', workoutId = null }) {
    const inner = `
        <span class="plan-row__day">${escapeHtml(label)}</span>
        ${type ? workoutTypePicHtml(type) : ''}
        <span class="row-card__content"><span class="row-card__title">${escapeHtml(title)}</span>${line ? `<span class="row-card__detail">${escapeHtml(line)}</span>` : ''}</span>`;
    const cls = `row-card row-card--flat plan-row${today ? ' is-today' : ''}`;
    if (!open) return `<div class="${cls} row-card--static${type ? '' : ' plan-row--rest'}">${inner}</div>`;
    const right = start ? '' : state === 'done'
        ? '<i class="fas fa-circle-check plan-row__done" role="img" aria-label="Done"></i>'
        : '<i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>';
    return `<div class="${cls}"${workoutId ? ` data-coach-day="${escapeAttr(workoutId)}"` : ''}><button type="button" class="plan-row__open" onclick="${open}">${inner}${right}</button>${start
        ? `<button type="button" class="btn btn-primary btn-sm" onclick="${start}" aria-label="${escapeAttr(`Start ${title}`)}">Start</button>` : ''}</div>`;
}

const load = (x, unit) => [x.weight ? `${x.weight} ${unitLabel(unit)}` : '', x.reps ? `${x.weight ? 'for ' : ''}${x.reps}${x.weight ? '' : ' reps'}` : ''].filter(Boolean).join(' ');

/** The main lift of a day, with what to aim for or what was done. */
export function mainLine(cell, unit) {
    const p = cell.primary;
    if (cell.status === 'missed') return 'Missed';
    if (!p || cell.status === 'projected') return '';
    if (cell.status === 'done') return p.logged ? `${p.name}, ${load(p.logged, unit)}` : '';
    return p.target ? `${p.name}, ${load(p.target, unit)}` : p.name;
}

/**
 * The heading of a week, and its days.
 * @param {object} args
 * @param {(date: string) => string} args.placeOf - where they are that day, on a trip
 */
export function weekHeadHTML(weeks, i, { chips = [] } = {}) {
    const w = weeks[i];
    const { title, line } = weekSays(weeks, i);
    const o = w.override;
    return `
        <div class="plan-week__head">
            <h2 class="plan-week__title">${escapeHtml(title)}</h2>
            <p class="plan-week__line">${escapeHtml(line)}</p>
            ${o ? `<p class="plan-week__line">${escapeHtml([o.label, o.reason].filter(Boolean).join('. '))}</p>` : ''}
            ${chips.length ? `<div class="plan-markers">${chips.map(c => `<span class="chip chip--sm">${escapeHtml(c)}</span>`).join('')}</div>` : ''}
        </div>`;
}

export function weekDaysHTML(weeks, i, { templates = [], weekPlan = null, today, unit = 'lbs', placeOf = () => '' }) {
    const byId = new Map(templates.map(t => [t.id, t]));
    const days = weekDays(weeks[i], weekPlan, today);
    return `<div class="plan-week__days">${days.map((d) => {
        if (!d.cells.length) return planDayHTML({ label: d.label, title: d.open ? 'Nothing planned' : 'Rest', today: d.today });
        return d.cells.map(({ cell, index }) => planDayHTML({
            label: d.label, title: cell.name, today: d.today, workoutId: cell.status === 'done' ? null : cell.templateId,
            line: [cell.movedFrom && cell.status !== 'done' ? `Moved from ${DAY_LABELS[cell.movedFrom]}` : '', mainLine(cell, unit), placeOf(cell.date)].filter(Boolean).join('. '),
            type: templateType(byId.get(cell.templateId), cell.name),
            state: cell.status === 'done' ? 'done' : null,
            open: `openBlockSession(${i}, ${index})`,
            start: cell.status === 'today' ? `blockStartSession('${escapeJsArg(cell.name)}')` : '',
        })).join('');
    }).join('')}</div>`;
}

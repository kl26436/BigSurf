// The Plan page, one week at a time: how tall each week's bar is, what a week
// is called, and its seven days. Pure; ui/plan-week-ui.js draws it.

import { DAY_KEYS } from './week-plan.js';
import { workoutType } from './history-view.js';

const at = (d) => new Date(`${d}T12:00:00`);
const day = (d) => at(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const plus = (d, n) => {
    const x = at(d);
    x.setDate(x.getDate() + n);
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
};

/** How many build weeks in a row this one is: 1 is the first. */
function placeInRun(weeks, i) {
    let n = 1;
    for (let k = i - 1; k >= 0 && weeks[k].kind === weeks[i].kind && weeks[k].programId === weeks[i].programId; k--) n += 1;
    return n;
}

/** Percent of the bar's room: harder weeks are taller, a lighter one is short. */
function heightOf(weeks, i) {
    if (weeks[i].kind === 'lighter') return 42;
    if (weeks[i].kind !== 'build') return 100;
    return Math.min(100, 72 + placeInRun(weeks, i) * 9);
}

/** @returns {Array<{index, height, past, label, says}>} one bar per week */
export function weekBars(weeks) {
    return weeks.map((w, i) => ({
        index: i, height: heightOf(weeks, i), past: w.state === 'past',
        label: w.state === 'current' ? 'Now' : day(w.weekStart),
        says: `${w.state === 'current' ? 'This week' : `Week of ${day(w.weekStart)}`}, ${w.label.toLowerCase()}`,
    }));
}

/** The heading and the line under it. */
export function weekSays(weeks, i) {
    const w = weeks[i];
    const now = w.state === 'current';
    const kind = {
        lighter: 'Less weight and fewer sets, so you come back fresher.',
        push: 'The hardest one before it gets lighter.',
        peak: 'You’re close to your date, so this is where it comes together.',
        build: placeInRun(weeks, i) > 1 ? 'A little more than the week before.' : '',
    }[w.kind];
    const ahead = w.projected && !now && w.state !== 'past' ? 'Weights are set closer to it.' : '';
    return {
        title: now ? 'This week' : w.label,
        line: [`${day(w.weekStart)} to ${day(w.weekEnd)}.`, now ? `${w.label}.` : '', w.override ? '' : kind, ahead].filter(Boolean).join(' '),
    };
}

/**
 * All seven days (fewer when a week starts midweek), with the workouts on them.
 * @returns {Array<{date, label, today, open, cells: Array<{cell, index}>}>} `open`: nothing decided yet, in a week they fill in themselves
 */
export function weekDays(w, weekPlan, today) {
    const out = [];
    for (let date = w.weekStart; date <= w.weekEnd; date = plus(date, 1)) {
        const key = DAY_KEYS[(at(date).getDay() + 6) % 7];
        out.push({
            date, today: date === today,
            label: date === today ? 'Today' : at(date).toLocaleDateString('en-US', { weekday: 'short' }),
            open: Boolean(weekPlan?.byHand) && !(weekPlan.restDays || []).includes(key) && weekPlan.days?.[key] !== 'rest',
            cells: w.days.map((cell, index) => ({ cell, index })).filter(x => x.cell.date === date),
        });
    }
    return out;
}

/** Which picture a workout in the plan gets. */
export function templateType(template, name = template?.name || '') {
    const rows = Array.isArray(template?.exercises) ? template.exercises : Object.values(template?.exercises || {});
    return workoutType({ exercises: rows.map(r => ({ name: r?.machine || r?.name || '', bodyPart: r?.bodyPart })) }, { name, template });
}

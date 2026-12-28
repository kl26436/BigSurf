// Coach story — what a trainer would already know about someone before they
// speak: who they are, how they really train, and how the last months went.
//
// The coach used to get the next weight for every exercise and a list of every
// machine, but nothing about time: how long an exercise has been there, which
// workout keeps getting missed, what was tried before. So it could answer
// "what's next on bench?" and not "why does this feel stale?".
//
// Every line is worked out here from the log. The model quotes it and never
// has to count. Short on purpose: this is sent at the start of every chat.
//
// Pure. Browser only: the server's planning look-up has its own version of
// these facts (functions/plan-design.js#planOptions).

import { slotAge, mainLiftsOf } from './exercise-clock.js';
import { workoutsByWeek, missedByWorkout } from './plan-fit.js';
import { rowName } from './exercise-pool.js';
import { planTemplateIds, workoutsPerWeek, isOrderPlan } from './plan-days.js';
import { PROGRAMS, answersFrom } from './program-catalog.js';
import { openSuggestion } from './plan-suggest.js';
import { focusOn, focusWords } from './focus.js';

const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const WEEKS_BACK = 8;
/** A gap this long is worth knowing about; how far back to look for one. */
const GAP = { days: 14, within: 365 };
/** An exercise unchanged this many weeks is worth naming. */
const LONG_WEEKS = 8;
/** Fewer visits than this says nothing about going up or not. */
const ENOUGH_VISITS = 4;

const GOAL_WORDS = { muscle: 'build muscle', strength: 'get stronger', both: 'muscle and strength', health: 'feel good and stay healthy' };
const lc = (s) => String(s || '').trim().toLowerCase();
const finished = (w) => w?.date && w.completedAt && !w.cancelledAt;
const daysBetween = (a, b) => Math.round((new Date(`${String(b).slice(0, 10)}T12:00:00`) - new Date(`${String(a).slice(0, 10)}T12:00:00`)) / 86400000);
const median = (list) => { const s = [...list].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const listOf = (names, max) => names.slice(0, max).join(', ') + (names.length > max ? `, and ${names.length - max} more` : '');

function minutesOf(w) {
    const m = Number(w.totalDuration) > 0 ? Number(w.totalDuration) / 60
        : (w.startedAt ? (Date.parse(w.completedAt) - Date.parse(w.startedAt)) / 60000 : 0);
    return m >= 15 && m <= 180 ? Math.round(m) : null;      // left running overnight isn't a long workout
}

/** The plan's workouts, and its slots in order with the rest days out. */
function planOf(weekPlan, templates) {
    const slots = (isOrderPlan(weekPlan) ? weekPlan.order : DAYS.map(d => weekPlan?.days?.[d])).filter(s => s && s !== 'rest');
    return { slots, mine: planTemplateIds(weekPlan).map(id => (templates || []).find(t => t.id === id)).filter(Boolean) };
}

/**
 * Who they are and how they really train.
 * @returns {string} lines, or '' with nothing to say
 */
export function aboutThem({ settings = {}, plan = null, weekPlan = null, templates = [], workouts = [], today } = {}) {
    const done = (workouts || []).filter(w => finished(w) && w.date <= today);
    const known = answersFrom(settings, plan);
    const { slots, mine } = planOf(weekPlan, templates);
    const lines = [];
    const blank = [];

    if (known.goalAsked) lines.push(`Wants: ${GOAL_WORDS[known.goal] || known.goal}${known.date ? `, by ${known.date}` : ''}.`);
    else blank.push(settings.coachGoal ? 'what they want most (the goal in Settings is one word they picked once)' : 'what they want most');

    const first = done.map(w => w.date).sort()[0];
    if (done.length) lines.push(`Has logged ${done.length} workouts since ${first}.`);
    if (!settings.profileExperience && !settings.experienceLevel) blank.push('how experienced they are');

    const weeks = workoutsByWeek(done, today, { templates: mine, weeks: WEEKS_BACK });
    const real = median(weeks.filter(n => n > 0));
    if (real) {
        const asks = isOrderPlan(weekPlan) ? workoutsPerWeek(weekPlan) : slots.length;
        const gap = asks && asks - real >= 0.75 ? ` The plan asks for ${Math.round(asks * 10) / 10}.` : '';
        lines.push(`Really trains ${real} days a week (last ${WEEKS_BACK} full weeks: ${weeks.join(', ')}).${gap}`);
    }
    const minutes = median([...done].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20).map(minutesOf).filter(Boolean));
    if (minutes) lines.push(`Usual workout: ${minutes} minutes.${known.minutes ? ` Says they have ${known.minutes}.` : ''}`);

    if ((known.bringUp || []).length) lines.push(`Wants to bring up: ${known.bringUp.join(', ')}.`);
    if (known.bored) lines.push('Has said they’re bored with their workouts.');
    const no = [...new Set([...(plan?.avoid?.names || []), ...(known.disliked || []).map(id => PROGRAMS[id]?.name || id)])];
    if (no.length) lines.push(`Doesn’t want: ${listOf(no, 8)}.`);
    const hurts = (plan?.hurts || []).filter(h => daysBetween(h.date, today) <= 56).map(h => `${h.name} (${h.score} out of 10, ${h.date})`);
    if (hurts.length) lines.push(`Said it hurt: ${listOf(hurts, 5)}.`);
    if (!known.soreAsked && !settings.coachInjuries) blank.push('whether anything hurts');
    if (!known.likesAsked) blank.push('what they like and dislike');

    if (!lines.length) return '';
    if (blank.length) lines.push(`Not known yet: ${blank.join('; ')}. Ask when it matters to the answer.`);
    return `How they really train (from the log):\n${lines.map(l => `- ${l}`).join('\n')}\n`;
}

/**
 * How the last months went: the plan, what hasn't changed, what's moving, what
 * keeps getting missed, and what was changed and kept.
 * @param {Array} [args.changes] - planChanges docs, newest first [{week, changes:[{from,to,why,state}]}]
 * @returns {string}
 */
export function trainingStory({ settings = {}, plan = null, weekPlan = null, templates = [], workouts = [], changes = [], today } = {}) {
    const { slots, mine } = planOf(weekPlan, templates);
    const done = (workouts || []).filter(w => finished(w) && w.date <= today);
    if (!mine.length || !done.length) return '';
    const lines = [];

    const program = PROGRAMS[plan?.programId];
    const before = (plan?.tried || []).map(id => PROGRAMS[id]?.name).filter(Boolean);
    if (program) lines.push(`On “${program.name}”${plan.startedOn ? ` for ${Math.max(0, Math.floor(daysBetween(plan.startedOn, today) / 7))} weeks` : ''}. ${before.length ? `Before it: ${listOf(before, 4)}.` : 'It’s the first type of plan they’ve picked here.'}`);
    else lines.push(`Their workouts: ${listOf(mine.map(t => t.name || t.id), 8)}.${plan?.suggestion ? '' : ' They’ve never been offered another type of plan here.'}`);
    const open = openSuggestion({ plan, weekPlan, workouts: done, settings }, today);
    if (open) lines.push(`The app is asking them now: ${open.message} It offers ${open.goBack ? 'their old plan back' : open.ask ? 'a few questions and three plans to pick from' : `“${open.name}”`}, and they haven’t answered.`);
    if (focusOn(plan?.focus, today)) lines.push(`Focus on ${focusWords(plan.focus.muscles)} until ${plan.focus.until}: a set or two more there each workout, and that many fewer somewhere else.`);

    const mains = new Set(mainLiftsOf({ templates: mine, workouts: done, today }).map(lc));
    const seen = new Set();
    const rows = mine.flatMap(t => (t.exercises || []).map(row => ({ row, template: t }))).map(({ row, template }) => (
        { name: rowName(row), machine: row.equipment || null, workout: template.name || template.id, main: mains.has(lc(rowName(row))), ...slotAge(row, { workouts: done, today, template }) }
    )).filter((r) => { const k = `${lc(r.name)}|${lc(r.machine)}`; if (seen.has(k)) return false; seen.add(k); return true; });

    const long = rows.filter(r => r.weeks >= LONG_WEEKS).sort((a, b) => b.weeks - a.weeks);
    if (long.length) {
        const months = (w) => (w >= 13 ? `${Math.round(w / 4.35)} months` : `${w} weeks`);
        lines.push(`Unchanged longest: ${listOf(long.map(r => `${r.name}${r.main ? ' (main lift)' : ''} ${months(r.weeks)}`), 6)}. That’s ${long.length} of ${rows.length} exercises unchanged for ${LONG_WEEKS} weeks or more.`);
    }
    const judged = rows.filter(r => r.visits >= ENOUGH_VISITS);
    const up = judged.filter(r => r.improving).sort((a, b) => b.gain - a.gain);
    const stuck = judged.filter(r => r.stuckVisits).sort((a, b) => b.stuckVisits - a.stuckVisits);
    if (up.length) lines.push(`Going up: ${listOf(up.map(r => r.name), 5)}.`);
    if (stuck.length) lines.push(`Stopped going up: ${listOf(stuck.map(r => `${r.name} (${r.stuckVisits} visits)`), 5)}.`);
    const skipped = rows.filter(r => r.skipped >= 3).sort((a, b) => b.skipped - a.skipped);
    if (skipped.length) lines.push(`Keeps skipping: ${listOf(skipped.map(r => `${r.name} (${r.skipped} times running)`), 4)}.`);

    const missed = missedByWorkout(slots, done, mine, { today, since: plan?.startedOn || null, weeks: WEEKS_BACK }).filter(m => m.missed >= 2).sort((a, b) => b.missed - a.missed);
    if (missed.length) lines.push(`Missed most lately: ${missed.slice(0, 3).map(m => `${m.name} (${m.missed} of ${m.times})`).join(', ')}.`);

    const dates = [...new Set(done.map(w => w.date))].sort().filter(d => daysBetween(d, today) <= GAP.within);
    const gaps = [...dates.slice(1).map((d, i) => ({ from: dates[i], days: daysBetween(dates[i], d) })), ...(dates.length ? [{ from: dates[dates.length - 1], days: daysBetween(dates[dates.length - 1], today), now: true }] : [])]
        .filter(g => g.days >= GAP.days).sort((a, b) => b.days - a.days);
    if (gaps.length) lines.push(gaps[0].now ? `Hasn’t trained for ${gaps[0].days} days.` : `Longest time off in the last year: ${gaps[0].days} days, after ${gaps[0].from}.`);

    const lately = (changes || []).filter(w => daysBetween(w.week, today) <= 91).flatMap(w => (w.changes || []).map(c => ({ ...c, week: w.week })));
    // Changes made before planChanges existed are only on the exercise itself.
    const onRows = mine.flatMap(t => t.exercises || []).filter(r => r.rotatedFrom && r.rotatedAt && daysBetween(r.rotatedAt, today) <= 91).map(r => ({ from: r.rotatedFrom, to: rowName(r) }));
    const pair = (c) => `${lc(c.from)}|${lc(c.to)}`;
    const recorded = lately.filter(c => c.state === 'done');
    const kept = [...recorded, ...onRows.filter(r => !lately.some(c => pair(c) === pair(r)))].filter((c, i, all) => all.findIndex(o => pair(o) === pair(c)) === i);
    const back = lately.filter(c => c.state === 'undone');
    if (kept.length) lines.push(`Changed and kept: ${listOf(kept.map(c => `${c.from} to ${c.to}`), 5)}.`);
    if (back.length) lines.push(`Changed and they took it back: ${listOf(back.map(c => `${c.to}, to keep ${c.from}`), 5)}.`);
    if (!kept.length && !back.length) lines.push('No exercise changes on record in the last three months.');

    return `The last few months (worked out from the log; quote it, don’t recount it):\n${lines.map(l => `- ${l}`).join('\n')}\n`;
}

/** One line per gym instead of every machine. The look-up has the list. */
export function gymsLine({ equipment = [], workouts = [] } = {}) {
    if (!equipment?.length) return '';
    const used = new Set((workouts || []).filter(finished).flatMap(w => Object.values(w.exercises || {}).flatMap(ex => [ex?.equipment, ex?.equipmentId].filter(Boolean).map(lc))));
    const by = {};
    for (const eq of equipment) {
        for (const l of (eq.locations?.length ? eq.locations : ['no gym set'])) {
            const g = by[l] = by[l] || { all: 0, never: 0 };
            g.all += 1;
            if (!used.has(lc(eq.name)) && !used.has(lc(eq.id))) g.never += 1;
        }
    }
    const rows = Object.entries(by).sort((a, b) => b[1].all - a[1].all).map(([l, g]) => `${l}: ${g.all} machines, ${g.never} never used in a workout`);
    return `Gyms: ${listOf(rows, 4)}. Call list_equipment before naming a machine that isn’t in the lines above.\n`;
}

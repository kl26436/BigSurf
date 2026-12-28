// Getting a plan from a few questions: what's already known, which three types
// to offer, the plan by day, and changes made to it before it's used. The
// screens are in ui/plan-start-ui.js; plan-use.js writes the result.
//
// Pure. The rules it leans on are shared with the coach (program-catalog.js,
// program-path.js, plan-check.js), so both give the same plans.

import { PROGRAMS, GOALS, EXPERIENCE, answersFrom, buildProgram, orderFor, programsFor, repsFor } from './program-catalog.js';
import { programChoices, roadAhead, roundOf, whyFor } from './program-path.js';
import { checkPlan } from './plan-check.js';
import { workoutsByWeek } from './plan-fit.js';
import { poolFor, avoidFor } from './plan-pool.js';
import { standIns, rowName, MUSCLES } from './exercise-pool.js';

export const DAY_CHOICES = [2, 3, 4, 5, 6];
export const MINUTE_CHOICES = [30, 45, 60, 75];
export const JOINTS = ['knee', 'shoulder', 'elbow', 'wrist', 'lower back', 'hip'];
export const BRING_UP = MUSCLES;
/** What people have at home. Dumbbells are taken as there until they say otherwise. */
export const HOME_GEAR = ['dumbbell', 'band', 'bar', 'bench', 'kettlebell'];
export const GYM_SIZES = ['full', 'standard', 'hotel', 'home'];

const near = (list, n) => list.reduce((best, x) => (Math.abs(x - n) < Math.abs(best - n) ? x : best), list[0]);
const finished = (w) => w?.completedAt && !w.cancelledAt;

/**
 * The questions, already answered where the app knows: how often they really
 * trained lately beats a goal they set once, and someone with a short log and
 * no level in their profile is taken as new.
 * @param {{settings?, plan?, workouts?, templates?, today}} known
 */
export function firstAnswers({ settings = {}, plan = null, workouts = [], templates = [], today }) {
    const a = answersFrom(settings, plan);
    const weeks = workoutsByWeek(workouts, today, { templates }).filter(n => n > 0);
    const really = weeks.length >= 3 ? Math.round(weeks.reduce((n, x) => n + x, 0) / weeks.length) : null;
    const told = settings.profileExperience || settings.experienceLevel || plan?.answers?.experience;
    return {
        days: near(DAY_CHOICES, a.days || really || Number(settings.weeklyGoal) || 3),
        minutes: near(MINUTE_CHOICES, a.minutes || 60),
        goal: GOALS.includes(a.goal) ? a.goal : 'both',
        experience: !told && workouts.filter(finished).length < 20 ? 'new' : (EXPERIENCE.includes(a.experience) ? a.experience : 'some'),
        variety: plan?.variety || 'some',
        bringUp: a.bringUp, gear: a.gear, noDumbbells: plan?.answers?.noDumbbells === true, disliked: a.disliked,
        gymLevel: GYM_SIZES.includes(plan?.answers?.gymLevel) ? plan.answers.gymLevel : null,
    };
}

/** The gym the plan is for, and whether its size still has to be asked. */
export function gymQuestion(data, { today }) {
    const { location, level } = poolFor(data, { today });
    const place = (data.locations || []).find(l => l.name === location) || null;
    return { ask: !level || (!location && Boolean(data.plan?.answers?.gymLevel)), location, locationId: place?.id || null, level };
}

/** Everything the rules need, with this visit's answers in place of what's saved. */
export function rulesFrom(data, answers, gym, { today, notes = null, settings = {} }) {
    const told = gym.ask && answers.gymLevel;
    const plan = { ...(data.plan || {}), answers: { ...(data.plan?.answers || {}), ...answers } };
    const locations = told && gym.location ? (data.locations || []).map(l => (l.name === gym.location ? { ...l, equipmentLevel: answers.gymLevel } : l)) : data.locations;
    const { pool, level } = poolFor({ ...data, plan, locations }, { today, location: gym.location, gear: answers.gear || [] });
    const known = avoidFor({ plan: data.plan, notes, settings });
    return { pool, level, avoid: { ...known, joints: answers.joints || known.joints }, library: data.library || [], today };
}

const fewest = (a, b) => a.check.errors.length - b.check.errors.length;

/** One type as a finished plan for them, checked. Null when it can't be made for these days. */
export function draftOf(id, answers, { pool, library = [], avoid = null, mains = [], stale = [] }) {
    const plan = buildProgram(id, { ...answers, pool, avoid, mains, stale });
    return plan ? { ...plan, check: checkPlan(plan, { answers, pool, library, avoid, keep: mains }) } : null;
}

/**
 * Three types to pick from, each a plan that passed every check at their gym.
 * When none does, `closest` is the one with the least wrong with it.
 * @returns {{choices: Array<{id, name, about, why, catch, stay, pick, round, plan}>, closest: object|null}}
 */
export function threeChoices(answers, rules, { current = null } = {}) {
    const said = new Set();
    const first = programChoices(answers, { current, disliked: answers.disliked || [] });
    first.forEach(c => said.add(c.why));
    const ids = [...new Set([...first.map(c => c.id), ...programsFor(answers)])].filter(id => id !== current && !(answers.disliked || []).includes(id));
    const choices = [];
    const failed = [];
    for (const id of ids) {
        if (choices.length === 3) break;
        const plan = draftOf(id, answers, rules);
        if (!plan) continue;
        if (!plan.check.ok) { failed.push(plan); continue; }
        const told = first.find(c => c.id === id);
        const p = PROGRAMS[id];
        choices.push({ id, name: p.name, about: p.about, catch: p.catch, stay: p.stay, why: told?.why || whyFor(id, answers, said), round: roundOf(id, answers.days), plan, pick: choices.length === 0 });
    }
    return { choices, closest: choices.length ? null : (failed.sort(fewest)[0] || null) };
}

/** Every type there is, and why some aren't for them right now. */
export function everyType(answers, { current = null } = {}) {
    const fits = programsFor(answers);
    return Object.entries(PROGRAMS).map(([id, p]) => {
        const days = Object.keys(p.order).map(Number);
        const forDays = p.gentle || days.includes(answers.days);
        const span = days.length > 1 ? `${days[0]} to ${days[days.length - 1]}` : `${days[0]}`;
        const why = !forDays ? `Made for ${span} days a week` : (!fits.includes(id) && !p.gentle ? 'Better once you’ve trained for a while' : null);
        return { id, name: p.name, suits: p.suits, about: p.about, fits: !why, whyNot: why, current: id === current };
    });
}

/** How many workouts come before a day off, at most. */
function longestRun(order) {
    let run = 0;
    return order.reduce((most, k) => { run = k === 'rest' ? 0 : run + 1; return Math.max(most, run); }, 0);
}

/**
 * Where the day off goes, for a type with the same workouts either way: after
 * every four, or after all eight. Only for people who train five days or more.
 * @returns {Array<{after:number, order:string[]}>}
 */
export function restChoices(id, days) {
    if (days < 5) return [];
    const seen = new Map();
    for (const d of [5, 6]) {
        const order = PROGRAMS[id]?.order[d] ? orderFor(id, d) : null;
        if (order) seen.set(longestRun(order), order);
    }
    const out = [...seen].map(([after, order]) => ({ after, order })).sort((a, b) => a.after - b.after);
    const work = (o) => o.filter(k => k !== 'rest').join();
    return out.length === 2 && work(out[0].order) === work(out[1].order) ? out : [];
}

const checked = (plan, answers, rules) => ({ ...plan, check: checkPlan(plan, { answers, pool: rules.pool, library: rules.library, avoid: rules.avoid, keep: rules.mains || [] }) });

/** The same plan with its days off somewhere else. */
export const withOrder = (plan, order, answers, rules) => checked({ ...plan, order }, answers, rules);

/** What one exercise could be instead: same movement, nothing already in that workout. */
export function swapOptions(plan, dayKey, index, answers, rules) {
    const day = plan.days.find(d => d.key === dayKey);
    const row = day?.exercises[index];
    if (!row) return [];
    const maxLearn = answers.experience === 'new' ? 2 : 3;
    return standIns(row, rules.pool, {
        usedNames: day.exercises.map(rowName), usedMachines: plan.days.flatMap(d => d.exercises.map(r => r.equipment)).filter(Boolean),
        avoid: rules.avoid, maxLearn, today: rules.today, library: rules.library, extras: maxLearn < 3 ? 'last' : 'later',
    }).slice(0, 6);
}

/** Swap one exercise. Sets stay; reps change only when the new one needs its own (a hold, or bodyweight). */
export function swapIn(plan, dayKey, index, to, answers, rules) {
    const days = plan.days.map((d) => {
        if (d.key !== dayKey) return d;
        const row = d.exercises[index];
        const next = {
            name: to.name, machine: to.name, ...(to.equipment ? { equipment: to.equipment, equipmentId: to.equipmentId } : {}),
            ...(to.bodyPart ? { bodyPart: to.bodyPart } : {}), ...(to.equipmentType ? { equipmentType: to.equipmentType } : {}),
            pattern: to.pattern, sets: row.sets, ...repsFor(to, row.repRange || [10, 15]), ...(row.role ? { role: row.role } : {}),
        };
        return { ...d, exercises: d.exercises.map((r, i) => (i === index ? next : r)) };
    });
    return checked({ ...plan, days }, answers, rules);
}

/** The plan laid out day by day: each workout once, with the days it falls on, and the days off between. */
export function byDay(plan) {
    const seen = new Set();
    return plan.order.map((k, i) => {
        const day = plan.days.find(d => d.key === k);
        const again = seen.has(k);
        seen.add(k);
        return k === 'rest' || !day ? { n: i + 1, rest: true } : { n: i + 1, rest: false, key: k, name: day.name, exercises: day.exercises, again };
    });
}

/** "3 sets of 8 to 12" */
export function setsLine(row) {
    const sets = `${row.sets} set${row.sets === 1 ? '' : 's'}`;
    if (row.progression === 'hold') return `${sets}, held`;
    const [lo, hi] = row.repRange || [row.reps, row.reps];
    return `${sets} of ${lo === hi ? hi : `${lo} to ${hi}`}`;
}

/** What probably follows this one. A guess, and the page says so. */
export const afterThis = (id, answers, { today, tried = [] }) => roadAhead({ current: id, answers, startedOn: today, tried }).slice(1);

/** Problems and warnings in words for a person; the coach's own instructions stay out. */
const FOR_COACH = new Set(['unknown', 'unused-day', 'missing-day', 'wrong-machine', 'not-here']);
export function problemsOf(check) {
    return check.errors.map(e => (FOR_COACH.has(e.code) ? 'Your gym doesn’t have everything this needs.' : e.message.replace(/ These fit:.*$/, ''))).filter((m, i, all) => all.indexOf(m) === i);
}
export const notesOf = (check) => check.notes.map(n => n.message);

/** What's kept with the plan, so it's never asked twice. */
export function answersToSave(answers, gym) {
    const { days, minutes, goal, experience, variety, bringUp = [], gear = [], joints, noDumbbells, disliked = [] } = answers;
    const home = (gym.ask ? answers.gymLevel : gym.level) === 'home';
    return {
        days, minutes, goal, experience, variety, bringUp, disliked, gear: home ? gear : [], ...(home && noDumbbells ? { noDumbbells: true } : {}),
        ...(Array.isArray(joints) ? { joints } : {}), ...(gym.ask && !gym.locationId && answers.gymLevel ? { gymLevel: answers.gymLevel } : {}),
    };
}

/** Already trained today? Then the first workout is tomorrow. */
export const trainedOn = (workouts, date) => (workouts || []).some(w => w?.date === date && finished(w));


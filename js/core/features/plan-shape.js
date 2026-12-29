// Plan shape — fits a ready-made type of plan to one person's answers, and
// picks which three to show. The catalog says what a type is; here the time
// they have, what they want most and what they want more of change what's in it.
// The three are never the ones they've just seen while there are others.
//
// Pure, and only for the screens (ui/plan-start-ui.js). The coach still offers
// threeChoices() from plan-start.js, which is what its own test was run with.

import { PROGRAMS, programsFor, buildFrom, orderFor, prescribe, MINUTES_PER_SET } from './program-catalog.js';
import { roundOf, whyFor } from './program-path.js';
import { draftOf, checkAgain } from './plan-start.js';
import { musclesOf, MUSCLES } from './exercise-pool.js';
import { minutesPerSet } from './plan-diff.js';
import { withDayNames } from './workout-names.js';

export { minutesPerSet };

/** What trains each muscle directly, the best thing to add first. */
const SLOTS_FOR = {
    chest: ['fly', 'press'], back: ['row', 'pulldown'], shoulders: ['sideRaise', 'overhead', 'rearDelt'], quads: ['legExtension', 'squat'],
    hamstrings: ['legCurl', 'hinge'], glutes: ['thrust'], biceps: ['biceps'], triceps: ['triceps'], calves: ['calf'], core: ['abs', 'brace', 'side'],
};
/** Never added to fill up a day: heavy on the back, or too minor to spend the time on. */
const NEVER_ADDED = new Set(['hinge', 'side']);
const BIG_LIFTS = new Set(['press', 'overhead', 'row', 'pulldown', 'squat', 'hinge', 'thrust']);
const PART = { chest: 'chest', back: 'back', shoulders: 'shoulders', quads: 'legs', hamstrings: 'legs', glutes: 'legs', biceps: 'arms', triceps: 'arms' };
const MAIN_PARTS = new Set(['chest', 'back', 'legs']);
const muscleOf = (slot) => Object.keys(SLOTS_FOR).find(m => SLOTS_FOR[m].includes(slot));

/** Direct sets a week after which more stops helping much. Pressing and rowing already work the arms. */
const PLENTY = { chest: 18, back: 20, shoulders: 18, quads: 18, hamstrings: 14, glutes: 12, biceps: 11, triceps: 11, calves: 12, core: 12 };
/** This many on top for something they want more of, and for the big muscles in a long workout. */
const WANTED = 6;
const LONG = { minutes: 75, sets: 5, muscles: new Set(['chest', 'back', 'shoulders', 'quads', 'hamstrings', 'glutes']) };
/** Never past this, whatever they ask for. */
const MOST = { biceps: 18, triceps: 18, chest: 20, shoulders: 20, back: 20 };
const MOST_OTHER = 24;
const MOST_EXERCISES = 9;
/** Sets for one muscle in one workout. */
const MOST_AT_ONCE = 13;

/** What they want most shows in how every big lift is done, not only the first. For health the catalog's own are right. */
const REPS = {
    muscle: { heavy: [5, 8], first: [6, 10], big: [8, 12] }, both: { heavy: [4, 6], first: [5, 8], big: [6, 10] }, strength: { heavy: [3, 5], first: [3, 6], big: [5, 8] },
};

const working = (order) => order.filter(k => k !== 'rest');
const copyDays = (days) => Object.fromEntries(Object.entries(days).map(([k, day]) => [k, { ...day, slots: [...day.slots] }]));
const setsAt = (day, i, a) => prescribe(day.slots[i], { goal: a.goal, experience: a.experience, lead: i === 0, strong: Boolean(day.strong), light: Boolean(day.light) }).sets;
const setsIn = (day, a, muscle = null) => day.slots.reduce((n, slot, i) => n + (!muscle || muscleOf(slot) === muscle ? setsAt(day, i, a) : 0), 0);
const limitFor = (m, a) => Math.min(MOST[m] || MOST_OTHER, PLENTY[m] + ((a.bringUp || []).includes(m) ? WANTED : 0) + (a.minutes >= LONG.minutes && LONG.muscles.has(m) ? LONG.sets : 0));

/** What they want more of gets another exercise on two of the days that already train it. */
function lean(days, wanted) {
    for (const m of wanted) {
        const mine = SLOTS_FOR[m].filter(s => !NEVER_ADDED.has(s));
        for (const day of Object.values(days).filter(x => x.slots.some(s => mine.includes(s))).slice(0, 2)) {
            const have = day.slots.filter(s => mine.includes(s)).length;
            if (have < 3) day.slots.push(mine[have % mine.length]);
        }
    }
}

/** Room left in a day: what they want more of first, then what the day is already about. */
function addTo(day, week, times, room, a) {
    while (setsIn(day, a) + 3 <= room && day.slots.length < MOST_EXERCISES) {
        const about = new Set(day.slots.map(muscleOf));
        const options = [...about].filter(m => setsIn(day, a, m) + 3 <= MOST_AT_ONCE && (week[m] || 0) + 3 * times <= limitFor(m, a))
            .flatMap(m => SLOTS_FOR[m].filter(s => !NEVER_ADDED.has(s)).map(slot => ({ m, slot, have: day.slots.filter(x => x === slot).length })))
            .filter(o => o.have < 2)
            .sort((x, y) => a.bringUp.includes(y.m) - a.bringUp.includes(x.m) || x.have - y.have || (week[x.m] || 0) - (week[y.m] || 0));
        if (!options.length) return;
        const { m, slot } = options[0];
        const at = BIG_LIFTS.has(slot) ? day.slots.findLastIndex(x => BIG_LIFTS.has(x)) + 1 : day.slots.length;
        day.slots.splice(at, 0, slot);
        week[m] = (week[m] || 0) + 3 * times;
    }
}

/**
 * Not enough time. A day keeps what its name promises: the first lift, then one
 * for each part of the body it was about. What goes first is the last of the
 * extras, then the extra for what they want more of (`evenly`: together).
 */
function trim(day, about, room, a, evenly) {
    const worth = (slot, i) => {
        const m = muscleOf(slot);
        const part = PART[m];
        const wants = a.bringUp.includes(m);
        if (i === 0) return 5;
        if (!about.has(part) || day.slots.findIndex(s => PART[muscleOf(s)] === part) !== i) return wants && !evenly ? 1 : 0;
        return MAIN_PARTS.has(part) ? 4 : wants ? 3 : 2;
    };
    while (setsIn(day, a) > room && day.slots.length > 3) {
        const all = day.slots.map(worth);
        day.slots.splice(all.lastIndexOf(Math.min(...all)), 1);
    }
}

/** The first lift stays first, then the other big ones, then the small ones, with what they want more of at the front of each. */
function arrange(slots, wanted) {
    if (!wanted.length) return slots;
    const place = (s) => (BIG_LIFTS.has(s) ? 0 : 2) + (wanted.includes(muscleOf(s)) ? 0 : 1);
    return [slots[0], ...slots.slice(1).sort((x, y) => place(x) - place(y))];
}

/** A type's days with these answers in them. */
function fitDays(program, order, a, evenly) {
    const days = copyDays(program.days);
    const keys = [...new Set(working(order))];
    const times = 7 / order.length;
    const room = Math.floor((a.minutes * 0.95) / minutesPerSet(a.goal));
    lean(days, a.bringUp);
    const week = {};
    const total = (m) => working(order).reduce((n, k) => n + setsIn(days[k], a, m) * times, 0);
    for (const m of Object.keys(SLOTS_FOR)) week[m] = total(m);
    for (const k of keys) {
        addTo(days[k], week, times, room, a);
        trim(days[k], new Set(program.days[k].slots.map(x => PART[muscleOf(x)]).filter(Boolean)), room, a, evenly);
    }
    // Past the most that helps: out of the days that have the most of it.
    for (const m of Object.keys(SLOTS_FOR)) {
        const here = (day) => day.slots.slice(1).filter(s => muscleOf(s) === m).length;
        while (total(m) > (MOST[m] || MOST_OTHER) + 1) {
            const [day] = keys.map(k => days[k]).filter(x => here(x) && x.slots.length > 3).sort((x, y) => here(y) - here(x));
            if (!day) break;
            day.slots.splice(day.slots.map(muscleOf).lastIndexOf(m), 1);
        }
    }
    for (const k of keys) days[k].slots = arrange(days[k].slots, a.bringUp);
    return days;
}

/** Reps for what they want most, on the big lifts. A lighter day keeps its own. */
function withReps(plan, days, a, pool) {
    const reps = REPS[a.goal];
    if (!reps) return plan;
    const big = new Set(pool.filter(o => o.compound).map(o => o.name));
    return { ...plan, days: plan.days.map((day) => {
        const { strong, light } = days[day.key];
        return { ...day, exercises: day.exercises.map((r, i) => {
            // Bodyweight work has its own range, and so does anything kept light around a sore joint.
            if (light || !r.repRange || !big.has(r.name) || r.equipmentType?.toLowerCase() === 'bodyweight' || r.repRange[0] >= 10) return r;
            const repRange = i === 0 ? (strong && reps.heavy) || reps.first : reps.big;
            return { ...r, repRange, reps: repRange[1] };
        }) };
    }) };
}

/**
 * What the screens ask on top of the shared rules: nothing in a workout that
 * feels the same as something else in it, only gear the gym is known to have,
 * and care with a sore joint also for exercises added by hand. The coach's own plans don't yet: its test was run without.
 */
export const screenRules = (rules) => ({ ...rules, distinct: true, avoid: { ...rules.avoid, likely: true, sure: true } });

const full = (a) => ({ ...a, bringUp: a.bringUp || [], minutes: a.minutes || 60, goal: a.goal || 'both' });

function build(program, order, answers, rules, evenly = false) {
    const a = full(answers);
    const days = fitDays(program, order, a, evenly);
    const plan = buildFrom({ ...program, days }, order, { ...a, ...rules, minutes: (a.minutes * MINUTES_PER_SET) / minutesPerSet(a.goal) });
    return withReps(plan, days, a, rules.pool);
}

/**
 * One type fitted to their answers, and checked. Someone new, or on the easy
 * weeks, gets it as it stands: a few simple exercises are the point. So does
 * anyone it can't be fitted for.
 */
export function shapedDraft(id, answers, rules) {
    const plan = shapedPlan(id, answers, rules);
    if (!plan) return null;
    const named = withDayNames(plan);
    // What the check found is said with the day's name in it.
    return plan.check.errors.length || plan.check.notes.length ? checkAgain(named, answers, rules) : named;
}

function shapedPlan(id, answers, rules) {
    const order = orderFor(id, answers.days);
    if (!order) return null;
    if (answers.experience !== 'new' && !PROGRAMS[id].gentle) {
        for (const evenly of [false, true]) {
            const plan = checkAgain(build({ id, ...PROGRAMS[id] }, order, answers, rules, evenly), answers, rules);
            if (plan.check.ok) return plan;
        }
    }
    return draftOf(id, answers, rules);
}

// ── Three to pick from ───────────────────────────────────────────────

const DAY_FOR = { shoulders: /shoulders/i, biceps: /arms|biceps/i, triceps: /arms|triceps/i, chest: /chest/i, back: /^back(?! of)|and back/i, quads: /front of legs|quads/i, hamstrings: /back of legs/i, glutes: /back of legs/i };
const LIKES = {
    strength: { strength: 6, mixed: 4, halves: 2 }, both: { mixed: 3, halves: 2, strength: 1 }, health: { whole: 5, halves: 3, movement: 2, strength: -3, parts: -1 },
};

/** How well a type suits their answers. Higher is better, and only the order matters. */
function suits(id, { goal, experience, days, bringUp = [], bored = false }, sore) {
    const p = PROGRAMS[id];
    const names = Object.values(p.days).map(d => d.name);
    let n = goal === 'muscle' ? { size: 3, strength: p.style === 'strength' ? -2 : 1 }[p.builds] ?? 1 : LIKES[goal]?.[p.style] ?? (goal === 'both' ? 1 : 0);
    n += 2 * Math.min(2, bringUp.filter(m => names.some(name => DAY_FOR[m]?.test(name))).length);
    if (['parts', 'pairs'].includes(p.style)) n += (experience === 'years' ? 1 : 0) + (bored ? 2 : 0);
    // Someone new with three days or fewer trains everything each time, as in choosePrograms().
    if (id === 'full-body' && experience === 'new' && days <= 3) n += 10;
    // Something hurts: the heaviest kinds are the last ones to offer.
    return sore && p.style === 'strength' ? n - 10 : n;
}

const namesIn = (plan) => [...new Set(plan.days.flatMap(d => d.exercises.map(e => e.name)))];

/** Sets a week aimed at a muscle, without the help it gives other lifts. */
export function aimedSets(plan, muscle) {
    const inDay = Object.fromEntries(plan.days.map(d => [d.key, d.exercises.reduce((n, r) => n + (musclesOf(r)[muscle] === 1 ? r.sets : 0), 0)]));
    return Math.round((working(plan.order).reduce((n, k) => n + inDay[k], 0) * 7) / plan.order.length);
}

/** What a card says about its own plan, next to the other two. */
function withFacts(choices, answers) {
    return choices.map((c) => {
        const others = new Set(choices.filter(x => x !== c).flatMap(x => namesIn(x.plan)));
        const mine = namesIn(c.plan);
        const perDay = c.plan.days.map(d => d.exercises.length);
        return {
            ...c, exercises: mine.length, own: mine.filter(n => !others.has(n)).length, least: Math.min(...perDay), most: Math.max(...perDay),
            wanted: (answers.bringUp || []).map(muscle => ({ muscle, sets: aimedSets(c.plan, muscle) })),
        };
    });
}

/**
 * Three real choices that aren't the ones they've just seen: the ones that suit
 * them best among those not shown yet, each training in a different way. Once all
 * have been shown they come round again, with other exercises.
 * @param {object} answers
 * @param {object} rules - rulesFrom(), with `mains` and `stale`
 * @param {{current?:string|null, lead?:{id:string, why:string}[], seen?:string[], had?:Object<string,string[]>}} [ctx]
 *   seen: types already shown, oldest first · had: the exercises each of them had
 * @returns {{choices:Array, closest:object|null, fits:number, left:number}} threeChoices(), and for each choice `isNew`,
 *   `changed` (exercises it didn't have last time), `stale` (what it was asked to leave out), and withFacts().
 *   fits: how many types suit these answers · left: how many of those are still to come
 */
export function dealThree(answers, rules, { current = null, lead = [], seen = [], had = {} } = {}) {
    const because = Object.fromEntries(lead.map(n => [n.id, n.why]));
    const no = new Set([current, ...(answers.disliked || [])].filter(Boolean));
    const sore = (rules.avoid?.joints || []).length > 0;
    const score = (x) => (because[x.id] ? 100 : 0) + suits(x.id, answers, sore);
    const all = [...new Set([...Object.keys(because), ...programsFor({ ...answers, more: true })])].filter(id => !no.has(id))
        .map(id => ({ id, plan: shapedDraft(id, answers, rules) })).filter(x => x.plan);
    const good = all.filter(x => x.plan.check.ok).sort((x, y) => score(y) - score(x));
    if (!good.length) return { choices: [], closest: all.map(x => x.plan).sort((x, y) => x.check.errors.length - y.check.errors.length)[0] || null, fits: 0, left: 0 };

    // A kind that suits them badly isn't worth showing just because it's new.
    const best = suits((good.find(x => !because[x.id]) || good[0]).id, answers, sore);
    const fits = good.filter((x, i) => i < 3 || (i < 9 && score(x) > 0) || score(x) >= Math.max(0, best - 4));
    const isNew = (x) => !seen.includes(x.id);
    const fresh = fits.filter(x => isNew(x) || because[x.id]);
    const again = fits.filter(x => !fresh.includes(x)).sort((x, y) => seen.indexOf(x.id) - seen.indexOf(y.id));
    const picked = [];
    const styles = new Set();
    for (const [list, different] of [[fresh, true], [fresh, false], [again, true], [again, false]]) {
        for (const x of list) {
            if (picked.length === 3 || picked.includes(x) || (different && styles.has(PROGRAMS[x.id].style))) continue;
            picked.push(x);
            styles.add(PROGRAMS[x.id].style);
        }
    }

    // They share the main lifts, and as little else as possible. Someone new keeps the simplest exercises in all three.
    const used = new Set();
    const said = new Set();
    const choices = picked.sort((x, y) => score(y) - score(x)).map((x, i) => {
        const stale = answers.experience === 'new' ? rules.stale || [] : [...new Set([...(rules.stale || []), ...used, ...(had[x.id] || [])])];
        const other = shapedDraft(x.id, answers, { ...rules, stale });
        const plan = other.check.ok ? other : x.plan;
        namesIn(plan).forEach(n => used.add(n));
        const p = PROGRAMS[x.id];
        const before = new Set(had[x.id] || []);
        return {
            id: x.id, name: p.name, about: p.about, catch: p.catch, stay: p.stay, why: because[x.id] || whyFor(x.id, answers, said), round: roundOf(x.id, answers.days), plan, pick: i === 0,
            isNew: isNew(x), changed: before.size ? namesIn(plan).filter(n => !before.has(n)).length : 0, stale: plan === other ? stale : rules.stale || [],
        };
    });
    return { choices: withFacts(choices, answers), closest: null, fits: fits.length, left: fits.filter(x => isNew(x) && !choices.some(c => c.id === x.id)).length };
}

/** The same types, built again: for when only the time or the gym changed. Null when one of them can't be done that way. */
export function rebuildThree(choices, answers, rules) {
    const next = choices.map(c => ({ ...c, plan: shapedDraft(c.id, answers, { ...rules, stale: c.stale }) }));
    return next.every(c => c.plan?.check.ok) ? withFacts(next, answers) : null;
}

const listed = (names) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** What the plan's own exercises say about it, in a few plain sentences. */
export function whyThisPlan(plan, { mains = [], pool = [] } = {}) {
    const names = namesIn(plan);
    const done = new Set(pool.filter(o => o.times > 0).map(o => o.name));
    const stay = mains.filter(n => names.includes(n));
    const most = MUSCLES.map(m => [m, aimedSets(plan, m)]).sort((x, y) => y[1] - x[1]).slice(0, 2);
    const fresh = names.filter(n => !done.has(n)).length;
    return [
        stay.length && `${listed(stay)} ${stay.length > 1 ? 'stay, so those charts carry' : 'stays, so that chart carries'} on.`,
        done.size && fresh && `${fresh} of the ${names.length} exercises ${fresh === 1 ? 'is' : 'are'} new to you.`,
        `Most work goes to ${listed(most.map(([m, n]) => `${m} (${n} sets a week)`))}.`,
        'If you miss a day, the next workout waits for you.',
    ].filter(Boolean);
}

// ── One day about something else ─────────────────────────────────────

const plainName = (name) => name.replace(/ [ABC]$/, '').replace(/, (heavy|medium|higher reps)$/, '');

/** Every kind of day the types use, once each. `lift`: built around one heavy lift. */
const THEMES = Object.entries(PROGRAMS).filter(([id, p]) => !p.gentle && id !== 'full-body')
    .flatMap(([id, p]) => Object.values(p.days).map(day => ({ name: plainName(day.name), slots: day.slots, strong: id === 'strength-first' ? 1 : 0, light: 0, lift: id === 'strength-first' })))
    .filter((t, i, all) => all.findIndex(x => x.name === t.name) === i);

/** Enough sets for one part of the body to want a day off after. */
const REAL_WORK = 4;
const RESTED = ['chest', 'back', 'shoulders', 'legs'];
const setsForPart = (day, part) => day.exercises.reduce((n, r) => n + (Object.entries(musclesOf(r)).some(([m, share]) => share === 1 && PART[m] === part) ? r.sets : 0), 0);

/** Parts of the body a day works that the day before or after it works too. */
function sharedWith(plan, key) {
    const { order } = plan;
    const day = (k) => plan.days.find(d => d.key === k);
    return order.flatMap((k, i) => (k !== key ? [] : [-1, 1].flatMap((step) => {
        const next = day(order[(i + step + order.length) % order.length]);
        return next ? RESTED.filter(part => setsForPart(day(key), part) >= REAL_WORK && setsForPart(next, part) >= REAL_WORK).map(part => `${i} ${step} ${part}`) : [];
    })));
}

/**
 * What one day could be about instead. The other days stay exactly as they are.
 * @returns {{fit: Array<{name:string, plan:object}>, not: string[]}} not: what would leave the plan failing its
 *   check, or work a part of the body two days running that has a day off now
 */
export function dayThemes(plan, key, answers, rules) {
    const now = plan.days.find(d => d.key === key);
    const elsewhere = new Set(plan.days.filter(d => d.key !== key).flatMap(d => d.exercises.map(e => e.name)));
    const already = new Set(sharedWith(plan, key));
    const out = { fit: [], not: [] };
    const order = plan.order.map(k => (k === key ? key : 'rest'));
    const oneDay = (theme, pool) => build({ id: plan.programId, name: theme.name, days: { [key]: theme } }, order, answers, { ...rules, pool });
    for (const theme of THEMES) {
        if (theme.name === plainName(now.base || now.name) || plan.days.some(d => d.name === theme.name) || (theme.lift && answers.goal !== 'strength')) continue;
        const fresh = oneDay(theme, rules.pool.filter(o => !elsewhere.has(o.name)));
        const [day] = (fresh.gaps.length ? oneDay(theme, rules.pool) : fresh).days;
        const next = checkAgain({ ...plan, name: `${PROGRAMS[plan.programId].name}, your way`, days: plan.days.map(d => (d.key === key ? day : d)) }, answers, rules);
        if (next.check.ok && sharedWith(next, key).every(x => already.has(x))) out.fit.push({ name: theme.name, plan: next });
        else out.not.push(theme.name);
    }
    return out;
}

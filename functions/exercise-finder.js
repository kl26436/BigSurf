// Exercise finder — what the coach looks up when it wants to offer another
// exercise. It uses the same rules as the weekly changes and the lift screen,
// so the coach and the app never disagree about what fits.

const { poolFor } = require('./plan-pool');
const { standIns, soreJoints, allowed, doneIndex, optionKey, REGULAR } = require('./exercise-pool');
const { findInLibrary } = require('./exercise-taxonomy');
const { mainLiftsOf, recentlyOut, extrasFor } = require('./exercise-clock');
const { planTemplateIds } = require('./plan-days');
const { answersFrom } = require('./program-catalog');
const { addOns } = require('./add-ons');

const lc = (s) => String(s || '').trim().toLowerCase();
const nameOf = (r) => r?.machine || r?.name || '';

const avoidOf = (data) => ({ names: data.plan?.avoid?.names || [], joints: data.plan?.avoid?.joints || soreJoints(data.settings?.coachInjuries) });

/** What both look-ups need to know about the person. */
function personAt(data, { today, location = null }) {
    const known = answersFrom(data.settings, data.plan);
    const maxLearn = known.experience === 'new' ? 2 : 3;
    const templates = planTemplateIds(data.weekPlan).map(id => data.templates.find(t => t.id === id)).filter(Boolean);
    return {
        ...poolFor(data, { today, location }), known, maxLearn, templates, avoid: avoidOf(data) };
}

/** "Close to X" is the plainest way to say what an unfamiliar exercise is. */
const about = (o) => ({ ...(o.like ? { closeTo: o.like } : {}), ...(o.extra && !o.times ? { lessCommon: true } : {}) });

/** Stand-ins for one exercise, best first: the list the weekly changes would pick from. */
function swapOptions(data, { exercise, row = null, location = null, exclude = [], today, limit = 5 }) {
    const p = personAt(data, { today, location });
    const main = mainLiftsOf({ templates: p.templates, workouts: data.workouts, today }).some(n => lc(n) === lc(exercise));
    const from = { ...(row || {}), name: exercise, machine: exercise };
    return standIns(from, p.pool, {
        usedNames: [...exclude, ...p.templates.flatMap(t => (t.exercises || []).map(nameOf))].filter(n => lc(n) !== lc(exercise)),
        recent: recentlyOut(from, { log: data.changeLog || [], today }), avoid: p.avoid, maxLearn: p.maxLearn, today, library: data.library,
        newExercise: main ? 'main' : false, extras: extrasFor(data.plan?.variety, p.maxLearn),
    }).slice(0, limit).map(o => ({
        name: o.name, equipment: o.equipment, pattern: o.pattern, reason: o.last ? `last done ${o.last.slice(0, 7)}` : 'never done', lastUsed: o.last,
        tier: o.equipment ? 1 : 3, ...(o.equipment ? {} : { unmapped: true }), ...about(o),
    }));
}

/** One or two short exercises for the end of today's workout. */
function addOnOptions(data, { area = null, location = null, inWorkout = [], light = false, added = 0, today, limit = 3 }) {
    const p = personAt(data, { today, location });
    const found = addOns(p.pool, {
        inWorkout, workouts: data.workouts, library: data.library, today, bringUp: p.known.bringUp, area, avoid: p.avoid,
        maxLearn: p.maxLearn, isNew: p.known.experience === 'new', light, added, limit,
    });
    return {
        location: p.location,
        addOns: found.map(o => ({ name: o.name, equipment: o.equipment, for: o.area, sets: o.sets, ...(o.hold ? { hold: true } : { reps: o.reps }), ...(o.why ? { why: o.why } : {}), ...about({ ...o, times: 0 }) })),
        ...(found.length ? {} : { note: light ? 'Today is a lighter day, so nothing extra.' : added >= 2 ? 'They’ve added two already today. That’s enough.' : 'Nothing worth adding: every area has had enough lately, or nothing here fits.' }),
    };
}

/** For names that came from somewhere else: not one that hurt, and not hard on a sore joint unless they do it already. */
function okFor(data) {
    const done = doneIndex(data.workouts);
    return (name) => allowed({ name, joints: findInLibrary(name, data.library)?.joints || [], regular: (done.get(optionKey(name, '*')) || done.get(optionKey(name)))?.lately >= REGULAR.times }, { avoid: avoidOf(data) });
}

module.exports = { swapOptions, addOnOptions, okFor };

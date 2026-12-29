// What Home offers when no week plan decides today. Pure.
//
// Home used to rank by "what do you usually do on this weekday", so on day two
// everybody read "Nothing planned", even someone who had just saved a workout.

/** Workouts that belong together, in order. A starter names its set and place. */
const inSet = (templates, set) => templates
    .filter(t => t.starterSet === set)
    .sort((a, b) => (a.starterOrder || 0) - (b.starterOrder || 0));

const nameOf = (t) => t?.name || t?.day || '';

/** Newest finished session of this workout, by its id or its name. */
function lastDone(template, workouts) {
    let best = '';
    for (const w of workouts) {
        if (!w.completedAt || w.cancelledAt) continue;
        if ((w.templateId && w.templateId === template.id) || w.workoutType === nameOf(template)) {
            if ((w.date || '') > best) best = w.date;
        }
    }
    return best;
}

/**
 * The next workout to offer, or null when there's nothing honest to offer
 * (somebody who only ever adds as they go).
 *  - Workouts of your own: the one you haven't done for longest. One you made
 *    and never did comes first.
 *  - Starters: the next one in the set you're on.
 * @param {{templates?: object[], workouts?: object[]}} o - templates already without archived ones
 * @returns {{template: object, lastDate: string}|null}
 */
export function nextWorkout({ templates = [], workouts = [] } = {}) {
    const own = templates.filter(t => !t.isDefault);
    if (own.length) {
        const [first] = own
            .map((template, i) => ({ template, lastDate: lastDone(template, workouts), i }))
            .sort((a, b) => a.lastDate.localeCompare(b.lastDate) || a.i - b.i);
        return { template: first.template, lastDate: first.lastDate };
    }
    const done = templates
        .map(template => ({ template, lastDate: lastDone(template, workouts) }))
        .filter(x => x.lastDate)
        .sort((a, b) => b.lastDate.localeCompare(a.lastDate));
    if (!done.length) return null;
    const set = inSet(templates, done[0].template.starterSet || null);
    if (!done[0].template.starterSet || !set.length) return done[0];
    const next = set[(set.findIndex(t => t.id === done[0].template.id) + 1) % set.length];
    return { template: next, lastDate: lastDone(next, workouts) };
}

/**
 * Another day's workout with sets logged that was never finished: the newest,
 * within two weeks. Tomorrow's counts too: flying west puts the phone back a
 * day. `live` is the id of the one still going on (started before midnight).
 */
export function unfinishedWorkout(open = [], today, { maxDays = 14, live = null } = {}) {
    const day = (n) => {
        const d = new Date(`${today}T12:00:00`);
        d.setDate(d.getDate() + n);
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    };
    const from = day(-maxDays);
    const to = day(1);
    return open
        .filter(w => w.date !== today && w.date <= to && w.date >= from && !(live && (w.workoutId || w.id) === live) && loggedSets(w) > 0)
        .sort((a, b) => b.date.localeCompare(a.date))[0] || null;
}

export function loggedSets(w) {
    return Object.values(w?.exercises || {}).reduce((n, e) => n + (e?.sets || []).filter(s => s?.completed).length, 0);
}

/**
 * What that workout looks like finished: only the sets that were ticked, on
 * its own day. How long: from the start to the last save, kept believable
 * (an app left open all night isn't a ten-hour workout).
 */
export function finishedVersion(w) {
    const exercises = {};
    for (const [key, e] of Object.entries(w.exercises || {})) {
        const sets = (e?.sets || []).filter(s => s?.completed);
        if (sets.length) exercises[key] = { ...e, sets };
    }
    const start = Date.parse(w.startedAt || '');
    const saved = Date.parse(w.lastUpdated || '');
    const secs = Number.isFinite(start) && Number.isFinite(saved) ? Math.round((saved - start) / 1000) : 0;
    const totalDuration = Math.min(2 * 3600, Math.max(5 * 60, secs));
    const completedAt = Number.isFinite(start)
        ? new Date(start + totalDuration * 1000).toISOString()
        : `${w.date}T12:00:00.000Z`;
    return { exercises, totalDuration, completedAt };
}

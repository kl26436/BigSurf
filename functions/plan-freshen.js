// Plan freshen — the week's exercise changes, worked out on Sunday after the
// plan rolls and before the report card is written.
//
// Decides nothing itself: exercise-clock.js says what's due and what comes in.
// This loads the data, applies the few whole-week rules, and writes once per
// week. planChanges/{Monday} is both the record the app shows and the guard
// that makes a second run do nothing.

const { planTemplateIds, addDaysTo, isOrderPlan, rebaseOrder } = require('./plan-days');
const { loadPlanData } = require('./plan-roll');
const { answersFrom } = require('./program-catalog');
const { reportWeek, DEFAULT_TIME_ZONE } = require('./report-card');
const { planChanges, applyChanges } = require('./exercise-clock');
const { travelOn } = require('./gym-profile');
const { poolFor, avoidFor } = require('./plan-pool');
const { getSessionIntent, weekOverrideOf } = require('./session-intent');
const { planSuggestion } = require('./plan-suggest');

const AWAY_DAYS = 14;
const REBASE_DAYS = 14;

/** Which weeks only get what was asked for. */
function weekRules({ plan, programs, workouts, events, settings, today, monday }) {
    const program = programs.find(p => p.active === true) || null;
    const { mode } = getSessionIntent({ program, today: monday, manualDeload: weekOverrideOf(settings) });
    const light = mode === 'deload' || mode === 'peak';
    const lastDone = workouts.filter(w => w.completedAt && !w.cancelledAt).map(w => w.date).sort().at(-1) || null;
    const away = !lastDone || lastDone < addDaysTo(today, -AWAY_DAYS);
    const trip = Boolean(travelOn(monday, events));
    const isNew = Boolean(plan?.noChangesBefore && monday < plan.noChangesBefore);
    return { onlyAsked: light || away || trip || isNew || plan?.paused === true, firstWeekOfRun: program?.startDate === monday };
}

/**
 * @param {object} userRef
 * @param {object} data - plan-roll.js#loadPlanData, read again after the roll
 * @param {{today:string, nowIso:string}} at
 * @returns {Promise<{status:string, changes:number}>}
 */
async function freshenPlanForUser(userRef, data, { today, nowIso }) {
    const monday = addDaysTo(today, ((8 - new Date(`${today}T12:00:00`).getDay()) % 7) || 7);
    const ids = planTemplateIds(data.weekPlan);
    if (!ids.length) return { status: 'no_plan', changes: 0 };
    const ref = userRef.collection('planChanges').doc(monday);
    if ((await ref.get()).exists) return { status: 'already_done', changes: 0 };

    const templates = ids.map(id => data.templates.find(t => t.id === id)).filter(t => t && !t.archived);
    const { pool } = poolFor(data, { today });
    const rules = weekRules({ plan: data.plan, programs: data.programs, workouts: data.workouts, events: data.events, settings: data.settings, today, monday });
    const avoid = { ...avoidFor(data), likely: true, sure: true };
    const { changes } = planChanges({
        templates, workouts: data.workouts, pool, library: data.library, today, variety: data.plan?.variety || 'some',
        mainsMayChange: rules.firstWeekOfRun, onlyAsked: rules.onlyAsked, distinct: true, avoid, log: data.changeLog || [],
        maxLearn: answersFrom(data.settings, data.plan).experience === 'new' ? 2 : 3,
    });
    if (!changes.length) return { status: 'nothing_due', changes: 0 };

    // "Ask me first" holds the app's own ideas; what they asked for just happens.
    const ask = data.plan?.rotationPolicy !== 'auto';
    const doNow = ask ? changes.filter(c => c.asked) : changes;
    const before = [];
    for (const t of templates) {
        const mine = doNow.filter(c => c.templateId === t.id);
        if (!mine.length) continue;
        const tref = userRef.collection('workoutTemplates').doc(t.id);
        const snap = await tref.get();
        const rows = snap.exists && Array.isArray(snap.data().exercises) ? snap.data().exercises : [];
        const { exercises } = applyChanges(rows, mine, { today });
        before.push({ templateId: t.id, exercises: rows });
        await tref.set({ exercises, lastUpdated: nowIso }, { merge: true });
    }
    await ref.set({ week: monday, createdAt: nowIso, changes: changes.map(c => ({ ...c, state: doNow.includes(c) ? 'done' : 'waiting' })), before });
    await userRef.collection('meta').doc('sync').set({ serverWriteAt: nowIso, serverWriteBy: 'plan-freshen' }, { merge: true });
    return { status: 'ok', changes: doNow.length, waiting: changes.length - doNow.length };
}

/** Sunday, after the roll: keep an order's starting point recent, make next week's changes, then ask whether the plan still fits. */
async function weeklyPlanUpkeep(userRef, { now = new Date() } = {}) {
    const settingsSnap = await userRef.collection('preferences').doc('settings').get();
    const today = reportWeek(now, (settingsSnap.exists && settingsSnap.data()?.timeZone) || DEFAULT_TIME_ZONE).today;
    const nowIso = now.toISOString();
    const data = await loadPlanData(userRef, { today });
    const ref = userRef.collection('preferences').doc('weekPlan');
    const snap = await ref.get();
    const saved = snap.exists ? snap.data() : null;
    const upTo = addDaysTo(today, -REBASE_DAYS);
    if (isOrderPlan(saved) && (saved.place?.date || '') < upTo) await ref.set(rebaseOrder(saved, { workouts: data.workouts, templates: data.templates, upTo, nowIso }));
    const fresh = await freshenPlanForUser(userRef, data, { today, nowIso });
    // Its own try: a week's changes that are already saved must not be reported as failed.
    let suggestion = null;
    try {
        suggestion = planSuggestion(data, { today });
        if (suggestion) {
            await userRef.collection('plan').doc('current').set({ suggestion }, { mergeFields: ['suggestion'] });
            await userRef.collection('meta').doc('sync').set({ serverWriteAt: nowIso, serverWriteBy: 'plan-suggest' }, { merge: true });
        }
    } catch (e) {
        console.error('weeklyPlanUpkeep: suggestion failed', e);
        suggestion = null;
    }
    return { ...fresh, suggested: suggestion?.code || null };
}

module.exports = { freshenPlanForUser, weekRules, weeklyPlanUpkeep };

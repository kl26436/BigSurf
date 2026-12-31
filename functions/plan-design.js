// Plan design — the coach's side of making a plan. The coach writes one; the
// checker reads it before the person does. A plan that fails goes straight
// back with every problem named, and nothing is saved. One that passes is
// saved as a draft: a preview, not a change. Only "Use this plan" applies it.
//
// Who the plan is for, which types suit them and what counts as a good plan
// are the same rules the "How do you train?" screens use (plan-start.js).

const { allowed, MUSCLES, isExtra } = require('./exercise-pool');
const { checkPlan, weeklySets, WEEKLY, BIG_MUSCLES, DAYS_IN_ROW, MAX_ORDER } = require('./plan-check');
const { workoutsByWeek } = require('./plan-fit');
const { openSuggestion } = require('./plan-suggest');
const { fromOldPlan } = require('./change-words');
const { avoidFor } = require('./plan-pool');
const { planTemplateIds, addDaysTo } = require('./plan-days');
const { inferPattern } = require('./movement-patterns');
const { findInLibrary } = require('./exercise-taxonomy');
const { planWrites } = require('./plan-apply');
const { answersFrom, GOALS, EXPERIENCE, GEAR, MINUTES_PER_SET, PROGRAMS } = require('./program-catalog');
const { nextPrograms, roadAhead, stillToAsk } = require('./program-path');
const { plainWords } = require('./coach-words');
const { withDayNames, categoryFor } = require('./workout-names');
const { GYM_SIZES, JOINTS, toldLevel, levelOf, gymQuestion, rulesFrom, threeChoices, draftOf, problemsOf, answersToSave, goalFor, trainedOn, PROFILE_LEVEL } = require('./plan-start');

const VARIETY = ['steady', 'some', 'lots'];
/** A preview older than this isn't what "yes, use it" means. */
const PREVIEW_DAYS = 7;

const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const intIn = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const oneOf = (v, list) => (list.includes(v) ? v : null);
const someOf = (v, list) => (Array.isArray(v) ? v.filter(x => list.includes(x)) : null);

/** What they said in this conversation, over what the app already knew. */
function toldNow(told, known) {
    const t = told && typeof told === 'object' ? told : {};
    const joints = someOf(t.joints, JOINTS);
    return {
        ...known,
        days: intIn(t.days, 1, 7) || known.days, minutes: intIn(t.minutes, 15, 180) || known.minutes,
        goal: oneOf(t.goal, GOALS) || known.goal, experience: oneOf(t.experience, EXPERIENCE) || known.experience,
        variety: oneOf(t.variety, VARIETY) || known.variety, gymLevel: oneOf(t.gym, GYM_SIZES) || known.gymLevel,
        bringUp: someOf(t.bringUp, MUSCLES) || known.bringUp, gear: someOf(t.gear, GEAR) || known.gear,
        noDumbbells: typeof t.noDumbbells === 'boolean' ? t.noDumbbells : known.noDumbbells,
        bored: t.bored === true || known.bored, date: /^\d{4}-\d{2}-\d{2}$/.test(t.date || '') ? t.date : known.date,
        disliked: someOf(t.disliked, Object.keys(PROGRAMS)) || known.disliked, ...(joints ? { joints } : {}),
    };
}

/** Who the plan is for: what they've said, what's sore, their gym, and what carries over from the plan they're on. */
function personOf(data, { today }) {
    const { plan, settings, workouts } = data;
    const saved = plan?.answers || {};
    const known = {
        ...answersFrom(settings, plan), experience: levelOf({ settings, plan, workouts }), variety: plan?.variety || 'some',
        gymLevel: oneOf(saved.gymLevel, GYM_SIZES), noDumbbells: saved.noDumbbells === true, ...(Array.isArray(saved.joints) ? { joints: saved.joints } : {}),
    };
    const avoid = avoidFor(data);
    const gym = gymQuestion(data, { today });
    const current = planTemplateIds(data.weekPlan).map(id => data.templates.find(t => t.id === id)).filter(t => t && !t.archived);
    const rules = rulesFrom(data, known, gym, { today, notes: data.notes, settings });
    const old = current.length ? fromOldPlan({
        templates: current, workouts, pool: rules.pool, library: data.library, today, log: data.changeLog || [], variety: known.variety, avoid, maxLearn: known.experience === 'new' ? 2 : 3,
    }) : { mains: [], stale: [] };
    return { known, avoid, gym, current, ...old };
}

/** The rules with this conversation's answers in them. */
const rulesNow = (data, person, answers, today) => ({
    ...rulesFrom(data, answers, person.gym, { today, notes: data.notes, settings: data.settings }), mains: person.mains, stale: person.stale,
});

/** The type they're on and for how long, so a change can start from there. */
function onNow({ plan }, today) {
    const p = PROGRAMS[plan?.programId];
    return p ? { type: plan.programId, name: p.name, weeks: plan.startedOn ? Math.max(0, Math.floor((new Date(today) - new Date(plan.startedOn)) / 604800000)) : null } : null;
}

const orderOf = (wp) => (Array.isArray(wp?.order) ? wp.order : ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => wp?.days?.[d] || 'rest'));
/** A plan the way the coach sends one, so it can be changed and sent back. */
const asInput = (plan) => ({
    order: plan.order,
    days: plan.days.map(d => ({
        key: d.key, name: d.name,
        exercises: d.exercises.map(e => ({ name: e.name, ...(e.equipment ? { equipment: e.equipment } : {}), sets: e.sets, ...(e.repRange ? { repRange: e.repRange } : { reps: e.reps }), ...(e.role === 'primary' ? { main: true } : {}) })),
    })),
});

/** The model's input in the shape the checker reads. Names are matched to the pool's spelling. */
function draftFromInput(input, { pool, library }) {
    const byName = new Map([...library, ...pool].map(e => [e.name.toLowerCase(), e]));
    const row = (e) => {
        const said = clean(e?.name, 80);
        const known = byName.get(said.toLowerCase()) || findInLibrary(said, library);
        const name = known?.name || said;
        const [lo, hi] = Array.isArray(e?.repRange) && e.repRange.length === 2 ? e.repRange : [];
        const range = intIn(lo, 1, 50) && intIn(hi, lo, 50) ? [lo, hi] : null;
        const here = pool.filter(o => o.name === name && o.equipment);
        const machine = e?.equipment ? here.find(o => o.equipment.toLowerCase() === String(e.equipment).toLowerCase()) : here.sort((a, b) => b.times - a.times)[0];
        const hold = known?.hold || (known?.tags || []).includes('isometric');      // the pool says one, the library the other
        const reps = hold ? { reps: 1, progression: 'hold' } : { reps: range ? hi : intIn(e?.reps, 1, 50) || 10, ...(range ? { repRange: range } : {}) };
        return {
            name, machine: name, sets: intIn(e?.sets, 1, 8) || 0, ...reps,
            ...(machine ? { equipment: machine.equipment, equipmentId: machine.equipmentId } : (e?.equipment ? { equipment: clean(e.equipment, 80) } : {})),
            ...(known?.bodyPart ? { bodyPart: known.bodyPart } : {}), ...(known?.equipmentType ? { equipmentType: known.equipmentType } : {}),
            pattern: known?.pattern || inferPattern({ name }) || null, ...(e?.main === true ? { role: 'primary' } : {}),
        };
    };
    const days = (Array.isArray(input.days) ? input.days : []).slice(0, 10).map(d => ({
        key: clean(d?.key, 24), name: clean(d?.name, 40), exercises: (Array.isArray(d?.exercises) ? d.exercises : []).slice(0, 14).map(row),
    }));
    return { name: plainWords(clean(input.name, 60)).text, order: (Array.isArray(input.order) ? input.order : []).map(k => clean(k, 24)), days, why: plainWords(clean(input.why, 300)).text };
}

/** How many workouts a week they've really done lately, or null with no log. */
function reallyTrains(data, today) {
    const weeks = workoutsByWeek(data.workouts, today, { templates: data.templates });
    const recent = weeks.filter(n => n > 0);
    return { weeks, real: recent.length ? Math.round((recent.reduce((a, b) => a + b, 0) / recent.length) * 10) / 10 : null };
}

/**
 * One type, filled in for them: the plan the coach starts from. The same call
 * makes it for the look-up and for design_plan, so what the coach saw is what's used.
 */
function starterOf(type, data, person, answers, today) {
    if (!PROGRAMS[type]) return null;
    const { real } = reallyTrains(data, today);
    const full = { ...answers, days: answers.days || Math.max(2, Math.min(6, Math.round(real || 3))), minutes: answers.minutes || 60 };
    // The days it's made for that are nearest to how often they train.
    const days = Object.keys(PROGRAMS[type].order).map(Number).sort((a, b) => Math.abs(a - full.days) - Math.abs(b - full.days))[0];
    const made = draftOf(type, { ...full, days }, rulesNow(data, person, full, today));
    return made && withDayNames(made);
}

/** What the coach sent, over the plan it started from: a workout with the same key takes its place, the rest stay. */
function overBase(input, base) {
    const sent = Array.isArray(input.days) ? input.days : [];
    const keyOf = (d) => clean(d?.key, 24);
    const order = Array.isArray(input.order) && input.order.length ? input.order : base.order;
    const kept = base.days.map(d => sent.find(s => keyOf(s) === d.key) || d).filter(d => order.includes(keyOf(d)));
    return { ...input, order, days: [...kept, ...sent.filter(s => !base.days.some(d => d.key === keyOf(s)))] };
}

/** Everything the coach needs before writing a plan, in one look-up. `told`: what they've said in this conversation. */
function planOptions(data, { today, type = null, preview = null, answers: told = null }) {
    const person = personOf(data, { today });
    const { gym, current, mains } = person;
    // Said in this chat counts as asked, so askFirst never repeats a question they've just answered.
    const known = { ...toldNow(told, person.known), ...(told?.goal ? { goalAsked: true } : {}), ...(Array.isArray(told?.joints) ? { soreAsked: true } : {}) };
    const rules = rulesNow(data, person, known, today);
    const { avoid } = rules;
    const maxLearn = known.experience === 'new' ? 2 : 3;
    const exercises = {};
    const canDo = rules.pool.filter(x => x.addOn !== 'only' && allowed(x, { avoid, maxLearn }));
    for (const o of canDo.filter(x => !isExtra(x))) {
        const list = exercises[o.pattern] = exercises[o.pattern] || {};
        const e = list[o.name] = list[o.name] || { kind: o.compound ? 'big' : 'small', timesDone: 0 };
        e.timesDone = Math.max(e.timesDone, o.times);
        if (o.last && (!e.last || o.last > e.last)) e.last = o.last;
        const hardOn = (o.joints || []).filter(j => avoid.joints.includes(j));
        if (hardOn.length) e.hardOn = hardOn;          // theirs already, so allowed; the coach should still know
        if (o.equipment) (e.machines = e.machines || []).push(o.equipment);
    }
    // Names only: there for variety, not to build a plan around.
    const lessCommon = {};
    if (maxLearn > 2) for (const o of canDo.filter(isExtra)) (lessCommon[o.pattern] = lessCommon[o.pattern] || []).push(o.name);
    const { weeks, real } = reallyTrains(data, today);
    const starter = starterOf(type, data, person, known, today);
    return {
        ...(starter ? { starter: { type, ...(starter.check.ok ? { passes: true } : { problems: problemsOf(starter.check).slice(0, 8) }), ...asInput(starter) } } : {}),
        ...(preview ? { preview: { draftId: preview.id, name: preview.name, inUse: Boolean(preview.usedAt), ...(preview.programId ? { type: preview.programId } : {}), ...asInput(preview) } } : {}),
        onNow: onNow(data, today), suggested: openSuggestion(data, today),
        askFirst: stillToAsk({ ...known, sore: avoid.joints, reallyTrains: real, askLevel: !toldLevel(data.settings, data.plan) && !told?.experience, askGym: gym.ask && !told?.gym }).map(q => q.ask),
        told: { days: known.days, minutes: known.minutes, goal: known.goal, experience: known.experience, variety: known.variety, bringUp: known.bringUp, gear: known.gear, date: known.date, disliked: known.disliked },
        sore: avoid.joints, neverPick: avoid.names, mainLifts: mains, gym: gym.location, gymSize: gym.level,
        workoutsInRecentWeeks: weeks, minutesPerSet: MINUTES_PER_SET,
        now: current.length ? { workouts: current.map(t => t.name || t.id), setsPerWeek: weeklySets({ order: orderOf(data.weekPlan), days: current.map(t => ({ key: t.id, exercises: t.exercises || [] })) }) } : null,
        checks: { setsPerWeekToAimFor: WEEKLY.aim[known.goal] || WEEKLY.aim.both, atLeast: WEEKLY.floor, forEachOf: BIG_MUSCLES, mostDaysInARow: known.experience === 'new' ? DAYS_IN_ROW.fine : DAYS_IN_ROW.most, longestOrder: MAX_ORDER },
        exercises, ...(Object.keys(lessCommon).length ? { lessCommon } : {}),
    };
}

/** What's kept with the plan, so it's never asked twice. */
const toKeep = (answers, gym) => ({
    ...answersToSave(answers, gym), likesAsked: true, ...(answers.date ? { date: answers.date } : {}), ...(answers.bored ? { bored: true } : {}),
});

/** A plan they described has to be the plan they get, rest days included. The rest is the coach's to work out. */
function notAsAsked(asked, { order, days }) {
    const { workouts, daysBeforeRepeat: length } = asked && typeof asked === 'object' ? asked : {};
    const out = [];
    if (intIn(length, 1, MAX_ORDER) && order.length !== length) out.push(`They asked for ${length} days before it repeats, rest days included, and this is ${order.length}. Put the rest days where they said. How many days a week they come doesn’t change that: when they miss a day, the next workout waits.`);
    if (intIn(workouts, 1, 10) && days.length !== workouts) out.push(`They asked for ${workouts} different workouts, and this has ${days.length}. If they only said how many days a week, leave theyDescribed out.`);
    return out;
}

/** @param {object} data - plan-roll.js#loadPlanData */
async function designPlan(userRef, sent, data, { today, nowIso, preview = null }) {
    const person = personOf(data, { today });
    const answers = toldNow(sent.answers, person.known);
    const { pool, avoid } = rulesNow(data, person, answers, today);
    let input = sent;
    if (sent.startFrom === 'starter') {
        const starter = starterOf(sent.type, data, person, answers, today);
        if (!starter) return { error: { code: 'invalid_input', message: 'startFrom "starter" needs the type of plan it starts from.', hint: 'Pass type, or send the whole plan in order and days.' } };
        input = overBase(sent, asInput(starter));
    } else if (sent.startFrom === 'preview') {
        if (!preview) return { error: { code: 'not_found', message: 'There’s no recent preview to start from.', hint: 'Use startFrom "starter" with a type, or send the whole plan in order and days.' } };
        input = overBase({ ...sent, type: sent.type || preview.programId }, asInput(preview));
    }
    const type = PROGRAMS[input.type] ? input.type : null;
    const draft = { ...draftFromInput(input, { pool, library: data.library }), programId: type, ...(type && PROGRAMS[type].gentle ? { gentle: true } : {}) };
    if (!draft.name) return { error: { code: 'invalid_input', message: 'name is required' } };
    draft.days = draft.days.map(d => (categoryFor(d.name) ? { ...d, category: categoryFor(d.name) } : d));
    const check = checkPlan(draft, { answers, pool, library: data.library, avoid, keep: person.mains });
    const problems = [...notAsAsked(sent.theyDescribed, draft), ...check.errors.map(e => e.message)];
    if (problems.length) {
        return {
            error: {
                code: 'plan_failed_check', message: `Not shown to the user: ${problems.length} thing${problems.length === 1 ? '' : 's'} to fix.`,
                problems: problems.slice(0, 12), setsPerWeek: check.sets,
                hint: 'Fix every problem and send it again the same way: the whole plan, or with startFrom only the workouts that differ. If one can’t be fixed without going against what the user asked for, stop and tell them which.',
            },
        };
    }
    const id = `draft_${new Date(nowIso).getTime()}`;
    const { gym } = person;
    const doc = {
        id, ...draft, answers: toKeep({ ...answers, days: answers.days || null, minutes: answers.minutes || null }, gym), source: 'coach', createdAt: nowIso,
        // A size they just told us goes on the gym itself when the plan is used.
        gym: gym.ask && gym.locationId && answers.gymLevel ? { locationId: gym.locationId, level: answers.gymLevel } : null,
        // Goes with the plan when it's used. Their level only if they've just said it: otherwise it's our guess.
        settings: { ...(goalFor(draft, answers) ? { weeklyGoal: goalFor(draft, answers) } : {}), ...(oneOf(input.answers?.experience, EXPERIENCE) ? { profileExperience: PROFILE_LEVEL[answers.experience] } : {}) },
        check: { notes: check.notes, sets: check.sets },
    };
    await userRef.collection('planDrafts').doc(id).set(doc);
    // The same forecast the Plan page shows, so the coach doesn't make one up.
    const next = type ? roadAhead({ current: type, answers: { ...answers, days: answers.days || 3 }, startedOn: today, tried: data.plan?.tried || [], steps: 1 })[1] : null;
    return {
        result: {
            draftId: id, shown: 'The user now sees this plan with a "Use this plan" button. Nothing has changed yet: tapping it is what starts the plan.', setsPerWeek: check.sets, notes: check.notes.map(n => n.message),
            ...(type ? { stayOnIt: `${PROGRAMS[type].stay.join(' to ')} weeks` } : {}), ...(next ? { probablyNext: next.name } : {}),
            ...(avoid?.joints?.length ? { aboutWhatHurts: 'Name what’s lighter for it. Then tell them to go only as deep or as far as feels fine, and to say so if it gets worse. Don’t say why lighter helps, and never that something won’t hurt.' } : {}),
        },
        actionCard: { kind: 'plan_draft', name: draft.name, draftId: id, why: draft.why, order: draft.order, days: draft.days.map(d => ({ key: d.key, name: d.name, exercises: d.exercises.length })), summary: `${draft.order.length} days, then repeat` },
    };
}

/** What each day of a plan is called, in order. */
function dayNamesOf(plan) {
    const names = new Map(withDayNames(plan).days.map(d => [d.key, d.name]));
    return plan.order.map(k => names.get(k) || 'Rest');
}

/**
 * Three ways they could train, as a card with a button each. The coach may add
 * one idea of its own, such as "the one your friend does".
 */
function offerPrograms(input, data, { today }) {
    const person = personOf(data, { today });
    const answers = toldNow(input.answers, person.known);
    if (!answers.days) return { error: { code: 'ask_first', message: 'You don’t know how many days a week they train. Ask, or read workoutsInRecentWeeks from get_plan_options.', hint: 'Ask them, then call this again.' } };
    if (!answers.minutes) answers.minutes = 60;
    const current = data.plan?.programId || null;
    const lead = input.reason && input.reason !== 'new' ? nextPrograms({ current, answers, reason: input.reason, weeksOn: onNow(data, today)?.weeks || 0, tried: data.plan?.tried || [] }) : [];
    // Each one is built for their gym and checked first, so nothing is offered that can't be made.
    const { choices, closest } = threeChoices(answers, rulesNow(data, person, answers, today), { current, lead });
    const idea = input.ownIdea;
    const own = clean(idea?.name, 40) && Array.isArray(idea.days) && idea.days.length
        ? { id: null, name: clean(idea.name, 40), about: plainWords(clean(idea.about, 160)).text, why: plainWords(clean(idea.why, 200)).text, catch: plainWords(clean(idea.catch, 160)).text, stay: null, pick: false, days: idea.days.slice(0, MAX_ORDER).map(d => (/^(rest|day off|off)$/i.test(clean(d, 30)) ? 'Rest' : clean(d, 30))) } : null;
    const cards = [...(own ? [own] : []), ...choices.map(({ id, name, about, why, catch: c, stay, pick, plan }) => ({ id, name, about, why, catch: c, stay, pick, days: dayNamesOf(plan) }))].slice(0, 3);
    if (!cards.length) {
        return { error: { code: 'nothing_fits', message: `No type of plan passes the check with these answers.${closest ? ` ${closest.name} comes closest, but: ${problemsOf(closest.check).slice(0, 4).join(' ')}` : ''}`, hint: 'Tell them what’s in the way in plain words, and ask for the one thing that would fix it: another day, more time, or a piece of equipment.' } };
    }
    return {
        result: {
            shown: 'The user now sees these as cards, and the one with yourPick is marked "Coach’s pick". Recommend that one by the name on its card: why it suits them and its catch, in two or three sentences of your own, then one short question or “tap a card”. Stop there. The cards say the rest, the other choices included.',
            choices: cards.map(c => ({ type: c.id, name: c.name, yourPick: c.pick, why: c.why, catch: c.catch, round: c.days.join(', ') })),
            after: choices[0] ? roadAhead({ current: choices[0].id, answers, startedOn: today, steps: 1 })[1] || null : null, sore: person.avoid.joints,
        },
        actionCard: { kind: 'program_choices', name: 'Ways you could train', summary: `${cards.length} to choose from`, choices: cards },
    };
}

/** The newest preview, if it's recent. A later turn has only the words of this one, so this is how the coach finds it again. */
async function latestPreview(userRef, { today }) {
    const snap = await userRef.collection('planDrafts').orderBy('createdAt', 'desc').limit(1).get();
    const draft = snap.docs[0]?.data() || null;
    return draft && addDaysTo(String(draft.createdAt).slice(0, 10), PREVIEW_DAYS) >= today ? draft : null;
}

/** A workout that's been started and not finished. Changing the plan under it would lose its place. */
async function workoutRunning(userRef, today) {
    const snap = await userRef.collection('workouts').where('date', '==', today).get();
    return snap.docs.map(d => d.data()).some(w => w.startedAt && !w.completedAt && !w.cancelledAt);
}

/**
 * Write a preview the person said yes to, as one batch: half a plan (new days,
 * old workouts) is worse than none. The app's own button does the same in
 * js/core/features/plan-use.js.
 */
async function applyPlanDraft(db, userRef, draftId, data, { today, nowIso }) {
    const snap = draftId ? await userRef.collection('planDrafts').doc(draftId).get() : null;
    const draft = draftId ? (snap.exists ? snap.data() : null) : await latestPreview(userRef, { today });
    if (!draft) return { error: { code: 'not_found', message: 'There’s no plan preview to use.', hint: 'Make it again with design_plan.' } };
    if (draft.usedAt) return { error: { code: 'already_used', message: 'They’re already on this plan.' } };
    if (await workoutRunning(userRef, today)) return { error: { code: 'workout_running', message: 'They have a workout going.', hint: 'Tell them to finish or cancel it first, then tap Use this plan.' } };
    // Both as saved: loadPlanData shows an order as this week's days, and adds what hurts to the plan.
    const [weekPlanSnap, planSnap] = await Promise.all([userRef.collection('preferences').doc('weekPlan').get(), userRef.collection('plan').doc('current').get()]);
    const active = data.programs.filter(p => p.active === true);
    const w = planWrites({
        draft, today, nowIso, trainedToday: trainedOn(data.workouts, today), stamp: new Date(nowIso).getTime().toString(36),
        now: { weekPlan: weekPlanSnap.exists ? weekPlanSnap.data() : null, plan: planSnap.exists ? planSnap.data() : null, program: active[0] || null, events: data.events },
    });
    const at = (name, id) => userRef.collection(name).doc(id);
    const settings = draft.settings || {};
    const batch = db.batch();
    for (const t of w.templates) batch.set(at('workoutTemplates', t.id), t.data);
    batch.set(at('preferences', 'weekPlan'), w.weekPlan);
    // mergeFields, not merge: merge would mix the old answers and sore joints into the new ones.
    batch.set(at('plan', 'current'), w.plan, { mergeFields: Object.keys(w.plan) });
    batch.set(at('programs', w.program.id), w.program.data);
    for (const p of active) batch.set(at('programs', p.id), { active: false, state: 'superseded', endedOn: today, lastUpdated: nowIso }, { merge: true });
    batch.set(at('planBefore', w.before.id), { ...w.before.data, draftId: draft.id, weeklyGoal: data.settings?.weeklyGoal ?? null });
    batch.set(at('planDrafts', draft.id), { usedAt: nowIso, beforeId: w.before.id }, { merge: true });
    if (Object.keys(settings).length) batch.set(at('preferences', 'settings'), settings, { merge: true });
    if (draft.gym?.locationId) batch.set(at('locations', draft.gym.locationId), { equipmentLevel: draft.gym.level }, { merge: true });
    batch.set(at('meta', 'sync'), { serverWriteAt: nowIso, serverWriteBy: 'plan-draft' }, { merge: true });
    await batch.commit();
    const first = draft.days.find(d => d.key === draft.order.find(k => k !== 'rest'));
    return { result: { name: draft.name, firstWorkout: first?.name || null, starts: w.weekPlan.restedOn === today ? 'tomorrow' : 'today', draftId: draft.id, beforeId: w.before.id, settings } };
}

module.exports = { planOptions, offerPrograms, designPlan, draftFromInput, latestPreview, applyPlanDraft, personOf, toldNow, rulesNow, reallyTrains };

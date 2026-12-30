// Own plan talk — the trainer's side of talking about the plan someone is
// already on, often standing in the gym.
//
// Server-only. The same rules and lists as a talk about a new plan
// (plan-talk.js), with two differences. The trainer also gets what today is and
// how each exercise has been going. And its tools only offer: the app marks the
// offer in the plan, and nothing changes until they tap "Just today" or "From
// now on". Nothing is saved from here. Moving days for once is move-days-talk.js,
// other exercises for a while is for-now-talk.js.

const { coachSettings, PLAIN_WORDS_RULE } = require('./coach-prompts');
const { personOf, toldNow, draftFromInput } = require('./plan-design');
const { checkAgain, setsLine } = require('./plan-start');
const { whatChanged, listWords, paceOf } = require('./plan-diff');
const { rowName } = require('./exercise-pool');
const { thingFor } = require('./gym-finds');
const { slotAge } = require('./exercise-clock');
const { convertToUnit } = require('./coach-outcomes');
const { plainWords } = require('./coach-words');
const { movingDays, MOVE_TOOL, MOVE_PROMPT } = require('./move-days-talk');
const { changingForNow, handOver, FOR_NOW_TOOL, FOR_NOW_PROMPT, HAND_OVER_TOOL, HAND_OVER_PROMPT } = require('./for-now-talk');
const {
    CHANGE_TOOL, CHOOSING, THEIR_GYM, HURTS, LOOK_FOR, saidIn, rulesWith, personText, planText, placeOf, inText, readChange, tryChange, onlyForOnce, refuse, findsOf, gymLine, clean, same, list,
} = require('./plan-talk');

const NO_DAYS = 'How many days there are, which workout is on which day, or another plan: they change that on the Plan page.';
const OWN_TALK_PROMPT = `You are the trainer inside a workout app. Someone is in the middle of a plan and talks to you while they look at it, often at the gym. You can’t change their plan. You can offer a change: the app marks it in their plan, and they take it or leave it with a tap. Talk like a good trainer standing next to them: plain, friendly, direct.

HOW TO ANSWER
- One to four short sentences, about 60 words in all: they read it standing in the gym. No lists, headings, bold, emoji or dashes. Everyday words: "front of your thighs", not "quads".
- If they ask for something, don't like something, or something is in the way, make the offer first with offer_change, then say what you would do and why. Say nothing before it. There's only an offer when the tool lists it. If you really can't tell what they want, ask one short question and offer nothing.
- Say what you WOULD do: "I'd start with the squat." Never say it's done, changed, swapped or in their plan, because it isn't until they tap. Don't read the whole offer out or explain the buttons: the app shows both under your answer.
- "Aren't these two the same?" is a complaint, not only a question. If they're right, offer to change one of them.
- If they only ask a question, answer it and offer nothing. Use what they really lifted.
- Leave alone what's going well. An exercise that's still going up is a reason to keep it, and say so. One that hasn't gone up in a while is a good one to change.
- If their idea would make the plan worse, say so honestly and offer something better. It's their plan: if they still want it, offer it.

TODAY OR FROM NOW ON
- Send only_today when it's about today: little time, a machine that's taken, a bad night, something that's sore today. Leave it out when it's about the plan: they're bored with something, two exercises feel the same, they want more of something.
- A machine that's taken: put it later in the workout and start with something else, or give them another exercise for today.
- Little time: keep the big exercises and leave out small ones that can wait a week.
- Every offer is counted from their plan as it is. If one is still open and they want it a little different, send all of it again with that in it.

${CHOOSING}

${THEIR_GYM}

${HURTS}

WHAT YOU CAN'T DO HERE
- ${NO_DAYS} A workout that's running or done stays as it is: during a workout they tap the exercise itself to do something else. Weights are picked in the workout. Say so if they ask.

${PLAIN_WORDS_RULE}`;

/** With days that can be moved for once. Every week, and how many there are, stays theirs to change. */
const MOVES_TOO = OWN_TALK_PROMPT
    .replace('make the offer first with offer_change,', 'make the offer first, with offer_change for exercises or move_days for days,')
    .replace('WHAT YOU CAN\'T DO HERE', `${MOVE_PROMPT}\n\nWHAT YOU CAN'T DO HERE`)
    .replace(NO_DAYS, 'Other days every week, how many days there are, or another plan: they change that on the Plan page, under "Change something".');

/** And with workouts that can be different for a while. whole: another part of the coach is there to take the rest. */
const forNowToo = (prompt, whole) => {
    const more = prompt.replace('WHAT YOU CAN\'T DO HERE', `${FOR_NOW_PROMPT}\n\nWHAT YOU CAN'T DO HERE`)
        .replace('something that\'s sore today. Leave it out', 'a bad day. Leave it out').replace(' or move_days for days,', ', move_days for days, or change_for_now for another gym, a trip or something sore,');
    return whole ? more.replace(/(WHAT YOU CAN'T DO HERE\n)- .*? A workout that/, `$1- ${HAND_OVER_PROMPT}\n- A workout that`) : more;
};

/** The change tool's own fields, for days that already exist. */
const { swaps, gym, theyInsist, days } = CHANGE_TOOL.input_schema.properties;
const { name: dayName, ...dayFields } = days.items.properties;
const OFFER_TOOL = {
    name: 'offer_change',
    description: 'Shows them a change to their plan, to take or leave. Nothing changes until they tap. To trade, take out or add an exercise, use swaps: that’s nearly everything people ask for. Use days only for other sets or reps, or a new order inside a day. The answer lists the whole offer. If it says NOTHING IS OFFERED, they see nothing.',
    input_schema: {
        type: 'object',
        properties: {
            only_today: { type: 'boolean', description: 'True when it’s only for today’s workout. Leave it out for a change from now on.' },
            swaps,
            days: {
                ...days, description: 'Only the days that change. A day goes in whole, with every exercise it should have, in order. An exercise that stays keeps its sets, reps and machine unless you send new ones.',
                items: { ...days.items, properties: { ...dayFields, key: { type: 'string', description: 'The day’s key from the plan.' } } },
            },
            gym, theyInsist,
        },
    },
};

const NOT_OFFERED = 'NOTHING IS OFFERED. They see no change they can tap. Don’t tell them you offered one.';
const OFFERING = {
    no: 'not_offered', none: 'nothing_offered', message: NOT_OFFERED,
    nothing: 'There was nothing in it that’s different from their plan.', newDay: 'Use a key from the plan. Days can’t be added or moved with this.',
};
const NOT_YET = 'Nothing has changed. The app shows this under your answer, for them to take or leave. Say what you would do and why, not that it’s done.';

const finished = (w) => w?.completedAt && !w.cancelledAt;
const isTrue = (v) => v === true || v === 'true';
const round = (n) => Math.round(n * 10) / 10;

/** "310 lbs for 10, 10 and 9": the sets of the last time, a weight said once for the sets it was used for. */
function setsText(sets, unit) {
    const runs = [];
    for (const s of sets) {
        const weight = Number(s.weight) > 0 ? round(convertToUnit(Number(s.weight), s.originalUnit || 'lbs', unit)) : 0;
        if (runs.at(-1)?.weight === weight) runs.at(-1).reps.push(s.reps || '?'); else runs.push({ weight, reps: [s.reps || '?'] });
    }
    return listWords(runs.map(r => (r.weight ? `${r.weight} ${unit} for ${listWords(r.reps)}` : `${listWords(r.reps)} reps`)));
}

/** How one exercise has been going, for its line in the plan. */
function historyOf(row, { workouts, saved, unit, today }) {
    const name = rowName(row);
    let last = null;
    for (const w of workouts) { // newest first
        const at = Object.entries(w.exercises || {}).find(([k, ex]) => same(w.exerciseNames?.[k] || ex?.name || ex?.machine, name));
        const sets = at ? list(at[1].sets).filter(s => s && s.completed !== false && (s.type || 'working') !== 'warmup' && (s.reps || s.weight)) : [];
        if (sets.length) { last = { date: w.date, sets, on: at[1].equipment }; break; }
    }
    const kept = list(saved?.exercises).find(r => same(rowName(r), name));
    const age = slotAge(kept || row, { workouts, today, template: saved });
    return [
        last ? `last time ${last.date}: ${setsText(last.sets, unit)}${last.on && row.equipment && !same(last.on, row.equipment) ? `, on ${last.on}` : ''}` : 'never done yet',
        ...(age.improving ? ['still going up'] : age.stuckVisits ? [`hasn’t gone up in ${age.stuckVisits} workouts`] : []),
        ...(age.skipped > 1 ? [`left out the last ${age.skipped} times`] : []),
        ...(kept?.keep ? ['they asked to keep it'] : []),
        ...(kept?.rotatedFrom && kept.rotatedAt ? [`came in for ${kept.rotatedFrom} on ${String(kept.rotatedAt).slice(0, 10)}`] : []),
    ].map(t => ` | ${t}`).join('');
}

const STATES = { todo: 'not started', running: 'they’re in the middle of it', done: 'done' };

/**
 * One talk turn.
 * @param {object} data - plan-roll.js#loadPlanData
 * @param {object} onScreen - js/core/features/own-plan.js#ownScreen
 * @param {{today: string, memoryBlock?: string}} opts
 * @returns {{request: object, messagesFor: (turns: Array) => Array, executors: object}|null} null when there's no plan to talk about
 */
function ownPlanTalk(data, onScreen, { today, memoryBlock = '' }) {
    const seen = onScreen?.plan;
    const running = onScreen?.running;
    if (!running || !list(seen?.order).length || !list(seen.days).length || !seen.days.every(d => clean(d?.key, 24) && list(d.exercises).length)) return null;
    const person = personOf(data, { today });
    const answers = toldNow({ ...onScreen.answers, gym: onScreen.answers?.gymLevel }, person.known);
    const perSet = paceOf(data.workouts);
    const dayNames = list(seen.dayNames).length === seen.order.length ? seen.dayNames.map(n => clean(n, 12)) : null;
    const checked = (plan, rules) => checkAgain(plan, answers, { ...rules, mains: [] });
    const rowsOf = (rows, rules) => draftFromInput({ days: [{ key: 'x', exercises: rows }] }, rules).days[0].exercises;

    let finds = {};
    let rules = rulesWith(data, person, answers, finds, today);
    const plan = checked({
        name: plainWords(clean(seen.name, 60)).text, programId: null, why: '', order: seen.order.map(k => clean(k, 24)), ...(dayNames ? { dayNames } : {}),
        days: seen.days.slice(0, 21).map(d => ({ key: clean(d.key, 24), name: plainWords(clean(d.name, 40)).text || 'Workout', exercises: rowsOf(d.exercises, rules) })),
    }, rules);
    const todayKey = plan.days.some(d => d.key === running.today) ? running.today : null;
    const withDay = (p, key, exercises) => ({ ...p, days: p.days.map(d => (d.key === key ? { ...d, exercises } : d)) });
    const just = todayKey && list(running.just).length ? rowsOf(running.just, rules) : null;
    const planToday = just ? checked(withDay(plan, todayKey, just), rules) : plan;
    const labelOf = (key) => `${placeOf(plan, plan.order.indexOf(key))}, ${plan.days.find(d => d.key === key).name}`;

    const moving = movingDays(running, { data, plan, today });

    const forNow = moving && changingForNow(running, { data, plan, rules: () => rules, today, todayKey, maxLearn: answers.experience === 'new' ? 2 : 3 });

    const system = [
        { type: 'text', text: forNow ? forNowToo(MOVES_TOO, forNow.whole) : moving ? MOVES_TOO : OWN_TALK_PROMPT },
        { type: 'text', text: personText(data, person, rules, answers, today) + memoryBlock, cache_control: { type: 'ephemeral' } },
    ];

    const log = list(data.workouts).filter(finished).sort((a, b) => b.date.localeCompare(a.date));
    const monday = mondayOf(today);
    const saved = (key) => list(data.templates).find(t => t.id === running.ids?.[key]) || null;
    const doneThisWeek = (day) => log.some(w => w.date >= monday && (w.templateId ? w.templateId === saved(day.key)?.id : same(w.workoutType, saved(day.key)?.name || day.name)));

    /** Their plan, with where they are in it and how each exercise has been going. */
    function ownText() {
        const day = (key) => (key === todayKey ? `, TODAY, ${STATES[running.state] || STATES.todo}` : doneThisWeek(plan.days.find(d => d.key === key)) ? ', done this week' : '');
        const row = (r, d) => historyOf(r, { workouts: log, saved: saved(d.key), unit: data.unit || 'lbs', today });
        const open = running.offer?.days && offerIn(running.offer.today ? planToday : plan, running.offer.days);
        return [
            planText(plan, rules, perSet, answers, { title: `THE PLAN THEY’RE ON: ${plan.name || 'no name'}. It’s ${weekdayOf(today)}.`, day, row }),
            ...(todayKey ? [] : [running.state === 'running' ? 'They’re in the middle of a workout that isn’t in the plan.' : 'Today is a day off.']),
            ...(just ? [`JUST TODAY ${labelOf(todayKey).split(', ').slice(1).join(', ')} is different: ${just.map(r => `${rowName(r)}, ${setsLine(r)}`).join('; ')}. Next time it’s back to normal.`] : []),
            ...(moving ? [moving.text] : []),
            ...(moving?.open ? [`YOUR OPEN OFFER, not taken yet, for these days once: ${moving.open}`] : []),
            ...(forNow?.text ? [forNow.text] : []),
            ...(forNow?.open ? [`YOUR OPEN OFFER, not taken yet, ${forNow.open}`] : []),
            ...(open?.length ? [`YOUR OPEN OFFER, not taken yet, ${running.offer.today ? 'today only' : 'from now on'}: ${open.join(' ')}`] : []),
        ].join('\n');
    }
    function offerIn(from, sent) {
        const rows = list(sent).filter(d => plan.days.some(x => x.key === d?.key) && list(d.exercises).length);
        return rows.length ? whatChanged(from, checked(rows.reduce((p, d) => withDay(p, d.key, rowsOf(d.exercises, rules)), from), rules), { perSet }) : [];
    }

    const text = ownText();

    function messagesFor(turns) {
        const said = saidIn(turns);
        const last = said.pop();
        const { openDay, picked } = onScreen;
        const at = plan.days.find(d => d.key === picked?.day && [...d.exercises, ...(d.key === todayKey ? list(just) : [])].some(r => same(rowName(r), picked.name)));
        const where = at ? `They tapped ${clean(picked.name, 80)} on ${inText(placeOf(plan, plan.order.indexOf(at.key)))} before writing this.`
            : (plan.days.some(d => d.key === openDay) ? `They have ${inText(labelOf(openDay))}, open.` : 'No day is open.');
        return [...said, { role: 'user', content: `${text}\n\n${where}\n\nThey say: ${last?.content || ''}` }];
    }

    /** What's offered in this answer so far. Later calls add to it, or replace a day in it. */
    let offer = null;
    const ONE_AT_A_TIME = 'There’s one offer at a time, and this answer has one already. It stays. Tell them you’ll do the rest once they’ve answered it.';
    const already = () => refuse('one_at_a_time', ONE_AT_A_TIME);
    let moved = false;

    function moveDays(input) {
        if (offer || changed) return already();
        const got = moving.move(input);
        if (!got.error) moved = true;
        return got;
    }

    let changed = false;
    function changeForNow(input) {
        if (offer || moved || changed) return already();
        const got = forNow.change(input);
        if (got.actionCard) changed = true;
        return got;
    }

    function offerChange(input) {
        if (moved || changed) return already();
        const onlyToday = isTrue(input?.only_today);
        const no = (problem) => refuse(OFFERING.no, OFFERING.message, { problems: [problem], hint: 'Fix it and send it again, or tell them why it can’t be done.' });
        // Nothing to fix in it: today just can't be changed, and the answer says so itself (asOffered).
        const notToday = (problem) => refuse(NOT_TODAY, OFFERING.message, { problems: [problem], hint: 'Don’t send it again. Tell them what they can do instead.' });
        if (onlyToday && !todayKey) return notToday('There’s no workout from the plan today, so nothing can be for today only.');
        if (onlyToday && running.state !== 'todo') return notToday(running.state === 'done' ? 'Today’s workout is already done.' : 'They’re in the middle of today’s workout, and that one stays as it is. They tap the exercise in the workout to do something else.');

        const base = onlyToday ? planToday : plan;
        const start = offer && offer.today === onlyToday ? offer.plan : base;
        const talk = { data, person, answers, today, perSet, checked, words: OFFERING, sameDays: true, oneDay: onlyToday };
        let got = tryChange(input, { plan: start, rules, finds }, talk);
        if (got.error && start !== base) {
            // It may be another idea for a day that's in the offer already: that day starts again.
            const keys = readChange(input, start, rules).days.map(d => d.key);
            const again = keys.reduce((p, k) => { const d = base.days.find(x => x.key === k); return d ? withDay(p, k, d.exercises) : p; }, start);
            got = tryChange(input, { plan: checked(again, rules), rules, finds }, talk);
        }
        if (got.error) return got;
        const { next, news, soft, notes, lookFor } = got;
        const touched = next.days.filter(d => JSON.stringify(d.exercises) !== JSON.stringify(base.days.find(x => x.key === d.key).exercises));
        if (onlyToday && touched.some(d => d.key !== todayKey)) return no(`${labelOf(touched.find(d => d.key !== todayKey).key)}, isn’t today. Only today’s workout can be changed for today.`);

        rules = got.rules; finds = got.finds;
        offer = { today: onlyToday, plan: next };
        const lines = whatChanged(base, next, { perSet });
        const forToday = running.state === 'todo' && touched.length > 0 && touched.every(d => d.key === todayKey);
        // Gone because the gym doesn't have it: other gyms can keep it.
        const notHere = touched.flatMap(d => base.days.find(x => x.key === d.key).exercises.filter(r => !d.exercises.some(x => same(x.name, r.name))))
            .map(r => r.name).filter(n => (rules.finds[thingFor(n)] || rules.finds[n.toLowerCase()]) === 'no');
        return {
            result: {
                ...(news.length ? { remembered: news.map(g => gymLine(g, person.gym.location)) } : {}),
                ...(lines.length ? { offered: lines, forHowLong: onlyToday ? 'today only' : 'from now on', notYet: NOT_YET } : {}),
                ...(soft.length ? { stillWrong: soft } : {}), ...(notes.length ? { worthKnowing: notes.slice(0, 4) } : {}),
                ...(lookFor.length ? { lookFor, sayThis: LOOK_FOR } : {}),
                ...(news.length && !person.gym.locationId ? { notKept: 'No gym is saved, so this counts for this talk only.' } : {}),
            },
            actionCard: {
                kind: 'plan_offer',
                ...(touched.length ? {
                    today: onlyToday, lines, days: touched.map(({ key, name, exercises }) => ({ key, name, exercises })),
                    // With a version of its own today, the two start from different workouts, so one can't stand in for the other.
                    canToday: forToday && (onlyToday || !just), canAlways: !onlyToday || (!just && !onlyForOnce(base, next)), ...(notHere.length ? { notHere } : {}),
                } : {}),
                ...(Object.keys(finds).length ? { finds: news.length ? findsOf(news) : finds, locationId: person.gym.locationId || null } : {}),
            },
        };
    }

    return {
        request: { ...coachSettings('medium'), max_tokens: 16000, system, tools: [OFFER_TOOL, ...(moving ? [MOVE_TOOL] : []), ...(forNow ? [FOR_NOW_TOOL, ...(forNow.whole ? [HAND_OVER_TOOL] : [])] : [])] },
        messagesFor,
        executors: { offer_change: offerChange, ...(moving ? { move_days: moveDays } : {}), ...(forNow ? { change_for_now: changeForNow, ...(forNow.whole ? { hand_over: handOver } : {}) } : {}) },
    };
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const dateOf = (d) => new Date(`${d}T12:00:00Z`);
const weekdayOf = (d) => WEEKDAYS[dateOf(d).getUTCDay()];
function mondayOf(d) {
    const at = dateOf(d);
    at.setUTCDate(at.getUTCDate() - ((at.getUTCDay() + 6) % 7));
    return at.toISOString().slice(0, 10);
}

const NOT_TODAY = 'not_today';
const NO_MOVE = 'That didn’t come through as days you can tap, so your week is as it was. Ask me again.';
const NO_OFFER = 'That didn’t come through as a change you can tap, so your plan is as it was. Ask me again, or change the exercise yourself on the Plan page.';

/** The answer as it may be sent: when every offer was turned down there's nothing to tap, whatever the trainer made of it. */
function asOffered(text, toolCalls, cards) {
    const answered = (c) => [NOT_TODAY, 'ask_them'].includes(c.output?.error?.code) || (c.name === FOR_NOW_TOOL.name && !c.output?.error);
    const tried = toolCalls.findLast(c => [OFFER_TOOL.name, MOVE_TOOL.name, FOR_NOW_TOOL.name].includes(c.name) && !(text && answered(c)));
    return tried && !cards.length ? [text, tried.name === MOVE_TOOL.name ? NO_MOVE : NO_OFFER].filter(Boolean).join('\n\n') : text;
}

module.exports = { ownPlanTalk, asOffered, OWN_TALK_PROMPT };

// Move days talk — the coach's side of moving a few days for once: "I'm flying
// on Friday, can I do it today?". A part of own-plan-talk.js, which has it only
// when the app sends the coming days along (`running.ahead`); an older app can't
// show such an offer.
//
// Server-only. Nothing is saved from here: the app shows the new days on a card
// and keeps them beside the plan when they take it (features/move-days.js).

const { REST, addDaysTo, isOrderPlan } = require('./plan-days');
const { MOVE_DAYS, arrange, changeLine, dayWord, leftOut, mondayOn } = require('./moved-days');
const { refuse } = require('./plan-talk');

const MOVE_PROMPT = `MOVING DAYS
- When the days are in the way (a flight, no time on Friday, a workout they missed, a day they'd rather rest), offer other days with move_days. It's for those days once: their plan stays the same and goes on as usual after. The app shows each day, old and new, on a card.
- You work out the days. If they tell you which days they can or can't train, that's enough: don't ask, offer.
- Move as little as you can. Days they didn't mention stay as they are unless the new week needs it. One workout a day.
- Keep the workouts in the order they'd come. Try not to put two that work the same muscles on days in a row. If that can't be helped, say so.
- If it doesn't all fit, leave out the workout that matters least, and say which one it is and that it's fine to miss it once. Don't squeeze two workouts into one day.
- Today's workout stays as it is once it's done or running.
- Every call holds every day that changes, counted from THE COMING DAYS as they are now.
- One offer at a time: days, or exercises. If they need both, offer the days first and say you'll do the rest after.
- If they only ask what a missed day means, answer it and offer nothing.`;

const MOVE_TOOL = {
    name: 'move_days',
    description: 'Shows them the coming days with some of them changed, once, to take or leave. Nothing changes until they tap. Send every day that would be different: when a workout moves, also say what its old day gets, usually rest. If the answer says NOTHING IS OFFERED, they see nothing.',
    input_schema: {
        type: 'object',
        properties: {
            days: {
                type: 'array', description: 'Only the days that change.',
                items: {
                    type: 'object',
                    properties: {
                        date: { type: 'string', description: 'YYYY-MM-DD, from THE COMING DAYS.' },
                        workout: { type: 'string', description: 'A day’s key from the plan, or "rest".' },
                    },
                    required: ['date', 'workout'],
                },
            },
        },
        required: ['days'],
    },
};

const NOT_OFFERED = 'NOTHING IS OFFERED. They see no change they can tap. Don’t tell them you offered one.';
const NOT_YET = 'Nothing has changed. The app shows these days under your answer, for them to take or leave. Say what you would do and why, not that it’s done.';
const list = (v) => (Array.isArray(v) ? v : []);
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const FIXED = { done: 'done', running: 'they’re in the middle of it' };

/**
 * @param {object} running - own-plan.js#ownScreen: `ahead` and `ids`
 * @param {{data: object, plan: {days: Array<{key, name}>}, today: string}} now
 * @returns {{text: string, open: string, move: (input: object) => object}|null} null when the app didn't send the days
 */
function movingDays(running, { data, plan, today }) {
    const ids = running.ids || {};
    const known = (key) => key === REST || (plan.days.some(d => d.key === key) && typeof ids[key] === 'string');
    const idOf = (key) => (key === REST ? REST : ids[key]);
    const keyOf = (id) => plan.days.find(d => ids[d.key] === id)?.key || REST;
    const nameOf = (id) => plan.days.find(d => ids[d.key] === id)?.name || 'Workout';
    const sent = list(running.ahead?.days).slice(0, MOVE_DAYS);
    if (!sent.length || sent.some((d, i) => d?.date !== addDaysTo(today, i) || !known(d.key))) return null;
    const days = sent.map(d => ({ date: d.date, id: idOf(d.key), ...(FIXED[d.fixed] ? { fixed: d.fixed } : {}) }));
    const saved = data.weekPlan;
    if (!saved) return null;

    const doneThisWeek = (id) => list(data.workouts).some(w => w.completedAt && !w.cancelledAt && w.date >= mondayOn(today) && w.date <= today
        && (w.templateId ? w.templateId === id : String(w.workoutType || '').toLowerCase() === nameOf(id).toLowerCase()));
    const says = (id) => (id === REST ? 'rest' : `${nameOf(id)} (key ${keyOf(id)})`);
    const ordered = isOrderPlan(saved);
    const missed = list(running.ahead.missed).filter(m => isDate(m?.date) && m.key !== REST && known(m.key)).slice(0, 7);
    const on = (d) => `${d.date}, ${dayWord(d.date, today)}`;
    const text = [
        'THE COMING DAYS, as they are now:',
        ...days.map((d, i) => {
            const usual = !ordered && known(sent[i].usual) && idOf(sent[i].usual) !== d.id ? `, in their plan it’s ${sent[i].usual === REST ? 'rest' : nameOf(idOf(sent[i].usual))}` : '';
            return `- ${on(d)}: ${says(d.id)}${d.fixed ? `, ${FIXED[d.fixed]}` : ''}${usual}`;
        }),
        ...missed.map(m => `Missed this week: ${nameOf(idOf(m.key))} (key ${m.key}), planned ${dayWord(m.date, today)}${isDate(m.to) ? `, on ${dayWord(m.to, today)} now` : ', on no day now'}.`),
        ...(ordered ? ['Their plan goes in order, not by weekday: a workout that waits is never lost, and what’s behind a change moves along by itself.'] : []),
    ].join('\n');

    const arranged = (changes) => arrange(saved, days, changes, { workouts: data.workouts, templates: data.templates, today, nowIso: new Date().toISOString() });

    /** An offer they haven't answered yet, in a line. */
    const waiting = list(running.offer?.moves).filter(m => days.some(d => d.date === m?.date) && known(m.key)).map(m => ({ date: m.date, id: idOf(m.key) }));
    const open = waiting.length ? changeLine(arranged(waiting), nameOf, today) : '';

    function move(input) {
        const no = (problem, hint = 'Fix it and send it again, or tell them why it can’t be done.') => refuse('not_offered', NOT_OFFERED, { problems: [problem], hint });
        const asked = list(input?.days);
        if (!asked.length) return no('Send at least one day.');
        const seen = new Set();
        for (const d of asked) {
            const day = days.find(x => x.date === d?.date);
            if (!day) return no(`${d?.date || 'That'} isn’t one of the coming days. They are ${days[0].date} to ${days.at(-1).date}.`);
            if (seen.has(d.date)) return no(`${d.date} is in it twice. A day gets one workout.`);
            seen.add(d.date);
            if (!known(d.workout)) return no(`There’s no workout "${String(d.workout).slice(0, 40)}" in the plan. Use a key from the plan, or "rest".`);
            if (day.fixed && idOf(d.workout) !== day.id) return refuse('not_today', NOT_OFFERED, { problems: [day.fixed === 'done' ? 'Today’s workout is already done, so today stays as it is.' : 'They’re in the middle of today’s workout, so today stays as it is.'], hint: 'Offer the other days without today, or tell them.' });
        }
        const changes = asked.map(d => ({ date: d.date, id: idOf(d.workout) })).filter(c => days.find(d => d.date === c.date).id !== c.id);
        const next = arranged(changes);
        if (!next.some(d => d.id !== d.was)) return refuse('nothing_offered', NOT_OFFERED, { problems: ['Those days are already like that.'], hint: 'Tell them, or send other days.' });

        const again = !ordered && changes.find(c => c.id !== REST && mondayOn(c.date) === mondayOn(today) && doneThisWeek(c.id));
        if (again) return no(`They did ${nameOf(again.id)} this week already, and it counts once a week.`, 'Offer something else, or tell them they can start it again from Workouts any time.');

        // Moved, and still on its old day too: nearly always a day that was forgotten.
        const week = (d) => mondayOn(d.date);
        const twice = !ordered && next.find((d) => {
            if (d.id === REST || d.id === d.was) return false;
            const count = (key) => next.filter(x => x[key] === d.id && week(x) === week(d)).length;
            return count('id') > 1 && count('id') > count('was');
        });
        if (twice) return no(`${nameOf(twice.id)} would be on ${next.filter(x => x.id === twice.id && week(x) === week(twice)).map(x => dayWord(x.date, today)).join(' and ')}.`, 'A workout counts once a week. Send it again with what its old day gets.');

        const out = [...new Set(leftOut(saved, next))].map(nameOf);
        const lines = [changeLine(next, nameOf, today), ...(out.length ? [`Left out this time: ${out.join(', ')}.`] : [])];
        return {
            result: {
                offered: next.map(d => `${on(d)}: ${d.id === REST ? 'rest' : nameOf(d.id)}${d.id !== d.was ? ` (was ${d.was === REST ? 'rest' : nameOf(d.was)})` : ''}`),
                forHowLong: 'these days only, once', notYet: NOT_YET,
                ...(out.length ? { leftOut: out, sayThis: `Tell them ${out.join(' and ')} is left out this time.` } : {}),
            },
            actionCard: { kind: 'plan_offer', moves: changes.map(c => ({ date: c.date, key: keyOf(c.id) })), lines },
        };
    }

    return { text, open, move };
}

module.exports = { movingDays, MOVE_TOOL, MOVE_PROMPT };

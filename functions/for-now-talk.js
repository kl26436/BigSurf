// For now talk — the coach's side of changing workouts for a while: "I'm at a
// different gym", "I'm traveling until Tuesday and only have dumbbells", "my
// shoulder's bugging me". A part of own-plan-talk.js, which has it only when the
// app says it can show it (`running.places`).
//
// Server-only. The coach says what the situation is, the code picks the
// exercises (for-now.js), and the app shows them on a card. Nothing is saved
// from here. The rules for what hurts are the ones in coach-prompts.js.

const { addDaysTo, daysBetweenDates } = require('./plan-days');
const { mondayOn } = require('./moved-days');
const { painStep } = require('./program-path');
const { refuse, clean, list } = require('./plan-talk');
const { listWords } = require('./plan-diff');
const { rowName, WELL_MAPPED_MACHINES } = require('./exercise-pool');
const { GEAR, JOINTS, LIGHTER, gearPool, gymPool, offJoint, loads, versionOf, stayWith } = require('./for-now');

const FOR_NOW_PROMPT = `FOR A WHILE
- Use change_for_now when something is different for a while: they’re at another gym today, they travel or only have some gear until a day, or a joint is sore. You say what the situation is. The app picks the exercises and shows old and new on a card. Don’t pick them yourself, and don’t use offer_change for these. Their plan stays the same and comes back by itself.
- Call it right away with what they told you. Leave out what they didn’t say: the app then shows a card that asks it, and you say one short sentence with it. Never make up a score, what they have, or a date.
- Another gym: send the gym’s name when you know it. If the phone isn’t sure which gym it is, ask which one. If something isn’t there, send the whole thing again with not_there.
- A trip: "until Tuesday" means Tuesday is the last day away. If you don’t know until when, ask. Send only the gear they named: "only dumbbells" means no bench.
- Something sore: send the joint, and how bad only if they said it. Swelling, numbness, a joint that locks or gives way, or pain from a fall goes in warning. Chest pain, fainting or trouble breathing: use no tool, and tell them to stop and get emergency help now.
- After the card, say in one to three sentences what stays, what changes and why. Don’t list the exercises: the card has them. Never name a condition, and never promise it won’t hurt.`;

const HAND_OVER_PROMPT = 'Anything else you can’t do or see here, such as another plan, other days every week, a trip that starts on a later day, a lighter week, goals, body weight, food, records, or how they did over weeks: call hand_over and write nothing. The part of you that can do it answers in this same talk. Never tell them you can’t.';

const FOR_NOW_TOOL = {
    name: 'change_for_now',
    description: 'Shows them their workouts changed for a while, to take or leave: for another gym today, for a trip, or around a sore joint. The app picks the exercises. Nothing changes until they tap. If something is missing it shows a card that asks them. If the answer says NOTHING IS OFFERED, they see nothing.',
    input_schema: {
        type: 'object',
        properties: {
            why: { type: 'string', enum: ['gym', 'trip', 'sore'] },
            gym: { type: 'string', description: 'For gym: its name, from WHERE THEY ARE or as they said it.' },
            has: { type: 'array', items: { type: 'string', enum: GEAR }, description: 'For gym or trip: what there is, only when they said it.' },
            not_there: { type: 'array', items: { type: 'string' }, description: 'For gym: machines or exercises they say it doesn’t have.' },
            until: { type: 'string', description: 'For trip: the last day away, YYYY-MM-DD.' },
            joint: { type: 'string', enum: JOINTS, description: 'For sore.' },
            score: { type: 'integer', description: 'For sore: how bad while they lift, 0 to 10, only when they said a number.' },
            worse_next_morning: { type: 'boolean', description: 'For sore, only when they said it.' },
            warning: { type: 'string', description: 'For sore: swollen, numb, locks or gives way, or from a fall, only when they said so.' },
        },
        required: ['why'],
    },
};
const HAND_OVER_TOOL = {
    name: 'hand_over',
    description: 'Passes their message to the part of you that sees the whole log, goals and every plan, and can change more. It answers in this same talk. Write nothing with it.',
    input_schema: { type: 'object', properties: {} },
};

const NOT_OFFERED = 'NOTHING IS OFFERED. They see no change they can tap. Don’t tell them you offered one.';
const NOT_YET = 'Nothing has changed. The app shows this under your answer, for them to take or leave. Say what it does and why, not that it’s done.';
const ASKED = 'Nothing has changed. The app asks them this on a card under your answer. Say one short sentence with it, and don’t ask it yourself.';
const NONE_HARD = (joint) => `Nothing in their plan is marked as hard on the ${joint}. Ask which exercise hurts, so you can offer another one for it with offer_change. If it isn’t going away, they should get it looked at.`;
const MAX_DAYS = 28;
const isDate = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T12:00:00Z`));
const isTrue = (v) => v === true || v === 'true';
const gearOf = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []).map(x => clean(x, 24).toLowerCase()).filter(x => GEAR.includes(x));
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const longDay = (date) => new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' });

/** Active on that day: what they took before, as the app sends it. */
function activeNow(now, today) {
    if (!now || !['gym', 'trip', 'sore'].includes(now.why) || !isDate(now.until) || now.until < today) return null;
    return { why: now.why, until: now.until, has: gearOf(now.has), joint: JOINTS.includes(now.joint) ? now.joint : null, gym: clean(now.gym, 60) || null };
}

const wordsFor = (n) => [n.gym ? `at ${n.gym}` : '', n.has?.length ? `only ${listWords(n.has)}` : '', n.joint ? `around a sore ${n.joint}` : ''].filter(Boolean).join(', ') || 'changed workouts';

/**
 * @param {object} running - own-plan.js#ownScreen, with `places`, `now` and `whole` from the app
 * @param {{data: object, plan: object, rules: () => object, today: string, todayKey: string|null, maxLearn: number}} at
 * @returns {{text: string, open: string, whole: boolean, change: (input: object) => object}|null} null when the app can't show it
 */
function changingForNow(running, { data, plan, rules, today, todayKey, maxLearn }) {
    if (!Array.isArray(running.places)) return null;
    const { library } = data;
    const now = activeNow(running.now, today);
    const places = running.places.slice(0, 4).filter(p => clean(p?.name, 60)).map(p => ({
        name: clean(p.name, 60), sure: p.sure === true,
        machines: list(p.machines).slice(0, 200).filter(m => clean(m?.name, 90)).map(m => ({ name: clean(m.name, 90), does: list(m.does).filter(d => typeof d === 'string').slice(0, 12), doubted: m.doubted === true })),
    }));
    const listOf = (p) => (p.machines.length ? `${plural(p.machines.length, 'machine')} on its list` : 'nobody has added its machines yet');
    const here = places.find(p => p.sure);
    const text = [
        ...(here ? [`WHERE THEY ARE, by their phone: ${here.name}, ${listOf(here)}.`]
            : places.length ? [`WHERE THEY ARE: the phone is not sure which of these it is, so ask: ${places.map(p => `${p.name} (${listOf(p)})`).join('; ')}.`] : []),
        ...(now ? [`RIGHT NOW their workouts are changed for a while, through ${now.until}: ${wordsFor(now)}. It ends by itself. To end it sooner they tap “${now.why === 'sore' ? 'It’s fine again' : 'I’m back early'}” on the Plan page.`] : []),
    ].join('\n');
    const waiting = activeNow(running.offer?.now, today);
    const open = waiting ? `through ${waiting.until}: ${wordsFor(waiting)}` : '';

    const no = (problem, hint, code = 'not_offered') => refuse(code, NOT_OFFERED, { problems: [problem], hint });
    const askCard = (ask, line) => ({ result: { asking: line, notYet: ASKED }, actionCard: { kind: 'plan_offer', ask, lines: [line] } });

    /** @param {Array} days - each with rows and out @param {object} about - goes on the card */
    function offer(days, about, { lines, result }) {
        return { result: { ...result, notYet: NOT_YET }, actionCard: { kind: 'plan_offer', now: { ...about, days }, lines } };
    }
    const build = (days, pool, stays, instead) => days.map((d) => {
        const { rows, out } = versionOf(d, pool, { stays, library, today, maxLearn, instead });
        return { key: d.key, name: d.name, rows, out };
    });
    const changes = (days) => days.reduce((n, d) => n + d.rows.filter(r => r.was || r.wasOn !== undefined || r.lighter).length + d.out.length, 0);
    const tellOut = (days) => {
        const out = [...new Set(days.flatMap(d => d.out))];
        return out.length ? { leftOut: out, alsoSay: `Tell them nothing there does what ${listWords(out)} ${out.length > 1 ? 'do' : 'does'}, so ${out.length > 1 ? 'they’re' : 'it’s'} left out for now.` } : {};
    };
    const tells = (days) => days.map(d => `${d.name}: ${d.rows.map(r => (r.was ? `${r.name} for ${r.was}` : `${rowName(r)} stays`)).join(', ')}`);

    function otherGym(input) {
        const day = plan.days.find(d => d.key === todayKey);
        if (!day || running.state !== 'todo') {
            return no(running.state === 'running' ? 'They’re in the middle of today’s workout. They tap an exercise in it to do something else.' : running.state === 'done' ? 'Today’s workout is already done.' : 'There’s no workout from the plan today.',
                'Don’t send it again. Tell them what they can do instead.', 'not_today');
        }
        const said = clean(input.gym, 60);
        const place = places.find(p => p.name.toLowerCase() === said.toLowerCase()) || (said ? null : here) || (said && places.find(p => p.name.toLowerCase().includes(said.toLowerCase()) || said.toLowerCase().includes(p.name.toLowerCase())));
        if (!place && !said && places.length > 1) return no('The phone isn’t sure which gym it is.', `Ask if it’s ${listWords(places.map(p => p.name)).replace(/ and ([^,]*)$/, ' or $1')}.`, 'ask_them');
        const gym = place?.name || said || null;
        const machines = place?.machines || [];
        const has = gearOf(input.has);
        if (!machines.length && !has.length) return askCard({ what: 'seen', ...(gym ? { gym } : {}) }, 'What’s at the gym.');
        const notThere = list(input.not_there).map(n => clean(n, 90)).filter(Boolean);
        let pool = gymPool(machines, { has, notThere, library, workouts: data.workouts });
        if (now?.joint) pool = offJoint(pool, now.joint);
        const days = build([day], pool, stayWith(pool, library));
        if (!days[0].rows.length) return no('Nothing in today’s workout can be done there.', 'Ask what else they see.', 'ask_them');
        const n = changes(days);
        if (!n) return { result: { sayThis: 'Tell them today’s workout works there just as it is.' } };
        const short = machines.length > 0 && machines.length < WELL_MAPPED_MACHINES;
        const guess = days[0].rows.some(r => r.unsure);
        return offer(days, { why: 'gym', gym, until: today, ...(has.length ? { has } : {}), ...(notThere.length ? { notThere } : {}), listed: machines.length }, {
            lines: [`Today’s ${day.name} with what ${gym || 'the gym'} has.`],
            result: {
                offered: tells(days), forHowLong: 'today only', howMany: machines.length ? `${gym} has ${short ? 'only ' : ''}${plural(machines.length, 'machine')} on its list.` : `Built from what they see${gym ? ` at ${gym}` : ''}.`,
                ...(guess ? { sayThis: 'The rest uses dumbbells and cables, because most gyms have them. Nobody has said they’re there.' } : {}), ...tellOut(days),
            },
        });
    }

    function trip(input) {
        if (input.until === undefined || input.until === '') return no('You don’t know until when.', 'Ask until when they’re away.', 'ask_them');
        const { until } = input;
        if (!isDate(until) || until < today || daysBetweenDates(today, until) > MAX_DAYS) return no(`"${clean(until, 20)}" isn’t a day in the next four weeks. Today is ${today}.`, 'Send the last day away as YYYY-MM-DD, or ask them.');
        const has = gearOf(input.has);
        if (!has.length) return askCard({ what: 'gear', until }, 'What they’ll have with them.');
        let pool = gearPool(has, { library, workouts: data.workouts });
        if (now?.joint) pool = offJoint(pool, now.joint);
        const days = build(plan.days, pool, stayWith(pool, library)).filter(d => d.rows.length);
        if (!days.length) return no('Nothing in their plan can be done with that.', 'Tell them, and ask what else there is.');
        const only = `${listWords(has)} only`;
        return offer(days, { why: 'trip', until, has, ...(now?.joint ? { joint: now.joint } : {}) }, {
            lines: [`Every workout with ${only}, through ${longDay(until)}.`],
            result: {
                offered: tells(days), forHowLong: `through ${longDay(until)}`, back: `From ${addDaysTo(until, 1)} on, everything is back to normal by itself.`,
                sayThis: 'If the weights there are too light, they do more reps.', ...tellOut(days),
            },
        });
    }

    function sore(input) {
        const joint = clean(input.joint, 20).toLowerCase();
        if (!JOINTS.includes(joint)) return no('The app only knows which exercises load a shoulder, elbow, wrist, lower back, hip or knee.', 'Use offer_change for what bothers them, and say to get it looked at if it doesn’t go away.');
        if (clean(input.warning, 80)) {
            return {
                result: { sayThis: `Tell them to stop training for now, and that a ${joint} like that needs a doctor or physical therapist, not a different exercise. Their plan can wait until they’ve been seen.`, notYet: 'The app shows a button that pauses their plan.' },
                actionCard: { kind: 'plan_offer', pause: true, lines: ['Pause the plan until it’s been looked at.'] },
            };
        }
        const score = input.score === undefined || input.score === '' ? NaN : Number(input.score);
        if (!(score >= 0 && score <= 10)) return askCard({ what: 'pain', joint }, `How bad the ${joint} is.`);
        const step = painStep({ score, nextDay: isTrue(input.worse_next_morning) }).do;
        if (!['swap', 'ease'].includes(step)) return { result: { sayThis: `Nothing has to change. Tell them to carry on, and to say so if the ${joint} gets worse or is still worse the next morning.` } };

        // Through Sunday, and through the next one when this week is nearly over.
        const sunday = addDaysTo(mondayOn(today), 6);
        const end = daysBetweenDates(today, sunday) < 3 ? addDaysTo(sunday, 7) : sunday;
        const has = now?.has || [];
        const until = has.length && now.until < end ? now.until : end;
        const about = { why: 'sore', joint, until, askOn: addDaysTo(until, 1), ...(has.length ? { has } : {}) };
        const base = has.length ? gearPool(has, { library, workouts: data.workouts }) : rules().pool.filter(o => !o.unsure);
        const touched = (d) => d.rows.some(r => r.was || r.lighter) || d.out.length > 0;
        const canStay = has.length ? stayWith(base, library) : (r) => r;
        if (step === 'ease') {
            const pool = base;
            const days = build(plan.days, pool, r => { const s = canStay(r); return s && loads(r, joint, library) ? { ...s, lighter: LIGHTER } : s; }).filter(touched);
            if (!days.length) return { result: { sayThis: NONE_HARD(joint) } };
            return offer(days, { ...about, lighter: LIGHTER }, {
                lines: [`What loads the ${joint} gets lighter, through ${longDay(until)}.`],
                result: { offered: tells(days), forHowLong: `through ${longDay(until)}`, sayThis: 'Same exercises, lighter, and only as deep as feels comfortable. If it’s no better in two weeks, get it looked at.' },
            });
        }
        const pool = offJoint(base, joint);
        const days = build(plan.days, pool, r => (loads(r, joint, library) ? null : canStay(r)), joint === 'knee' ? 'hip-dominant' : null).filter(touched);
        if (!days.length) return { result: { sayThis: NONE_HARD(joint) } };
        return offer(days, about, {
            lines: [`Other exercises for what loads the ${joint}, through ${longDay(until)}.`],
            result: {
                offered: tells(days), forHowLong: `through ${longDay(until)}`, howMany: `${changes(days)} exercises change.`,
                sayThis: 'That’s too much to train through. If one of these hurts too, stop it and say so. If it isn’t going away, get it looked at.', ...tellOut(days),
            },
        });
    }

    const change = (input) => ({ gym: otherGym, trip, sore }[input?.why] || (() => no('"why" has to be gym, trip or sore.', 'Send it again.')))(input || {});
    return { text, open, whole: running.whole === true, change };
}

/** They get the whole coach. Its answer replaces this one, so nothing more is written. */
const handOver = () => ({ result: { handedOver: true, now: 'It answers them now. Write nothing more.' }, actionCard: { kind: 'hand_over' } });

module.exports = { changingForNow, handOver, FOR_NOW_TOOL, FOR_NOW_PROMPT, HAND_OVER_TOOL, HAND_OVER_PROMPT };

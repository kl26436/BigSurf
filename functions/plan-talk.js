// Plan talk — the trainer's side of talking about a plan that's on the screen.
//
// Server-only. Someone looks at a plan they haven't started and says what they
// think of it. The trainer gets that plan, the day that's open, the exercise
// they tapped, and what their gym has, may have and doesn't have. It has one
// tool. The tool checks the change by the same rules the app builds plans with
// and hands it back; the app puts it on the screen, where it can be undone.
// Nothing about the plan is saved from here.
//
// The coach tab is another conversation, with its own instructions
// (coach-prompts.js). This one is short on purpose.

const { coachSettings, PLAIN_WORDS_RULE } = require('./coach-prompts');
const { personOf, toldNow, rulesNow, reallyTrains, draftFromInput } = require('./plan-design');
const { checkAgain, setsLine } = require('./plan-start');
const { minutesOf, minutesPerSet, whatChanged, listWords } = require('./plan-diff');
const { allowed, isExtra, musclesOf, standIns, rowName } = require('./exercise-pool');
const { MINUTES_PER_SET, repsFor } = require('./program-catalog');
const { kindOf, moveOf, tooAlike, feelsTheSame } = require('./look-alikes');
const { THINGS, thingFor } = require('./gym-finds');
const { findInLibrary } = require('./exercise-taxonomy');
const { inferPattern } = require('./movement-patterns');
const { plainWords } = require('./coach-words');
const { resolveEquipment } = require('./coach-guards');

/** How much of the talk goes along: enough to know what "that one" means. */
const TURNS = 16;
const TURN_CHARS = 1500;
/** Calls to the model for one answer: a change, a couple of tries to get it right, and what to say about it. */
const TALK_ROUNDS = 6;

/** The parts that also hold for a plan they're already on (own-plan-talk.js). */
const CHOOSING = `CHOOSING EXERCISES
- Use only names from the lists below, spelled the same. They're for you: say names the way people do.
- A workout has each movement once. An incline press on a machine and one with a barbell are the same movement twice. Leg presses and squats feel alike too, so at most two of those in a workout.
- Under each day the plan says what's already in it and what would be new to it. Look there before you name an exercise, also when you only suggest one: never offer a movement the day already has.
- What they've done often is safe ground. Something new is worth saying why.
- Keep a workout about as long as it was unless they ask for more or less time.`;
const THEIR_GYM = `THEIR GYM
- A machine's name in the list means it's there. "NOT SURE" means nobody has said. Never say or suggest the gym has something you're not sure of. Say you don't know, how to recognise it and where to look, why it's worth trying, and what to do if it isn't there. Unsure things are fine as a small extra, never first in a workout, and one in a workout at most.
- When they tell you the gym has something, or doesn't, send that in gym, so they're never asked again. If it doesn't, replace what needs it in the same change.
- If they name something you have no information about, say you don't know it. Never make up facts about their gym, their training or a machine.`;
const HURTS = `IF SOMETHING HURTS
- Swap what bothers them for something that stays away from it, and ask what it feels like if they haven't said. If it's sharp, new or not going away, say to get it looked at. Never promise something won't hurt, and never say what the injury is.`;

const TALK_PROMPT = `You are the trainer inside a workout app. Someone is looking at a plan they haven't started yet, and talks to you while they look. You can change the plan on their screen. Talk like a good trainer standing next to them: plain, friendly, direct.

HOW TO ANSWER
- One to four short sentences, about 60 words in all: they read it standing in the gym. No lists, headings, bold, emoji or dashes. Everyday words: "front of your thighs", not "quads".
- If they ask for something, or don't like something, change it first with change_plan, then say what you did and why. Don't ask permission: they can undo it. Say nothing before the change. It’s only done when the tool lists what changed. If you really can't tell what they want, ask one short question and change nothing.
- "Aren't these two the same?" is a complaint, not only a question. If they're right, change one of them.
- If they only ask a question, answer it and change nothing.
- If their idea would make the plan worse, say so honestly and offer something better. It's their plan: if they still want it, do it.
- Say only what's true of the plan as change_plan left it. Don't list what the plan already shows on the screen.

${CHOOSING}

${THEIR_GYM}

${HURTS}

WHAT YOU CAN'T DO HERE
- Another number of days a week, or another type of plan: that's under "Back to the plans". Starting the plan is the "Use this plan" button. Weights are picked in the workout itself. Say so if they ask.

${PLAIN_WORDS_RULE}`;

const CHANGE_TOOL = {
    name: 'change_plan',
    description: 'Changes the plan on their screen. To trade, take out or add an exercise, use swaps: that’s nearly everything people ask for. Use days only for other sets or reps, a new order inside a day, or a new day. The answer lists what changed. If it says NOT DONE, their plan is still the way it was.',
    input_schema: {
        type: 'object',
        properties: {
            swaps: {
                type: 'array',
                description: 'One for each exercise that’s traded, taken out or added. The new one takes the old one’s place and its number of sets.',
                items: {
                    type: 'object',
                    properties: {
                        day: { type: 'string', description: 'The day’s key from the plan.' },
                        out: { type: 'string', description: 'The exercise that goes. Leave it out to only add one, at the end of the day.' },
                        in: { type: 'string', description: 'The exercise that comes in. Leave it out to only take one out.' },
                    },
                    required: ['day'],
                },
            },
            days: {
                type: 'array',
                description: 'Only the days that change, or a new one. A day goes in whole, with every exercise it should have, in order. An exercise that stays keeps its sets, reps and machine unless you send new ones.',
                items: {
                    type: 'object',
                    properties: {
                        key: { type: 'string', description: 'The day’s key from the plan. For a new day, a short new one that’s also in order.' },
                        name: { type: 'string', description: 'Only to rename the day, or for a new one: what it trains ("Shoulders and arms"), never with a letter or number on the end ("Push A", "Push 2") unless they chose that name.' },
                        exercises: {
                            type: 'array',
                            description: 'All of the day’s exercises, in order.',
                            items: {
                                type: 'object',
                                properties: {
                                    name: { type: 'string' }, sets: { type: 'integer' },
                                    repRange: { type: 'array', items: { type: 'integer' }, description: 'Fewest and most reps, such as [8, 12]. Leave it out for something that’s held.' },
                                    equipment: { type: 'string', description: 'The machine, only when there are several for this exercise and it matters which.' },
                                },
                                required: ['name'],
                            },
                        },
                    },
                    required: ['key'],
                },
            },
            order: { type: 'array', items: { type: 'string' }, description: 'The whole order in day keys, with "rest" for a day off. Only to move, add or take out days.' },
            gym: {
                type: 'array',
                description: 'What they just told you their gym has or doesn’t have.',
                items: { type: 'object', properties: { thing: { type: 'string', description: 'The name from the NOT SURE list, or an exercise.' }, has: { type: 'boolean' } }, required: ['thing', 'has'] },
            },
            theyInsist: { type: 'boolean', description: 'Only after this tool said what’s wrong with it, and it’s still exactly what they asked for.' },
        },
    },
};

const lc = (s) => String(s || '').trim().toLowerCase();
const same = (a, b) => lc(a) === lc(b);
const clean = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
const whole = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const isRange = (r) => Array.isArray(r) && r.length === 2 && whole(r[0], 1, 50) && whole(r[1], r[0], 50);
const list = (v) => (Array.isArray(v) ? v : []);

const GOAL_WORDS = { muscle: 'Wants to build muscle.', strength: 'Wants to get stronger.', both: 'Wants muscle and strength.', health: 'Wants to stay healthy and feel good.' };
const LEVEL_WORDS = { new: 'New to lifting.', some: 'Has been lifting for a while.', years: 'Has been lifting for years.' };
const SIZE_WORDS = { full: 'a big gym', standard: 'a regular gym', hotel: 'a hotel or small gym', home: 'a home gym' };

/** Problems that can't be talked round: the plan wouldn't work. */
const NEVER = new Set(['unknown', 'not-here', 'wrong-machine', 'empty', 'empty-day', 'missing-day', 'twice', 'too-long', 'sets']);

/** Everything about one person that a talk needs, worked out again when they say what the gym has. */
function rulesWith(data, person, answers, finds, today) {
    const { gym } = person;
    const place = list(data.locations).find(l => l.id === gym.locationId);
    const locations = place ? data.locations.map(l => (l === place ? { ...l, gearFinds: { ...l.gearFinds, ...finds } } : l)) : data.locations;
    const base = rulesNow({ ...data, locations }, person, answers, today);
    // No gym saved: it can't be kept, but it still counts for this change.
    const pool = place ? base.pool : base.pool.filter(o => finds[thingFor(o.name)] !== 'no' && finds[lc(o.name)] !== 'no').map(o => (finds[o.unsure] === 'yes' ? { ...o, unsure: undefined } : o));
    // The same rules the screens build a plan with (plan-shape.js#screenRules).
    return { ...base, pool, finds: { ...base.finds, ...finds }, distinct: true, avoid: { ...base.avoid, likely: true, sure: true } };
}

const optionFor = (pool, row) => pool.find(o => same(o.name, rowName(row)) && (!row.equipment || same(o.equipment, row.equipment))) || null;
const maxLearnOf = (answers) => (answers.experience === 'new' ? 2 : 3);

/** What to do when a thing isn't there: the nearest exercise the gym is known to have. */
function backupFor(name, day, rules, answers) {
    const others = list(day?.exercises).filter(r => !same(rowName(r), name));
    const lib = findInLibrary(name, rules.library) || { name };
    return standIns({ ...lib, name, pattern: inferPattern(lib) }, rules.pool, {
        usedNames: others.map(rowName), unlike: others, avoid: rules.avoid, maxLearn: maxLearnOf(answers), today: rules.today, library: rules.library, newExercise: true, extras: 'last',
    })[0]?.name || null;
}

/** One line for each exercise they could do: its kind, what it works, what it's hard on, the machine, and whether they know it. */
function exerciseLines(rules, answers) {
    const may = { avoid: { ...rules.avoid, sure: false }, maxLearn: maxLearnOf(answers) };
    const byName = new Map();
    for (const o of rules.pool.filter(x => x.addOn !== 'only' && allowed(x, may))) byName.set(o.name, [...(byName.get(o.name) || []), o]);
    const usual = [];
    const lessCommon = [];
    for (const [name, all] of byName) {
        const o = all[0];
        if (isExtra(o)) { lessCommon.push(name); continue; }
        const times = Math.max(...all.map(x => x.times));
        const last = all.map(x => x.last || '').sort().at(-1);
        const hard = [...new Set([...o.joints, ...list(o.likely)])];
        const where = o.unsure ? `NOT SURE THIS GYM HAS IT (${o.unsure})` : all.map(x => x.equipment).filter(Boolean).join(' or ') || 'there';
        usual.push([name, kindOf(o) || '-', Object.keys(musclesOf(o)).join(', ') || '-', hard.length ? `hard on ${hard.join(' and ')}` : '-', where, times ? `done ${times} time${times === 1 ? '' : 's'}, last ${last}` : 'new to them'].join(' | '));
    }
    return { usual, lessCommon, known: byName };
}

/** Everything that stays the same during a talk, so it's read from the cache after the first answer. */
function personText(data, person, rules, answers, today) {
    const { gym, mains } = person;
    const { real } = reallyTrains(data, today);
    const { usual, lessCommon, known } = exerciseLines(rules, answers);
    const finds = rules.finds;
    const unsure = [...new Set(rules.pool.map(o => o.unsure).filter(Boolean))];
    const gone = Object.keys(finds).filter(k => finds[k] === 'no');
    // At a gym with its machines saved, one that isn't saved is left off the list. It may still be there.
    const notSaved = gym.level === 'home' ? [] : rules.library.filter(e => ['machine', 'smith'].includes(lc(e.equipmentType)) && !e.extra && !known.has(e.name)
        && !rules.pool.some(o => same(o.name, e.name)) && !gone.includes(lc(e.name)) && !gone.includes(thingFor(e.name)) && inferPattern(e) !== 'cardio'
        && allowed({ learn: 2, joints: [], ...e, times: 0 }, { avoid: rules.avoid, maxLearn: maxLearnOf(answers) })).map(e => e.name);
    const lines = [
        'THE PERSON',
        [LEVEL_WORDS[answers.experience], GOAL_WORDS[answers.goal], `Said ${answers.days || 'an unknown number of'} days a week, ${answers.minutes || 60} minutes.`, real ? `Has really trained about ${real} times a week lately.` : 'Has no workouts logged yet.'].filter(Boolean).join(' '),
        ...(mains.length ? [`Main lifts until now: ${listWords(mains)}.`] : []),
        ...(list(answers.bringUp).length ? [`Asked for more ${listWords(answers.bringUp)}.`] : []),
        ...(rules.avoid.joints.length ? [`Sore: ${listWords(rules.avoid.joints)}. What’s hard on it is left off the list, except what they already do.`] : []),
        ...(rules.avoid.names.length ? [`Never give them: ${rules.avoid.names.join(', ')}.`] : []),
        '',
        `THEIR GYM: ${gym.location || 'none saved'}${SIZE_WORDS[gym.level] ? `, ${SIZE_WORDS[gym.level]}` : ''}`,
        ...(unsure.length ? ['NOT SURE it has:', ...unsure.map(k => `- ${k}: ${THINGS[k].look} If it isn’t there: ${backupFor(THINGS[k].does[0], null, rules, answers) || 'leave it out'}.`)] : []),
        ...(notSaved.length ? [`Machines nobody has saved at this gym, so it may not have them. Usable only once they say it’s there: ${notSaved.join(', ')}.`] : []),
        ...(gone.length ? [`Known not to be there: ${gone.join(', ')}.`] : []),
        '',
        'EXERCISES THEY CAN DO: name | kind | works | hard on | machine | history',
        ...usual,
        ...(lessCommon.length ? ['', `Less common ones, for variety: ${lessCommon.join(', ')}.`] : []),
    ];
    return lines.join('\n');
}

/** Each movement in a workout, with the exercises that do it. */
function movesIn(rows) {
    const moves = new Map();
    for (const r of rows) {
        const move = moveOf(r);
        if (move) moves.set(move, [...(moves.get(move) || []), rowName(r)]);
    }
    return moves;
}

/** Two squats are one movement; a leg press and two squats only feel alike. */
const likeness = (r, twin, rows) => (moveOf(r) === moveOf(rows.find(x => rowName(x) === twin)) ? 'is the same movement as' : 'feels a lot like');

/** How many movements to name as new to a day, and how many exercises for each. */
const NEW_MOVES = 8;
const NEW_NAMES = 2;

/** What would bring something new to a workout: movements it doesn't have, for the areas it trains, that are known to be there. */
function newTo(rows, rules, answers) {
    const areas = new Set(rows.map(r => inferPattern(r)).filter(Boolean));
    const fits = rules.pool.filter(o => areas.has(o.pattern) && !o.unsure && o.addOn !== 'only' && !isExtra(o)
        && allowed(o, { avoid: rules.avoid, maxLearn: maxLearnOf(answers) }) && !tooAlike(o, rows));
    const moves = movesIn(fits.sort((a, b) => b.times - a.times));
    return [...moves].slice(0, NEW_MOVES).map(([move, names]) => `${move} (${[...new Set(names)].slice(0, NEW_NAMES).join(', ')})`).join(', ');
}

/** What a place in the order is called: "Day 3", or "Thursday" when the plan goes by weekday. */
const placeOf = (plan, i) => plan.dayNames?.[i] || `Day ${i + 1}`;
const inText = (place) => place.replace(/^Day /, 'day ');

/**
 * The plan as it is right now, with what the app can see is off about it.
 * @param {{title?: string, day?: (key: string) => string, row?: (row: object, day: object) => string}} [about] - what else is known about a plan they're on
 */
function planText(plan, rules, perSet, answers, about = {}) {
    const seen = new Set();
    const out = [about.title || `THE PLAN ON THEIR SCREEN: ${plan.name || 'no name'}. Not started yet.`];
    const alike = [];
    plan.order.forEach((key, i) => {
        const day = plan.days.find(d => d.key === key);
        const place = placeOf(plan, i);
        if (!day) { out.push(`${place}: day off`); return; }
        if (seen.has(key)) { out.push(`${place}: ${day.name} again (key ${key})`); return; }
        seen.add(key);
        out.push(`${place}, ${day.name} (key ${key})${about.day?.(key) || ''}, about ${minutesOf(day.exercises, perSet)} minutes`);
        day.exercises.forEach((r, n) => {
            const unsure = optionFor(rules.pool, r)?.unsure;
            out.push(`- ${rowName(r)}, ${setsLine(r)}${r.equipment ? `, on ${r.equipment}` : ''}${unsure ? `, NOT SURE THIS GYM HAS IT (${unsure})` : ''}${about.row?.(r, day) || ''}`);
            const twin = tooAlike(r, day.exercises.slice(0, n));
            if (twin) alike.push(`${rowName(r)} ${likeness(r, twin, day.exercises)} ${twin}, on ${inText(place)}.`);
        });
        const has = [...movesIn(day.exercises)].map(([move, names]) => `${move}${names.length > 1 ? (names.length === 2 ? ' twice' : ` ${names.length} times`) : ''} (${listWords(names)})`);
        if (has.length) out.push(`Already in it: ${has.join(', ')}.`);
        const fresh = newTo(day.exercises, rules, answers);
        if (fresh) out.push(`New to it: ${fresh}.`);
    });
    const sets = Object.entries(plan.check.sets).map(([m, n]) => `${m} ${n}`).join(', ');
    return [...out, `Sets a week: ${sets}.`, ...alike].join('\n');
}

/** What they said the gym has: { 'ab wheel': 'yes' } for a thing, or an exercise's own name. */
function readGym(said, { library, pool }) {
    const finds = {};
    const names = [];
    const unknown = [];
    for (const g of list(said).slice(0, 6)) {
        const thing = clean(g?.thing, 60).replace(/^(an?|the)\s+/i, '');
        if (!thing || typeof g.has !== 'boolean') continue;
        const ex = pool.find(o => same(o.name, thing)) || findInLibrary(thing, library); // theirs first: some are added by hand
        const key = THINGS[lc(thing)] ? lc(thing) : thingFor(ex?.name || thing);
        if (!key && !ex) { unknown.push(thing); continue; }
        finds[key || lc(ex.name)] = g.has ? 'yes' : 'no';
        names.push({ key: key || lc(ex.name), what: key ? THINGS[key].an : ex.name, thing: Boolean(key), has: g.has });
    }
    return { finds, names, unknown };
}
function gymLine({ what, thing, has }, where) {
    const at = where || 'this gym';
    if (has) return `${at} has ${what}.`;
    return thing ? `${at} doesn’t have ${what}.` : `no ${what} at ${at}.`;
}

/** A list, however it was sent: as one, as text, or as a single thing. Null when it can't be read. */
function readList(v) {
    let got = v;
    if (typeof v === 'string') {
        try { got = JSON.parse(v); } catch { return v.trim() ? null : []; }
    }
    if (got == null) return [];
    return Array.isArray(got) ? got : [got];
}
const readOne = (v) => (typeof v === 'string' ? readList(v)?.[0] : v);

const PIECES = ['day', 'out', 'in'];
/**
 * Trades that came through in pieces: some of it as tags in one text, the rest
 * beside it. In the paid test that happened two times out of three. Null when
 * it could mean more than one thing.
 */
function tradesInPieces(sent) {
    const text = typeof sent.swaps === 'string' ? sent.swaps : '';
    const tag = /<parameter name="(\w+)">([^<]*)/g;
    if (text.replace(tag, '').replace(/<[^>]*>/g, '').trim()) return null;
    const trades = [{}];
    for (const [, key, said] of text.matchAll(tag)) {
        if (!PIECES.includes(key)) return null;
        if (key in trades.at(-1)) trades.push({});
        trades.at(-1)[key] = said.trim();
    }
    for (const key of PIECES.filter(k => typeof sent[k] === 'string' && sent[k].trim())) {
        if (key in trades.at(-1)) return null;
        trades.at(-1)[key] = sent[key];
    }
    return trades.filter(t => t.out || t.in);
}

function readRange(v) {
    const got = typeof v === 'string' ? (v.match(/\d+/g) || []).map(Number) : v;
    return isRange(got) ? got : undefined;
}

/**
 * The change, read the way it was meant: lists sent as text, a day by its name
 * or number, an exercise as just its name, a machine it doesn't go with. Trades
 * become the day they're in.
 * @returns {{days: Array, order: Array, gym: Array, theyInsist: boolean, problems: string[]}}
 */
function readChange(input, plan, { pool, library }) {
    const sent = readOne(input) || {};
    const problems = [];
    const read = (key) => {
        const whole = readList(sent[key]);
        const got = key === 'swaps' && !whole?.length ? tradesInPieces(sent) : whole;
        if (!got) problems.push(`"${key}" couldn’t be read. Send it as a list.`);
        return got || [];
    };
    const keyOf = (said, order = []) => {
        const k = clean(said, 40);
        if (plan.days.some(d => d.key === k) || order.includes(k)) return k;
        const byName = plan.days.find(d => same(d.key, k) || same(d.name, k));
        const n = /^(?:day\s*)?(\d{1,2})$/i.exec(k)?.[1];
        const at = plan.order[n ? n - 1 : (plan.dayNames || []).findIndex(d => same(d, k))];
        return byName?.key || (at && at !== 'rest' ? at : k);
    };
    const nameOf = (said) => (pool.find(o => same(o.name, said)) || findInLibrary(said, library))?.name || null;
    const rowOf = (e) => {
        const r = typeof e === 'string' ? { name: e } : { ...e };
        const name = nameOf(clean(r.name, 80));
        if (!name) {
            const near = resolveEquipment(clean(r.name, 80), [...new Set([...pool, ...library.filter(isExtra)].map(o => o.name))], 2).nearest;
            problems.push(`"${clean(r.name, 80)}" isn’t in the lists. The nearest are ${listWords(near)}.`);
        }
        // A machine that isn't theirs, or doesn't do this: the one that does goes in.
        if (r.equipment && name && !pool.some(o => o.name === name && same(o.equipment, r.equipment))) delete r.equipment;
        return { ...r, ...(name ? { name } : {}), repRange: readRange(r.repRange) };
    };

    const order = read('order').map(k => clean(k, 24)).filter(Boolean).map(k => plan.days.find(d => same(d.key, k) || same(d.name, k))?.key || (same(k, 'rest') ? 'rest' : k));
    const days = read('days').map(readOne).filter(d => d && typeof d === 'object').map((d) => {
        const { exercises, ...rest } = d;
        const rows = exercises === undefined ? undefined : readList(exercises);
        if (rows === null) problems.push(`The exercises of "${clean(d.key, 24)}" couldn’t be read. Send them as a list.`);
        return { ...rest, key: keyOf(d.key, order), ...(rows ? { exercises: rows.map(rowOf) } : {}) };
    });
    for (const w of read('swaps').map(readOne)) {
        // Without a day it's the one that has what goes out, if there's only one.
        const having = w?.day ? [] : plan.days.filter(d => d.exercises.some(r => same(r.name, w?.out)));
        const key = having.length === 1 ? having[0].key : keyOf(w?.day);
        const was = plan.days.find(d => d.key === key);
        let day = days.find(d => d.key === key);
        if (!was && !day) { problems.push(`There’s no day with the key "${clean(w?.day, 24)}".`); continue; }
        if (!day?.exercises) {
            days.splice(0, days.length, ...days.filter(d => d.key !== key), day = { ...day, key, exercises: was.exercises.map(r => ({ name: r.name })) });
        }
        const said = clean(w.out, 80);
        const at = said ? day.exercises.findIndex(r => same(r.name, said) || same(r.name, nameOf(said))) : -1;
        if (said && at < 0) { problems.push(`${said} isn’t in "${was?.name || key}". It has ${listWords(day.exercises.map(r => r.name))}.`); continue; }
        const sets = at < 0 ? undefined : was?.exercises.find(r => same(r.name, day.exercises[at].name))?.sets;
        const row = clean(w.in, 80) ? [{ sets, ...rowOf({ name: w.in }) }] : [];
        if (at < 0) day.exercises.push(...row); else day.exercises.splice(at, 1, ...row);
    }
    const gym = read('gym').map(readOne).filter(Boolean).map(g => ({ ...g, has: g.has === 'true' ? true : g.has === 'false' ? false : g.has }));
    return { days, order, gym, theyInsist: sent.theyInsist === true || sent.theyInsist === 'true', problems };
}

/** The plan with the change in it, in the shape the checker reads. What stays in a day stays as it was. */
function changed(plan, input, rules) {
    const make = (day) => draftFromInput({ days: [day] }, rules).days[0];
    const sent = list(input.days).filter(d => clean(d?.key, 24));
    const rowsOf = (d, was) => make({ ...d, exercises: list(d.exercises) }).exercises.map((row, i) => {
        const e = d.exercises[i];
        const had = was?.exercises.find(r => same(r.name, row.name));
        const sets = whole(e.sets, 1, 8) ? e.sets : had?.sets || 3;
        if (had) {
            const reps = isRange(e.repRange) && had.progression !== 'hold' ? { repRange: e.repRange, reps: e.repRange[1] } : {};
            return { ...had, ...(e.equipment ? { equipment: row.equipment, equipmentId: row.equipmentId } : {}), sets, ...reps };
        }
        const option = optionFor(rules.pool, row);
        return { ...row, sets, ...(isRange(e.repRange) || !option ? {} : repsFor(option, option.compound ? [8, 12] : [10, 15])) };
    });
    // A day is built around its first lift: when the main one goes, whatever takes its place is it.
    const led = (rows) => (rows.length && !rows.some(r => r.role === 'primary') ? rows.map((r, i) => (i ? r : { ...r, role: 'primary' })) : rows);
    const days = plan.days.map((was) => {
        const d = sent.find(x => clean(x.key, 24) === was.key);
        if (!d) return was;
        const hadLead = was.exercises.some(r => r.role === 'primary');
        const rows = Array.isArray(d.exercises) ? rowsOf(d, was) : was.exercises;
        return { ...was, name: plainWords(clean(d.name, 40)).text || was.name, exercises: hadLead ? led(rows) : rows };
    });
    const added = sent.filter(d => !plan.days.some(x => x.key === clean(d.key, 24))).map(d => ({ key: clean(d.key, 24), name: plainWords(clean(d.name, 40)).text || clean(d.key, 24), exercises: led(rowsOf(d, null)) }));
    const order = list(input.order).map(k => clean(k, 24)).filter(Boolean).slice(0, 20);
    const next = order.length ? order : plan.order;
    return { plan: { ...plan, order: next, days: [...days, ...added].filter(d => next.includes(d.key)) }, homeless: added.filter(d => !next.includes(d.key)).map(d => d.key) };
}

/** What's only wrong if it stays like this for weeks: one workout doesn't have to add up. */
const OVER_WEEKS = new Set(['low', 'light', 'heavy', 'once', 'lost-lifts']);
const plainOf = (e) => `${e.code} ${e.message.replace(/\d+(\.\d+)?/g, '#')}`;
const freshErrors = (before, after) => { const old = new Set(before.check.errors.map(plainOf)); return after.check.errors.filter(e => !old.has(plainOf(e))); };
/** Fine for one day, too little for every week. */
const onlyForOnce = (before, after) => freshErrors(before, after).some(e => OVER_WEEKS.has(e.code));

/** What's wrong with the change itself. What was wrong already isn't held against it. */
function problemsWith(before, after, rules, answers, oneDay) {
    const fresh = freshErrors(before, after).filter(e => !oneDay || !OVER_WEEKS.has(e.code));
    const hard = fresh.filter(e => NEVER.has(e.code)).map(e => e.message);
    const soft = fresh.filter(e => !NEVER.has(e.code)).map(e => e.message);
    for (const day of after.days) {
        const was = before.days.find(d => d.key === day.key);
        const had = new Set(list(was?.exercises).map(r => lc(r.name)));
        const isNew = (r) => !had.has(lc(r.name));
        const told = new Set();
        for (const r of day.exercises.filter(isNew)) {
            const rest = day.exercises.filter(x => x !== r);
            const twin = tooAlike(r, rest);
            if (!twin || told.has(lc(twin))) continue;
            const fresh = newTo(rest, rules, answers);
            // With nothing new to give them, the same movement on other equipment is fine.
            if (!fresh && !feelsTheSame(r, rest)) continue;
            told.add(lc(r.name));
            soft.push(`${r.name} ${likeness(r, twin, rest)} ${twin}, already in "${day.name}".${fresh ? ` New to that day: ${fresh}.` : ''}`);
        }
        const unsure = day.exercises.filter(r => optionFor(rules.pool, r)?.unsure);
        const [first] = day.exercises;
        if (first && isNew(first) && unsure.includes(first)) soft.push(`${first.name} can’t come first in "${day.name}": nobody knows if this gym has ${THINGS[thingFor(first.name)].an}.${backupFor(first.name, day, rules, answers) ? ` ${backupFor(first.name, day, rules, answers)} is known to be there.` : ''}`);
        if (unsure.length > 1 && unsure.some(isNew)) soft.push(`"${day.name}" would have ${unsure.length} exercises they may not have the gear for: ${listWords(unsure.map(r => r.name))}. Give them one to look for at a time.`);
    }
    return { hard, soft };
}

const NOT_DONE = 'NOT DONE. Their plan is still the way it was. Don’t tell them it changed.';
const refuse = (code, message, more = {}) => ({ error: { code, message, ...more } });

/** The end of the talk, starting with something they said. */
function saidIn(turns) {
    const said = list(turns).filter(t => ['user', 'assistant'].includes(t?.role) && typeof t.content === 'string' && t.content.trim())
        .map(t => ({ role: t.role, content: t.content.trim().slice(0, TURN_CHARS) })).slice(-TURNS);
    while (said.length && said[0].role !== 'user') said.shift();
    return said;
}

/** How a change that didn't go through is put. A talk about a plan they're on only offers, so it has its own. */
const CHANGING = {
    no: 'not_changed', none: 'nothing_changed', message: NOT_DONE,
    nothing: 'There was nothing in it that’s different from the plan on their screen.',
    newDay: 'Use a key from the plan. For a new day, send the whole order with its key in it.',
};

/**
 * One change, read and checked. What becomes of it is up to the talk.
 * @param {object} input - what the trainer sent
 * @param {{plan: object, rules: object, finds: object}} now
 * @param {{data, person, answers, today, perSet, checked: Function, words?: object, sameDays?: boolean, oneDay?: boolean}} talk - sameDays: only what's in the days may change · oneDay: it's for one workout, not for the weeks to come
 * @returns {{error: object}|{next, rules, finds, news: Array, lines: string[], soft: string[], days: Array, lookFor: Array, notes: string[]}}
 */
function tryChange(input, { plan, rules, finds }, { data, person, answers, today, perSet, checked, words = CHANGING, sameDays = false, oneDay = false }) {
    const sent = readChange(input, plan, rules);
    if (sameDays) Object.assign(sent, { order: [], days: sent.days.map(({ name, ...d }) => d) });
    if (sent.problems.length) return refuse(words.no, words.message, { problems: sent.problems.slice(0, 8), hint: 'Fix it and send it again.' });
    const gym = readGym(sent.gym, rules);
    if (gym.unknown.length) return refuse('unknown_gear', `The app doesn’t know "${gym.unknown[0]}".`, { hint: 'Use a name from the NOT SURE list or an exercise from the lists. If it isn’t there, tell them the app doesn’t know it yet, and that they can add it under More, then Equipment.' });
    const news = gym.names.filter(g => rules.finds[g.key] !== (g.has ? 'yes' : 'no'));
    const nextRules = news.length ? rulesWith(data, person, answers, { ...finds, ...gym.finds }, today) : rules;
    const { plan: made, homeless } = changed(plan, sent, nextRules);
    if (homeless.length) return refuse(words.no, words.message, { problems: [`There’s no day with the key "${homeless[0]}".`], hint: words.newDay });
    const before = news.length ? checked(plan, nextRules) : plan;
    const next = checked(made, nextRules);
    const lines = whatChanged(plan, next, { perSet });
    if (!lines.length && !news.length) return refuse(words.none, words.message, { problems: [words.nothing], hint: 'Send what should be different: swaps with day, out and in, or a day with its new exercises.' });

    const no = news.filter(g => !g.has).map(g => g.key);
    const left = next.days.flatMap(d => d.exercises.filter(r => no.includes(thingFor(r.name)) || no.includes(lc(r.name))).map(r => ({ r, d })));
    const { hard, soft } = problemsWith(before, next, nextRules, answers, oneDay);
    const still = left.map(({ r, d }) => `${r.name} is still in "${d.name}", and the gym can’t do it. ${backupFor(r.name, d, nextRules, answers) ? `${backupFor(r.name, d, nextRules, answers)} fits there. ` : ''}Send that day too, in the same change.`);
    const problems = [...still, ...hard.filter(m => !left.some(({ r }) => m.startsWith(r.name))), ...soft];
    if (still.length || hard.length || (soft.length && sent.theyInsist !== true)) {
        return refuse(words.no, words.message, {
            problems: problems.slice(0, 8),
            hint: still.length || hard.length ? 'Fix it and send it again.' : 'Fix it and send it again. If it’s exactly what they asked for, send the same thing with theyInsist, and tell them the catch in one sentence.',
        });
    }

    const asWas = (d) => plan.days.find(x => x.key === d.key);
    const days = next.days.filter(d => JSON.stringify([d.name, d.exercises]) !== JSON.stringify([asWas(d)?.name, asWas(d)?.exercises]));
    const lookFor = days.flatMap(d => d.exercises.filter(r => !asWas(d)?.exercises.some(x => same(x.name, r.name))).map(r => ({ r, d, thing: optionFor(nextRules.pool, r)?.unsure })))
        .filter(x => x.thing).map(({ r, d, thing }) => ({ exercise: r.name, thing: THINGS[thing].an, looksLike: THINGS[thing].look, ifNotThere: backupFor(r.name, d, nextRules, answers) || 'leave it out' }));
    const oldNotes = new Set(plan.check.notes.map(n => n.message));
    const notes = next.check.notes.filter(n => !oldNotes.has(n.message) && !(oneDay && OVER_WEEKS.has(n.code))).map(n => n.message);
    return { next, rules: nextRules, finds: { ...finds, ...gym.finds }, news, lines, soft, days, lookFor, notes };
}
const LOOK_FOR = 'You don’t know if the gym has it. Say what it looks like and what to do if it isn’t there.';
const findsOf = (news) => Object.fromEntries(news.map(g => [g.key, g.has ? 'yes' : 'no']));

/**
 * One talk turn.
 * @param {object} data - plan-roll.js#loadPlanData
 * @param {{plan: {name, programId, order, days}, answers: object, openDay: string|null, picked: {day, name}|null, fromCards: boolean}} onScreen
 * @param {{today: string, memoryBlock?: string}} opts
 * @returns {{request: object, messagesFor: (turns: Array) => Array, executors: object}|null} null when there's no plan to talk about
 */
function planTalk(data, onScreen, { today, memoryBlock = '' }) {
    const seen = onScreen?.plan;
    if (!seen || !list(seen.order).length || !list(seen.days).length || !seen.days.every(d => clean(d?.key, 24) && list(d.exercises).length)) return null;
    const person = personOf(data, { today });
    const answers = toldNow({ ...onScreen.answers, gym: onScreen.answers?.gymLevel }, person.known);
    const perSet = onScreen.fromCards === false ? MINUTES_PER_SET : minutesPerSet(answers.goal);
    const checked = (plan, rules) => checkAgain(plan, answers, { ...rules, mains: [] });

    let finds = {};
    let rules = rulesWith(data, person, answers, finds, today);
    let plan = checked({ ...draftFromInput(seen, rules), name: clean(seen.name, 60), programId: seen.programId || null }, rules);
    const start = plan;

    const system = [
        { type: 'text', text: TALK_PROMPT },
        { type: 'text', text: personText(data, person, rules, answers, today) + memoryBlock, cache_control: { type: 'ephemeral' } },
    ];

    const rulesAtStart = rules;

    function messagesFor(turns) {
        const said = saidIn(turns);
        const last = said.pop();
        const n = (key) => start.order.indexOf(key) + 1;
        const open = start.days.find(d => d.key === onScreen.openDay);
        const picked = onScreen.picked;
        const at = start.days.find(d => d.key === picked?.day && d.exercises.some(r => same(r.name, picked.name)));
        const where = at ? `They tapped ${clean(picked.name, 80)} on day ${n(at.key)} before writing this.` : (open ? `They have day ${n(open.key)}, ${open.name}, open.` : 'No day is open.');
        return [...said, { role: 'user', content: `${planText(start, rulesAtStart, perSet, answers)}\n\n${where}\n\nThey say: ${last?.content || ''}` }];
    }

    function changePlan(input) {
        const got = tryChange(input, { plan, rules, finds }, { data, person, answers, today, perSet, checked });
        if (got.error) return got;
        const was = plan;
        const { news, lines, soft, notes, lookFor, next } = got;
        plan = next; rules = got.rules; finds = got.finds;
        return {
            result: {
                changed: [...news.map(g => `Remembered: ${gymLine(g, person.gym.location)}`), ...lines], ...(soft.length ? { stillWrong: soft } : {}), ...(notes.length ? { worthKnowing: notes.slice(0, 4) } : {}),
                ...(lookFor.length ? { lookFor, sayThis: LOOK_FOR } : {}),
                ...(news.length && !person.gym.locationId ? { notKept: 'No gym is saved, so this counts for this plan only.' } : {}),
            },
            actionCard: {
                kind: 'plan_change', name: next.name, days: got.days.map(({ key, name, exercises }) => ({ key, name, exercises })),
                ...(next.order.join() !== was.order.join() ? { order: next.order } : {}), ...(news.length ? { finds: findsOf(news), locationId: person.gym.locationId || null } : {}),
            },
        };
    }

    return {
        request: { ...coachSettings('medium'), max_tokens: 16000, system, tools: [CHANGE_TOOL] },
        messagesFor,
        executors: { change_plan: changePlan },
    };
}

const STILL = 'That change didn’t go through, so your plan is still the way it was. You can also tap an exercise and pick another one yourself.';

/**
 * The answer as it may be sent: when every change was turned down, it says so,
 * whatever the trainer made of it.
 * @param {Array<{name: string, isError: boolean}>} toolCalls
 * @param {Array} cards - the changes that went through
 */
function asItIs(text, toolCalls, cards) {
    const tried = toolCalls.some(c => c.name === CHANGE_TOOL.name);
    return tried && !cards.length ? [text, STILL].filter(Boolean).join('\n\n') : text;
}

module.exports = {
    planTalk, asItIs, TALK_PROMPT, TALK_ROUNDS,
    // For own-plan-talk.js: the same rules, for a plan they're already on.
    CHANGE_TOOL, CHOOSING, THEIR_GYM, HURTS, LOOK_FOR, saidIn, rulesWith, personText, planText, placeOf, inText, readChange, tryChange, onlyForOnce, refuse, findsOf, gymLine, clean, same, list,
};

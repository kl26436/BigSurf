// Talking to the trainer about the plan someone is already on: what the trainer
// is told, and that its one tool only ever offers. Nothing here changes a plan.
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { seedDocs, UID, GYM } from '../fixtures/coach-scenarios/build.js';
import { onAPlan, ownTalk, LEGS, OWN_DAY } from '../fixtures/coach-scenarios/own-plan-people.js';
import { withOffer } from '../../js/core/features/own-plan.js';
import { loadPlanData } from '../../functions/plan-roll.js';
import { ownPlanTalk, asOffered } from '../../functions/own-plan-talk.js';
import { COACH_MODEL } from '../../functions/coach-prompts.js';
import { TOOL_STATUS } from '../../functions/coach-tools.js';

async function talkTo({ user = onAPlan(), memoryBlock = '', ...where } = {}) {
    const db = fakeAdminDb(seedDocs(user));
    const data = await loadPlanData(db.collection('users').doc(UID), { today: OWN_DAY });
    const { plan, screen } = ownTalk(user, where);
    const talk = ownPlanTalk(data, screen, { today: OWN_DAY, memoryBlock });
    return { talk, plan, db, screen, offer: (input) => talk.executors.offer_change(input) };
}
const told = (talk, said = 'Hello') => `${talk.request.system.map(s => s.text).join('\n')}\n${talk.messagesFor([{ role: 'user', content: said }]).at(-1).content}`;
const lineOf = (text, start) => text.split('\n').find(l => l.startsWith(start));
const names = (rows) => rows.map(r => r.name);
const LEG = 'day5'; // Friday
const setsOf = (rows) => rows.reduce((n, r) => n + r.sets, 0);
const SETS = setsOf(LEGS);
const SETS2 = setsOf(LEGS.slice(0, -1));
/** Someone whose sets take this many minutes each. */
const onAPlanAt = (perSet) => {
    const user = onAPlan();
    return { ...user, workouts: user.workouts.map(w => ({ ...w, totalDuration: Object.values(w.exercises).reduce((n, e) => n + e.sets.filter(s => s.type !== 'warmup').length, 0) * perSet * 60 })) };
};

describe('what the trainer is told', () => {
    it('it’s the plan they’re on, what’s today, and what’s done this week', async () => {
        const all = told((await talkTo()).talk, 'the leg press is taken');
        expect(all).toMatch(/THE PLAN THEY’RE ON: Push, pull, legs\./);
        expect(all).not.toContain('Not started yet.');
        expect(all).toMatch(/Monday, Push day \(key day1\), done this week, about \d+ minutes/);
        expect(all).toMatch(/Friday, Leg day \(key day5\), TODAY, not started, about \d+ minutes/);
        expect(all).toMatch(/Tuesday: day off/);
        expect(all).toMatch(/They have Friday, Leg day, open\.\n\nThey say: the leg press is taken$/);
    });
    it('what they lifted last time, and what’s going up or stuck', async () => {
        const all = told((await talkTo()).talk);
        expect(lineOf(all, '- Leg Press, 3 sets')).toMatch(/last time 2026-10-16: 310 lbs for 10, 10 and 9 \| still going up$/);
        expect(lineOf(all, '- Pendulum Squat Machine')).toMatch(/last time 2026-10-16: 90 lbs for 12, 11 and 10 \| hasn’t gone up in \d+ workouts$/);
    });
    it('how long each day takes them, at the pace they really go', async () => {
        const slow = (minutes) => onAPlanAt(minutes);
        const minutes = (t) => Number(/about (\d+) minutes/.exec(lineOf(told(t), 'Friday'))[1]);
        const quick = minutes((await talkTo({ user: slow(1.5) })).talk);
        const long = minutes((await talkTo({ user: slow(4) })).talk);
        expect([quick, long]).toEqual([Math.round(SETS * 1.5 / 5) * 5, Math.round(SETS * 4 / 5) * 5]);
        const { offer } = await talkTo({ user: slow(4) });
        const r = offer({ only_today: true, days: [{ key: LEG, exercises: LEGS.slice(0, -1).map(e => ({ name: e.machine })) }] });
        expect(r.actionCard.lines[0]).toContain(`About ${Math.round(SETS2 * 4 / 5) * 5} minutes.`);
    });
    it('weights in their own unit', async () => {
        const all = told((await talkTo({ user: onAPlan({ more: { unit: 'kg', settings: { weightUnit: 'kg', profileExperience: 'advanced' } } }) })).talk);
        expect(lineOf(all, '- Leg Press, 3 sets')).toMatch(/last time 2026-10-16: 140\.?\d* kg for 10, 10 and 9/);
    });
    it('days by number when the plan runs in order', async () => {
        const all = told((await talkTo({ user: onAPlan({ order: ['push', 'pull', 'rest', 'legs'] }) })).talk);
        expect(all).toMatch(/Day 1, Push day \(key day1\)/);
        expect(all).toMatch(/Day 3: day off/);
        expect(all).toMatch(/Day 4, Leg day \(key day4\)/);
        expect(all).toMatch(/TODAY, not started/);
    });
    it('what each day already has, and what would be new to it', async () => {
        const all = told((await talkTo()).talk);
        const day = all.slice(all.indexOf('(key day5)'));
        expect(day).toMatch(/Already in it: .*squat twice \(Machine Squat and Pendulum Squat Machine\)/);
        expect(day).toMatch(/New to it: .*lunge/);
        expect(all).toContain('Pendulum Squat Machine is the same movement as Machine Squat, on Friday.');
    });
    it('today’s own version, and an offer they haven’t answered', async () => {
        const just = LEGS.slice(1).map(e => ({ name: e.machine, sets: 3, reps: 10 }));
        const all = told((await talkTo({ just, offer: { today: false, days: [{ key: LEG, exercises: LEGS.slice(0, 5).map(e => ({ name: e.machine, sets: 3, reps: 10 })) }] } })).talk);
        expect(all).toMatch(/JUST TODAY Leg day is different: Machine Squat, 3 sets of 10; Pendulum Squat Machine, 3 sets of 10;/);
        expect(all).toMatch(/YOUR OPEN OFFER, not taken yet, from now on: Friday, Leg day: Dumbbell Calf Raise is out\./);
    });
    it('that a workout is running, done, or that it’s a day off', async () => {
        expect(told((await talkTo({ running: { templateId: 'legs' } })).talk)).toMatch(/Leg day \(key day5\), TODAY, they’re in the middle of it/);
        const off = onAPlan({ more: { today: OWN_DAY, weekPlan: { days: { mon: 'push', wed: 'pull', sat: 'legs' }, restDays: ['fri'] } } });
        expect(told((await talkTo({ user: off })).talk)).toMatch(/Today is a day off\./);
    });
    it('the person and the gym come from the cache, and what it remembers goes along', async () => {
        const { talk } = await talkTo({ memoryBlock: '\n\nWHAT YOU REMEMBER ABOUT THIS USER:\n- [f1] Dislikes lunges.' });
        expect(talk.request.system.at(-1).cache_control).toEqual({ type: 'ephemeral' });
        expect(talk.request.system.at(-1).text).toContain('Dislikes lunges.');
        expect(talk.request.system.at(-1).text).toContain(GYM);
        expect(talk.request.model).toBe(COACH_MODEL);
        expect(talk.request.tools.map(t => t.name)).toEqual(['offer_change']);
    });
    it('that it can only offer, and never says it’s done', async () => {
        const rules = (await talkTo()).talk.request.system[0].text;
        expect(rules).toMatch(/You can.t change their plan/);
        expect(rules).toMatch(/Never say it.s done/);
        expect(rules).toMatch(/they change that on the Plan page/);
        expect(rules).not.toMatch(/change_plan|Use this plan|haven't started/);
    });
    it('is nothing without a plan', async () => {
        const { screen } = await talkTo();
        expect(ownPlanTalk({}, { ...screen, plan: { days: [], order: [] } }, { today: OWN_DAY })).toBeNull();
        expect(ownPlanTalk({}, null, { today: OWN_DAY })).toBeNull();
    });
});

describe('an offer', () => {
    it('a trade from now on: what it would do, in the words the app shows', async () => {
        const { offer, plan } = await talkTo();
        const { result, actionCard } = offer({ swaps: [{ day: LEG, out: 'Pendulum Squat Machine', in: 'Bulgarian Split Squat' }] });
        expect(result.offered).toEqual([expect.stringMatching(/^Friday, Leg day: Pendulum Squat Machine is out, Bulgarian Split Squat is in\. About \d+ minutes\.$/)]);
        expect(result.notYet).toMatch(/Nothing has changed/);
        expect(actionCard).toMatchObject({ kind: 'plan_offer', today: false, canToday: true, lines: result.offered });
        const next = withOffer(plan, actionCard);
        expect(names(next.days.find(d => d.key === LEG).exercises)[2]).toBe('Bulgarian Split Squat');
    });
    it('only today: something in another place, because it’s taken', async () => {
        const { offer } = await talkTo();
        const order = ['Machine Squat', 'Seated Leg Curl Machine', 'Leg Press', 'Pendulum Squat Machine', 'Leg Extension', 'Dumbbell Calf Raise'].map(name => ({ name }));
        const { result, actionCard } = offer({ only_today: true, days: [{ key: LEG, exercises: order }] });
        expect(actionCard).toMatchObject({ today: true, canToday: true });
        expect(actionCard.days[0].exercises[2]).toMatchObject({ name: 'Leg Press', sets: 3, equipment: 'Hammer Strength Leg Press' });
        expect(result.offered[0]).toMatch(/^Friday, Leg day: the exercises are in a new order\./);
    });
    it('one short day doesn’t have to add up to a week of training, but that way every week isn’t on offer', async () => {
        const short = { days: [{ key: LEG, exercises: ['Leg Press', 'Seated Leg Curl Machine'].map(name => ({ name, sets: 2 })) }] };
        const always = (await talkTo()).offer(short);
        expect(always.error.problems.join(' ')).toMatch(/sets a week for/);
        const { result, actionCard, error } = (await talkTo()).offer({ ...short, only_today: true });
        expect(error).toBeUndefined();
        expect(actionCard).toMatchObject({ today: true, canToday: true, canAlways: false });
        expect(JSON.stringify(result)).not.toMatch(/a week for|Almost nothing/);
        const { offer } = await talkTo();
        offer({ ...short, only_today: true });
        expect(offer({ only_today: true, days: [{ key: LEG, exercises: [{ name: 'Leg Press', sets: 2 }, { name: 'Seated Leg Curl Machine', sets: 3 }] }] }).actionCard).toMatchObject({ today: true, canAlways: false });
    });
    it('only today still has to be a workout that makes sense', async () => {
        const { error } = (await talkTo()).offer({ only_today: true, swaps: [{ day: LEG, out: 'Leg Extension', in: 'Flying Unicorn Press' }] });
        expect(error.problems[0]).toMatch(/isn’t in the lists/);
    });
    it('only today is for today’s workout, and not once it’s running or done', async () => {
        const push = { only_today: true, swaps: [{ day: 'day1', out: 'Triceps Pushdown' }] };
        expect((await talkTo()).offer(push).error).toMatchObject({ code: 'not_offered', problems: [expect.stringMatching(/isn’t today/)] });
        const legs = { only_today: true, swaps: [{ day: LEG, out: 'Leg Extension' }] };
        expect((await talkTo({ running: { templateId: 'legs' } })).offer(legs).error.problems[0]).toMatch(/in the middle of/);
        expect((await talkTo({ running: { templateId: 'legs' } })).offer({ ...legs, only_today: false }).actionCard).toMatchObject({ today: false, canToday: false });
    });
    it('another day can only be from now on', async () => {
        const { actionCard } = (await talkTo()).offer({ swaps: [{ day: 'Monday', out: 'Triceps Pushdown', in: 'Cable Overhead Triceps Extension' }] });
        expect(actionCard).toMatchObject({ today: false, canToday: false, days: [{ key: 'day1' }] });
    });
    it('today was already different: only-today builds on that, from-now-on on the plan', async () => {
        const just = LEGS.slice(1).map(e => ({ name: e.machine, sets: 3, reps: e.defaultReps, ...(e.equipment ? { equipment: e.equipment } : {}) }));
        const t = await talkTo({ just });
        const today = t.offer({ only_today: true, swaps: [{ day: LEG, out: 'Leg Extension' }] }).actionCard;
        expect(names(today.days[0].exercises)).toEqual(['Machine Squat', 'Pendulum Squat Machine', 'Seated Leg Curl Machine', 'Dumbbell Calf Raise']);
        const always = t.offer({ swaps: [{ day: LEG, out: 'Leg Extension' }] }).actionCard;
        expect(names(always.days[0].exercises)[0]).toBe('Leg Press');
        // One can't stand in for the other: they start from different workouts.
        expect([today.canToday, today.canAlways, always.canToday, always.canAlways]).toEqual([true, false, false, true]);
    });
    it('two days in two calls are one offer, and the plan it starts from never moves', async () => {
        const { offer } = await talkTo();
        offer({ swaps: [{ day: 'day1', out: 'Triceps Pushdown', in: 'Cable Overhead Triceps Extension' }] });
        const { result, actionCard } = offer({ swaps: [{ day: LEG, out: 'Pendulum Squat Machine', in: 'Bulgarian Split Squat' }] });
        expect(actionCard.days.map(d => d.key)).toEqual(['day1', LEG]);
        expect(result.offered).toHaveLength(2);
        // On second thought: another one for the same place.
        const again = offer({ swaps: [{ day: LEG, out: 'Pendulum Squat Machine', in: 'Walking Lunge' }] });
        const legs = names(again.actionCard.days.find(d => d.key === LEG).exercises);
        expect(legs).toContain('Walking Lunge');
        expect(legs).not.toContain('Bulgarian Split Squat');
        expect(again.actionCard.days).toHaveLength(2);
    });
    it('turning to today only starts again', async () => {
        const { offer } = await talkTo();
        offer({ swaps: [{ day: 'day1', out: 'Triceps Pushdown', in: 'Cable Overhead Triceps Extension' }] });
        expect(offer({ only_today: true, swaps: [{ day: LEG, out: 'Leg Extension' }] }).actionCard.days.map(d => d.key)).toEqual([LEG]);
    });
});

describe('what it can’t offer', () => {
    it('a movement the day already has, with what would be new', async () => {
        const { error } = (await talkTo()).offer({ swaps: [{ day: 'day1', out: 'Triceps Pushdown', in: 'Incline Chest Press (Machine)' }] });
        expect(error.code).toBe('not_offered');
        expect(error.message).toMatch(/NOTHING IS OFFERED/);
        expect(error.problems[0]).toMatch(/same movement as Incline Dumbbell Press/);
        expect(error.problems[0]).toMatch(/New to that day/);
    });
    it('days that aren’t there, a new order of days, a new name', async () => {
        const { offer, plan } = await talkTo();
        expect(offer({ swaps: [{ day: 'day9', out: 'Leg Press' }] }).error.problems[0]).toMatch(/no day with the key/);
        expect(offer({ days: [{ key: 'day6', exercises: [{ name: 'Leg Press' }] }] }).error.problems[0]).toMatch(/no day with the key/);
        const legs = plan.days.find(d => d.key === LEG).exercises.slice(0, 5).map(r => ({ name: r.name }));
        expect(offer({ order: ['rest'], days: [{ key: LEG, name: 'Other', exercises: legs }] }).result.offered).toEqual([expect.stringMatching(/^Friday, Leg day: Dumbbell Calf Raise is out/)]);
    });
    it('nothing different', async () => {
        expect((await talkTo()).offer({ swaps: [] }).error.code).toBe('nothing_offered');
    });
    it('what they insist on goes through, with the catch', async () => {
        const { result, actionCard } = (await talkTo()).offer({ theyInsist: true, swaps: [{ day: 'day1', out: 'Triceps Pushdown', in: 'Incline Chest Press (Machine)' }] });
        expect(result.stillWrong[0]).toMatch(/same movement/);
        expect(actionCard.days).toHaveLength(1);
    });
});

describe('their gym', () => {
    it('something new that may not be there comes with what to look for', async () => {
        const { result } = (await talkTo()).offer({ swaps: [{ day: 'day1', out: 'Triceps Pushdown', in: 'Ab Wheel Rollout' }] });
        expect(result.lookFor[0]).toMatchObject({ exercise: 'Ab Wheel Rollout', looksLike: expect.stringMatching(/small wheel/) });
    });
    it('what they say it has or doesn’t is remembered on its own, whatever they do with the offer', async () => {
        const { result, actionCard } = (await talkTo()).offer({ gym: [{ thing: 'ab wheel', has: false }] });
        expect(actionCard).toEqual({ kind: 'plan_offer', finds: { 'ab wheel': 'no' }, locationId: 'location_eval_1' });
        expect(result.remembered[0]).toMatch(/doesn’t have an ab wheel/);
        expect(result.offered).toBeUndefined();
    });
    it('something that isn’t there and is in the plan: the offer replaces it, for that gym', async () => {
        const wheel = onAPlan({ legs: [...LEGS.slice(0, 5), { machine: 'Ab Wheel Rollout', sets: 3, defaultReps: 10 }] });
        const { offer } = await talkTo({ user: wheel });
        const alone = offer({ gym: [{ thing: 'ab wheel', has: false }] });
        expect(alone.error.problems[0]).toMatch(/Ab Wheel Rollout is still in "Leg day"/);
        const { actionCard } = offer({ gym: [{ thing: 'ab wheel', has: false }], swaps: [{ day: LEG, out: 'Ab Wheel Rollout', in: 'Plank' }] });
        expect(actionCard).toMatchObject({ finds: { 'ab wheel': 'no' }, notHere: ['Ab Wheel Rollout'] });
    });
});

describe('the answer as it’s sent', () => {
    it('what they see while it works says nothing about changing the plan', () => {
        expect(TOOL_STATUS.offer_change).toBe('Looking at what would fit…');
    });
    it('says so when every offer was turned down', () => {
        const no = [{ name: 'offer_change', isError: true }];
        expect(asOffered('I’d swap it for a lunge.', no, [])).toMatch(/^I’d swap it for a lunge\.\n\nThat didn’t come through as a change you can tap/);
        expect(asOffered('It’s fine as it is.', [], [])).toBe('It’s fine as it is.');
        // In the middle of the workout there was nothing to tap in the first place, and the answer says what to do.
        const today = { name: 'offer_change', isError: true, output: { error: { code: 'not_today' } } };
        expect(asOffered('Tap the leg press in your workout.', [today], [])).toBe('Tap the leg press in your workout.');
        expect(asOffered('', [today], [])).toMatch(/^That didn’t come through/);
        expect(asOffered('I’d swap it.', [today, ...no], [])).toMatch(/That didn’t come through/);
        expect(asOffered('I’d swap it.', no, [{ kind: 'plan_offer', days: [{}] }])).toBe('I’d swap it.');
    });
});

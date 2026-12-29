// Talking to the trainer about the plan on the screen: what the trainer is
// told, and what its one tool may do to the plan. Nothing here is saved; the
// app puts the change on the screen, where it can be undone.
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { seedDocs, UID, GYM } from '../fixtures/coach-scenarios/build.js';
import { talker, planFor, twoSquats, twoInclines, abWheel, onScreen, ANSWERS, TALK_DAY } from '../fixtures/coach-scenarios/talk-people.js';
import { loadPlanData } from '../../functions/plan-roll.js';
import { planTalk, asItIs } from '../../functions/plan-talk.js';
import { COACH_MODEL } from '../../functions/coach-prompts.js';

async function talkTo({ user = talker(), edit = twoSquats, memoryBlock = '', ...screen } = {}) {
    const db = fakeAdminDb(seedDocs(user));
    const data = await loadPlanData(db.collection('users').doc(UID), { today: TALK_DAY });
    const { plan } = planFor(user, { edit });
    const talk = planTalk(data, onScreen({ plan, openDay: 'legs', ...screen }), { today: TALK_DAY, memoryBlock });
    return { talk, plan, db, change: (input) => talk.executors.change_plan(input) };
}
const told = (talk, said = 'Hello') => `${talk.request.system.map(s => s.text).join('\n')}\n${talk.messagesFor([{ role: 'user', content: said }]).at(-1).content}`;
const lineOf = (text, name) => text.split('\n').find(l => l.startsWith(`${name} |`));
/** The day as it stands, with one exercise swapped, the way the trainer sends it. */
const swapped = (plan, key, out, to) => ({ key, exercises: plan.days.find(d => d.key === key).exercises.map(e => ({ name: e.name === out ? to : e.name, sets: e.sets, repRange: e.repRange })) });

describe('what the trainer is told', () => {
    it('the plan on the screen, the day that’s open and the exercise they tapped', async () => {
        const { talk } = await talkTo({ picked: { day: 'legs', name: 'Machine Squat' } });
        const all = told(talk, 'this one feels like the other squat');
        expect(all).toContain('One area a day');
        expect(all).toMatch(/Day 3, Legs \(key legs\), about 45 minutes/);
        expect(all).toMatch(/Machine Squat, 3 sets of 8 to 12, on Power Squat Pro/);
        expect(all).toMatch(/Day 6: day off/);
        expect(all).toContain('They tapped Machine Squat on day 3 before writing this.');
        expect(all).toMatch(/They say: this one feels like the other squat$/);
    });
    it('their gym: what’s there, what nobody knows, and what isn’t', async () => {
        const user = talker({ locations: [{ id: 'location_eval_1', name: GYM, equipmentLevel: 'full', gearFinds: { landmine: 'no', 'trap bar': 'yes' } }] });
        const all = told((await talkTo({ user })).talk);
        expect(lineOf(all, 'Leg Press')).toMatch(/leg press \| .*Hammer Strength Leg Press \| done \d+ times, last 2026-10-\d\d$/);
        expect(lineOf(all, 'Ab Wheel Rollout')).toMatch(/NOT SURE THIS GYM HAS IT \(ab wheel\) \| new to them$/);
        expect(all).toMatch(/ab wheel: A small wheel with a handle on each side/);
        expect(all).toMatch(/Known not to be there: landmine/);
        expect(lineOf(all, 'Landmine Press')).toBeUndefined();
        expect(lineOf(all, 'Trap Bar Deadlift')).not.toMatch(/NOT SURE/);
    });
    it('who they are, what they’ve said before, and never what they asked to leave out', async () => {
        const user = talker({ plan: { avoid: { names: ['Leg Extension'], joints: ['knee'] } } });
        const all = told((await talkTo({ user, memoryBlock: '\n\nWHAT YOU REMEMBER ABOUT THIS USER:\n- [f1] Dislikes lunges.' })).talk);
        expect(all).toMatch(/lifting for years/);
        expect(all).toMatch(/5 days a week, 60 minutes/);
        expect(all).toContain('Dislikes lunges.');
        expect(all).toMatch(/Sore: knee/);
        expect(all).toMatch(/Never give them: Leg Extension/);
        expect(lineOf(all, 'Leg Extension')).toBeUndefined();
        expect(lineOf(all, 'Barbell Back Squat')).toBeUndefined(); // hard on a knee, and not something they do
        expect(lineOf(all, 'Leg Press')).toBeTruthy();              // theirs already
    });
    it('the plan comes last, so everything before it is read from the cache when they answer back', async () => {
        const a = (await talkTo()).talk;
        const b = (await talkTo({ edit: abWheel, openDay: 'chest' })).talk;
        expect(a.request.system).toEqual(b.request.system);
        expect(a.request.system.at(-1).cache_control).toEqual({ type: 'ephemeral' });
        const sent = a.messagesFor([{ role: 'user', content: 'Why legs on day 3?' }, { role: 'assistant', content: 'So your back rests.' }, { role: 'user', content: 'ok' }]);
        expect(sent.slice(0, 2)).toEqual([{ role: 'user', content: 'Why legs on day 3?' }, { role: 'assistant', content: 'So your back rests.' }]);
        expect(sent[2].content).toMatch(/THE PLAN ON THEIR SCREEN[\s\S]*They say: ok$/);
    });
    // The first real talk: it offered a flat press to someone looking at a day with a flat press in it.
    it('what each day already has, and what would be new to it', async () => {
        const all = told((await talkTo({ edit: twoInclines, openDay: 'chest' })).talk);
        const day = all.slice(all.indexOf('(key chest)'), all.indexOf('Day 2'));
        expect(day).toContain('Already in it: incline press twice (Incline Chest Press (Machine) and Barbell Incline Bench Press), flat press (Flat Barbell Bench Press), fly (Cable Chest Fly), crunch (Machine Crunch).');
        const fresh = day.split('\n').find(l => l.startsWith('New to it: '));
        expect(fresh).toMatch(/decline press \(Decline /);
        expect(fresh).not.toMatch(/flat press|incline press|[,:] fly \(|crunch \(/);
        expect(all).toContain('Barbell Incline Bench Press is the same movement as Incline Chest Press (Machine), on day 1.');
    });
    it('nothing is offered as new that they asked to leave out, or that the gym may not have', async () => {
        const user = talker({ plan: { avoid: { names: ['Decline Chest Press', 'Decline Dumbbell Press'], joints: [] } } });
        const fresh = told((await talkTo({ user, edit: twoInclines, openDay: 'chest' })).talk).split('\n').filter(l => l.startsWith('New to it: ')).join('\n');
        expect(fresh).not.toMatch(/Decline (Chest|Dumbbell) Press|Chest Dip|Ab Wheel/);
    });
    it('one tool, the coach’s own model, and no more than a short think', async () => {
        const { request } = (await talkTo()).talk;
        expect(request.model).toBe(COACH_MODEL);
        expect(request.tools.map(t => t.name)).toEqual(['change_plan']);
        expect(request.output_config).toEqual({ effort: 'medium' });
    });
    it('a plan that didn’t come through isn’t talked about', async () => {
        const data = await loadPlanData(fakeAdminDb(seedDocs(talker())).collection('users').doc(UID), { today: TALK_DAY });
        for (const bad of [undefined, null, {}, { plan: 'x' }, { plan: { order: [], days: [] } }, { plan: { order: ['a'], days: [{ key: 'a', name: 'A', exercises: [] }] } }]) expect(planTalk(data, bad, { today: TALK_DAY })).toBe(null);
    });
});

describe('changing the plan', () => {
    it('a swap: only that day goes back to the screen, whole, and nothing is saved', async () => {
        const { change, plan, db } = await talkTo();
        const out = await change({ days: [swapped(plan, 'legs', 'Machine Squat', 'Hip Thrust Machine')] });
        expect(out.error).toBeUndefined();
        expect(out.actionCard.kind).toBe('plan_change');
        expect(out.actionCard.days.map(d => d.key)).toEqual(['legs']);
        const rows = out.actionCard.days[0].exercises;
        expect(rows.map(r => r.name)).toEqual(['Leg Press', 'Hip Thrust Machine', 'Seated Leg Curl Machine', 'Pendulum Squat Machine', 'Barbell Romanian Deadlift', 'Dumbbell Calf Raise']);
        expect(rows[0]).toMatchObject({ equipment: 'Hammer Strength Leg Press', sets: 3, repRange: [8, 12], role: 'primary' }); // what stayed is as it was
        expect(rows[1]).toMatchObject({ equipment: 'Hip Thrust Machine', bodyPart: 'Glutes', pattern: 'hip-dominant' });
        expect(out.result.changed).toEqual(['Day 3, Legs: Machine Squat is out, Hip Thrust Machine is in. About 45 minutes.']);
        expect(db.writes).toEqual([]);
    });
    it('a second change in the same answer goes on top of the first', async () => {
        const { change, plan } = await talkTo();
        await change({ days: [swapped(plan, 'legs', 'Machine Squat', 'Hip Thrust Machine')] });
        const out = await change({ days: [{ key: 'chest', exercises: plan.days[0].exercises.slice(0, 4).map(e => ({ name: e.name, sets: 3, repRange: e.repRange })) }] });
        expect(out.actionCard.days.map(d => d.key)).toEqual(['chest']);
        expect(out.result.changed[0]).toMatch(/^Day 1, Chest: /);
        const again = await change({ days: [swapped(plan, 'legs', 'Machine Squat', 'Hip Thrust Machine')] });
        expect(again.error.code).toBe('nothing_changed');
    });
    it('something the app doesn’t know, or this gym can’t do, never gets in', async () => {
        const { change, plan } = await talkTo({ user: talker({ locations: [{ id: 'location_eval_1', name: GYM, equipmentLevel: 'full', gearFinds: { 'ab wheel': 'no' } }] }) });
        for (const name of ['Zorbo Press 3000', 'Ab Wheel Rollout']) {
            const out = await change({ days: [swapped(plan, 'legs', 'Machine Squat', name)], theyInsist: true });
            expect(out.error.code).toBe('not_changed');
            expect(out.error.problems.join(' ')).toContain(name);
            expect(out.actionCard).toBeUndefined();
        }
    });
    it('another exercise that feels the same goes back, unless that’s what they asked for', async () => {
        const { change, plan } = await talkTo();
        const input = { days: [swapped(plan, 'legs', 'Dumbbell Calf Raise', 'Smith Machine Squat')] };
        const out = await change(input);
        expect(out.error.problems.join(' ')).toMatch(/Smith Machine Squat is the same movement as (Machine Squat|Pendulum Squat Machine)/);
        expect((await change({ ...input, theyInsist: true })).actionCard.days[0].exercises.map(r => r.name)).toContain('Smith Machine Squat');
    });
    it('a movement the day already has goes back with what would be new, whatever it’s on', async () => {
        const { change } = await talkTo({ edit: twoInclines, openDay: 'chest' });
        const trade = (to, more = {}) => change({ swaps: [{ day: 'chest', out: 'Barbell Incline Bench Press', in: to }], ...more });
        const flat = trade('Seated Chest Press').error;
        expect(flat.problems[0]).toMatch(/^Seated Chest Press is the same movement as Flat Barbell Bench Press, already in "Chest"\. New to that day: .*decline press \(Decline /);
        expect(trade('Dumbbell Fly').error.problems[0]).toMatch(/same movement as Cable Chest Fly/);
        expect(trade('Decline Dumbbell Press').result.changed.join(' ')).toMatch(/Barbell Incline Bench Press is out, Decline Dumbbell Press is in/);
        expect((await talkTo({ edit: twoInclines })).change({ swaps: [{ day: 'chest', out: 'Barbell Incline Bench Press', in: 'Seated Chest Press' }], theyInsist: true }).result).toBeTruthy();
    });
    it('what was already wrong with the plan isn’t held against a change that has nothing to do with it', async () => {
        const { change, plan } = await talkTo(); // two squat machines on leg day
        const out = await change({ days: [swapped(plan, 'chest', 'Seated Chest Press', 'Chest Dip')], gym: [{ thing: 'dip bars', has: true }] });
        expect(out.error).toBeUndefined();
    });
    it('leaving a muscle with nothing is said first, and done when they insist', async () => {
        const { change, plan } = await talkTo();
        const input = { order: plan.order.filter(k => k !== 'legs') };
        const out = await change(input);
        expect(out.error.problems.join(' ')).toMatch(/sets a week for quads/);
        expect(out.error.hint).toMatch(/theyInsist/);
        const yes = await change({ ...input, theyInsist: true });
        expect(yes.actionCard.order).toEqual(['chest', 'back', 'shoulders', 'arms', 'rest', 'rest']);
        expect(yes.result.changed).toEqual(['Legs is out. It’s now 4 workouts and 2 days off before it repeats.']);
        expect(yes.result.stillWrong.join(' ')).toMatch(/quads/);
    });
    it('days can move, be renamed, or be new', async () => {
        const { change, plan } = await talkTo();
        const moved = await change({ order: ['chest', 'back', 'rest', 'legs', 'shoulders', 'arms', 'rest'] });
        expect(moved.actionCard).toMatchObject({ order: ['chest', 'back', 'rest', 'legs', 'shoulders', 'arms', 'rest'], days: [] });
        expect(moved.result.changed).toEqual(['The order is now Chest, Back, day off, Legs, Shoulders, Arms, day off.']);
        const named = await change({ days: [{ ...swapped(plan, 'arms', '', ''), name: 'Arms and abs' }] });
        expect(named.result.changed[0]).toMatch(/is now called Arms and abs/);
        const added = await change({ order: ['chest', 'back', 'rest', 'legs', 'shoulders', 'arms', 'core', 'rest'], days: [{ key: 'core', name: 'Abs', exercises: [{ name: 'Cable Crunch', sets: 3, repRange: [10, 15] }, { name: 'Plank', sets: 3 }] }] });
        expect(added.result.changed.join(' ')).toMatch(/Abs, is new/);
        expect(added.actionCard.days.map(d => d.key)).toEqual(['core']);
    });
    it('sloppy input never throws and never changes anything', async () => {
        const { change } = await talkTo();
        for (const bad of [undefined, {}, { days: 'x' }, { days: [{}] }, { days: [{ key: 'nope', exercises: [] }] }, { order: ['nope'] }, { gym: [{ thing: 'moon', has: true }] }, { gym: 'x' }, { order: [] }]) {
            const out = await change(bad);
            expect(out.error, JSON.stringify(bad)).toBeTruthy();
            expect(out.actionCard).toBeUndefined();
        }
    });
});

describe('gear nobody was sure about', () => {
    it('found: it’s remembered for the gym, and may be used', async () => {
        const { change, plan } = await talkTo();
        const out = await change({ gym: [{ thing: 'ab wheel', has: true }], days: [swapped(plan, 'chest', 'Cable Crunch', 'Ab Wheel Rollout')] });
        expect(out.actionCard.finds).toEqual({ 'ab wheel': 'yes' });
        expect(out.result.changed).toEqual([`Remembered: ${GYM} has an ab wheel.`, expect.stringMatching(/^Day 1, Chest: Cable Crunch is out, Ab Wheel Rollout is in\./)]);
        expect(out.result.lookFor).toBeUndefined();
    });
    it('not there: whatever needs it has to go in the same change', async () => {
        const { change, plan } = await talkTo({ edit: abWheel, openDay: 'chest' });
        const out = await change({ gym: [{ thing: 'ab wheel', has: false }] });
        expect(out.error.problems.join(' ')).toMatch(/Ab Wheel Rollout .*Chest/);
        const done = await change({ gym: [{ thing: 'ab wheel', has: false }], days: [swapped(plan, 'chest', 'Ab Wheel Rollout', 'Cable Crunch')] });
        expect(done.actionCard.finds).toEqual({ 'ab wheel': 'no' });
        expect(done.result.changed[0]).toBe(`Remembered: ${GYM} doesn’t have an ab wheel.`);
    });
    it('a machine nobody saved here can be used once they say it’s there', async () => {
        const { talk, change, plan } = await talkTo();
        const all = told(talk);
        expect(lineOf(all, 'Hack Squat Machine')).toBeUndefined();
        expect(all).toMatch(/Machines nobody has saved at this gym[^\n]*Hack Squat Machine/);
        const day = swapped(plan, 'legs', 'Machine Squat', 'Hack Squat Machine');
        expect((await change({ days: [day], theyInsist: true })).error.problems.join(' ')).toMatch(/Hack Squat Machine/);
        const out = await change({ days: [{ ...day, exercises: day.exercises.filter(e => e.name !== 'Pendulum Squat Machine') }], gym: [{ thing: 'Hack Squat Machine', has: true }] });
        expect(out.actionCard.finds).toEqual({ 'hack squat machine': 'yes' });
        expect(out.result.changed[0]).toBe(`Remembered: ${GYM} has Hack Squat Machine.`);
    });
    it('any exercise this gym turns out not to have is remembered by its name', async () => {
        const { change, plan } = await talkTo();
        const out = await change({ gym: [{ thing: 'Leg Extension', has: false }], days: [swapped(plan, 'legs', 'Machine Squat', 'Hip Thrust Machine')] });
        expect(out.actionCard.finds).toEqual({ 'leg extension': 'no' });
        expect(out.result.changed[0]).toBe(`Remembered: no Leg Extension at ${GYM}.`);
    });
    it('a machine with its own description is kept under the same name as before', async () => {
        const { change, plan } = await talkTo();
        const out = await change({ gym: [{ thing: 'Machine Squat', has: false }], days: [swapped(plan, 'legs', 'Machine Squat', 'Hip Thrust Machine')] });
        expect(out.actionCard.finds).toEqual({ 'machine squat': 'no' });
        expect(out.result.changed[0]).toBe(`Remembered: ${GYM} doesn’t have a squat machine.`);
    });
    it('a guess may go in as a small extra, and comes back with what to look for', async () => {
        const { change, plan } = await talkTo();
        const out = await change({ days: [swapped(plan, 'chest', 'Cable Crunch', 'Ab Wheel Rollout')] });
        expect(out.result.lookFor).toEqual([expect.objectContaining({ exercise: 'Ab Wheel Rollout', thing: 'an ab wheel', looksLike: expect.stringMatching(/small wheel/), ifNotThere: expect.any(String) })]);
    });
    it('but never as a day’s first exercise, or two in one day', async () => {
        const { change, plan } = await talkTo();
        const first = await change({ days: [swapped(plan, 'legs', 'Leg Press', 'Trap Bar Deadlift')] });
        expect(first.error.problems.join(' ')).toMatch(/Trap Bar Deadlift can’t come first/);
        const chest = plan.days[0].exercises.map(e => ({ name: e.name, sets: 3, repRange: e.repRange }));
        const two = await change({ days: [{ key: 'chest', exercises: [...chest.slice(0, 3), { name: 'Chest Dip', sets: 3 }, { name: 'Ab Wheel Rollout', sets: 3 }] }] });
        expect(two.error.problems.join(' ')).toMatch(/one .*at a time/);
    });
});

// The first paid test: five changes in a row were turned down with "that's the
// plan as it already is", and the trainer took that for done.
describe('a change is read the way it was meant', () => {
    const SPLIT = 'Bulgarian Split Squat';
    const PENDULUM = 'Pendulum Squat Machine';
    const legsAfter = (out) => out.actionCard?.days[0].exercises.map(e => e.name);
    const forms = {
        'days as text': (d) => ({ days: JSON.stringify([d]) }),
        'exercises as text': (d) => ({ days: [{ ...d, exercises: JSON.stringify(d.exercises) }] }),
        'one day, not in a list': (d) => ({ days: d }),
        'all of it as text': (d) => JSON.stringify({ days: [d] }),
        'only names': (d) => ({ days: [{ ...d, exercises: d.exercises.map(e => e.name) }] }),
        'the day by its name': (d) => ({ days: [{ ...d, key: 'Legs' }] }),
        'the day by its number': (d) => ({ days: [{ ...d, key: 'Day 3' }] }),
        'a machine it doesn’t go with': (d) => ({ days: [{ ...d, exercises: d.exercises.map(e => (e.name === SPLIT ? { ...e, equipment: 'Dumbbells' } : e)) }] }),
        'reps as text': (d) => ({ days: [{ ...d, exercises: d.exercises.map(e => (e.name === SPLIT ? { ...e, repRange: '8-12' } : e)) }] }),
    };
    it.each(Object.keys(forms))('%s', async (form) => {
        const { plan, change } = await talkTo();
        const out = change(forms[form](swapped(plan, 'legs', PENDULUM, SPLIT)));
        expect(out.error).toBeUndefined();
        expect(legsAfter(out)).toEqual(plan.days[2].exercises.map(e => (e.name === PENDULUM ? SPLIT : e.name)));
    });
    it('a trade takes only the two names', async () => {
        const { plan, change } = await talkTo();
        const out = change({ swaps: [{ day: 'legs', out: PENDULUM, in: SPLIT }] });
        expect(legsAfter(out)).toEqual(plan.days[2].exercises.map(e => (e.name === PENDULUM ? SPLIT : e.name)));
        expect(out.actionCard.days).toHaveLength(1);
        expect(out.result.changed[0]).toMatch(/Pendulum Squat Machine is out, Bulgarian Split Squat is in/);
    });
    it('one can go out or come in by itself', async () => {
        const { change } = await talkTo();
        expect(legsAfter(change({ swaps: [{ day: 'legs', out: PENDULUM }] }))).not.toContain(PENDULUM);
        const { change: again } = await talkTo();
        expect(legsAfter(again({ swaps: JSON.stringify([{ day: 'legs', in: 'Leg Extension', sets: 2 }]) })).at(-1)).toBe('Leg Extension');
    });
    it('a trade that came through in pieces, the way it really did in the paid test', async () => {
        const inPieces = [
            { swaps: '\n<parameter name="day">legs', out: PENDULUM, in: SPLIT },
            { swaps: '\n<parameter name="day">legs</parameter>\n<parameter name="out">Pendulum Squat Machine</parameter>\n<parameter name="in">Bulgarian Split Squat</parameter>\n' },
            { day: 'legs', out: PENDULUM, in: SPLIT },
            { swaps: '', out: PENDULUM, in: SPLIT },
        ];
        for (const input of inPieces) {
            const { plan, change } = await talkTo();
            const out = change(input);
            expect(out.error).toBeUndefined();
            expect(legsAfter(out)).toEqual(plan.days[2].exercises.map(e => (e.name === PENDULUM ? SPLIT : e.name)));
        }
    });
    it('two trades in pieces are two trades', async () => {
        const { plan, change } = await talkTo();
        const out = change({ swaps: `<parameter name="day">legs</parameter><parameter name="out">${PENDULUM}</parameter><parameter name="in">${SPLIT}</parameter><parameter name="day">legs</parameter>`, out: 'Dumbbell Calf Raise' });
        expect(legsAfter(out)).toEqual(plan.days[2].exercises.filter(e => e.name !== 'Dumbbell Calf Raise').map(e => (e.name === PENDULUM ? SPLIT : e.name)));
    });
    it('pieces that could mean two things are sent back, never guessed', async () => {
        for (const input of [
            { swaps: '<parameter name="out">Leg Press', out: PENDULUM, in: SPLIT }, // which one goes?
            { swaps: 'swap the squat', out: PENDULUM, in: SPLIT },
            { in: SPLIT }, // into which day?
        ]) {
            const { change } = await talkTo();
            const { error, actionCard } = change(input);
            expect(actionCard).toBeUndefined();
            expect(error.message).toMatch(/^NOT DONE/);
        }
    });
    it('a trade for something that isn’t in the day says what is', async () => {
        const { change } = await talkTo();
        const { error } = change({ swaps: [{ day: 'legs', out: 'Hack Squat Machine', in: SPLIT }] });
        expect(error.problems[0]).toMatch(/Hack Squat Machine isn’t in "Legs"/);
        expect(error.problems[0]).toContain(PENDULUM);
    });
    it('a name that’s nearly right comes back with the right one', async () => {
        const { change } = await talkTo();
        const { error } = change({ swaps: [{ day: 'legs', out: PENDULUM, in: 'Dumbbell Bulgarian Split Squats' }] });
        expect(error.problems[0]).toContain(SPLIT);
        expect(JSON.stringify(error)).not.toMatch(/list_exercises/);
    });
    it('nothing changed is said so nobody can take it for done', async () => {
        const { plan, change } = await talkTo();
        for (const input of [{ days: [swapped(plan, 'legs', 'nothing', 'x')] }, { days: 'swap the squat' }, {}]) {
            const { error, actionCard } = change(input);
            expect(actionCard).toBeUndefined();
            expect(error.message).toMatch(/^NOT DONE/);
            expect(error.message).not.toMatch(/already is/);
        }
    });
});

describe('an answer after changes that didn’t go through', () => {
    const no = { name: 'change_plan', isError: true };
    it('says the plan is as it was', () => {
        expect(asItIs('Done. I swapped it.', [no, no], [])).toMatch(/^Done\. I swapped it\.\n\nThat change didn’t go through, so your plan is still the way it was\./);
        expect(asItIs('', [no], [])).toMatch(/^That change didn’t go through/);
    });
    it('is left alone when something did change, or nothing was tried', () => {
        expect(asItIs('Done.', [no, { name: 'change_plan', isError: false }], [{}])).toBe('Done.');
        expect(asItIs('Because it’s the biggest.', [], [])).toBe('Because it’s the biggest.');
    });
});

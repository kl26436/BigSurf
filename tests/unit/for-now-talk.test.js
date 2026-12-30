// The coach changes workouts for a while: another gym today, a trip with only
// some gear, a joint that's sore. The model says what the situation is; which
// exercise stands in is worked out here, by code. Nothing is saved.
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { seedDocs, UID } from '../fixtures/coach-scenarios/build.js';
import { onAPlan, ownTalk, OWN_DAY } from '../fixtures/coach-scenarios/own-plan-people.js';
import { loadPlanData } from '../../functions/plan-roll.js';
import { ownPlanTalk, asOffered } from '../../functions/own-plan-talk.js';
import { TOOL_STATUS } from '../../functions/coach-tools.js';
import { findInLibrary } from '../../functions/exercise-taxonomy.js';
import library from '../../functions/data/exercises.json';

// A Friday, leg day, with push and pull done.
const LEG = 'day5';
const machine = (name, ...does) => ({ name, does });
const HARBOR = [
    machine('Hammer Strength V-Squat', 'Machine Squat'), machine('Matrix Leg Press', 'Leg Press'), machine('Matrix Leg Extension', 'Leg Extension'),
    machine('Matrix Seated Leg Curl', 'Seated Leg Curl Machine'), machine('Matrix Chest Press', 'Seated Chest Press'), machine('Matrix Pulldown', 'Lat Pulldown'),
];
const MANY = [...HARBOR, ...Array.from({ length: 12 }, (_, i) => machine(`Matrix Extra ${i}`, 'Lateral Raise Machine'))];

async function talkTo({ user = onAPlan(), places = [], now = null, forNow = true, whole = true, ...where } = {}) {
    const db = fakeAdminDb(seedDocs(user));
    const data = await loadPlanData(db.collection('users').doc(UID), { today: OWN_DAY });
    const { screen } = ownTalk(user, { days: true, ...where });
    if (forNow) Object.assign(screen.running, { places, now, whole });
    const talk = ownPlanTalk(data, screen, { today: OWN_DAY });
    return { talk, change: (input) => talk.executors.change_for_now(input) };
}
const told = (talk) => `${talk.request.system.map(s => s.text).join('\n')}\n${talk.messagesFor([{ role: 'user', content: 'Hello' }]).at(-1).content}`;
const day = (got, key = LEG) => got.actionCard.now.days.find(d => d.key === key);
const pairs = (got, key) => day(got, key).rows.filter(r => r.was).map(r => `${r.was} > ${r.name}`);
const libOf = (name) => findInLibrary(name, library);

describe('who gets it', () => {
    it('an app that can show it', async () => {
        const { talk } = await talkTo();
        expect(talk.request.tools.map(t => t.name)).toEqual(['offer_change', 'move_days', 'change_for_now', 'hand_over']);
        expect(told(talk)).toContain('FOR A WHILE');
        expect(TOOL_STATUS.change_for_now).toBeTruthy();
    });
    it('an older app gets the talk as it was', async () => {
        const { talk } = await talkTo({ forNow: false });
        expect(talk.request.tools.map(t => t.name)).toEqual(['offer_change', 'move_days']);
        expect(told(talk)).not.toMatch(/FOR A WHILE|change_for_now|hand_over/);
    });
});

describe('another gym', () => {
    const gym = { why: 'gym', gym: 'Harbor Fitness' };
    it('puts today on that gym’s machines, and only today', async () => {
        const got = (await talkTo({ places: [{ name: 'Harbor Fitness', sure: true, machines: MANY }] }).then(t => t.change(gym)));
        expect(got.actionCard).toMatchObject({ kind: 'plan_offer', now: { why: 'gym', gym: 'Harbor Fitness', until: OWN_DAY } });
        expect(got.actionCard.now.days.map(d => d.key)).toEqual([LEG]);
        const rows = day(got).rows;
        expect(rows.find(r => r.name === 'Leg Press')).toMatchObject({ equipment: 'Matrix Leg Press', on: true });
        expect(rows.every(r => !r.equipment || MANY.some(m => m.name === r.equipment))).toBe(true);
        expect(rows.some(r => /Pendulum/.test(r.name))).toBe(false);
        expect(new Set(rows.map(r => r.name)).size).toBe(rows.length);
        expect(got.result.howMany).toContain('18 machines');
    });
    it('says which ones aren’t known to be there when the list is short', async () => {
        const { change } = await talkTo({ places: [{ name: 'Harbor Fitness', sure: true, machines: HARBOR.slice(1, 3) }] });
        const got = change(gym);
        const { rows } = day(got);
        for (const r of rows) {
            const lib = libOf(r.name);
            if (r.equipment) expect(r.unsure).toBeUndefined();
            else if (/dumbbell|cable|barbell/i.test(lib.equipmentType)) expect([r.name, r.unsure]).toEqual([r.name, true]);
            expect(r.equipment || !/machine/i.test(lib.equipmentType)).toBeTruthy();
        }
        expect(got.result.howMany).toContain('only 2 machines');
    });
    it('asks what they see when nobody has filled in the list, and builds on the answer', async () => {
        const { change } = await talkTo({ places: [{ name: 'Harbor Fitness', sure: true, machines: [] }] });
        expect(change(gym).actionCard).toMatchObject({ kind: 'plan_offer', ask: { what: 'seen', gym: 'Harbor Fitness' } });
        const again = await talkTo({ places: [{ name: 'Harbor Fitness', sure: true, machines: [] }] });
        const got = again.change({ ...gym, has: ['dumbbells', 'bench', 'leg machines'] });
        expect(day(got).rows.every(r => /dumbbell|bodyweight|machine/i.test(libOf(r.name).equipmentType))).toBe(true);
        expect(day(got).rows.some(r => r.name === 'Leg Press')).toBe(true);
    });
    it('without a gym it knows, it asks what they see too', async () => {
        const { change } = await talkTo();
        expect(change({ why: 'gym' }).actionCard.ask).toMatchObject({ what: 'seen' });
    });
    it('leaves out what they say isn’t there', async () => {
        const { change } = await talkTo({ places: [{ name: 'Harbor Fitness', sure: true, machines: MANY }] });
        const got = change({ ...gym, not_there: ['Matrix Leg Press', 'Leg Extension'] });
        expect(day(got).rows.some(r => r.equipment === 'Matrix Leg Press' || r.name === 'Leg Extension')).toBe(false);
    });
    it('not once today’s workout has started, and not on a day off', async () => {
        const places = [{ name: 'Harbor Fitness', sure: true, machines: MANY }];
        const { change } = await talkTo({ places, running: { templateId: 'legs' } });
        const got = change(gym);
        expect([got.error.code, got.actionCard]).toEqual(['not_today', undefined]);
    });
    it('tells the coach where the phone thinks they are, and to ask when it isn’t sure', async () => {
        const { talk } = await talkTo({ places: [{ name: 'Harbor Fitness', machines: MANY }, { name: 'Pier Gym', machines: [] }] });
        expect(told(talk)).toMatch(/not sure which.*Harbor Fitness.*Pier Gym/s);
    });
});

describe('a trip', () => {
    it('is every workout until they’re back, with only what they have', async () => {
        const { change } = await talkTo();
        const got = change({ why: 'trip', until: '2026-10-27', has: ['dumbbells'] });
        const { now } = got.actionCard;
        expect(now).toMatchObject({ why: 'trip', until: '2026-10-27', has: ['dumbbells'] });
        expect(now.days.map(d => d.key).sort()).toEqual(['day1', 'day3', 'day5']);
        for (const r of now.days.flatMap(d => d.rows)) {
            const lib = libOf(r.name);
            expect([r.name, ['Dumbbell', 'Bodyweight'].includes(lib.equipmentType), lib.setup || null]).toEqual([r.name, true, null]);
        }
        for (const d of now.days) expect(new Set(d.rows.map(r => r.name)).size).toBe(d.rows.length);
        expect(got.result.back).toContain('2026-10-28');
    });
    it('a bench is only used when they say there is one', async () => {
        const got = (await talkTo()).change({ why: 'trip', until: '2026-10-27', has: ['dumbbells', 'bench'] });
        expect(got.actionCard.now.days.flatMap(d => d.rows).some(r => libOf(r.name).setup === 'bench')).toBe(true);
    });
    it('nothing hard they’ve never done, and no bodyweight squat for a leg press while there are dumbbells', async () => {
        const got = (await talkTo()).change({ why: 'trip', until: '2026-10-27', has: ['dumbbells'] });
        const names = got.actionCard.now.days.flatMap(d => d.rows).filter(r => r.was).map(r => r.name);
        expect(names.filter(n => libOf(n).learn > 2)).toEqual([]);
        expect(names).not.toContain('Bodyweight Squat');
    });
    it('asks what they’ll have, and when they’re back', async () => {
        const { change } = await talkTo();
        expect(change({ why: 'trip', until: '2026-10-27' }).actionCard).toMatchObject({ ask: { what: 'gear', until: '2026-10-27' } });
        const { change: again } = await talkTo();
        const got = again({ why: 'trip', has: ['dumbbells'] });
        expect([got.error.code, got.error.hint]).toEqual(['ask_them', expect.stringMatching(/until when/i)]);
    });
    it('not in the past, and not for months', async () => {
        const { change } = await talkTo();
        for (const until of ['2026-10-01', '2027-03-01', 'Tuesday']) expect(change({ why: 'trip', until, has: ['dumbbells'] }).error).toBeTruthy();
    });
});

describe('something that’s sore', () => {
    const sore = { why: 'sore', joint: 'shoulder' };
    it('asks how bad it is before it changes anything', async () => {
        const got = (await talkTo()).change(sore);
        expect(got.actionCard).toEqual({ kind: 'plan_offer', ask: { what: 'pain', joint: 'shoulder' }, lines: [expect.any(String)] });
    });
    it('over 5: swaps everything that loads it, also what they do every week', async () => {
        const got = (await talkTo()).change({ ...sore, score: 6, worse_next_morning: true });
        const { now } = got.actionCard;
        expect(now).toMatchObject({ why: 'sore', joint: 'shoulder', askOn: '2026-11-02', until: '2026-11-01' }); // it's Friday, so through next week
        const names = now.days.flatMap(d => d.rows).map(r => r.name);
        expect(names.filter(n => (libOf(n).joints || []).includes('shoulder'))).toEqual([]);
        expect(pairs(got, 'day1').length).toBeGreaterThan(1);
        expect(now.days.some(d => d.key === LEG)).toBe(false); // nothing in leg day loads it
    });
    it('4 or 5, or worse the next morning: the same exercises, lighter', async () => {
        for (const how of [{ score: 4 }, { score: 2, worse_next_morning: true }]) {
            const got = (await talkTo()).change({ ...sore, ...how });
            const rows = day(got, 'day1').rows;
            expect(rows.map(r => r.name)).toEqual(['Flat Barbell Bench Press', 'Incline Dumbbell Press', 'Shoulder Press Machine', 'Lateral Raise Machine', 'Triceps Pushdown']);
            expect(rows.filter(r => r.lighter).map(r => r.name)).toEqual(['Flat Barbell Bench Press', 'Incline Dumbbell Press', 'Shoulder Press Machine', 'Lateral Raise Machine']);
            expect(got.result.sayThis).toMatch(/two weeks/);
        }
    });
    it('0 to 3 and fine the next morning: carry on, no card', async () => {
        const got = (await talkTo()).change({ ...sore, score: 2, worse_next_morning: false });
        expect(got.actionCard).toBeUndefined();
        expect(got.result.sayThis).toMatch(/carry on/i);
        expect(asOffered('Carry on.', [{ name: 'change_for_now', output: got.result }], [])).toBe('Carry on.');
    });
    it('a warning sign: no swaps, a doctor or physical therapist, and the plan can wait', async () => {
        const got = (await talkTo()).change({ ...sore, score: 2, warning: 'locks or gives way' });
        expect(got.actionCard).toMatchObject({ kind: 'plan_offer', pause: true });
        expect(got.actionCard.now).toBeUndefined();
        expect(got.result.sayThis).toMatch(/doctor or physical therapist/);
    });
    it('a sore shoulder doesn’t keep its side or front raises, and doesn’t get others', async () => {
        const got = (await talkTo()).change({ ...sore, score: 6, worse_next_morning: true });
        const names = got.actionCard.now.days.flatMap(d => d.rows.map(r => r.name));
        expect(names.filter(n => /(lateral|front) raise|upright row/i.test(n))).toEqual([]);
        const push = got.actionCard.now.days.find(d => d.rows.some(r => r.name === 'Triceps Pushdown'));
        expect(push.out.includes('Lateral Raise Machine') || push.rows.some(r => r.was === 'Lateral Raise Machine')).toBe(true);
        const lighter = (await talkTo()).change({ ...sore, score: 4, worse_next_morning: false });
        expect(lighter.actionCard.now.days.flatMap(d => d.rows).find(r => r.name === 'Lateral Raise Machine').lighter).toBeGreaterThan(0);
    });
    it('a sore knee gets no other squats or lunges, but does get something for the legs', async () => {
        const got = (await talkTo()).change({ ...sore, joint: 'knee', score: 7 });
        const rows = got.actionCard.now.days.flatMap(d => d.rows);
        expect(rows.filter(r => /squat|lunge|step-up|leg press/i.test(r.name)).map(r => r.name)).toEqual([]);
        expect(rows.some(r => r.was)).toBe(true);
    });
    it('when nothing is marked as hard on it, the coach asks which one hurts', async () => {
        const got = (await talkTo()).change({ ...sore, joint: 'elbow', score: 7 });
        expect([got.actionCard, got.result.sayThis]).toEqual([undefined, expect.stringMatching(/which exercise hurts/)]);
    });
    it('a joint nobody has written down is no swap by guess', async () => {
        const got = (await talkTo()).change({ why: 'sore', joint: 'neck', score: 7 });
        expect([Boolean(got.error), got.actionCard]).toEqual([true, undefined]);
    });
});

describe('two at once', () => {
    it('a sore shoulder on a trip keeps to what they have, and to the trip', async () => {
        const now = { why: 'trip', until: '2026-10-27', has: ['dumbbells'] };
        const { talk, change } = await talkTo({ now });
        expect(told(talk)).toMatch(/RIGHT NOW.*2026-10-27: only dumbbells.*“I’m back early” on the Plan page/);
        const got = change({ why: 'sore', joint: 'shoulder', score: 7 });
        expect(got.actionCard.now).toMatchObject({ why: 'sore', has: ['dumbbells'], until: '2026-10-27' });
        for (const r of got.actionCard.now.days.flatMap(d => d.rows)) {
            const lib = libOf(r.name);
            expect([r.name, ['Dumbbell', 'Bodyweight'].includes(lib.equipmentType), (lib.joints || []).includes('shoulder')]).toEqual([r.name, true, false]);
        }
    });
    it('another gym in a sore week stays off the shoulder too', async () => {
        const user = onAPlan({ order: ['push', 'pull', 'legs'] });
        const { change } = await talkTo({ user, now: { why: 'sore', joint: 'shoulder', until: '2026-10-25' }, places: [{ name: 'Harbor Fitness', sure: true, machines: MANY }] });
        const got = change({ why: 'gym', gym: 'Harbor Fitness' });
        const rows = got.actionCard ? got.actionCard.now.days.flatMap(d => d.rows) : [];
        expect(rows.filter(r => (libOf(r.name).joints || []).includes('shoulder'))).toEqual([]);
    });
    it('one offer at a time', async () => {
        const { talk, change } = await talkTo();
        change({ why: 'trip', until: '2026-10-27', has: ['dumbbells'] });
        expect(talk.executors.move_days({ days: [{ date: OWN_DAY, workout: 'rest' }] }).error.code).toBe('one_at_a_time');
        expect(talk.executors.offer_change({ swaps: [{ day: LEG, out: 'Leg Extension' }] }).error.code).toBe('one_at_a_time');
    });
});

describe('what it can’t do here', () => {
    it('goes to the coach with the whole log, in the same talk', async () => {
        const { talk } = await talkTo();
        expect(talk.executors.hand_over({}).actionCard).toEqual({ kind: 'hand_over' });
        expect(told(talk)).toContain('hand_over');
    });
    it('stays an answer on a screen that has nobody to hand it to', async () => {
        const { talk } = await talkTo({ whole: false });
        expect(talk.request.tools.map(t => t.name)).not.toContain('hand_over');
        expect(told(talk)).not.toContain('hand_over');
    });
});

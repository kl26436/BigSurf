// Moving days with the coach: what it's told about the coming days, and that
// its tool only offers, and only what the app can do. Nothing here changes a plan.
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { seedDocs, UID } from '../fixtures/coach-scenarios/build.js';
import { onAPlan, ownTalk, LEGS, OWN_DAY } from '../fixtures/coach-scenarios/own-plan-people.js';
import { loadPlanData } from '../../functions/plan-roll.js';
import { ownPlanTalk, asOffered } from '../../functions/own-plan-talk.js';
import { TOOL_STATUS, makeToolExecutors } from '../../functions/coach-tools.js';

// A Friday, leg day, with push and pull done. Next week is Monday push, Wednesday pull, Friday legs.
async function talkTo({ user = onAPlan(), days = true, ...where } = {}) {
    const db = fakeAdminDb(seedDocs(user));
    const data = await loadPlanData(db.collection('users').doc(UID), { today: OWN_DAY });
    const { screen } = ownTalk(user, { days, ...where });
    const talk = ownPlanTalk(data, screen, { today: OWN_DAY });
    return { talk, db, screen, move: (...d) => talk.executors.move_days({ days: d.map(([date, workout]) => ({ date: `2026-10-${date}`, workout })) }) };
}
const told = (talk) => `${talk.request.system.map(s => s.text).join('\n')}\n${talk.messagesFor([{ role: 'user', content: 'Hello' }]).at(-1).content}`;
const [PUSH, PULL, LEG] = ['day1', 'day3', 'day5'];

describe('what the coach is told', () => {
    it('the coming days, with their dates and what’s on them', async () => {
        const all = told((await talkTo()).talk);
        expect(all).toContain('THE COMING DAYS, as they are now:\n- 2026-10-23, Today: Leg day (key day5)\n- 2026-10-24, Tomorrow: rest');
        expect(all).toContain('- 2026-10-26, Monday: Push day (key day1)');
        expect(all).toContain('MOVING DAYS');
        expect(all).not.toContain('which workout is on which day, or another plan');
    });
    it('an app from before it gets the talk as it was', async () => {
        const { talk } = await talkTo({ days: false });
        expect(talk.request.tools.map(t => t.name)).toEqual(['offer_change']);
        expect(talk.executors.move_days).toBeUndefined();
        expect(told(talk)).not.toMatch(/MOVING DAYS|move_days|THE COMING DAYS/);
        expect(told(talk)).toContain('which workout is on which day, or another plan: they change that on the Plan page');
    });
    it('what was missed, and what was moved before', async () => {
        const user = onAPlan();
        const missed = { ...user, workouts: user.workouts.filter(w => w.date !== '2026-10-21') };
        expect(told((await talkTo({ user: missed })).talk)).toMatch(/Missed this week: Pull day \(key day3\), planned Wednesday, on (Today|Tomorrow|Sunday) now|Missed this week: Pull day \(key day3\), planned Wednesday, on no day now/);
        const { weekPlan } = user;
        const shape = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => weekPlan.days[d] || ((weekPlan.restDays || []).includes(d) ? 'rest' : '')).join('|');
        const settings = { ...user.settings, movedDays: { at: `${OWN_DAY}T08:00:00.000Z`, shape, from: OWN_DAY, until: '2026-10-25', days: { [OWN_DAY]: 'rest', '2026-10-24': weekPlan.days.fri }, gone: {} } };
        const all = told((await talkTo({ user: { ...user, settings } })).talk);
        expect(all).toContain('- 2026-10-23, Today: rest, in their plan it’s Leg day');
        expect(all).toContain('- 2026-10-24, Tomorrow: Leg day (key day5), in their plan it’s rest');
    });
    it('an offer they haven’t answered', async () => {
        const { ahead } = ownTalk(onAPlan(), { days: true });
        const offer = { moves: [{ date: '2026-10-23', id: 'rest' }, { date: '2026-10-24', id: ahead.days[0].id }] };
        expect(told((await talkTo({ offer })).talk)).toContain('YOUR OPEN OFFER, not taken yet, for these days once: Today: rest. Tomorrow: Leg day.');
    });
    it('the app has words for it while it works', () => expect(TOOL_STATUS.move_days).toBe('Looking at your days…'));
});

describe('an offer', () => {
    it('is the days that change, and nothing is saved', async () => {
        const { move, db } = await talkTo();
        const before = JSON.stringify(await seedAll(db));
        const { result, actionCard } = move(['23', 'rest'], ['24', LEG]);
        expect(actionCard).toEqual({ kind: 'plan_offer', moves: [{ date: '2026-10-23', key: 'rest' }, { date: '2026-10-24', key: LEG }], lines: ['Today: rest. Tomorrow: Leg day.'] });
        expect(result.offered.slice(0, 2)).toEqual(['2026-10-23, Today: rest (was Leg day)', '2026-10-24, Tomorrow: Leg day (was rest)']);
        expect(result.notYet).toMatch(/Nothing has changed/);
        expect(JSON.stringify(await seedAll(db))).toBe(before);
    });
    it('says what’s left out', async () => {
        const { result, actionCard } = (await talkTo()).move(['23', 'rest']);
        expect(result.leftOut).toEqual(['Leg day']);
        expect(actionCard.lines).toEqual(['Today: rest.', 'Left out this time: Leg day.']);
    });
    it.each([
        ['a day too far', [['31', LEG]], /isn’t one of the coming days/],
        ['a workout that isn’t there', [['24', 'day9']], /no workout "day9"/],
        ['two on one day', [['24', LEG], ['24', PUSH]], /in it twice/],
        ['its old day forgotten', [['24', LEG]], /Leg day would be on Today and Tomorrow/],
        ['one they did this week', [['24', PULL]], /did Pull day this week already/],
        ['days that are like that already', [['23', LEG]], /already like that/],
        ['nothing', [], /at least one day/],
    ])('not with %s', async (_, days, why) => {
        const r = (await talkTo()).move(...days);
        expect(r.actionCard).toBeUndefined();
        expect(r.error.message).toMatch(/NOTHING IS OFFERED/);
        expect(r.error.problems[0]).toMatch(why);
    });
    it('leaves a running workout alone', async () => {
        const { move } = await talkTo({ running: { templateId: 'legs' } });
        expect(move(['23', 'rest'], ['24', LEG]).error).toMatchObject({ code: 'not_today' });
    });
    it('one at a time: days or exercises', async () => {
        const { talk, move } = await talkTo();
        const legs = { only_today: true, days: [{ key: LEG, exercises: LEGS.slice(0, -1).map(e => ({ name: e.machine })) }] };
        expect(move(['23', 'rest'], ['24', LEG]).actionCard).toBeTruthy();
        expect(talk.executors.offer_change(legs).error.code).toBe('one_at_a_time');
        const other = await talkTo();
        expect(other.talk.executors.offer_change(legs).actionCard).toBeTruthy();
        expect(other.move(['23', 'rest']).error.code).toBe('one_at_a_time');
    });
    it('in a plan that goes in order, what’s behind it moves along', async () => {
        const { move } = await talkTo({ user: onAPlan({ order: ['push', 'pull', 'rest', 'legs'] }) });
        const { result } = move(['23', 'rest']);
        expect(result.leftOut).toBeUndefined();
        expect(result.offered.join('\n')).toMatch(/Tomorrow: Leg day/);
    });
    it('that never came through says so under the answer', () => {
        const no = [{ name: 'move_days', output: { error: { code: 'not_offered' } } }];
        expect(asOffered('I’d train today.', no, [])).toBe('I’d train today.\n\nThat didn’t come through as days you can tap, so your week is as it was. Ask me again.');
        expect(asOffered('I’d train today.', no, [{}])).toBe('I’d train today.');
    });
});

it('the coach with the whole log sees the moved days, and the plan as it is', async () => {
    const user = onAPlan();
    const { weekPlan } = user;
    const shape = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map(d => weekPlan.days[d] || ((weekPlan.restDays || []).includes(d) ? 'rest' : '')).join('|');
    const movedDays = { at: `${OWN_DAY}T08:00:00.000Z`, shape, from: OWN_DAY, until: '2026-10-25', days: { [OWN_DAY]: 'rest', '2026-10-24': weekPlan.days.fri }, gone: {} };
    const db = fakeAdminDb(seedDocs({ ...user, settings: { ...user.settings, movedDays } }));
    const got = await makeToolExecutors({ db, userId: UID, source: 'chat', unit: 'lbs', today: OWN_DAY }).get_week_plan({});
    expect(got.days).toEqual(weekPlan.days);
    expect(got.todayPlanned).toEqual({ kind: 'rest' });
    expect(got.movedForOnce).toMatch(/^Fri rest · Sat Leg/);
});

const seedAll = async (db) => (await db.collection('users').doc(UID).collection('preferences').doc('settings').get()).data();

// When the app suggests a different type of plan.
import { describe, it, expect } from 'vitest';
import { loadPlanData } from '../../functions/plan-roll.js';
import { weeklyPlanUpkeep } from '../../functions/plan-freshen.js';
import { planSuggestion, openSuggestion, planSince } from '../../functions/plan-suggest.js';
import { SUN, day, fakeUser } from '../fixtures/plan-user.js';

describe('time for a change', () => {
    const three = { a: 'Upper', b: 'Lower', c: 'Arms' };
    const tpl = (names) => ({ exercises: names.map(n => ({ name: n, machine: n, sets: 4, reps: 8 })) });
    const TPL = { a: { name: 'Upper', ...tpl(['Flat Barbell Bench Press', 'Cable Rows', 'Shoulder Press Machine', 'Lat Pulldown']) }, b: { name: 'Lower', ...tpl(['Leg Press', 'Barbell Romanian Deadlift', 'Leg Curl Machine']) }, c: { name: 'Arms', ...tpl(['Barbell Curl', 'Triceps Pushdown', 'Cable Lateral Raise']) } };
    const done = (id, n) => ({ date: day(n), completedAt: `${day(n)}T18:00:00Z`, templateId: id, workoutType: three[id], location: 'Gym', exercises: Object.fromEntries(TPL[id].exercises.map((e, k) => [`exercise_${k + 1}`, { name: e.name, sets: Array(4).fill({ weight: 50 + (100 - n) / 5, reps: 8, completed: true }) }])) });
    const weekdayPlan = { days: { mon: 'a', tue: 'b', wed: 'c', thu: 'a', fri: 'b' }, restDays: ['sat', 'sun'] };
    const who = (workouts, { hurts = [], ...plan } = {}) => fakeUser({ preferences: { weekPlan: weekdayPlan, settings: {} }, plan: { current: { rotationPolicy: 'ask', startedOn: day(120), answers: { days: 5, goal: 'both' }, ...plan }, notes: { hurts } }, workoutTemplates: TPL, workouts, programs: {} });
    const threeAWeek = Object.fromEntries(Array.from({ length: 8 }, (_, w) => [['a', 6], ['b', 5], ['c', 4]].map(([id, d]) => [`${id}${w}`, done(id, w * 7 + d)])).flat());
    const suggest = async (u) => planSuggestion(await loadPlanData(u.ref, { today: SUN }), { today: SUN });

    it('suggests a three-day plan to someone who trains three days on a five-day one, once', async () => {
        const u = who(threeAWeek);
        await weeklyPlanUpkeep(u.ref, { now: new Date('2027-01-11T01:30:00Z') });
        const s = u.get('plan', 'current').suggestion;
        expect(s).toMatchObject({ date: SUN, answer: null, code: 'fewer', days: 3 });
        expect(s.message).toContain('about 3');
        expect(u.get('preferences', 'weekPlan')).toEqual(weekdayPlan);
        expect(await suggest(u)).toBeNull();                                    // already asked this fortnight
        expect(await suggest(who(threeAWeek, { suggestion: { date: day(40), answer: 'kept' } }))).toBeNull();
        expect(await suggest(who(threeAWeek, { suggestion: { date: day(57), answer: 'kept' } }))).not.toBeNull();
    });
    it('names no plan to someone who has never said what they want: it offers to ask', async () => {
        const s = await suggest(who(threeAWeek, { answers: null }));
        expect(s).toEqual({ date: SUN, answer: null, code: 'fewer', message: 'Your plan asks for 5 workouts a week and you’ve been doing about 3.', why: null, ask: true, days: 3, programId: null, name: null, length: null });
        // Easing back in after a month needs no questions.
        expect(await suggest(who({ x1: done('a', 36) }, { answers: null, startedOn: day(60) }))).toMatchObject({ code: 'back', programId: 'ease-back' });
    });
    it('leaves a plan that fits, a new one, a paused one and a new lifter alone', async () => {
        expect(await suggest(who(threeAWeek, { startedOn: day(10) }))).toBeNull();
        const goal = { startedOn: day(10), answers: { coachGoal: 'bulk' } };
        const u = who(threeAWeek, goal);
        await u.ref.collection('preferences').doc('settings').set({ coachGoal: 'strength' });
        expect(await suggest(u)).toBeNull();
        expect(await suggest(who(threeAWeek, { paused: true }))).toBeNull();
        expect(await suggest(who(threeAWeek, { noChangesBefore: '2027-02-01' }))).toBeNull();
    });
    it('moves someone to a different type when the weeks are up, and says why', async () => {
        const fiveAWeek = Object.fromEntries(Array.from({ length: 12 }, (_, w) => ['a', 'b', 'c', 'a', 'b'].map((id, i) => [`${id}${i}w${w}`, done(id, w * 7 + 6 - i)])).flat());
        const s = await suggest(who(fiveAWeek, { startedOn: day(84), programId: 'eight-workouts', answers: { days: 5, minutes: 60, goal: 'both' } }));
        expect(s).toMatchObject({ code: 'review', programId: 'strength-first' });
        expect(s.why).toContain('After 12 weeks');
    });
    it('eases someone back in after a month away, even on a new plan, then returns them to it', async () => {
        const before = { x1: done('a', 36), x2: done('b', 35) };
        const s = await suggest(who(before, { startedOn: day(40), programId: 'eight-workouts', noChangesBefore: '2027-03-01' }));
        expect(s).toMatchObject({ code: 'back', programId: 'ease-back' });
        expect(s.message).toContain('5 weeks');
    });
    it('lets the easy weeks run, then offers full training again: the old plan while it’s kept, or a type that suits', async () => {
        const eased = { programId: 'ease-back', tried: ['upper-lower'], answers: { days: 4, minutes: 60, goal: 'both' }, beforeId: 'before_1' };
        const now = { y1: done('a', 5), y2: done('b', 3), y3: done('c', 2) };
        expect(await suggest(who(now, { ...eased, startedOn: day(19) }))).toBeNull();
        // Begun on a Monday: three weeks are done on the third Sunday.
        expect(await suggest(who(now, { ...eased, startedOn: day(20) }))).toMatchObject({ code: 'eased', goBack: 'before_1', programId: null, message: 'You’ve done 3 easier weeks.' });
        expect(await suggest(who(now, { ...eased, startedOn: day(21), beforeId: null }))).toMatchObject({ code: 'eased', programId: 'upper-lower' });
        const later = Object.fromEntries([33, 30, 5, 3].map((n, i) => [`z${i}`, done('a', n)]));
        const s = await suggest(who(later, { ...eased, startedOn: day(35) }));
        expect(s).toMatchObject({ code: 'eased' });
        expect(s.goBack).toBeUndefined();                                       // thirty days is up
    });
    it('easy weeks nobody trained in don’t count as done', async () => {
        expect(await suggest(who({ y1: done('a', 5), y2: done('b', 3) }, { startedOn: day(21), programId: 'ease-back', beforeId: 'before_1' }))).toBeNull();
    });
    it('keeping the easy plan asks again in two weeks, not eight', async () => {
        const eased = { programId: 'ease-back', startedOn: day(40), answers: { days: 3 } };
        const now = Object.fromEntries([20, 12, 9, 3].map((n, i) => [`z${i}`, done('a', n)]));
        expect(await suggest(who(now, { ...eased, suggestion: { date: day(10), answer: 'kept', code: 'eased' } }))).toBeNull();
        expect(await suggest(who(now, { ...eased, suggestion: { date: day(15), answer: 'kept', code: 'eased' } }))).toMatchObject({ code: 'eased' });
    });
    it('three different exercises hurting in a month is a reason to ease off; two, or old ones, are not', async () => {
        const hurts = (ns) => ns.map((n, i) => ({ name: `Lift ${i}`, date: day(n), score: 6 }));
        const on = { startedOn: day(20), programId: 'upper-lower' };
        expect(await suggest(who(threeAWeek, { ...on, hurts: hurts([2, 9, 20]) }))).toMatchObject({ code: 'sore', programId: 'ease-back' });
        expect(await suggest(who(threeAWeek, { ...on, hurts: hurts([2, 9, 40]) }))).toBeNull();
    });

    it('a plan made by hand counts from when half its workouts had been done', () => {
        const templates = Object.entries(TPL).map(([id, t]) => ({ id, ...t }));
        const workouts = [done('a', 90), done('b', 60), done('c', 5)];
        expect(planSince({ plan: {}, weekPlan: weekdayPlan, templates, workouts })).toBe(day(60));
        expect(planSince({ plan: { startedOn: day(7) }, weekPlan: weekdayPlan, templates, workouts })).toBe(day(7));
        expect(planSince({ plan: {}, weekPlan: weekdayPlan, templates, workouts: [done('a', 3)] })).toBeNull();
    });
});

describe('what to show right now', () => {
    const weekPlan = { days: { mon: 'a' }, restDays: [] };
    const did = (n) => ({ date: day(n), completedAt: `${day(n)}T18:00:00Z`, templateId: 'a' });
    const open = (plan, workouts = [did(2)], settings = {}) => openSuggestion({ plan, weekPlan, workouts, settings }, SUN);
    const asked = { date: day(3), answer: null, code: 'fewer', programId: 'full-body', name: 'Full body', message: 'm' };

    it('Sunday’s suggestion for two weeks, until it’s answered', () => {
        expect(open({ suggestion: asked })).toBe(asked);
        expect(open({ suggestion: { ...asked, date: day(14) } })).toBeNull();
        expect(open({ suggestion: { ...asked, answer: 'kept' } })).toBeNull();
        expect(open({ suggestion: asked, paused: true })).toBeNull();
        expect(open({})).toBeNull();
        expect(open(null)).toBeNull();
    });
    it('someone back after a month sees a way in the day they open the app, not on Sunday', () => {
        expect(open({}, [did(27)])).toBeNull();
        expect(open({}, [did(28)])).toMatchObject({ code: 'back', programId: 'ease-back', message: 'It’s been 4 weeks since your last workout.' });
        expect(open({ suggestion: { ...asked, answer: 'kept' } }, [did(40)])).toBeNull();     // said no a few days ago
        expect(open({ startedOn: day(5) }, [did(40)])).toBeNull();                            // already has a new plan
        expect(open({}, [])).toBeNull();                                                      // never trained: not "back"
    });
    it('is gone once they’ve trained again', () => {
        expect(open({ suggestion: { ...asked, code: 'back' } }, [did(1)])).toBeNull();
    });
    it('only offers the old plan while it can still be brought back', () => {
        const back = { ...asked, code: 'eased', goBack: 'before_1', programId: null };
        expect(open({ programId: 'ease-back', startedOn: day(22), beforeId: 'before_1', suggestion: back })).toBe(back);
        expect(open({ programId: 'ease-back', startedOn: day(31), beforeId: 'before_1', suggestion: back })).toBeNull();
        expect(open({ programId: 'ease-back', startedOn: day(22), beforeId: 'before_2', suggestion: back })).toBeNull();
    });
});

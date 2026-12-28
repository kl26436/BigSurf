import { describe, it, expect } from 'vitest';
import seed from '../../data/exercises.json';
import { buildPool, allowed, musclesOf, shapeOf } from '../../js/core/features/exercise-pool.js';
import { PROGRAMS, SLOTS, choosePrograms, buildProgram, orderFor } from '../../js/core/features/program-catalog.js';
import { checkPlan, weeklySets, visitsPerWeek, BIG_MUSCLES } from '../../js/core/features/plan-check.js';
import { fitSignals, maySuggest, suggestPrograms, workoutsByWeek } from '../../js/core/features/plan-fit.js';

const pools = Object.fromEntries(['full', 'standard', 'hotel', 'home'].map(l => [l, buildPool({ library: seed, level: l })]));
const codes = (c) => c.errors.map(e => e.code);

describe('the catalog', () => {
    it('every order paces to the days it is for, and uses only its own days', () => {
        for (const [id, p] of Object.entries(PROGRAMS)) for (const days of Object.keys(p.order)) {
            const order = orderFor(id, days);
            const work = order.filter(k => k !== 'rest');
            for (const k of work) expect(p.days[k], `${id} ${k}`).toBeTruthy();
            const perWeek = (work.length * 7) / order.length;
            // Five workouts every six days is as close to six a week as an arms day allows.
            expect(perWeek, `${id} for ${days}`).toBeGreaterThanOrEqual(days - (p.more ? 0.2 : 0.1));
            expect(perWeek, `${id} for ${days}`).toBeLessThanOrEqual(Number(days) + 0.61);
        }
        for (const p of Object.values(PROGRAMS)) for (const d of Object.values(p.days)) for (const s of d.slots) expect(SLOTS[s], s).toBeTruthy();
    });
    it('picks like a trainer would', () => {
        const pick = (o) => choosePrograms(o).pick;
        expect(pick({ days: 3, experience: 'new', goal: 'strength' })).toBe('full-body');
        expect(pick({ days: 4, experience: 'new', goal: 'muscle' })).toBe('upper-lower');
        expect(pick({ days: 4, experience: 'some', goal: 'strength' })).toBe('strength-first');
        expect(pick({ days: 4, experience: 'years', goal: 'muscle' })).toBe('upper-lower');
        expect(pick({ days: 5, experience: 'years', goal: 'muscle' })).toBe('body-parts');
        expect(pick({ days: 5, experience: 'some', goal: 'muscle' })).toBe('push-pull-legs');
        expect(pick({ days: 6, experience: 'years', goal: 'both' })).toBe('push-pull-legs');
    });
});

describe('made-up people: every first pick passes the check', () => {
    const cases = [];
    for (const level of Object.keys(pools)) for (const days of [2, 3, 4, 5, 6]) for (const minutes of [30, 45, 60, 75]) {
        for (const goal of ['muscle', 'strength', 'both', 'health']) for (const experience of ['new', 'some', 'years']) for (const sore of [null, 'knee', 'shoulder', 'lower back']) cases.push({ level, days, minutes, goal, experience, sore });
    }
    it(`${cases.length} combinations`, () => {
        const bad = [];
        for (const { level, sore, ...answers } of cases) {
            const avoid = { joints: sore ? [sore] : [] };
            const plan = buildProgram(choosePrograms(answers).pick, { ...answers, pool: pools[level], avoid });
            const c = checkPlan(plan, { answers, pool: pools[level], library: seed, avoid });
            if (!c.ok) bad.push(`${level} ${JSON.stringify(answers)} ${sore}: ${c.errors[0].message}`);
        }
        expect(bad).toEqual([]);
    });
    it('and what they are offered always passes, with at least one program', () => {
        for (const { level, sore, ...answers } of cases.filter((_, i) => i % 7 === 0)) {
            const got = suggestPrograms(answers, { pool: pools[level], library: seed, avoid: { joints: sore ? [sore] : [] } });
            expect(got.length, JSON.stringify({ level, sore, ...answers })).toBeGreaterThan(0);
            for (const p of got) expect(p.check.ok).toBe(true);
        }
    });
    it('a squat they do every week stays in with a sore knee, but light', () => {
        const pool = pools.full.map(o => (o.name === 'Smith Machine Squat' ? { ...o, regular: true, times: 10 } : o));
        const answers = { days: 4, minutes: 60, goal: 'strength', experience: 'some' };
        const squat = (joints) => {
            const plan = buildProgram('strength-first', { ...answers, pool, avoid: { joints, names: [] }, mains: ['Smith Machine Squat'] });
            expect(checkPlan(plan, { answers, pool, library: seed, avoid: { joints } }).ok).toBe(true);
            return plan.days.flatMap(d => d.exercises).find(e => e.name === 'Smith Machine Squat');
        };
        expect(squat([])).toMatchObject({ sets: 5, repRange: [3, 6] });
        expect(squat(['knee'])).toMatchObject({ sets: 3, repRange: [10, 15] });
    });
    it('someone new gets nothing hard to learn; a sore knee gets nothing that loads it', () => {
        const byName = new Map(seed.map(e => [e.name, e]));
        const rows = (a, avoid) => buildProgram(choosePrograms(a).pick, { ...a, pool: pools.standard, avoid }).days.flatMap(d => d.exercises).map(r => byName.get(r.name));
        expect(rows({ days: 3, minutes: 60, experience: 'new', goal: 'both' }).every(e => e.learn < 3)).toBe(true);
        expect(rows({ days: 4, minutes: 60, experience: 'some', goal: 'muscle' }, { joints: ['knee'] }).some(e => e.joints.includes('knee'))).toBe(false);
    });
    it('their own regular lift leads the day, so its history carries on', () => {
        const workouts = Array.from({ length: 6 }, (_, i) => ({ id: `${i}`, date: `2026-11-0${i + 1}`, completedAt: 'x', exercises: { exercise_1: { name: 'Smith Machine Squat', sets: [{ weight: 135, reps: 8 }] } } }));
        const pool = buildPool({ library: seed, level: 'full', workouts });
        const plan = buildProgram('strength-first', { days: 4, minutes: 60, goal: 'strength', experience: 'years', pool, mains: ['Smith Machine Squat'] });
        expect(plan.days.find(d => d.key === 'sq').exercises[0].name).toBe('Smith Machine Squat');
    });
    it('shorter sessions keep the top of the list and stay inside the time', () => {
        for (const minutes of [30, 45, 60, 75]) for (const d of buildProgram('upper-lower', { days: 4, minutes, pool: pools.standard }).days) {
            expect(d.exercises.reduce((n, r) => n + r.sets, 0) * 2.5).toBeLessThanOrEqual(minutes);
        }
    });
    it('holds are marked as holds, and bodyweight work is never put in a heavy range', () => {
        for (const l of Object.keys(pools)) for (const r of buildProgram('full-body', { days: 3, minutes: 75, goal: 'strength', experience: 'years', pool: pools[l] }).days.flatMap(d => d.exercises)) {
            if (/plank/i.test(r.name)) expect(r).toMatchObject({ reps: 1, progression: 'hold' });
            if (r.equipmentType === 'Bodyweight' && r.repRange) expect(r.repRange[0]).toBeGreaterThanOrEqual(5);
        }
    });
});

describe('a new plan after an old one', () => {
    const names = (over) => buildProgram('push-pull-legs', { days: 6, minutes: 60, goal: 'muscle', experience: 'some', pool: buildPool({ library: seed, level: 'full', workouts: over.workouts }), ...over }).days.flatMap(d => d.exercises.map(e => e.name));
    // Ten visits with the same three exercises.
    const done = ['Flat Barbell Bench Press', 'Triceps Pushdown', 'Cable Lateral Raise'];
    const workouts = Array.from({ length: 10 }, (_, i) => ({ id: `w${i}`, date: `2026-11-${String(i + 10)}`, completedAt: `2026-11-${i + 10}T18:00:00Z`, exerciseNames: Object.fromEntries(done.map((n, j) => [`exercise_${j}`, n])), exercises: Object.fromEntries(done.map((n, j) => [`exercise_${j}`, { name: n, sets: [{ reps: 8, weight: 100, completed: true }] }])) }));
    it('keeps what they know, unless it was about to change anyway', () => {
        expect(names({ workouts })).toEqual(expect.arrayContaining(done));
        const fresh = names({ workouts, stale: ['Triceps Pushdown', 'Cable Lateral Raise'] });
        expect(fresh).toContain('Flat Barbell Bench Press');
        expect(fresh).not.toContain('Triceps Pushdown');
        expect(fresh).not.toContain('Cable Lateral Raise');
    });
    it('a main lift stays even when it’s on the list, and nothing goes missing when there’s no other choice', () => {
        expect(names({ workouts, stale: done, mains: ['Flat Barbell Bench Press'] })).toContain('Flat Barbell Bench Press');
        const all = buildPool({ library: seed, level: 'home' });
        const leads = (stale) => buildProgram('eight-workouts', { days: 5, experience: 'years', pool: buildPool({ library: seed, level: 'full' }), stale }).days.map(d => d.exercises[0].name);
        expect(leads([])).toContain('Barbell Romanian Deadlift');
        expect(leads(['Barbell Romanian Deadlift'])).not.toContain('Barbell Romanian Deadlift');   // nor to open a day
        const build = (stale) => buildProgram('full-body', { days: 3, minutes: 45, experience: 'new', pool: all, stale }).days.flatMap(d => d.exercises).length;
        expect(build(all.map(o => o.name))).toBe(build([]));
    });
});

describe('the checker catches what a coach might get wrong', () => {
    const answers = { days: 5, minutes: 60, goal: 'muscle', experience: 'some' };
    const good = () => JSON.parse(JSON.stringify(buildProgram('body-parts', { ...answers, experience: 'years', pool: pools.full })));
    const check = (plan, o = {}) => checkPlan(plan, { answers, pool: pools.full, library: seed, ...o });
    it('passes a good one', () => expect(check(good()).errors).toEqual([]));
    it('an exercise nobody has heard of, one from another gym, a machine that is not linked', () => {
        const p = good(); p.days[0].exercises[0].name = p.days[0].exercises[0].machine = 'Quantum Press 3000';
        expect(codes(check(p))).toContain('unknown');
        const h = good(); expect(codes(check(h, { pool: pools.home }))).toContain('not-here');
        const m = good(); m.days[0].exercises[0].equipment = 'Made Up Machine'; expect(codes(check(m))).toContain('wrong-machine');
    });
    it('no rest, a missing day, too long a day, a neglected muscle, the wrong number of days', () => {
        const p = good(); p.order = p.order.filter(k => k !== 'rest'); expect(codes(check(p))).toContain('no-rest');
        const q = good(); q.order[0] = 'nope'; expect(codes(check(q))).toEqual(expect.arrayContaining(['missing-day', 'unused-day']));
        const r = good(); r.days[0].exercises.forEach(x => { x.sets = 8; }); expect(codes(check(r))).toContain('too-much');
        const s = good(); s.days.forEach(d => { d.exercises = d.exercises.filter(x => !['knee-dominant'].includes(x.pattern)); }); expect(check(s).errors.map(e => e.message).join()).toMatch(/quads/);
        const t = good(); t.order = [...t.order, 'rest', 'rest', 'rest', 'rest']; expect(codes(check(t))).toContain('days');
    });
    it('what they said to avoid, a sore joint, and the same exercise twice in a day', () => {
        const p = good(); const n = p.days[0].exercises[0].name;
        expect(codes(check(p, { avoid: { names: [n] } }))).toContain('avoid');
        expect(codes(check(p, { avoid: { joints: ['shoulder'] } }))).toContain('sore');
        p.days[0].exercises.push({ ...p.days[0].exercises[0] }); expect(codes(check(p))).toContain('twice');
    });
    it('says when main lifts go, without blocking', () => {
        const c = check(good(), { keep: ['Hip Thrust Machine', 'Barbell Back Squat'] });
        expect(c.ok).toBe(true);
        expect(c.notes.find(n => n.code === 'lost-lifts').message).toMatch(/Barbell Back Squat isn’t/);
    });
    it('counts work per week whatever the length: eight days is not a week', () => {
        const day = (key, name) => ({ key, name: key, exercises: [{ name, sets: 4 }] });
        const plan = { order: ['a', 'rest', 'rest', 'rest', 'rest', 'rest', 'rest', 'rest'], days: [day('a', 'Pec Deck')] };
        expect(weeklySets(plan).chest).toBe(3.5);
        expect(visitsPerWeek(plan).chest).toBe(0.9);
        expect(musclesOf({ name: 'Seated Chest Press' })).toEqual({ chest: 1, triceps: 0.5, shoulders: 0.5 });
        for (const e of seed.filter(x => !['cardio', 'adduction', 'rotator-cuff'].includes(x.pattern) && !['forearm', 'shin'].includes(shapeOf(x.name)))) expect(Object.keys(musclesOf(e)).length, e.name).toBeGreaterThan(0);
        expect(BIG_MUSCLES).toHaveLength(6);
    });
});

describe('does the plan still fit?', () => {
    const TODAY = '2026-12-27'; // Sunday
    const SETS = (n) => ({ exercise_1: { name: 'Leg Press', sets: Array.from({ length: n }, () => ({ weight: 100, reps: 10 })) } });
    const days = (perWeek, n = 12) => perWeek.flatMap((count, w) => Array.from({ length: count }, (_, i) => {
        const d = new Date('2026-11-09T12:00:00'); d.setDate(d.getDate() + w * 7 + i); return { date: d.toISOString().slice(0, 10), completedAt: 'x', templateId: 't', exercises: SETS(n) };
    }));
    it('reads whole weeks only', () => expect(workoutsByWeek(days([5, 4, 5, 4, 3, 5, 6]), TODAY)).toEqual([5, 4, 5, 4, 3, 5]));
    it('three quick sets on a rest day is not a workout', () => {
        const quick = { date: '2026-12-20', completedAt: 'x', templateId: 'core', exercises: SETS(3) };
        const templates = [{ id: 'core', exercises: [{ sets: 3 }, { sets: 3 }, { sets: 3 }] }];
        expect(workoutsByWeek([quick], TODAY, { templates }).at(-1)).toBe(0);
        expect(workoutsByWeek([{ ...quick, exercises: SETS(5) }], TODAY, { templates }).at(-1)).toBe(1);
    });
    it('asks for six, gets about five', () => {
        const [s] = fitSignals({ planned: 6, workouts: days([5, 5, 5, 4, 5, 5]), today: TODAY, planStart: '2026-10-01' });
        expect(s).toMatchObject({ code: 'fewer', days: 5 });
        expect(s.message).toBe('Your plan asks for 6 workouts a week and you’ve been doing about 5.');
    });
    it('trains more than the plan has', () => {
        expect(fitSignals({ planned: 3.5, workouts: days([5, 5, 5, 5, 5, 5]), today: TODAY })[0]).toMatchObject({ code: 'more', days: 5 });
    });
    it('one bad week, a week away, or a brand-new plan says nothing', () => {
        const none = (o) => expect(fitSignals({ planned: 5, today: TODAY, planStart: '2026-11-16', ...o })).toEqual([]);
        none({ workouts: days([5, 5, 2, 5, 5, 5]) });
        none({ workouts: days([5, 5, 0, 5, 5, 4]) });
        expect(fitSignals({ planned: 5, today: TODAY, planStart: '2026-12-07', workouts: days([3, 3, 3, 3, 3, 3]) })).toEqual([]);
    });
    it('the workout they keep missing, lifts stuck after a lighter week, and a look every twelve weeks', () => {
        expect(fitSignals({ planned: 5, today: TODAY, byWorkout: [{ name: 'Legs B', times: 5, missed: 3 }, { name: 'Push', times: 5, missed: 1 }] }).map(s => s.message)).toEqual(['Legs B has been missed 3 of the last 5 times.']);
        const mains = [{ name: 'Bench', stuckVisits: 5 }, { name: 'Squat', stuckVisits: 4 }];
        expect(fitSignals({ planned: 5, today: TODAY, mains })).toEqual([]);
        expect(fitSignals({ planned: 5, today: TODAY, mains, afterLighterWeek: true })[0].code).toBe('stuck');
        expect(fitSignals({ planned: 5, today: TODAY, planStart: '2026-09-28' })[0].code).toBe('review');
    });
    it('"Keep my plan" is remembered for eight weeks', () => {
        expect(maySuggest(null, TODAY)).toBe(true);
        expect(maySuggest({ date: '2026-12-01', answer: 'kept' }, TODAY)).toBe(false);
        expect(maySuggest({ date: '2026-10-30', answer: 'kept' }, TODAY)).toBe(true);
    });
});

describe('a sore joint and what they already do', () => {
    const log = (n, every = 7) => Array.from({ length: n }, (_, i) => ({ date: `2027-01-${String(28 - i * every).padStart(2, '0')}`, completedAt: 'x', exercises: { exercise_1: { name: 'Leg Press', sets: [{ reps: 10, weight: 200 }] } } }));
    const avoid = { joints: ['knee'], names: [] };
    const find = (workouts, name = 'Leg Press') => buildPool({ library: seed, workouts, level: 'standard' }).find(o => o.name === name);
    it('leaves new knee work out, keeps a weekly leg press, and drops it once it hurts', () => {
        expect(allowed(find([]), { avoid })).toBe(false);
        expect(allowed(find(log(2)), { avoid })).toBe(false);
        expect(allowed(find(log(4)), { avoid })).toBe(true);
        expect(allowed(find(log(4), 'Barbell Back Squat'), { avoid })).toBe(false);
        // Same exercise on a second machine they've never used: the plan's own row decides.
        const two = buildPool({ library: seed, workouts: log(4).map(w => ({ ...w, exercises: { exercise_1: { ...w.exercises.exercise_1, equipment: 'A' } } })), equipment: ['A', 'B'].map(n => ({ id: n, name: n, exerciseTypes: ['Leg Press'], locations: [] })), level: 'standard' });
        const check = (equipment) => checkPlan({ order: ['a', 'rest'], days: [{ key: 'a', name: 'A', exercises: [{ name: 'Leg Press', equipment, sets: 3 }] }] }, { pool: two, library: seed, avoid }).errors.map(e => e.code);
        expect(check('A')).not.toContain('sore');
        expect(check('B')).toContain('sore');
        expect(check(undefined)).not.toContain('sore');
        expect(allowed(find(log(4)), { avoid: { ...avoid, names: ['Leg Press'] } })).toBe(false);
    });
});

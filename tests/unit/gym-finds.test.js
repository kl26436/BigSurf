// Gear the app only guesses a gym has: an ab wheel, a trap bar, a belt squat.
// A plan never leans on it, the person is told what to look for and what to do
// if it isn't there, and the answer is remembered for that gym.
import { describe, it, expect } from 'vitest';
import library from '../../data/exercises.json';
import { THINGS, thingFor } from '../../js/core/features/gym-finds.js';
import { buildPool, allowed, sureFirst } from '../../js/core/features/exercise-pool.js';
import { poolFor } from '../../js/core/features/plan-pool.js';
import { rulesFrom, gymQuestion, swapOptions, draftOf } from '../../js/core/features/plan-start.js';
import { dealThree, screenRules } from '../../js/core/features/plan-shape.js';
import { planChanges } from '../../js/core/features/exercise-clock.js';
import { somethingElse } from '../../js/core/features/session-swap.js';
import { inDoubt, worthLooking } from '../../js/core/features/worth-finding.js';

const TODAY = '2027-01-13';
const GYM = 'Made Up Gym';
const at = (args = {}) => buildPool({ library, location: GYM, level: 'full', ...args });
const named = (pool, name) => pool.find(o => o.name === name);
const log = (name, date = '2027-01-10') => ({ date, completedAt: `${date}T12:00:00Z`, exercises: { exercise_0: { name, sets: [{ reps: 8, weight: 0 }] } }, exerciseNames: { exercise_0: name } });
const dataAt = (gym = {}, more = {}) => ({ workouts: [], equipment: [], locations: [{ id: 'g', name: GYM, equipmentLevel: 'full', ...gym }], library, plan: null, ...more });
const ask = { days: 4, minutes: 60, goal: 'both', experience: 'years', bringUp: ['core'], disliked: [], gear: [], gymLevel: 'full' };
const rulesAt = (data, answers = ask) => ({ ...rulesFrom(data, answers, gymQuestion(data, { today: TODAY }), { today: TODAY }), mains: [], stale: [] });
const unsureIn = (plan) => plan.days.flatMap(d => d.exercises).filter(r => thingFor(r.name)).map(r => r.name);

describe('the things worth looking for', () => {
    it('every exercise named is one the library has, and each thing says what it looks like', () => {
        for (const [key, t] of Object.entries(THINGS)) {
            expect(t.does.length, key).toBeGreaterThan(0);
            for (const name of t.does) expect(library.some(e => e.name === name), name).toBe(true);
            expect(t.an, key).toMatch(/^(an?|dip) /);
            expect(t.look, key).toMatch(/^[A-Z].*\.$/);
        }
    });
    it('covers everything in the library that needs gear a big gym is only assumed to have', () => {
        const guessed = library.filter(e => ['ab wheel', 'dip bars', 'ball', 'trap bar', 'landmine', 'special machine'].includes(e.setup)).map(e => e.name);
        expect(guessed.filter(n => !thingFor(n))).toEqual([]);
        expect(thingFor('Trap Bar Deadlift')).toBe('trap bar'); // the library doesn’t say what it needs
        expect(thingFor('Lat Pulldown')).toBe(null);
    });
});

describe('what a gym is known to have', () => {
    it('nobody said: it can be done there, marked as a guess', () => {
        expect(named(at(), 'Ab Wheel Rollout').unsure).toBe('ab wheel');
        expect(named(at(), 'Trap Bar Deadlift').unsure).toBe('trap bar');
        expect(named(at(), 'Cable Crunch').unsure).toBeUndefined();
        expect(named(at(), 'Belt Squat Machine')).toBeUndefined();
    });
    it('found: no longer a guess, also for a machine few gyms have', () => {
        const pool = at({ finds: { 'ab wheel': 'yes', 'belt squat': 'yes' } });
        expect(named(pool, 'Ab Wheel Rollout').unsure).toBeUndefined();
        expect(named(pool, 'Belt Squat Machine')).toBeTruthy();
    });
    it('found counts at a gym with many machines saved, too', () => {
        const equipment = Array.from({ length: 16 }, (_, i) => ({ id: `m${i}`, name: `Machine ${i}`, exerciseTypes: ['Leg Press'], locations: [GYM] }));
        expect(named(at({ equipment }), 'Belt Squat Machine')).toBeUndefined();
        expect(named(at({ equipment, finds: { 'belt squat': 'yes' } }), 'Belt Squat Machine')).toBeTruthy();
    });
    it('not there: gone from this gym, even when it was done somewhere else', () => {
        const pool = at({ finds: { 'ab wheel': 'no', 'trap bar': 'no' }, workouts: [log('Ab Wheel Rollout')] });
        expect(named(pool, 'Ab Wheel Rollout')).toBeUndefined();
        expect(named(pool, 'Trap Bar Deadlift')).toBeUndefined();
        expect(named(pool, 'Cable Crunch')).toBeTruthy();
    });
    it('done before, saved at the gym, or named by them: not a guess', () => {
        expect(named(at({ workouts: [log('Ab Wheel Rollout')] }), 'Ab Wheel Rollout').unsure).toBeUndefined();
        expect(named(at({ equipment: [{ id: 'x', name: 'Ab wheel', locations: [GYM] }] }), 'Ab Wheel Rollout').unsure).toBeUndefined();
        expect(named(at({ equipment: [{ id: 'x', name: 'Hex bar', locations: [GYM] }] }), 'Trap Bar Deadlift').unsure).toBeUndefined();
        expect(named(at({ gear: ['trap bar'] }), 'Trap Bar Shrug').unsure).toBeUndefined();
    });
    it('any other exercise they said this gym can’t do is gone there, with a saved machine or without', () => {
        const saved = { id: 'e1', name: 'Leg Machine', locations: [GYM], exerciseTypes: ['Seated Leg Curl'] };
        const finds = { 'hip thrust machine': 'no', 'seated leg curl': 'no' };
        const before = at({ equipment: [saved] });
        expect(named(before, 'Hip Thrust Machine') && named(before, 'Seated Leg Curl')).toBeTruthy();
        const pool = at({ equipment: [saved], finds, workouts: [log('Hip Thrust Machine')] });
        expect(named(pool, 'Hip Thrust Machine')).toBeUndefined();
        expect(named(pool, 'Seated Leg Curl')).toBeUndefined();
        expect(pool.length).toBe(before.length - 2);
    });
    it('and one they said it can do is there, even at a gym where every machine seemed to be saved', () => {
        const many = Array.from({ length: 16 }, (_, i) => ({ id: `m${i}`, name: `Curl Machine ${i}`, locations: [GYM], exerciseTypes: ['Machine Bicep Curl'] }));
        expect(named(at({ equipment: many }), 'Hack Squat Machine')).toBeUndefined();
        expect(named(at({ equipment: many, finds: { 'hack squat machine': 'yes' } }), 'Hack Squat Machine')).toBeTruthy();
        expect(named(at({ level: 'hotel', finds: { 'hack squat machine': 'yes' } }), 'Hack Squat Machine').unsure).toBeUndefined();
    });
    it('the answers live on the gym', () => {
        const { pool, finds } = poolFor(dataAt({ gearFinds: { 'ab wheel': 'no' } }), { today: TODAY, location: GYM });
        expect(finds).toEqual({ 'ab wheel': 'no' });
        expect(named(pool, 'Ab Wheel Rollout')).toBeUndefined();
        expect(named(poolFor(dataAt(), { today: TODAY, location: GYM }).pool, 'Ab Wheel Rollout')).toBeTruthy();
    });
});

describe('a plan never leans on a guess', () => {
    const data = dataAt();
    const rules = screenRules(rulesAt(data));
    it('allowed: a guess only where that’s fine', () => {
        const o = named(at(), 'Ab Wheel Rollout');
        expect(allowed(o, {})).toBe(true);
        expect(allowed(o, { avoid: { names: [], joints: [], sure: true } })).toBe(false);
        expect(allowed({ ...o, unsure: undefined }, { avoid: { names: [], joints: [], sure: true } })).toBe(true);
    });
    it('three plans, dealt over and over, have none', () => {
        const seen = [];
        let any = 0;
        for (let i = 0; i < 6; i += 1) {
            for (const c of dealThree(ask, rules, { seen, had: {} }).choices) { seen.push(c.id); any += 1; expect(unsureIn(c.plan), c.id).toEqual([]); }
        }
        expect(any).toBeGreaterThan(6);
    });
    it('it’s in there once it’s been found', () => {
        const found = screenRules(rulesAt(dataAt({ gearFinds: Object.fromEntries(Object.keys(THINGS).map(k => [k, 'yes'])) })));
        const names = Object.keys({ 'one-area': 1, 'upper-lower': 1, 'push-pull-legs': 1, 'full-body': 1 }).map(id => draftOf(id, ask, found)).filter(Boolean).flatMap(unsureIn);
        expect(names.length).toBeGreaterThan(0);
    });
    it('the weekly changes don’t bring one in by themselves', () => {
        const templates = [{ id: 't', name: 'Core', exercises: [{ name: 'Plank', sets: 3, reps: 30, change: 'asked' }, { name: 'Hanging Leg Raise', sets: 3, reps: 10, change: 'asked' }] }];
        const go = (sure) => planChanges({ templates, workouts: [], pool: at(), library, today: TODAY, variety: 'lots', avoid: { names: [], joints: [], sure }, log: [], maxLearn: 3, distinct: true }).changes.map(c => c.to);
        expect(go(true).filter(n => thingFor(n))).toEqual([]);
        expect(go(true).length).toBeGreaterThan(0);
    });
});

describe('swapping by hand still shows it, last and with the guess on it', () => {
    it('sureFirst keeps the order otherwise', () => {
        const [a, b, c] = [{ name: 'A', unsure: 'ball' }, { name: 'B' }, { name: 'C' }];
        expect(sureFirst([a, b, c]).map(o => o.name)).toEqual(['B', 'C', 'A']);
    });
    it('in the plan', () => {
        const data = dataAt();
        const rules = screenRules(rulesAt(data));
        const plan = { programId: 'upper-lower', name: 'x', order: ['a'], days: [{ key: 'a', name: 'Core', exercises: [{ name: 'Plank', pattern: 'anti-extension', sets: 3, reps: 30 }] }] };
        const options = swapOptions(plan, 'a', 0, ask, rules);
        const i = options.findIndex(o => o.name === 'Ab Wheel Rollout');
        expect(i).toBeGreaterThan(-1);
        expect(options[i].unsure).toBe('ab wheel');
        expect(options.slice(i).every(o => o.unsure)).toBe(true);
    });
    it('while lifting', () => {
        const rules = { pool: at(), library, avoid: { names: [], joints: [], sure: true }, maxLearn: 3, today: TODAY, extras: 'last', distinct: true };
        const options = somethingElse({ name: 'Plank' }, rules, { inWorkout: ['Plank'] });
        expect(options.map(o => Boolean(o.unsure))).toEqual([...options].sort((x, y) => Boolean(x.unsure) - Boolean(y.unsure)).map(o => Boolean(o.unsure)));
    });
});

describe('what to say about a workout', () => {
    const tips = (rows, gym = {}, more = {}) => {
        const data = dataAt(gym, more);
        const { pool, level, finds } = poolFor(data, { today: TODAY, location: GYM });
        const rules = { pool, level, finds, library, logged: data.workouts, avoid: { names: [], joints: [] }, maxLearn: 3, today: TODAY, ...more.rules };
        return inDoubt(rows, rules) || worthLooking([rows], rules);
    };
    const abs = [{ name: 'Leg Press', sets: 4, role: 'primary' }, { name: 'Cable Crunch', sets: 3 }, { name: 'Ab Wheel Rollout', sets: 3 }];

    it('an exercise that needs a guess: what it looks like, and what to do if it isn’t there', () => {
        const t = tips(abs);
        expect(t).toMatchObject({ kind: 'ask', thing: 'ab wheel', index: 2 });
        expect(t.backup.name).toBeTruthy();
        expect(t.backup.unsure).toBeUndefined();
        expect(abs.some(r => r.name === t.backup.name)).toBe(false);
    });
    it('once found, nothing more to say about it', () => {
        expect(tips(abs, { gearFinds: Object.fromEntries(Object.keys(THINGS).map(k => [k, 'yes'])) })).toBe(null);
    });
    it('not there, and still in this workout: the one to do instead', () => {
        expect(tips(abs, { gearFinds: { 'ab wheel': 'no' } })).toMatchObject({ kind: 'gone', thing: 'ab wheel', index: 2 });
    });
    it('nothing in doubt: one thing worth looking for, in place of a smaller exercise and never the main one', () => {
        const rows = [{ name: 'Barbell Romanian Deadlift', sets: 4, role: 'primary' }, { name: 'Leg Press', sets: 3 }, { name: 'Plank', sets: 3 }];
        const t = tips(rows);
        expect(t.kind).toBe('look');
        expect(t.index).toBeGreaterThan(0);
        expect(THINGS[t.thing].does).toContain(t.option.name);
        expect(tips(rows.slice(0, 1))).toBe(null);
    });
    it('what they said isn’t there isn’t brought up again', () => {
        const rows = [{ name: 'Leg Press', sets: 3 }, { name: 'Plank', sets: 3 }];
        const none = Object.fromEntries(Object.keys(THINGS).map(k => [k, 'no']));
        expect(tips(rows, { gearFinds: none })).toBe(null);
    });
    it('nothing that loads a sore joint, that they’ve left out, or that’s too hard for them', () => {
        const rows = [{ name: 'Leg Press', sets: 3 }, { name: 'Plank', sets: 3 }];
        expect(tips(rows)?.option.name).toBe('Ab Wheel Rollout');
        expect(tips(rows, {}, { rules: { maxLearn: 2 } })?.option.name).not.toBe('Ab Wheel Rollout');
        expect(tips(rows, {}, { rules: { avoid: { names: ['Ab Wheel Rollout'], joints: [] } } })?.option.name).not.toBe('Ab Wheel Rollout');
    });
    it('at home there’s nothing to look for', () => {
        expect(tips([{ name: 'Plank', sets: 3 }], { equipmentLevel: 'home' })).toBe(null);
    });
    it('someone’s own machine for it isn’t a guess', () => {
        const equipment = [{ id: 'b', name: 'Blue Belt', exerciseTypes: ['Belt Squat Machine'], locations: [GYM] }];
        expect(tips([{ name: 'Belt Squat Machine', equipment: 'Blue Belt', sets: 3 }, { name: 'Calf Raise Machine', sets: 3 }], {}, { equipment })?.thing).not.toBe('belt squat');
    });
    it('across a plan it’s the likeliest thing, on the workout it suits', () => {
        const rules = { pool: at(), level: 'full', finds: {}, library, logged: [], avoid: { names: [], joints: [] }, maxLearn: 3, today: TODAY };
        const push = [{ name: 'Flat Barbell Bench Press', role: 'primary' }, { name: 'Shoulder Press Machine' }];
        const core = [{ name: 'Leg Press', role: 'primary' }, { name: 'Plank' }];
        expect(worthLooking([push, core], rules)).toMatchObject({ at: 1, index: 1, thing: 'ab wheel' });
        expect(worthLooking([push, []], rules)).toMatchObject({ at: 0, thing: 'landmine' });
        expect(worthLooking([[], []], rules)).toBe(null);
    });
});

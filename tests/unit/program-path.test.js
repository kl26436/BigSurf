import { describe, it, expect } from 'vitest';
import seed from '../../data/exercises.json';
import { buildPool } from '../../js/core/features/exercise-pool.js';
import { PROGRAMS, buildProgram, orderFor, programsFor } from '../../js/core/features/program-catalog.js';
import { checkPlan } from '../../js/core/features/plan-check.js';
import { programChoices, nextPrograms, roadAhead, stillToAsk, painStep, weeksFor } from '../../js/core/features/program-path.js';

const pools = Object.fromEntries(['full', 'standard', 'hotel', 'home'].map(l => [l, buildPool({ library: seed, level: l })]));
const years = { days: 5, minutes: 60, goal: 'both', experience: 'years' };
const rows = (s) => s.split(', ').map((x) => { const [name, sets] = x.split(' x'); return { name, sets: Number(sets), repRange: [8, 12] }; });
/** A friend's plan: eight different days, then one off. */
const FRIEND = {
    chest: 'Flat Barbell Bench Press x4, Incline Dumbbell Press x4, Pec Deck x3', back: 'Lat Pulldown x4, Cable Rows x4, Seated Row Machine x3', quads: 'Leg Press x4, Hack Squat Machine x3, Leg Extension x4',
    shoulders: 'Shoulder Press Machine x4, Cable Lateral Raise x4, Reverse Pec Deck x3', arms: 'Barbell Curl x4, Triceps Pushdown x4, Dumbbell Bicep Curls x3', hams: 'Barbell Romanian Deadlift x4, Leg Curl Machine x4, Hip Thrust Machine x3, Calf Raise Machine x4',
    chest2: 'Seated Chest Press x4, Pec Deck x3, Machine Crunch x3', back2: 'Seated Row Machine x4, Lat Pulldown x4, Rope Face Pulls x3',
};
const friend = { name: 'Eight and one', order: [...Object.keys(FRIEND), 'rest'], days: Object.entries(FRIEND).map(([key, s]) => ({ key, name: key, exercises: rows(s) })) };
const check = (plan, answers) => checkPlan(plan, { answers, pool: pools.full, library: seed });

describe('long cycles', () => {
    it('eight different workouts and a ninth day off is a fine plan, at five or six days a week', () => {
        for (const days of [5, 6]) expect(check(friend, { ...years, days }).errors).toEqual([]);
        const notes = check(friend, years).notes.map(n => n.message).join(' ');
        expect(notes).toContain('one round of these 8 workouts takes about 11 days');
        expect(notes).toContain('Rest sooner whenever you need to');
    });
    it('but not for someone new, and not eleven days straight', () => {
        expect(check(friend, { ...years, experience: 'new' }).errors.map(e => e.code)).toContain('no-rest');
        const long = { ...friend, order: [...friend.order.slice(0, 8), 'chest', 'back', 'quads', 'rest'] };
        expect(check(long, years).errors.map(e => e.code)).toContain('no-rest');
    });
    it('counts sets at the pace they train, not the pace the plan hopes for', () => {
        expect(check(friend, { ...years, days: 5 }).sets.chest).toBeLessThan(check(friend, { ...years, days: 6 }).sets.chest);
    });
    it('the ready-made one has eight workouts that share no exercise in a big gym', () => {
        expect(orderFor('eight-workouts', 6).filter(k => k !== 'rest')).toHaveLength(8);
        expect(orderFor('eight-workouts', 6).at(-1)).toBe('rest');
        const names = buildProgram('eight-workouts', { ...years, pool: pools.full }).days.flatMap(d => d.exercises.map(e => e.name));
        expect(new Set(names).size / names.length).toBeGreaterThan(0.8);
    });
});

describe('every type of program works in every gym', () => {
    it('passes the check, sore joints included', () => {
        const bad = [];
        for (const [level, pool] of Object.entries(pools)) for (const id of Object.keys(PROGRAMS)) for (const days of Object.keys(PROGRAMS[id].order).map(Number)) for (const joint of [null, 'knee', 'shoulder']) {
            const answers = { ...years, days, minutes: 60 };
            const avoid = { joints: joint ? [joint] : [] };
            const c = checkPlan(buildProgram(id, { ...answers, pool, avoid }), { answers, pool, library: seed, avoid });
            if (!c.ok) bad.push(`${id} ${level} ${days} ${joint}: ${c.errors[0].message}`);
        }
        expect(bad).toEqual([]);
    });
});

describe('the choices', () => {
    it('are three different ways to train, each with its own reason and a catch', () => {
        for (const goal of ['muscle', 'strength', 'both']) for (const days of [4, 5, 6]) {
            const c = programChoices({ ...years, days, goal });
            expect(c).toHaveLength(3);
            expect(new Set(c.map(x => PROGRAMS[x.id].style)).size).toBe(3);
            expect(new Set(c.map(x => x.why)).size).toBe(3);
            expect(c.every(x => x.catch && x.round.names.length === x.round.days)).toBe(true);
            expect(c.filter(x => x.pick)).toHaveLength(1);
        }
    });
    it('a sore joint moves the heaviest type to the end, even for someone after strength', () => {
        const strong = { days: 4, goal: 'strength', experience: 'years' };
        expect(programChoices(strong)[0].id).toBe('strength-first');
        const ids = programChoices(strong, { sore: ['knee'] }).map(c => c.id);
        expect(ids).toHaveLength(3);
        expect(ids).not.toContain('strength-first');
    });
    it('follow what they said', () => {
        const c = programChoices({ ...years, bored: true, bringUp: ['shoulders', 'biceps'] });
        expect(c[0].id).toBe('eight-workouts');
        expect(c[0].why).toContain('shoulders and arms');
        expect(programChoices(years, { current: c[0].id, disliked: ['heavy-light'] }).map(x => x.id)).not.toContain('heavy-light');
        expect(programChoices({ days: 3, goal: 'strength', experience: 'new' }).map(x => x.id)).toEqual(expect.not.arrayContaining(['strength-first', 'eight-workouts']));
        expect(programsFor({ days: 5, experience: 'years' })).not.toContain('ease-back');
    });
});

describe('what comes next', () => {
    const next = (current, reason, over = {}) => nextPrograms({ current, answers: years, reason, weeksOn: 11, ...over });
    it('swings between building size and building strength', () => {
        expect(PROGRAMS[next('eight-workouts', 'review')[0].id].builds).toBe('strength');
        expect(next('eight-workouts', 'review')[0].why).toContain('11 weeks');
        expect(PROGRAMS[next('strength-first', 'review')[0].id].builds).toBe('size');
    });
    it('a new lifter graduates from full body', () => {
        expect(next('full-body', 'review', { answers: { days: 3, experience: 'new', goal: 'both' } })[0]).toMatchObject({ code: 'learned', id: 'upper-lower' });
    });
    it('eases back in after a break, then goes back to what they were on', () => {
        expect(next('eight-workouts', 'back').map(n => n.id)).toEqual(['ease-back']);
        expect(next('ease-back', 'review', { tried: ['eight-workouts'] })[0].id).toBe('eight-workouts');
    });
    it('fits fewer days when they train fewer, and never hands back the same or the last one', () => {
        const [n] = next('eight-workouts', 'fewer', { answers: { ...years, days: 3 } });
        expect(orderFor(n.id, 3)).toBeTruthy();
        for (const reason of ['review', 'stuck', 'bored']) expect(next('eight-workouts', reason, { tried: ['strength-first'] }).map(x => x.id)[0]).not.toMatch(/eight-workouts|strength-first/);
    });
    it('shows the road ahead with dates', () => {
        const road = roadAhead({ current: 'eight-workouts', answers: years, startedOn: '2026-12-28' });
        expect(road).toHaveLength(3);
        expect(road[1].from).toBe('2027-03-15');
        expect(weeksFor('eight-workouts')).toBe(11);
        expect(new Set(road.map(r => r.id)).size).toBe(3);
    });
});

describe('what a trainer and a therapist ask', () => {
    it('asks only what isn’t known, and uses what the log says', () => {
        expect(stillToAsk({}).map(q => q.key)).toEqual(['goal', 'days', 'minutes', 'sore', 'bringUp', 'likes']);
        expect(stillToAsk({ reallyTrains: 5.2, sore: ['knee'] }).map(q => q.ask).join(' ')).toMatch(/about 5 days a week.*sore knee/);
        expect(stillToAsk({ goalAsked: true, days: 5, minutes: 60, soreAsked: true, bringUp: ['back'], likesAsked: true })).toEqual([]);
    });
    it('pain: carry on, ease off, swap, or stop and see someone', () => {
        expect([1, 4, 7].map(score => painStep({ score }).do)).toEqual(['carry-on', 'ease', 'swap']);
        expect(painStep({ score: 2, nextDay: true }).do).toBe('ease');
        expect(painStep({ score: 1, warning: true }).say).toContain('physical therapist');
    });
});

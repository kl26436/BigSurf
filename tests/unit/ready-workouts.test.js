// Ready-made workouts: every combination on offer keeps its promises (level,
// gear, time, no look-alikes, its name), and the list knows what was trained
// yesterday and what's planned tomorrow.

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { buildPool } from '../../js/core/features/exercise-pool.js';
import { tooAlike } from '../../js/core/features/look-alikes.js';
import { KINDS, LEVELS, MINUTES, GEAR, PARTS, readyPool, readyWorkout, readyList, setsByMuscle, fitsWeek, fullName, loggedRows, minutesOf } from '../../js/core/features/ready-workouts.js';

const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
const byName = new Map(library.map(e => [e.name, e]));
const mine = buildPool({ library, level: 'full' });
const pools = Object.fromEntries(GEAR.map(([g]) => [g, readyPool(g, { mine, library })]));
const make = (id, level = 'medium', minutes = 45, gear = 'gym', more = {}) => readyWorkout(id, { level, minutes, gear, pool: pools[gear], ...more });
const all = KINDS.flatMap(k => LEVELS.flatMap(l => MINUTES.flatMap(m => GEAR.map(([g]) => ({ k, l, m, g, w: make(k.id, l.key, m, g) }))))).filter(x => x.w);
const names = (w) => w.rows.map(r => r.name);

describe('every ready-made workout', () => {
    it('uses library exercises within its level and its gear', () => {
        expect(all.length).toBeGreaterThan(300);
        for (const { k, l, g, w } of all) for (const r of w.rows) {
            const e = byName.get(r.name);
            expect(e, r.name).toBeTruthy();
            expect(e.learn, `${l.key} ${k.id}: ${r.name}`).toBeLessThanOrEqual(l.learn);
            if (g === 'none') expect(e.equipmentType, `${k.id}: ${r.name}`).toBe('Bodyweight');
            if (g === 'dumbbells') expect(['Dumbbell', 'Bodyweight'], `${k.id}: ${r.name}`).toContain(e.equipmentType);
        }
    });

    it('has no two exercises that feel the same, and fits the time', () => {
        for (const { k, l, m, g, w } of all) {
            const at = `${l.key} ${k.id} ${m} ${g}`;
            w.rows.forEach((r, i) => expect(tooAlike(byName.get(r.name), w.rows.filter((_, j) => j !== i).map(x => byName.get(x.name))), at).toBeNull());
            expect(w.rows.length, at).toBeGreaterThanOrEqual(3);
            expect(w.minutes, at).toBeLessThanOrEqual(m);
            expect(w.minutes, at).toBe(minutesOf(w.rows));
        }
    });

    it('trains what its name says, and only shows under parts it trains', () => {
        for (const part of PARTS) for (const l of LEVELS) for (const [g] of GEAR) {
            for (const w of readyList({ part, level: l.key, minutes: 45, gear: g, pool: pools[g], library })) {
                const muscles = setsByMuscle(w.rows, library).map(([m]) => m);
                const want = { Chest: ['chest'], Back: ['back'], Shoulders: ['shoulders'], Arms: ['biceps', 'triceps'], Legs: ['quads', 'hamstrings'], Glutes: ['glutes'], Core: ['core'], 'Full body': ['quads'] }[part];
                expect(muscles.some(m => want.includes(m)), `${part}: ${l.key} ${w.name} ${g}`).toBe(true);
            }
        }
    });
});

it('easy, medium and hard are different workouts', () => {
    for (const k of KINDS.filter(x => x.lead < 2)) {
        const [e, m, h] = LEVELS.map(l => make(k.id, l.key));
        expect(names(e), k.id).not.toEqual(names(m));
        expect(names(m), k.id).not.toEqual(names(h));
    }
    expect(names(make('legs', 'hard'))[0]).toBe('Barbell Back Squat');
    expect(names(make('legs', 'easy'))[0]).toBe('Leg Press');
});

it('heavy days need a gym, some practice and time', () => {
    expect(make('squatday', 'easy')).toBeNull();
    expect(make('squatday', 'hard', 30)).toBeNull();
    expect(make('squatday', 'hard', 60, 'dumbbells')).toBeNull();
    expect(make('squatday', 'hard').rows[0]).toMatchObject({ name: 'Barbell Back Squat', sets: 5, reps: 5 });
});

it('a time that can\'t be filled gives the longest shorter one', () => {
    const long = make('shoulders', 'easy', 60);
    expect(long.minutes).toBeLessThan(60);
    expect(long.minutes).toBeGreaterThanOrEqual(20);
});

it('leaves out what hurts, and what the gym may not have', () => {
    const w = make('legs', 'hard', 45, 'gym', { avoid: { names: ['Barbell Back Squat'], joints: [] } });
    expect(names(w)).not.toContain('Barbell Back Squat');
    const unsure = pools.gym.filter(o => o.unsure).map(o => o.name);
    expect(unsure).toContain('Ab Wheel Rollout');
    expect(names(make('core', 'hard', 30, 'gym', { avoid: { names: [], joints: [], sure: true } })).filter(n => unsure.includes(n))).toEqual([]);
});

it('uses the machine they know', () => {
    const doc = (id, name) => ({ id, name, locations: ['Gym'], equipmentType: 'Machine', exerciseTypes: ['Leg Press'] });
    const pool = buildPool({
        library, location: 'Gym', level: 'full', equipment: [doc('a', 'Alpha Leg Press'), doc('b', 'Beta Leg Press')],
        workouts: [{ date: '2026-12-01', completedAt: 'x', exercises: { exercise_0: { name: 'Leg Press', equipment: 'Beta Leg Press', sets: [{ reps: 10, weight: 100, completed: true }] } } }],
    });
    expect(readyWorkout('legs', { level: 'easy', minutes: 45, gear: 'gym', pool }).rows[0]).toMatchObject({ name: 'Leg Press', equipment: 'Beta Leg Press', equipmentId: 'b' });
});

it('a plank is held, not counted', () => {
    const plank = all.flatMap(x => x.w.rows).find(r => r.name === 'Plank');
    expect(plank).toMatchObject({ reps: 1, progression: 'hold' });
});

describe('with the days around it', () => {
    const back = make('back').rows;
    const legs = make('legs').rows;
    it('says what was trained yesterday or today, and what is coming tomorrow', () => {
        expect(fitsWeek(back, { yesterday: back, library })).toEqual({ bad: 2, line: 'You trained back yesterday' });
        expect(fitsWeek(back, { today: back, library }).line).toBe('You trained back today');
        expect(fitsWeek(legs, { tomorrow: legs, library })).toEqual({ bad: 1, line: 'You have legs tomorrow' });
        expect(fitsWeek(legs, { yesterday: back, library })).toEqual({ bad: 0, line: '' });
    });
    it('puts what suits today first, but a chosen body part keeps its own order', () => {
        const at = { level: 'medium', minutes: 45, gear: 'gym', pool: pools.gym, library, days: { yesterday: back, tomorrow: legs } };
        const order = readyList(at).map(w => w.fit.bad);
        expect(order).toEqual([...order].sort());
        expect(order[0]).toBe(0);
        expect(readyList({ ...at, part: 'Back' })[0]).toMatchObject({ name: 'Back', fit: { bad: 2 } });
    });
    it('reads a logged workout, without warm-ups and unticked sets', () => {
        const w = { exerciseNames: { exercise_0: 'Lat Pulldown' }, exercises: { exercise_0: { sets: [{ type: 'warmup', completed: true }, { completed: true }, { completed: false }] }, exercise_1: { sets: [] } } };
        expect(loggedRows(w)).toEqual([{ name: 'Lat Pulldown', sets: 1 }]);
    });
});

it('its full name never matches a workout they have', () => {
    expect(fullName({ name: 'Chest and triceps', level: 'easy' })).toBe('Easy chest and triceps');
    expect(fullName({ name: 'Push', level: 'hard', rows: [{ name: 'Chest Dip' }] }, ['Push', 'hard push'])).toBe('Hard push with Chest Dip');
});

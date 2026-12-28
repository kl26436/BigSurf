// The app can only rotate to, or build a plan from, what the library holds.
// These tests fail when a movement runs out of choices at some kind of gym.
import { describe, it, expect } from 'vitest';
import seed from '../../data/exercises.json';
import { PATTERNS, inferPattern } from '../../js/core/features/movement-patterns.js';
import { GENERIC_EXERCISES, EQUIPMENT_LEVELS } from '../../js/core/features/gym-profile.js';
import { buildPool, isCompound } from '../../js/core/features/exercise-pool.js';
import { findInLibrary } from '../../js/core/features/exercise-taxonomy.js';
import { NAME_MOVES } from '../../scripts/lib/exercise-name-moves.mjs';

const JOINTS = ['shoulder', 'elbow', 'wrist', 'lower back', 'knee', 'hip'];
const SETUPS = ['rack', 'bench', 'bar', 'dip bars', 'ball', 'ab wheel', 'special machine', 'landmine', 'kettlebell', 'band', 'trap bar'];
const lifts = seed.filter(e => e.pattern !== 'cardio');

describe('every built-in exercise is labelled', () => {
    it('has a movement the name agrees with, a difficulty and joints', () => {
        const names = new Set();
        for (const e of lifts) {
            expect(PATTERNS, e.name).toContain(e.pattern);
            expect([1, 2, 3], e.name).toContain(e.learn);
            for (const j of e.joints) expect(JOINTS, e.name).toContain(j);
            if (e.setup) expect(SETUPS, e.name).toContain(e.setup);
            expect(names.has(e.name.toLowerCase()), e.name).toBe(false);
            names.add(e.name.toLowerCase());
        }
    });

    it('template rows carry only a name, so the name alone gives the same movement', () => {
        const wrong = lifts.filter(e => inferPattern({ name: e.name }) !== e.pattern).map(e => `${e.name}: ${inferPattern({ name: e.name })} not ${e.pattern}`);
        expect(wrong).toEqual([]);
    });

    it('and the same kind of exercise, press or raise', () => {
        const wrong = lifts.filter(e => isCompound({ name: e.name, pattern: e.pattern }) !== isCompound(e)).map(e => e.name);
        expect(wrong).toEqual([]);
    });
});

describe('every generic name the plan can use is a real library exercise', () => {
    it('for each movement and implement', () => {
        const have = new Set(seed.map(e => e.name));
        const missing = Object.values(GENERIC_EXERCISES).flatMap(o => Object.values(o)).filter(n => !have.has(n));
        expect(missing).toEqual([]);
    });
});

describe('gear most gyms lack is never assumed', () => {
    const RARE = seed.filter(e => ['special machine', 'landmine', 'kettlebell'].includes(e.setup)).map(e => e.name);
    it('is not offered at a gym nobody has mapped', () => {
        expect(RARE).toEqual(expect.arrayContaining(['Belt Squat Machine', 'Landmine Press', 'Kettlebell Swing']));
        for (const level of EQUIPMENT_LEVELS) {
            const names = buildPool({ library: seed, level }).map(o => o.name);
            expect(names.filter(n => RARE.includes(n)), level).toEqual([]);
        }
    });
    it('is offered where the machine is saved, or once they have done it', () => {
        const belt = { id: 'b', name: 'Pit Shark Belt Squat', exerciseTypes: ['Belt Squat Machine'], locations: ['Gym'] };
        expect(buildPool({ library: seed, level: 'full', location: 'Gym', equipment: [belt] }).find(o => o.name === 'Belt Squat Machine')).toMatchObject({ equipment: 'Pit Shark Belt Squat' });
        const swung = { date: '2026-12-01', completedAt: '2026-12-01', exerciseNames: { exercise_0: 'Kettlebell Swing' }, exercises: { exercise_0: { name: 'Kettlebell Swing', sets: [{ reps: 15, weight: 53, completed: true }] } } };
        expect(buildPool({ library: seed, level: 'full', workouts: [swung] }).map(o => o.name)).toContain('Kettlebell Swing');
    });
});

describe('other names', () => {
    it('never repeat, and never hide a real exercise', () => {
        const real = new Set(seed.map(e => e.name.toLowerCase()));
        const others = seed.flatMap(e => e.aka || []).map(n => n.toLowerCase());
        expect(others.filter(n => real.has(n))).toEqual([]);
        expect(new Set(others).size).toBe(others.length);
    });
    it('a dropped name still finds its exercise', () => {
        for (const [from, to] of [['Standing Calf Raise Machine', 'Calf Raise Machine'], ...Object.entries(NAME_MOVES)]) {
            expect(seed.some(e => e.name === from), from).toBe(false);
            expect(findInLibrary(from, seed)?.name).toBe(to);
        }
    });
    it('a machine linked to a dropped name still gives one option, under the kept name', () => {
        const doc = { id: 'c', name: 'Matrix Chest Press', exerciseTypes: ['Converging Chest Press', 'Seated Chest Press'], locations: ['Gym'] };
        const here = buildPool({ library: seed, level: 'full', location: 'Gym', equipment: [doc] }).filter(o => o.equipment === 'Matrix Chest Press');
        expect(here.map(o => o.name)).toEqual(['Seated Chest Press']);
    });
});

// The usual exercises have to be enough by themselves. The less common ones (`extra`) are for variety.
const usual = seed.filter(e => !e.extra);
describe('enough choices to rotate', () => {
    // [movement, compound, at least this many at full/standard, hotel, home]
    const NEEDS = [
        ['horizontal-push', true, 6, 4, 3], ['horizontal-push', false, 3, 3, 0],
        ['vertical-push', true, 4, 3, 3], ['horizontal-pull', true, 5, 4, 2], ['vertical-pull', true, 4, 3, 0],
        ['knee-dominant', true, 6, 4, 4], ['knee-dominant', false, 1, 1, 0],
        ['knee-flexion', false, 4, 4, 2], ['hip-dominant', true, 5, 4, 4],
        ['calf', false, 4, 4, 2], ['lateral-delt', false, 3, 3, 2], ['rear-delt', false, 3, 3, 2],
        ['elbow-flex', false, 5, 4, 3], ['elbow-ext', false, 5, 4, 3],
        ['trunk-flex', false, 3, 3, 2], ['anti-extension', false, 3, 2, 2], ['anti-rotation', false, 3, 3, 2],
    ];
    it.each(NEEDS)('%s, compound %s', (pattern, compound, big, hotel, home) => {
        const need = { full: big, standard: big, hotel, home };
        for (const level of EQUIPMENT_LEVELS) {
            const names = buildPool({ library: usual, level }).filter(o => o.pattern === pattern && o.compound === compound).map(o => o.name);
            expect(names.length, `${level}: ${names.join(', ')}`).toBeGreaterThanOrEqual(need[level]);
        }
    });

    it('someone new has at least two easy choices for every basic movement', () => {
        for (const level of EQUIPMENT_LEVELS) {
            const pool = buildPool({ library: usual, level }).filter(o => o.learn === 1);
            for (const p of ['horizontal-push', 'vertical-push', 'horizontal-pull', 'knee-dominant', 'hip-dominant']) {
                expect(pool.filter(o => o.pattern === p && o.compound).length, `${level} ${p}`).toBeGreaterThanOrEqual(level === 'home' && p === 'horizontal-pull' ? 1 : 2);
            }
        }
    });
});

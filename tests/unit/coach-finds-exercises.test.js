// How the coach looks up another exercise or a short extra, through its own tools.
import { describe, it, expect } from 'vitest';
import { makeToolExecutors, liveToolDefinitions, TOOL_DEFINITIONS } from '../../functions/coach-tools.js';
import { loadPlanData } from '../../functions/plan-roll.js';
import { poolFor } from '../../functions/plan-pool.js';
import { planChanges } from '../../js/core/features/exercise-clock.js';
import { SUN, day, user, push } from '../fixtures/plan-user.js';

const tools = (u) => makeToolExecutors({ db: { collection: () => ({ doc: () => u.ref }) }, userId: 'u1', unit: 'lbs', today: SUN });
const did = (name, n) => ({ date: day(n), completedAt: `${day(n)}T18:00:00Z`, location: 'Gym', exercises: { exercise_0: { name, sets: [{ reps: 12, weight: 10 }] } } });
const worn = Object.fromEntries(['Dumbbell Lateral Raise', 'Lateral Raise Machine', 'Leaning Dumbbell Lateral Raise'].map((n, i) => [`x${i}`, did(n, 10 + i)]));

describe('get_rotation_candidates', () => {
    it('agrees with the weekly changes', async () => {
        const u = user();
        const data = await loadPlanData(u.ref, { today: SUN });
        const weekly = planChanges({ templates: [{ id: 'push', ...push }], workouts: data.workouts, library: data.library, today: SUN, pool: poolFor(data, { today: SUN }).pool }).changes;
        expect(weekly.length).toBeGreaterThan(0);
        const first = weekly[0];
        expect((await tools(u).get_rotation_candidates({ exercise: first.from })).candidates[0].name).toBe(first.to);
    });
    it('reaches a less common one when the usual ones have had a turn, and says what it’s like', async () => {
        const out = await tools(user({ workouts: worn })).get_rotation_candidates({ exercise: 'Cable Lateral Raise' });
        expect(out.candidates[0]).toMatchObject({ lessCommon: true, closeTo: expect.any(String), reason: 'never done' });
    });
    it('leaves out what hurt, and never gives a main lift a less common stand-in', async () => {
        const u = user({ plan: { avoid: { names: ['Dumbbell Lateral Raise'], joints: [] } } });
        expect((await tools(u).get_rotation_candidates({ exercise: 'Cable Lateral Raise', limit: 10 })).candidates.map(c => c.name)).not.toContain('Dumbbell Lateral Raise');
        expect((await tools(user()).get_rotation_candidates({ exercise: 'Flat Barbell Bench Press', limit: 10 })).candidates.some(c => c.lessCommon)).toBe(false);
    });
});

describe('get_add_ons', () => {
    it('reads the workout in progress and says why', async () => {
        const live = { date: SUN, location: 'Gym', exerciseNames: { exercise_0: 'Calf Raise Machine', exercise_1: 'Concentration Curl' }, exercises: {} };
        const out = await tools(user({ workouts: { live } })).get_add_ons({});
        expect(out.addOns).toHaveLength(3);
        expect(out.addOns.map(o => o.name)).not.toContain('Calf Raise Machine');
        for (const o of out.addOns) expect(o).toMatchObject({ sets: 2, for: expect.any(String), why: expect.any(String) });
    });
    it('one area when they name it; nothing on a lighter day or after two, with the reason', async () => {
        expect((await tools(user()).get_add_ons({ area: 'grip' })).addOns.every(o => o.for === 'grip')).toBe(true);
        expect((await tools(user()).get_add_ons({ area: 'ears' })).error.code).toBe('invalid_input');
        expect(await tools(user()).get_add_ons({ added: 2 })).toMatchObject({ addOns: [], note: expect.stringMatching(/That’s enough/) });
        const lighter = { date: SUN, location: 'Gym', sessionIntent: { mode: 'deload' }, exerciseNames: {}, exercises: {} };
        expect(await tools(user({ workouts: { lighter } })).get_add_ons({})).toMatchObject({ addOns: [], note: expect.stringMatching(/lighter day/) });
    });
});

describe('what the coach is sent', () => {
    it('list_exercises counts the less common ones and lists them only when asked', async () => {
        const all = await tools(user()).list_exercises({});
        expect(all.lessCommonLeftOut).toBeGreaterThan(80);
        expect(JSON.stringify(all)).not.toMatch(/lessCommon":true/);
        const some = await tools(user()).list_exercises({ lessCommon: true, bodyPart: 'Shoulders' });
        expect(some.byBodyPart.Shoulders.filter(e => e.lessCommon).every(e => e.closeTo)).toBe(true);
        const mine = await tools(user({ workouts: { z: did('Zottman Curl', 9) } })).list_exercises({ bodyPart: 'Arms' });
        expect(mine.byBodyPart.Arms.find(e => e.name === 'Zottman Curl').lessCommon).toBeUndefined();
    });
    it('both look-ups work in the middle of a workout, and only read', () => {
        const live = liveToolDefinitions().map(t => t.name);
        expect(live).toEqual(expect.arrayContaining(['get_rotation_candidates', 'get_add_ons']));
        expect(TOOL_DEFINITIONS.find(t => t.name === 'get_add_ons').description).toMatch(/nothing written/);
    });
});

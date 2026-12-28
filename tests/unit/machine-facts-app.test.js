// What the app and the coach do with the facts scripts/load-machine-facts.mjs
// saves on a machine: `uses`, `startingWeight` and `weightStep`.

import { describe, it, expect } from 'vitest';
import { patternsForEquipment } from '../../js/core/features/movement-patterns.js';
import { rankRotationCandidates } from '../../js/core/features/exercise-rotation.js';
import { weightIncrement } from '../../js/core/features/progression.js';
import { loadabilityGuard } from '../../js/core/features/coach-guards.js';
import { makeToolExecutors } from '../../functions/coach-tools.js';

const use = (exercise, pattern, extra = {}) => ({ exercise, pattern, basis: 'published', ...extra });
const legPress = {
    name: 'Angled Leg Press', pattern: 'knee-dominant', exerciseTypes: ['Seated Row Machine'], locations: ['Gym'],
    uses: [use('Leg Press', 'knee-dominant'), use('Calf Raise Machine', 'calf', { how: 'feet low on the plate' })],
};
const library = [{ name: 'Leg Press', pattern: 'knee-dominant' }, { name: 'Calf Raise Machine', pattern: 'calf' }, { name: 'Seated Calf Raise', pattern: 'calf' }];
const lookup = (n) => library.find(e => e.name === n);

describe('uses: a machine that does more than one movement', () => {
    it('counts for every movement it does, not just its own pattern or its links', () => {
        expect(patternsForEquipment(legPress, lookup)).toEqual(['knee-dominant', 'calf']);
    });

    it('skips a movement it does not recognise and falls back when none is left', () => {
        expect(patternsForEquipment({ ...legPress, uses: [use('Leg Press', 'pressing')] }, lookup)).toEqual(['knee-dominant']);
    });

    it('a calf swap offers the leg press as a calf raise', () => {
        const { candidates } = rankRotationCandidates({ exercise: 'Seated Calf Raise', equipment: [legPress], location: 'Gym', lookup });
        expect(candidates).toMatchObject([{ name: 'Calf Raise Machine', equipment: 'Angled Leg Press', pattern: 'calf' }]);
    });

    it('never offers an exercise the library does not have', () => {
        const odd = { ...legPress, uses: [use('Donkey Calf Thing', 'calf'), use('Calf Raise Machine', 'calf')] };
        const { candidates } = rankRotationCandidates({ exercise: 'Seated Calf Raise', equipment: [odd], location: 'Gym', lookup });
        expect(candidates.map(c => c.name)).toEqual(['Calf Raise Machine']);
    });
});

describe('weightStep: a stack that moves in its own steps', () => {
    const step = { value: 5, unit: 'kg' };
    const session = (weight, unit, equipment = 'Panatta Crunch') => ({
        date: '2026-10-01', completedAt: '2026-10-01T18:00:00Z', exerciseNames: { exercise_0: 'Crunch' },
        exercises: { exercise_0: { equipment, sets: [{ weight, reps: 10, originalUnit: unit }] } },
    });

    it('is the smallest jump, whatever plates the gym has', () => {
        expect(weightIncrement('kg', [20, 10, 5, 2.5, 1.25], step)).toBe(5);
        expect(weightIncrement('lbs', [45, 25, 10, 5, 2.5], step)).toBe(11);
        expect(weightIncrement('lbs', [45, 25, 10, 5, 2.5], null)).toBe(5);
    });

    it('lets the coach write a weight that stack has, in pounds', () => {
        const args = { workouts: [session(55, 'kg')], exercise: 'Crunch', unit: 'lbs', step, machine: 'Panatta Crunch' };
        for (const weight of [121.3, 132.3, 132, 231.5]) expect(loadabilityGuard({ ...args, weight })).toBeNull();
    });

    it('stops one it does not have, and names the two nearest', () => {
        const args = { workouts: [session(55, 'kg')], exercise: 'Crunch', unit: 'lbs', step, machine: 'Panatta Crunch' };
        expect(loadabilityGuard({ ...args, weight: 126.3 })).toMatch(/moves 5 kg at a time.*121\.3 or 132\.3/);
        expect(loadabilityGuard({ ...args, unit: 'kg', weight: 57.5 })).toMatch(/55 or 60/);
    });

    it("goes by that machine's own sessions, not another machine's", () => {
        const args = { exercise: 'Crunch', unit: 'kg', step, machine: 'Panatta Crunch', weight: 57.5 };
        expect(loadabilityGuard({ ...args, workouts: [session(55, 'kg'), session(57.5, 'kg', 'Other Crunch')] })).toMatch(/55 or 60/);
        expect(loadabilityGuard({ ...args, workouts: [session(57.5, 'kg', 'Other Crunch')] })).toBeNull();
    });
});

// ── The coach's tools ───────────────────────────────────────────────

const U = 'users/u1';
function fakeDb(seed) {
    const docs = new Map(Object.entries(seed));
    let n = 0;
    const snap = (p) => ({ id: p.split('/').pop(), exists: docs.has(p), data: () => docs.get(p) });
    const col = (p, where = [], max = Infinity) => ({
        doc: (id) => ref(`${p}/${id || `auto_${++n}`}`),
        orderBy: () => col(p, where, max), limit: (m) => col(p, where, m),
        where: (f, _op, v) => col(p, [...where, [f, v]], max),
        add: async (d) => { docs.set(`${p}/auto_${++n}`, d); return { id: `auto_${n}` }; },
        get: async () => {
            const list = [...docs.keys()].filter(k => k.startsWith(`${p}/`) && !k.slice(p.length + 1).includes('/')).map(snap)
                .filter(s => where.every(([f, v]) => s.data()[f] === v)).slice(0, max);
            return { docs: list, empty: !list.length, size: list.length };
        },
    });
    const ref = (p) => ({ collection: (c) => col(`${p}/${c}`), get: async () => snap(p), set: async (d) => { docs.set(p, d); }, update: async (d) => { docs.set(p, { ...docs.get(p), ...d }); } });
    return { collection: (c) => col(c) };
}
const executors = (seed, unit = 'lbs') => makeToolExecutors({ db: fakeDb(seed), userId: 'u1', unit, today: '2026-10-25' });

describe('list_equipment', () => {
    const list = async (machine, unit) => {
        const out = await executors({ [`${U}/equipment/a`]: { name: 'M', locations: ['Gym'], equipmentType: 'Plate-Loaded', ...machine } }, unit).list_equipment({});
        return (out.result || out).byLocation.Gym[0];
    };

    it('says what the machine does, how, and what it weighs empty', async () => {
        expect(await list({ uses: legPress.uses, baseWeight: 100, baseWeightUnit: 'lbs', startingWeight: { status: 'published' } }))
            .toMatchObject({ exercises: ['Leg Press', 'Calf Raise Machine (feet low on the plate)'], startingWeight: '100 lbs, published by the maker or a dealer' });
    });

    it('uses the linked exercises until the uses are filled in', async () => {
        expect(await list({ exerciseTypes: ['Leg Press'] })).toMatchObject({ exercises: ['Leg Press'] });
    });

    it("says when an exercise is only a guess from the machine's name", async () => {
        const uses = [use('Leg Press', 'knee-dominant', { basis: 'name' }), use('Calf Raise Machine', 'calf', { basis: 'name', how: 'feet low' }), use('Row', 'horizontal-pull', { basis: 'logged' })];
        expect((await list({ uses })).exercises)
            .toEqual(["Leg Press (a guess from the machine's name)", "Calf Raise Machine (feet low; a guess from the machine's name)", 'Row']);
    });

    it('says a plate-loaded starting weight is unknown, never zero, and says nothing about a stack', async () => {
        expect((await list({ baseWeight: 0 })).startingWeight).toBe('unknown');
        expect(await list({ baseWeight: 0, equipmentType: 'Selectorized' })).not.toHaveProperty('startingWeight');
    });

    it('gives a weighed one as weighed, in the unit the user reads', async () => {
        expect((await list({ baseWeight: 86, baseWeightUnit: 'lbs', startingWeight: { status: 'measured' } }, 'kg')).startingWeight).toBe('39 kg, weighed');
        expect((await list({ baseWeight: 45, baseWeightUnit: 'lbs' })).startingWeight).toBe('45 lbs');
    });

    it('gives the weight step and the saved seat settings', async () => {
        const m = await list({ equipmentType: 'Selectorized', weightStep: { value: 5, unit: 'kg' }, exerciseSettings: { Crunch: [{ label: 'Seat', value: '4' }] } });
        expect(m.weightStep).toBe('5 kg');
        expect(m.settings).toEqual({ Crunch: 'Seat 4' });
    });
});

describe('a weight the coach writes', () => {
    const seed = {
        [`${U}/equipment/a`]: { name: 'Panatta Crunch', equipmentType: 'Selectorized', locations: ['Gym'], weightStep: { value: 5, unit: 'kg' } },
        [`${U}/workouts/w1`]: {
            date: '2026-10-20', completedAt: '2026-10-20T18:00:00Z', location: 'Gym', exerciseNames: { exercise_0: 'Crunch' },
            exercises: { exercise_0: { equipment: 'Panatta Crunch', sets: [{ weight: 55, reps: 10, originalUnit: 'kg' }] } },
        },
        [`${U}/workouts/live`]: { date: '2026-10-25', location: 'Gym', exerciseNames: { exercise_0: 'Crunch' }, exercises: { exercise_0: { equipment: 'Panatta Crunch', sets: [] } } },
    };

    it('is checked against the stack it is for, in a saved workout', async () => {
        const make = (weight) => executors(seed).create_workout_template({ name: 'Core day', category: 'Core', exercises: [{ name: 'Crunch', equipment: 'Panatta Crunch', sets: 3, reps: 10, weight }] });
        expect(JSON.stringify(await make(126.3))).toMatch(/moves 5 kg at a time/);
        expect(JSON.stringify(await make(132.3))).not.toMatch(/at a time/);
    });

    it('is checked against the machine in use, during a workout', async () => {
        const check = (weight) => executors(seed).checkProposal('propose_next_target', { exercise: 'Crunch', weight, reps: 10 });
        expect(JSON.stringify(await check(126.3))).toMatch(/moves 5 kg at a time/);
        expect(JSON.stringify(await check(121.3))).not.toMatch(/at a time/);
    });
});

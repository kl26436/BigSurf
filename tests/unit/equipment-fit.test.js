// Right machine for the exercise? Weight in the usual range? Both ask only
// when both sides are known.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { kindOf, kindWanted, fitProblem, weightProblem, digitProblem, setProblem, repsProblem } from '../../js/core/features/equipment-fit.js';

const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
const doc = (name, equipmentType, extra = {}) => ({ id: name, name, equipmentType, ...extra });
const uses = (...list) => ({ uses: list.map(([exercise, pattern]) => ({ exercise, pattern })) });
const fit = (exercise, d) => fitProblem({ exercise, doc: d, library });

const barbell = doc('Barbell', 'Barbell');
const legExt = doc('Test — Leg Extension', 'Plate-Loaded', uses(['Leg Extension', 'knee-dominant']));
const legPress = doc('Test — Leg Press', 'Plate-Loaded', uses(['Leg Press', 'knee-dominant'], ['Leg Press Calf Raise', 'calf']));

describe('kind', () => {
    it('reads the gear', () => {
        expect(kindOf(barbell)).toBe('Barbell');
        expect(kindOf(doc('Dumbell', 'Other'))).toBe('Dumbbell');
        expect(kindOf(doc('Racks — Smith Machine (Vertical)', 'Plate-Loaded'))).toBe('Smith');
        expect(kindOf(doc('Row', 'Selectorized'))).toBe('Machine');
        expect(kindOf(doc('Olympic Military Bench', 'Rack'))).toBeNull();
        expect(kindOf({ ...barbell, kind: 'Smith' })).toBe('Smith');
    });
    it('reads what an exercise needs from its name', () => {
        expect(kindWanted('Upright Row (EZ Bar)', library)).toBe('Barbell');
        expect(kindWanted('Smith Machine Squat', library)).toBe('Smith');
        expect(kindWanted('Seated Chest Press', library)).toBe('Machine');
        expect(kindWanted('Bicep Curls', [{ name: 'Bicep Curls', equipmentType: 'Barbell' }])).toBeNull();
    });
});

describe('fitProblem', () => {
    it('asks about the wrong gear', () => {
        expect(fit('Incline Dumbbell Press', barbell)).toEqual({ why: 'kind', wants: 'Dumbbell', does: ['Barbell'] });
        expect(fit('Seated Chest Press', barbell)?.why).toBe('kind');
        expect(fit('Smith Machine Bench Press', doc('Test — Chest Press', 'Plate-Loaded'))?.wants).toBe('Smith');
    });
    it('asks about the wrong machine, leg extension and leg press included', () => {
        expect(fit('Leg Press', legExt)).toEqual({ why: 'movement', wants: null, does: ['Leg Extension'] });
        expect(fit('Leg Extension', legPress)?.why).toBe('movement');
        expect(fit('Seated Chest Press', doc('Test — Row', 'Selectorized', uses(['Seated Row Machine', 'horizontal-pull'])))?.why).toBe('movement');
    });
    it('never questions what the machine list itself says the machine is for, by exact name', () => {
        const twoInOne = doc('Test — Chest Press / Seated Row', 'Plate-Loaded', { pattern: 'horizontal-pull' });
        expect(fit('Seated Chest Press', twoInOne)?.why).toBe('movement');
        const listed = { ...twoInOne, listedFor: ['Seated Chest Press'] };
        expect(fit('seated chest press', listed)).toBeNull();
        expect(fit('Leg Extension', listed)?.why).toBe('movement');
    });
    it('stays quiet when it fits', () => {
        expect(fit('Leg Press Calf Raise', legPress)).toBeNull();
        const plain = doc('Test — Linear Leg Press', 'Plate-Loaded', uses(['Leg Press', 'knee-dominant']));
        expect(fit('Leg Press Calf Raise', plain)).toBeNull();
        expect(fit('Calf Raise Machine', plain)).not.toBeNull();
        expect(fit('Hack Squat Machine', legPress)).toBeNull();
        expect(fit('Barbell Back Squat', barbell)).toBeNull();
        expect(fit('Cable Rows', doc('Test — Seated Row', 'Selectorized', uses(['Seated Row Machine', 'horizontal-pull'])))).toBeNull();
        expect(fit('Standing Multi Flight', doc('Test — Standing Multi Flight', 'Selectorized', uses(['Pec Deck', 'horizontal-push'])))).toBeNull();
    });
    it('stays quiet when either side is unknown', () => {
        expect(fit('My Thing', legPress)).toBeNull();
        expect(fit('Leg Press', doc('Gymleco', 'Selectorized'))).toBeNull();
        expect(fit('Leg Press', null)).toBeNull();
    });
    it("a link made by picking it is no proof; saying it's right is", () => {
        expect(fit('Leg Press', { ...legExt, exerciseTypes: ['Leg Press'] })).not.toBeNull();
        expect(fit('Leg Press', { ...legExt, confirmedFor: ['leg press'] })).toBeNull();
    });
});

describe('weightProblem', () => {
    const s = (weight, extra = {}) => ({ weight, reps: 8, originalUnit: 'lbs', ...extra });
    const sessions = Array.from({ length: 6 }, () => ({ sets: [s(90, { type: 'warmup' }), s(200)] }));
    const check = (set, today = [], h = sessions) => weightProblem({ set, sessions: h, today });
    it('asks about far more than your best', () => {
        expect(check(s(285))).toEqual({ why: 'heavy', weight: 285, usual: 200, unit: 'lbs' });
        expect(check(s(280))).toBeNull();
    });
    it('compares in the unit of the set', () => {
        expect(check(s(200, { originalUnit: 'kg' }))).toMatchObject({ why: 'heavy', usual: 90.7, unit: 'kg' });
        expect(check(s(90, { originalUnit: 'kg' }))).toBeNull();
    });
    it('low only counts after something much heavier today', () => {
        expect(check(s(20))).toBeNull();
        expect(check(s(20), [s(200)])).toMatchObject({ why: 'light', usual: 200 });
        expect(check(s(20, { type: 'dropset' }), [s(200)])).toBeNull();
        expect(check(s(100), [s(200)])).toBeNull();
    });
    it('small numbers may jump, and a new machine gets no question', () => {
        expect(check(s(33), [], sessions.map(() => ({ sets: [s(22)] })))).toBeNull();
        expect(check(s(500), [], sessions.slice(0, 4))).toBeNull();
        expect(check(s(500, { isBodyweight: true }))).toBeNull();
    });
});

describe('reps far from usual', () => {
    const sets = (...reps) => reps.map((r) => ({ reps: r }));
    it('asks about 70 after tens', () => {
        expect(repsProblem({ set: { reps: 70 }, today: sets(10, 10) })).toEqual({ why: 'reps', reps: 70, usual: 10 });
        expect(repsProblem({ set: { reps: '100' }, sessions: [{ sets: sets('12', '10') }] })).toMatchObject({ reps: 100, usual: 12 });
    });
    it('is silent about long sets, a first set, and few reps', () => {
        expect(repsProblem({ set: { reps: 50 }, sessions: [{ sets: sets(40, 30) }] })).toBeNull();
        expect(repsProblem({ set: { reps: 20 }, today: sets(6, 6) })).toBeNull();
        expect(repsProblem({ set: { reps: 60 }, today: sets(10) })).toBeNull();
        expect(repsProblem({ set: { reps: 2 }, today: sets(10, 10) })).toBeNull();
    });
});

describe('digitProblem', () => {
    const s = (weight, extra = {}) => ({ weight, reps: 10, originalUnit: 'lbs', completed: true, ...extra });
    const after = (weight, today, sessions = [], extra = {}) => digitProblem({ set: s(weight, extra), today: today.map(w => s(w)), sessions: sessions.map(l => ({ sets: l.map(w => s(w)) })) });

    it('a digit left out, the first time on a machine: 85 then 15 is 115', () => {
        expect(after(15, [85])).toEqual({ why: 'light', slip: true, weight: 15, usual: 85, unit: 'lbs', meant: 115, justNow: true });
        expect(after(95, [195])?.meant).toBe(195);
        expect(after(8, [80, 85])?.meant).toBe(85);
        expect(after(5, [22.5], [], { originalUnit: 'kg' })?.meant ?? null).toBeNull();
    });
    it('a digit too many, or a lost point: 850 is 85, 275 is 27.5', () => {
        expect(after(850, [85])).toMatchObject({ why: 'heavy', meant: 85, justNow: true });
        expect(after(1115, [100])?.meant).toBe(115);
        expect(after(275, [27.5])?.meant).toBe(27.5);
        expect(after(850, [], [[80, 85]])).toMatchObject({ meant: 85, justNow: false });
    });
    it('offers a weight they have used before a rounder guess', () => {
        expect(after(15, [85], [[95, 105]])?.meant).toBe(105);
    });
    it('compares the plates: the machine weight would hide it', () => {
        const plates = (w) => s(w + 75, { _plateWeight: w, _equipBaseWeight: 75 });
        expect(digitProblem({ set: plates(15), today: [plates(85)] })).toMatchObject({ weight: 15, meant: 115 });
    });
    it('leaves ordinary sets alone', () => {
        for (const [w, today] of [[45, []], [15, []], [135, [45]], [90, [180]], [50, [90]], [40, [100]], [20, [40]], [115, [85]], [10, [25]]]) expect(after(w, today), `${w} after ${today}`).toBeNull();
        expect(after(15, [85], [], { type: 'warmup' })).toBeNull();
        expect(after(15, [85], [], { type: 'dropset' })).toBeNull();
    });
    it('asks once: the next set at that weight, or right after a slip that stayed, is quiet', () => {
        expect(after(15, [85, 15])).toBeNull();
        expect(after(85, [850], [[80, 85]])).toBeNull();
        expect(setProblem({ set: s(15, { weightOk: true }), today: [s(85)] })).toBeNull();
    });
});

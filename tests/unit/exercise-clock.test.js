import { describe, it, expect } from 'vitest';
import seed from '../../data/exercises.json';
import { buildPool, standIns, isCompound, optionKey, doneIndex } from '../../js/core/features/exercise-pool.js';
import { addDaysTo } from '../../js/core/features/plan-days.js';
import { slotAge, clockOf, planChanges, applyChanges, undoChanges, mainLiftsOf, recentlyOut, leftLately } from '../../js/core/features/exercise-clock.js';

const TODAY = '2026-12-06';
const back = (days) => { const d = new Date(`${TODAY}T12:00:00`); d.setDate(d.getDate() - days); return d.toISOString().slice(0, 10); };
const sets = (weight, reps = 10, n = 3) => Array.from({ length: n }, () => ({ weight, reps, completed: true, originalUnit: 'lbs' }));
/** One workout a week, oldest `weeks` back; weights(i) gives the load at visit i (0 = oldest). */
const weekly = (name, weeks, weights, over = {}) => Array.from({ length: weeks }, (_, i) => ({
    id: `${name}${i}`, date: back((weeks - i) * 7 - 3), completedAt: 'x', templateId: over.templateId || 't', workoutType: 'T',
    exercises: { exercise_1: { name, sets: sets(weights(i)), ...(over.equipment ? { equipment: over.equipment } : {}) } }, exerciseNames: { exercise_1: name },
}));
const row = (name, over = {}) => ({ name, machine: name, sets: 3, reps: 10, weight: 40, ...over });
const flat = () => 40;
const rising = (i) => 40 + i * 5;
const pool = buildPool({ library: seed, level: 'standard' });
const run = (templates, workouts, over = {}) => planChanges({ templates, workouts, pool, library: seed, today: TODAY, ...over });

describe('how long an exercise has been in its place', () => {
    it('reads weeks, visits and whether it is stuck or going up', () => {
        expect(slotAge(row('Cable Bicep Curl'), { workouts: weekly('Cable Bicep Curl', 6, flat), today: TODAY })).toMatchObject({ weeks: 5, visits: 6, stuckVisits: 5, improving: false });
        expect(slotAge(row('Cable Bicep Curl'), { workouts: weekly('Cable Bicep Curl', 6, rising), today: TODAY })).toMatchObject({ stuckVisits: 0, improving: true });
    });
    it('starts again after a six-week break, and from the day it was swapped in', () => {
        const old = weekly('Cable Bicep Curl', 20, flat).filter(w => w.date < back(60) || w.date > back(12));
        expect(slotAge(row('Cable Bicep Curl'), { workouts: old, today: TODAY }).visits).toBe(2);
        expect(slotAge(row('Cable Bicep Curl', { rotatedAt: back(15) }), { workouts: weekly('Cable Bicep Curl', 10, flat), today: TODAY }).visits).toBe(2);
    });
    it('a bodyweight exercise goes up by reps, a light day never counts as stuck', () => {
        const w = weekly('Push-Up', 5, () => 0).map((x, i) => ({ ...x, exercises: { exercise_1: { name: 'Push-Up', sets: sets(0, 8 + i) } } }));
        expect(slotAge(row('Push-Up'), { workouts: w, today: TODAY }).improving).toBe(true);
        const light = weekly('Cable Bicep Curl', 4, rising).concat([{ ...weekly('Cable Bicep Curl', 1, () => 20)[0], date: back(1), isDeload: true }]);
        expect(slotAge(row('Cable Bicep Curl'), { workouts: light, today: TODAY }).stuckVisits).toBe(0);
    });
    it('weights logged in kg and lb compare fairly', () => {
        const w = weekly('Cable Bicep Curl', 5, flat);
        w[4].exercises.exercise_1.sets = [{ weight: 18.1, reps: 10, completed: true, originalUnit: 'kg' }];
        expect(slotAge(row('Cable Bicep Curl'), { workouts: w, today: TODAY }).stuckVisits).toBe(4);
    });
});

describe('training at more than one gym', () => {
    // Seven weeks of the same exercise: five at home, then two away on that gym's machine.
    const trip = (weights = flat) => weekly('Seated Row Machine', 7, weights, { equipment: 'Home Row' }).map((w, i) => (i < 5 ? { ...w, location: 'Home Gym' } : {
        ...w, location: 'Away Gym', exercises: { exercise_1: { ...w.exercises.exercise_1, equipment: 'Away Row' } },
    }));
    it('a trip doesn’t start an exercise again, whichever machine the plan points at', () => {
        for (const equipment of ['Home Row', 'Away Row', null]) {
            expect(slotAge(row('Seated Row Machine', { equipment }), { workouts: trip(), today: TODAY })).toMatchObject({ weeks: 6, visits: 7 });
        }
    });
    it('getting stronger is only read from one machine at a time', () => {
        // The other gym's machine reads heavier: not a new best. Lighter: not a step back.
        const heavier = trip((i) => (i < 5 ? 40 : 90));
        expect(slotAge(row('Seated Row Machine', { equipment: 'Home Row' }), { workouts: heavier, today: TODAY })).toMatchObject({ improving: false, stuckVisits: 4 });
        // Two visits on the machine the plan points at say nothing yet, so the one used most is read.
        expect(slotAge(row('Seated Row Machine', { equipment: 'Away Row' }), { workouts: heavier, today: TODAY })).toMatchObject({ improving: false, stuckVisits: 4 });
        const lighter = trip((i) => (i < 5 ? 40 + i * 5 : 20));
        expect(slotAge(row('Seated Row Machine', { equipment: 'Home Row' }), { workouts: lighter, today: TODAY })).toMatchObject({ improving: true, stuckVisits: 0 });
    });
    it('a machine swap the app made still starts the clock, even for the same exercise', () => {
        expect(slotAge(row('Seated Row Machine', { equipment: 'Away Row', rotatedAt: back(12) }), { workouts: trip(), today: TODAY }).visits).toBe(2);
    });
    it('leaving an exercise out at another gym isn’t skipping it', () => {
        const t = { id: 't', name: 'T', exercises: [row('Barbell Curl'), row('Plank')] };
        const first = { ...weekly('Plank', 1, () => 0)[0], date: back(39), location: 'Home Gym' };
        const without = (where) => weekly('Barbell Curl', 5, flat).map((w, i) => ({ ...w, location: i < 3 ? 'Home Gym' : where }));
        expect(slotAge(row('Plank'), { workouts: [first, ...without('Away Gym')], today: TODAY, template: t }).skipped).toBe(3);
        expect(slotAge(row('Plank'), { workouts: [first, ...without('Home Gym')], today: TODAY, template: t }).skipped).toBe(5);
    });
});

describe('when an exercise is due', () => {
    const due = (weeks, weights, over = {}) => clockOf(row('Cable Bicep Curl', over.row), { workouts: weekly('Cable Bicep Curl', weeks, weights), today: TODAY, ...over });
    it('smaller lifts: stuck after four weeks, on time after six, left alone while going up', () => {
        expect(due(4, flat).due).toBe(false);
        expect(due(5, flat)).toMatchObject({ due: true, code: 'stuck' });
        expect(due(8, rising)).toMatchObject({ due: false, code: 'improving' });
        expect(due(14, rising)).toMatchObject({ due: true, code: 'time' });
        expect(due(30, rising, { main: true }).due).toBe(false);
        expect(due(8, (i) => 40 - i)).toMatchObject({ due: true, code: 'stuck' });
    });
    it('main lifts wait twelve weeks, and never change under "Keep steady"', () => {
        expect(due(8, flat, { main: true }).due).toBe(false);
        expect(due(13, flat, { main: true })).toMatchObject({ due: true, code: 'stuck' });
        expect(due(30, flat, { main: true, variety: 'steady' })).toMatchObject({ due: false, code: 'steady' });
    });
    it('what they asked for beats everything; keep holds it', () => {
        expect(due(1, flat, { row: { change: 'asked' } })).toMatchObject({ due: true, why: 'you asked for a change' });
        expect(due(1, flat, { row: { change: 'hurts', keep: true } }).code).toBe('hurts');
        expect(due(20, flat, { row: { keep: true } }).code).toBe('kept');
    });
    it('two that take turns get twice as long', () => {
        expect(due(7, flat, { row: { alternates: [{ name: 'Barbell Curl' }] } }).due).toBe(false);
    });
    it('skipped three times running', () => {
        const t = { id: 't', name: 'T', exercises: [row('Barbell Curl'), row('Plank')] };
        const done = { ...weekly('Barbell Curl', 1, flat)[0], date: back(40) }; done.exercises = { ...done.exercises, exercise_2: { name: 'Plank', sets: sets(0, 1) } };
        expect(clockOf(row('Plank'), { workouts: [done, ...weekly('Barbell Curl', 3, flat)], today: TODAY, template: t })).toMatchObject({ due: true, code: 'skipped' });
        // Added last week: the workouts before that didn’t skip it.
        expect(clockOf(row('Plank'), { workouts: weekly('Barbell Curl', 9, flat), today: TODAY, template: t }).due).toBe(false);
    });
});

describe('what comes in', () => {
    it('is the same movement and the same kind of exercise', () => {
        for (const e of seed.filter(x => x.pattern !== 'cardio')) {
            for (const o of standIns(row(e.name), pool, { library: seed })) {
                expect(o.pattern, `${e.name} → ${o.name}`).toBe(e.pattern);
                expect(o.compound, `${e.name} → ${o.name}`).toBe(isCompound(e));
                expect(o.name).not.toBe(e.name);
            }
        }
    });
    it('a biceps curl never becomes a forearm curl, a side raise never a front raise', () => {
        const p = buildPool({ library: [...seed, { name: 'Wrist Curl', equipmentType: 'Dumbbell', pattern: 'elbow-flex' }], level: 'standard' });
        expect(standIns(row('Cable Bicep Curl'), p, { library: seed }).map(o => o.name)).not.toContain('Wrist Curl');
        expect(standIns(row('Dumbbell Lateral Raise'), p, { library: seed }).map(o => o.name)).not.toContain('Dumbbell Front Raise');
    });
    it('the same exercise on a different machine counts as a change, but not for a main lift', () => {
        const equipment = [
            { id: 'a', name: 'Cybex Leg Extension', locations: ['Gym'], exerciseTypes: ['Leg Extension'] },
            { id: 'b', name: 'Atlantis Leg Extension', locations: ['Gym'], exerciseTypes: ['Leg Extension'] },
        ];
        const p = buildPool({ library: seed, equipment, location: 'Gym', level: 'full' });
        const r = row('Leg Extension', { equipment: 'Cybex Leg Extension' });
        expect(standIns(r, p, { library: seed })[0]).toMatchObject({ name: 'Leg Extension', equipment: 'Atlantis Leg Extension' });
        expect(standIns(r, p, { library: seed, newExercise: true }).map(o => o.name)).not.toContain('Leg Extension');
    });
    it('a main lift hands over to a close relative', () => {
        const first = (n) => standIns(row(n), pool, { library: seed, newExercise: 'main' })[0].name;
        expect(first('Flat Barbell Bench Press')).toBe('Dumbbell Bench Press');
        expect(isCompound({ name: first('Lat Pulldown') })).toBe(true);
        expect(standIns(row('Barbell Back Squat'), pool, { library: seed, newExercise: 'main' }).map(o => o.name)).not.toContain('Walking Lunge');
    });
    it('ranks by the log, not by the date a machine was added', () => {
        const equipment = [
            { id: 'a', name: 'Old Curl', locations: ['Gym'], exerciseTypes: ['Preacher Curl Machine'], lastUsed: '2026-01-01' },
            { id: 'b', name: 'New Curl', locations: ['Gym'], exerciseTypes: ['Cable Bicep Curl'], lastUsed: TODAY },
        ];
        const p = buildPool({ library: seed, equipment, location: 'Gym', workouts: weekly('Preacher Curl Machine', 2, flat, { equipment: 'Old Curl' }) });
        const names = standIns(row('Barbell Curl'), p, { library: seed, today: TODAY }).map(o => o.equipment);
        expect(names.indexOf('New Curl')).toBe(0);
        expect(names.indexOf('Old Curl')).toBeGreaterThan(0);
    });
    it('keeps to what they can do: avoided exercises, sore joints and hard ones stay out', () => {
        const names = (o) => standIns(row('Lat Pulldown'), pool, { library: seed, ...o }).map(x => x.name);
        expect(names({})).toContain('Pull-Up');
        expect(names({ maxLearn: 2 })).not.toContain('Pull-Up');
        expect(names({ avoid: { names: ['Close-Grip Lat Pulldown'], joints: ['shoulder'] } })).not.toContain('Assisted Pull-Up Machine');
    });
});

describe("a week's changes", () => {
    const names = ['Flat Barbell Bench Press', 'Shoulder Press Machine', 'Cable Chest Fly', 'Cable Lateral Raise', 'Triceps Pushdown', 'Cable Overhead Triceps Extension'];
    const push = { id: 't', name: 'T', exercises: names.map((n, i) => row(n, i === 0 ? { role: 'primary' } : {})) };
    const log = Array.from({ length: 14 }, (_, i) => ({
        id: `w${i}`, date: back((14 - i) * 7 - 3), completedAt: 'x', templateId: 't', workoutType: 'T',
        exercises: Object.fromEntries(names.map((n, k) => [`exercise_${k + 1}`, { name: n, sets: sets(50) }])), exerciseNames: Object.fromEntries(names.map((n, k) => [`exercise_${k + 1}`, n])),
    }));
    it('at most a third of a workout, never the main lift mid-run', () => {
        const { changes, mains } = run([push], log);
        expect(mains).toEqual(['Flat Barbell Bench Press']);
        expect(changes).toHaveLength(2);
        expect(changes.some(c => c.main)).toBe(false);
    });
    it('a main lift changes only at the start of a new run, one at a time', () => {
        const { changes } = run([push], log, { mainsMayChange: true });
        expect(changes.filter(c => c.main)).toHaveLength(1);
    });
    it('second in the workout is no longer enough to lock it', () => {
        const slots = run([push], log).slots;
        expect(slots[1]).toMatchObject({ name: 'Shoulder Press Machine', main: false, due: true });
    });
    it('never the same exercise in twice, or one already in the plan', () => {
        const pull = { id: 'p', name: 'P', exercises: [row('Triceps Pushdown'), row('Cable Lateral Raise'), row('Dumbbell Lateral Raise')] };
        const { changes } = run([push, pull], log);
        const after = [push, pull].flatMap(t => applyChanges(t.exercises, changes.filter(c => c.templateId === t.id), { today: TODAY }).exercises.map(r => r.name));
        const incoming = changes.map(c => c.to);
        expect(new Set(incoming).size).toBe(incoming.length);
        for (const n of incoming) expect(after.filter(x => x === n)).toHaveLength(1);
    });
    it('only what they asked for when the week is light, a trip, or they are new', () => {
        expect(run([push], log, { onlyAsked: true }).changes).toEqual([]);
        const asked = { ...push, exercises: push.exercises.map((r, i) => (i === 2 ? { ...r, change: 'asked' } : r)) };
        expect(run([asked], log, { onlyAsked: true }).changes.map(c => c.from)).toEqual(['Cable Chest Fly']);
    });
    it('"A lot" pairs smaller lifts up to take turns', () => {
        const { changes } = run([push], log.slice(-3), { variety: 'lots' });
        expect(changes.map(c => c.kind)).toEqual(['turns', 'turns']);
    });
    it('a new exercise starts clean: no old weight, machine or note, and says why', () => {
        const [c] = run([push], log).changes;
        const { exercises } = applyChanges(push.exercises, [c], { today: TODAY });
        const r = exercises[c.index];
        expect(r).toMatchObject({ name: c.to, sets: 3, reps: 10, rotatedFrom: c.from, rotatedAt: TODAY });
        expect(r.weight).toBeUndefined();
        expect(recentlyOut(r, { today: TODAY })).toContain(optionKey(c.from, null));
    });
    it('a row they changed since is left alone', () => {
        const [c] = run([push], log).changes;
        const { exercises, missed } = applyChanges(push.exercises.map((r, i) => (i === c.index ? row('My Own Thing') : r)), [c], { today: TODAY });
        expect(missed).toHaveLength(1);
        expect(exercises[c.index].name).toBe('My Own Thing');
    });
    it('a swapped-out exercise is not handed back for twelve weeks', () => {
        const only = pool.filter(o => o.name === 'Cable Crossover' || o.pattern !== 'horizontal-push');
        const t = { id: 't', name: 'T', exercises: [row('Cable Chest Fly', { change: 'asked', rotatedFrom: 'Cable Crossover', rotatedAt: back(20) })] };
        expect(run([t], [], { pool: only }).changes).toEqual([]);
        expect(run([{ ...t, exercises: [{ ...t.exercises[0], rotatedAt: back(100) }] }], [], { pool: only }).changes).toHaveLength(1);
    });
});

describe('main lifts', () => {
    it('are the ones picked, else the app’s own pick from the plan, four at most', () => {
        const t = { id: 't', name: 'T', exercises: [row('Flat Barbell Bench Press'), row('Lat Pulldown'), row('Leg Press'), row('Cable Rows'), row('Shoulder Press Machine'), row('Barbell Romanian Deadlift')] };
        const w = t.exercises.flatMap(r => weekly(r.name, 4, flat)).concat(weekly('Smith Machine Squat', 12, flat));
        const auto = mainLiftsOf({ templates: [t], workouts: w, today: TODAY });
        expect(auto).toHaveLength(4);
        expect(auto).not.toContain('Smith Machine Squat');
        expect(mainLiftsOf({ templates: [{ ...t, exercises: [{ ...t.exercises[1], role: 'primary' }] }], workouts: w, today: TODAY })).toEqual(['Lat Pulldown']);
    });
});
describe('what a new plan shouldn’t bring straight back', () => {
    const t = (...exercises) => [{ id: 't', exercises }];
    it('is what was swapped out in the last twelve weeks, from the rows or the log', () => {
        const templates = t(row('Dumbbell Curl', { rotatedFrom: 'Cable Bicep Curl', rotatedAt: back(10) }), row('Leg Curl', { rotatedFrom: 'Nordic Curl', rotatedAt: back(100) }));
        expect(leftLately({ templates, today: TODAY })).toEqual(['Cable Bicep Curl']);
        expect(leftLately({ templates, today: TODAY, log: [{ from: 'Pec Deck', date: back(20) }, { from: 'Push-Up', date: back(200) }] })).toEqual(['Cable Bicep Curl', 'Pec Deck']);
    });
    it('isn’t one they still do: put back since, or only the machine changed', () => {
        expect(leftLately({ templates: t(row('Pec Deck'), row('Lat Pulldown', { rotatedFrom: 'Lat Pulldown', rotatedAt: back(3) })), today: TODAY, log: [{ from: 'pec deck', date: back(2) }] })).toEqual([]);
        expect(leftLately()).toEqual([]);
    });
});

describe('the log', () => {
    it('counts only finished sets', () => {
        const w = weekly('Plank', 1, flat)[0];
        expect(doneIndex([{ ...w, cancelledAt: 'x' }, { ...w, exercises: { exercise_1: { name: 'Plank', sets: [{}] } } }]).size).toBe(0);
    });
});
describe('a wrong link in the machine list', () => {
    it('a leg extension linked to a shoulder machine is never offered there', () => {
        const equipment = [{ id: 'a', name: 'Fit Evo — Lateral Deltoids', locations: ['Gym'], exerciseTypes: ['Lateral Raise Machine', 'Leg Extension'] }];
        const p = buildPool({ library: seed, equipment, location: 'Gym', level: 'standard' }).filter(o => o.equipment);
        expect(p.map(o => o.name)).toEqual(['Lateral Raise Machine']);
    });
});

describe('a machine somebody looked up', () => {
    const use = (exercise, pattern) => ({ exercise, pattern, basis: 'published' });
    const press = { id: 'a', name: 'Linear Leg Press', locations: ['Gym'], exerciseTypes: ['Seated Row Machine'], uses: [use('Leg Press', 'knee-dominant'), use('Calf Raise Machine', 'calf'), use('Donkey Calf Thing', 'calf')] };
    const on = (doc) => buildPool({ library: seed, equipment: [doc], location: 'Gym', level: 'standard' }).filter(o => o.equipment).map(o => [o.name, o.pattern]);
    it('is offered for each thing it does, not for a wrong link or an exercise the app does not have', () => {
        expect(on(press)).toEqual([['Leg Press', 'knee-dominant'], ['Calf Raise Machine', 'calf']]);
    });
    it('goes by its links when nobody has', () => {
        expect(on({ ...press, uses: [], exerciseTypes: ['Leg Press'] })).toEqual([['Leg Press', 'knee-dominant']]);
    });

    it('drops an old link to another kind of exercise once the machine was looked up', () => {
        const raise = { id: 'r', name: 'Lateral Raise', locations: ['Gym'], exerciseTypes: ['Cable Lateral Raise', 'Lateral Raise Machine'], uses: [use('Lateral Raise Machine', 'lateral-delt')] };
        expect(on(raise)).toEqual([['Lateral Raise Machine', 'lateral-delt']]);
        expect(on({ ...raise, uses: [] }).map(([n]) => n).sort()).toEqual(['Cable Lateral Raise', 'Lateral Raise Machine']);
        // A cable tower keeps its other cable exercises.
        const tower = { id: 't', name: 'Cable Tower', locations: ['Gym'], exerciseTypes: ['Cable Overhead Triceps Extension', 'Triceps Pushdown'], uses: [use('Triceps Pushdown', 'elbow-ext')] };
        expect(on(tower).map(([n]) => n)).toContain('Cable Overhead Triceps Extension');
    });

    it('keeps another name for the same machine only when it was done there a few times', () => {
        const flexor = { id: 'f', name: 'Abdominal Flexor', locations: ['Gym'], uses: [use('Hanging Leg Raise', 'trunk-flex')] };
        const names = (times) => buildPool({ library: seed, equipment: [flexor], location: 'Gym', level: 'standard', workouts: weekly('Cable Knee Tuck', times, flat, { equipment: 'Abdominal Flexor' }) })
            .filter(o => o.equipment).map(o => o.name);
        expect(names(1)).toEqual(['Hanging Leg Raise']);
        expect(names(3)).toContain('Cable Knee Tuck');
    });
});

describe('taking a change back', () => {
    const t = (over) => [{ id: 't', name: 'T', exercises: [row('Cable Bicep Curl', over), row('Triceps Pushdown'), row('Lat Pulldown')] }];
    const log = weekly('Cable Bicep Curl', 8, flat);
    it('holds the exercise for six weeks, so next Sunday doesn’t make the same change again', () => {
        const before = t()[0].exercises;
        const { changes } = run(t(), log);
        expect(changes).toHaveLength(1);
        const undone = undoChanges(applyChanges(before, changes, { today: TODAY }).exercises, before, changes, { today: TODAY });
        expect(undone[0]).toEqual({ ...before[0], holdUntil: '2027-01-17' });
        expect(run([{ id: 't', name: 'T', exercises: undone }], log).changes).toEqual([]);
        expect(clockOf(undone[0], { workouts: log, today: TODAY }).code).toBe('kept');
        const later = log.map(w => ({ ...w, date: addDaysTo(w.date, 42) }));
        expect(clockOf(undone[0], { workouts: later, today: '2027-01-16' }).due).toBe(false);
        expect(clockOf(undone[0], { workouts: later, today: '2027-01-17' }).due).toBe(true);
        expect(clockOf({ ...undone[0], change: 'asked' }, { workouts: log, today: TODAY }).code).toBe('asked');
    });
    it('also forgets that they asked for it', () => {
        const before = t({ change: 'asked' })[0].exercises;
        const { changes } = run([{ id: 't', name: 'T', exercises: before }], log);
        const undone = undoChanges(applyChanges(before, changes, { today: TODAY }).exercises, before, changes, { today: TODAY });
        expect(undone[0].change).toBeUndefined();
    });
});

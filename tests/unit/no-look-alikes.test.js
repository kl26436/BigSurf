// A workout never gets two exercises that feel the same while something else
// fits: in a new plan, when one is swapped, and in the weekly changes.
import { describe, it, expect } from 'vitest';
import builtIn from '../../data/exercises.json';
import { PROGRAMS, programsFor } from '../../js/core/features/program-catalog.js';
import { rulesFrom, gymQuestion, draftOf, swapOptions } from '../../js/core/features/plan-start.js';
import { dealThree, screenRules } from '../../js/core/features/plan-shape.js';
import { standIns, buildPool, allowed } from '../../js/core/features/exercise-pool.js';
import { planChanges } from '../../js/core/features/exercise-clock.js';
import { somethingElse } from '../../js/core/features/session-swap.js';
import { kindOf, moveOf, tooAlike, feelsTheSame, likelyJoints } from '../../js/core/features/look-alikes.js';

// These two were added by hand once, with nothing said about them. Someone's own still are.
const library = builtIn.filter(e => !['Machine Squat', 'Hip Press'].includes(e.name));
const TODAY = '2027-01-13';
const GYM = 'Made Up Gym';
const ask = { days: 5, minutes: 45, goal: 'both', experience: 'some', bringUp: [], disliked: [], gear: [], gymLevel: 'full' };
const rowsOf = (day) => day.exercises.map(r => ({ ...(library.find(e => e.name === r.name) || {}), ...r }));
/** Every exercise that's too much like one before it in the same workout. */
const twins = (plan) => plan.days.flatMap((d) => {
    const rows = rowsOf(d);
    return rows.map((r, i) => [r.name, tooAlike(r, rows.slice(0, i))]).filter(([, like]) => like).map(([a, b]) => `${d.name}: ${a} and ${b}`);
});
const machine = (name, exercise) => ({ id: name, name, exerciseTypes: [exercise], locations: [GYM] });
/** A gym with plenty of machines saved, some for exercises added by hand. */
const MACHINES = [
    ['Red Linear Press', 'Leg Press'], ['Red Pendulum', 'Pendulum Squat'], ['Blue Power Squat', 'Machine Squat'], ['Blue Hip Press', 'Hip Press'], ['Green Hack', 'Hack Squat'],
    ['Green Seated Curl', 'Seated Leg Curl Machine'], ['Green Extension', 'Leg Extension'], ['Red Thrust', 'Hip Thrust Machine'], ['Red Calf', 'Calf Raise Machine'],
    ['Red Chest', 'Seated Chest Press'], ['Red Incline', 'Incline Chest Press (Machine)'], ['Red Deck', 'Pec Deck'], ['Red Pulldown', 'Lat Pulldown'], ['Red Row', 'Seated Row Machine'],
    ['Red Shoulder', 'Shoulder Press Machine'], ['Red Raise', 'Lateral Raise Machine'], ['Red Rear', 'Reverse Pec Deck'], ['Red Crunch', 'Machine Crunch'],
].map(([name, exercise]) => machine(name, exercise));
const rulesAt = (answers, { equipment = [], locations = [], lib = library } = {}) => {
    const data = { workouts: [], equipment, locations, library: lib, plan: null };
    return { ...rulesFrom(data, answers, gymQuestion(data, { today: TODAY }), { today: TODAY }), mains: [], stale: [] };
};
const mapped = { equipment: MACHINES, locations: [{ id: 'g', name: GYM, equipmentLevel: 'full' }] };

describe('a new plan', () => {
    it('a legs day with many leg machines doesn’t get two that feel the same', () => {
        const before = draftOf('one-area', ask, rulesAt(ask, mapped));
        const after = draftOf('one-area', ask, screenRules(rulesAt(ask, mapped)));
        expect(twins(before).some(t => t.startsWith('Legs'))).toBe(true); // what was wrong
        expect(twins(after)).toEqual([]);
        expect(after.check.ok).toBe(true);
        expect(twins(draftOf('one-area', ask, screenRules(rulesAt(ask, { ...mapped, lib: builtIn }))))).toEqual([]);
    });
    it('no type has a pair at a big or regular gym, for any number of days', () => {
        const bad = [];
        for (const gymLevel of ['full', 'standard']) for (const days of [3, 4, 5, 6]) for (const goal of ['muscle', 'strength']) {
            const a = { ...ask, days, goal, gymLevel, minutes: 60 };
            const rules = screenRules(rulesAt(a));
            for (const id of programsFor({ ...a, more: true })) twins(draftOf(id, a, rules)).forEach(t => bad.push(`${id} ${days} ${goal}: ${t}`));
        }
        expect(bad).toEqual([]);
    });
    it('a chest day has one incline press, whatever it’s on', () => {
        const rules = screenRules(rulesAt(ask, mapped));
        for (const minutes of [45, 60, 75]) {
            const chest = draftOf('one-area', { ...ask, minutes }, rules).days.find(d => d.key === 'chest');
            const moves = rowsOf(chest).map(moveOf);
            expect(new Set(moves).size, `${minutes}: ${chest.exercises.map(e => e.name).join(', ')}`).toBe(moves.length);
        }
    });
    it('a shoulders day is one press and one side raise, with something else in the other two places', () => {
        const shoulders = draftOf('one-area', { ...ask, minutes: 60 }, screenRules(rulesAt(ask, mapped))).days.find(d => d.key === 'shoulders');
        const moves = rowsOf(shoulders).map(moveOf);
        expect(moves.filter(m => m === 'overhead press').length).toBe(1);
        expect(moves.filter(m => m === 'side raise').length).toBe(1);
        expect(moves).toEqual(expect.arrayContaining(['rear raise', 'face pull', 'front raise']));
        // Small ones get small-lift reps, whatever place they took.
        for (const r of shoulders.exercises.slice(1).filter(e => e.repRange)) expect(r.repRange[0], r.name).toBeGreaterThanOrEqual(10);
    });
    it('with little to choose from at home, a day is still full, and no two feel the same if it can be helped', () => {
        for (const id of programsFor({ ...ask, more: true })) {
            const a = { ...ask, gymLevel: 'home' };
            const before = draftOf(id, a, { ...screenRules(rulesAt(a)), distinct: false });
            const after = draftOf(id, a, screenRules(rulesAt(a)));
            after.days.forEach((d, i) => expect(d.exercises.length, `${id} ${d.name}`).toBe(before.days[i].exercises.length));
        }
    });
    it('nor do the three cards, with extra work asked for', () => {
        for (const bringUp of [[], ['shoulders'], ['biceps', 'triceps'], ['chest']]) {
            const a = { ...ask, minutes: 75, bringUp };
            const { choices } = dealThree(a, screenRules(rulesAt(a)));
            expect(choices.length).toBe(3);
            for (const c of choices) expect(twins(c.plan), `${c.id} ${bringUp}`).toEqual([]);
        }
    });
    it('without the rule a plan is what it always was, which is what the coach gives', () => {
        const rules = rulesAt(ask);
        expect(rules.distinct).toBeUndefined();
        expect(rules.avoid.likely).toBeUndefined();
        expect(Object.keys(PROGRAMS).length).toBeGreaterThan(20);
    });
});

describe('a sore joint and exercises added by hand', () => {
    // They're in the person's own list too, with nothing about joints.
    const own = [...library, ...['Pendulum Squat', 'Machine Squat', 'Hack Squat', 'Hip Press'].map(name => ({ name, isCustom: true }))];
    const pool = buildPool({ library: own, equipment: MACHINES, location: GYM, level: 'full' });
    const find = (name) => pool.find(o => o.name === name);
    it('one that loads it is kept away, though nobody wrote down that it does', () => {
        const avoid = { names: [], joints: ['knee'], likely: true };
        for (const name of ['Pendulum Squat', 'Machine Squat', 'Hack Squat']) expect(allowed(find(name), { avoid }), name).toBe(false);
        expect(allowed(find('Hip Thrust Machine'), { avoid })).toBe(true);
    });
    it('unless they do it every week', () => {
        expect(allowed({ ...find('Machine Squat'), regular: true }, { avoid: { names: [], joints: ['knee'], likely: true } })).toBe(true);
    });
    it('a new plan leaves them all out', () => {
        const a = { ...ask, joints: ['knee'] };
        const plan = draftOf('one-area', a, screenRules(rulesAt(a, mapped)));
        const all = plan.days.flatMap(d => d.exercises.map(e => e.name));
        expect(all.filter(n => likelyJoints({ name: n }, library).includes('knee'))).toEqual([]);
    });
});

describe('changing one exercise', () => {
    const a = { ...ask, minutes: 60 };
    it('the choices aren’t like anything else in that workout', () => {
        const rules = screenRules(rulesAt(a));
        const plan = draftOf('one-area', a, rules);
        for (const day of plan.days) day.exercises.forEach((row, i) => {
            const others = rowsOf(day).filter((_, j) => j !== i);
            const options = swapOptions(plan, day.key, i, a, rules);
            const pairs = options.filter(o => tooAlike(o, others)).length;
            // All or nothing: a pair is only offered when there is nothing else.
            expect(pairs === 0 || pairs === options.length, `${day.name} ${row.name}`).toBe(true);
        });
    });
    it('a pair is still offered when it’s all there is', () => {
        const small = [{ name: 'Pendulum Squat Machine', pattern: 'knee-dominant', compound: true, shape: null, joints: [], learn: 1, times: 0 }];
        const got = standIns({ name: 'Leg Press' }, small, { library, unlike: [{ name: 'Hack Squat Machine' }] });
        expect(got.map(o => o.name)).toEqual(['Pendulum Squat Machine']);
    });
    it('and then the one on other equipment comes before the one that feels the same', () => {
        const press = (name, equipmentType) => ({ name, equipmentType, pattern: 'horizontal-push', compound: true, shape: null, joints: [], learn: 1, times: 0 });
        const got = standIns({ name: 'Decline Dumbbell Press' }, [press('Dumbbell Bench Press', 'Dumbbell'), press('Seated Chest Press', 'Machine')], { library, unlike: [{ name: 'Flat Barbell Bench Press' }] });
        expect(got.map(o => o.name)).toEqual(['Seated Chest Press']);
        expect(feelsTheSame(got[0], [{ name: 'Flat Barbell Bench Press' }])).toBeNull();
    });
    it('“something else today” follows the same rule', () => {
        const pool = buildPool({ library, equipment: MACHINES, location: GYM, level: 'full' });
        const rules = { pool, library, avoid: { names: [], joints: [] }, maxLearn: 3, today: TODAY, extras: 'later', distinct: true };
        const got = somethingElse({ name: 'Leg Press' }, rules, { inWorkout: ['Leg Press', 'Machine Squat', 'Leg Extension'] });
        expect(got.length).toBeGreaterThan(0);
        for (const o of got) expect(tooAlike(o, [{ name: 'Machine Squat' }, { name: 'Leg Extension' }]), o.name).toBeNull();
    });
});

describe('the weekly changes', () => {
    const workouts = Array.from({ length: 30 }, (_, i) => ({
        date: new Date(Date.UTC(2026, 9, 1 + i * 3)).toISOString().slice(0, 10), completedAt: 'x', templateId: 'legs',
        exercises: Object.fromEntries(['Leg Press', 'Hack Squat Machine', 'Leg Extension', 'Seated Leg Curl Machine'].map((name, j) => [`exercise_${j}`, { name, sets: [{ reps: 8, weight: 100 }, { reps: 8, weight: 100 }] }])),
    }));
    const templates = [{ id: 'legs', name: 'Legs', exercises: ['Leg Press', 'Hack Squat Machine', 'Leg Extension', 'Seated Leg Curl Machine'].map(name => ({ name, sets: 3, reps: 10 })) }];
    it('never bring in something like what’s already there', () => {
        const pool = buildPool({ library, level: 'full', workouts });
        for (const variety of ['steady', 'some', 'lots']) {
            const { changes } = planChanges({ templates, workouts, pool, library, today: '2027-01-04', variety, mainsMayChange: true, distinct: true });
            for (const c of changes) {
                const rows = templates[0].exercises.map((r, i) => ({ ...library.find(e => e.name === r.name), name: changes.find(x => x.index === i && x.index !== c.index && x.kind === 'swap')?.to || r.name })).filter((_, i) => i !== c.index);
                expect(tooAlike(library.find(e => e.name === c.to), rows.map(r => library.find(e => e.name === r.name))), `${variety}: ${c.from} to ${c.to}`).toBeNull();
            }
        }
        const { changes } = planChanges({ templates, workouts, pool, library, today: '2027-01-04', variety: 'lots', mainsMayChange: true, distinct: true });
        expect(changes.length).toBeGreaterThan(0);
        expect(kindOf({ name: 'Leg Press' })).toBe('leg press');
    });
    it('one they asked to be rid of still goes, even if only another squat is left', () => {
        const pool = buildPool({ library, level: 'full', workouts }).filter(o => !/leg press|hip press/i.test(o.name) || o.name === 'Leg Press');
        const asked = [{ ...templates[0], exercises: templates[0].exercises.map(r => (r.name === 'Leg Press' ? { ...r, change: 'asked' } : r)) }];
        const go = (t) => planChanges({ templates: t, workouts, pool, library, today: '2027-01-04', variety: 'some', mainsMayChange: true, distinct: true }).changes.find(c => c.from === 'Leg Press');
        expect(go(templates)).toBeUndefined();
        expect(go(asked)?.to).toMatch(/squat/i);
    });
});

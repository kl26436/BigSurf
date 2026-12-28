// Getting a plan from a few questions: prefilled answers, three choices that
// pass every check, days off, and swapping an exercise before it's used.
import { describe, it, expect } from 'vitest';
import {
    firstAnswers, gymQuestion, rulesFrom, threeChoices, everyType, draftOf, restChoices, withOrder, swapOptions, swapIn,
    byDay, setsLine, problemsOf, answersToSave, trainedOn, DAY_CHOICES,
} from '../../js/core/features/plan-start.js';
import { PROGRAMS } from '../../js/core/features/program-catalog.js';
import library from '../../data/exercises.json';

const TODAY = '2027-01-13';
const nobody = { workouts: [], equipment: [], locations: [], library, plan: null };
const someone = { ...firstAnswers({ today: TODAY }), experience: 'some' };
const session = (date, sets = 8) => ({ date, workoutType: 'X', completedAt: `${date}T18:00:00Z`, exercises: { exercise_0: { name: 'Bench Press', sets: Array.from({ length: sets }, () => ({ reps: 8, weight: 100 })) } } });
const rules = (answers, data = nobody) => rulesFrom(data, answers, gymQuestion(data, { today: TODAY }), { today: TODAY });

describe('questions the app can already answer', () => {
    it('a new account is new, three days, an hour, and everything can be changed', () => {
        expect(firstAnswers({ today: TODAY })).toMatchObject({ days: 3, minutes: 60, goal: 'both', experience: 'new', variety: 'some', bringUp: [], gymLevel: null });
    });
    it('uses the days they really trained, not the goal they set once', () => {
        const workouts = ['2026-12-14', '2026-12-16', '2026-12-18', '2026-12-19', '2026-12-21', '2026-12-23', '2026-12-24', '2026-12-26', '2026-12-28', '2026-12-30', '2027-01-01', '2027-01-02', '2027-01-04', '2027-01-06', '2027-01-08', '2027-01-09'].map(d => session(d));
        expect(firstAnswers({ settings: { weeklyGoal: 6, profileExperience: 'advanced' }, workouts, today: TODAY })).toMatchObject({ days: 4, experience: 'years' });
    });
    it('what they told a plan before comes back', () => {
        const plan = { answers: { days: 5, minutes: 45, goal: 'strength', experience: 'years', bringUp: ['shoulders'], noDumbbells: true }, variety: 'lots' };
        expect(firstAnswers({ plan, today: TODAY })).toMatchObject({ days: 5, minutes: 45, goal: 'strength', experience: 'years', variety: 'lots', bringUp: ['shoulders'], noDumbbells: true });
    });
    it('asks about the gym only when nothing says how big it is', () => {
        const at = (extra) => ({ ...nobody, locations: [{ id: 'g1', name: 'Gym', ...extra }] });
        expect(gymQuestion(nobody, { today: TODAY })).toMatchObject({ ask: true, location: null });
        expect(gymQuestion(at({}), { today: TODAY })).toMatchObject({ ask: true, location: 'Gym', locationId: 'g1' });
        expect(gymQuestion(at({ equipmentLevel: 'full' }), { today: TODAY })).toMatchObject({ ask: false, level: 'full' });
        expect(gymQuestion({ ...nobody, plan: { answers: { gymLevel: 'home' } } }, { today: TODAY })).toMatchObject({ ask: true, level: 'home' });
    });
});

describe('three choices', () => {
    it.each(DAY_CHOICES.flatMap(days => ['new', 'some', 'years'].map(experience => [days, experience])))('%i days, %s: every one passes the check, and the first is the pick', (days, experience) => {
        const answers = { ...someone, days, experience, gymLevel: 'standard' };
        const { choices } = threeChoices(answers, rules(answers));
        expect(choices.length).toBeGreaterThan(0);
        expect(choices.every(c => c.plan.check.ok && c.why && c.catch)).toBe(true);
        expect(choices.map(c => c.pick)).toEqual(choices.map((_, i) => i === 0));
        expect(new Set(choices.map(c => c.id)).size).toBe(choices.length);
    });
    it('never offers the type they’re on or one they turned down', () => {
        const answers = { ...someone, days: 5, experience: 'years', gymLevel: 'full', disliked: ['push-pull-legs'] };
        const ids = threeChoices(answers, rules(answers), { current: 'body-parts' }).choices.map(c => c.id);
        expect(ids).not.toContain('body-parts');
        expect(ids).not.toContain('push-pull-legs');
        expect(ids).toHaveLength(3);
    });
    it('at home there are no machines, and only the gear they picked', () => {
        const answers = { ...someone, days: 3, gymLevel: 'home', gear: ['band'] };
        const r = rules(answers);
        expect(r.level).toBe('home');
        const used = threeChoices(answers, r).choices.flatMap(c => c.plan.days.flatMap(d => d.exercises));
        const byName = new Map(library.map(e => [e.name, e]));
        expect(used.length).toBeGreaterThan(5);
        for (const row of used) {
            const e = byName.get(row.name);
            expect(['Dumbbell', 'Bodyweight', 'Band']).toContain(e.equipmentType);
            expect([undefined, null, 'band']).toContain(e.setup);
        }
    });
    it('no dumbbells means none', () => {
        const answers = { ...someone, days: 3, gymLevel: 'home', gear: ['band', 'bar'], noDumbbells: true };
        const names = rules(answers).pool.map(o => o.equipmentType);
        expect(names).not.toContain('Dumbbell');
        expect(names).toContain('Bodyweight');
    });
    it('when nothing passes it says which came closest and what’s wrong, in plain words', () => {
        const answers = { ...someone, days: 3, gymLevel: 'home', gear: [], noDumbbells: true };
        const { choices, closest } = threeChoices(answers, { ...rules(answers), pool: [] });
        expect(choices).toEqual([]);
        expect(closest.programId).toBeTruthy();
        const said = problemsOf(closest.check);
        expect(said.length).toBeGreaterThan(0);
        expect(said.join(' ')).not.toMatch(/list_exercises|undefined/);
    });
    it('a sore shoulder picked here keeps new exercises off it', () => {
        const answers = { ...someone, days: 3, gymLevel: 'standard', joints: ['shoulder'] };
        const byName = new Map(library.map(e => [e.name, e]));
        const used = threeChoices(answers, rules(answers)).choices.flatMap(c => c.plan.days.flatMap(d => d.exercises));
        expect(used.some(r => (byName.get(r.name)?.joints || []).includes('shoulder'))).toBe(false);
    });
});

describe('every type', () => {
    it('lists them all, and says why some aren’t for them', () => {
        const list = everyType({ days: 3, experience: 'new' }, { current: 'full-body' });
        expect(list).toHaveLength(Object.values(PROGRAMS).filter(p => !p.more).length);
        expect(everyType({ days: 3, experience: 'new' }, { more: true })).toHaveLength(Object.keys(PROGRAMS).length);
        const of = (id) => list.find(t => t.id === id);
        expect(of('full-body')).toMatchObject({ fits: true, current: true });
        expect(of('eight-workouts').whyNot).toBe('Made for 5 to 6 days a week');
        expect(of('strength-first').whyNot).toBe('Better once you’ve trained for a while');
        expect(of('one-area').whyNot).toBe('Made for 5 days a week');
        expect(of('ease-back').fits).toBe(true);
    });
});

describe('the plan before it’s used', () => {
    const answers = { ...someone, days: 5, experience: 'years', gymLevel: 'full' };
    const r = rules(answers);
    it('eight workouts can have a day off after four or after all eight, and both pass', () => {
        const plan = draftOf('eight-workouts', answers, r);
        const rests = restChoices('eight-workouts', 5);
        expect(rests.map(x => x.after)).toEqual([4, 8]);
        const nine = withOrder(plan, rests[1].order, answers, r);
        expect(nine.order).toHaveLength(9);
        expect(nine.order.filter(k => k === 'rest')).toHaveLength(1);
        expect(nine.order[8]).toBe('rest');
        expect(nine.check.ok).toBe(true);
        expect(nine.days).toBe(plan.days);
    });
    it('has no such choice for a type with one way to lay it out, or for four days or fewer', () => {
        expect(restChoices('one-area', 5)).toEqual([]);
        expect(restChoices('upper-lower', 5)).toEqual([]);
        expect(restChoices('eight-workouts', 4)).toEqual([]);
    });
    it('swaps one exercise for another that trains the same thing, and leaves the rest alone', () => {
        const plan = draftOf('push-pull-legs', answers, r);
        const day = plan.days[0];
        const options = swapOptions(plan, day.key, 0, answers, r);
        expect(options.length).toBeGreaterThan(1);
        const next = swapIn(plan, day.key, 0, options[0], answers, r);
        expect(next.days[0].exercises[0]).toMatchObject({ name: options[0].name, sets: day.exercises[0].sets, role: 'primary', pattern: day.exercises[0].pattern });
        expect(next.days[0].exercises.slice(1)).toEqual(day.exercises.slice(1));
        expect(next.days.slice(1)).toEqual(plan.days.slice(1));
        expect(plan.days[0].exercises[0].name).toBe(day.exercises[0].name);
        expect(next.check).not.toBe(plan.check);
        expect(options.map(o => o.name)).not.toContain(day.exercises[1].name);
    });
    it('reads day by day, and a workout that comes round twice isn’t listed twice', () => {
        const rows = byDay(draftOf('full-body', { ...answers, days: 3 }, r));
        expect(rows.map(x => (x.rest ? 'rest' : x.name))).toEqual(['Full body A', 'rest', 'Full body B', 'rest']);
        expect(byDay({ order: ['a', 'rest', 'a'], days: [{ key: 'a', name: 'A', exercises: [] }] }).map(x => x.again)).toEqual([false, undefined, true]);
    });
    it('says sets in words', () => {
        expect(setsLine({ sets: 3, reps: 12, repRange: [8, 12] })).toBe('3 sets of 8 to 12');
        expect(setsLine({ sets: 1, reps: 10, repRange: [10, 10] })).toBe('1 set of 10');
        expect(setsLine({ sets: 3, reps: 1, progression: 'hold' })).toBe('3 sets, held');
    });
});

describe('what’s saved with it', () => {
    const answers = { ...someone, gymLevel: 'home', gear: ['band'], noDumbbells: true };
    it('the gym’s size goes on the gym when there is one, and gear is only for home', () => {
        expect(answersToSave(answers, { ask: true, locationId: null })).toMatchObject({ gymLevel: 'home', gear: ['band'], noDumbbells: true });
        expect(answersToSave(answers, { ask: true, locationId: 'g1' })).not.toHaveProperty('gymLevel');
        expect(answersToSave({ ...answers, gymLevel: 'full' }, { ask: true, locationId: null })).toMatchObject({ gear: [], gymLevel: 'full' });
        expect(answersToSave({ ...answers, gymLevel: 'full' }, { ask: true, locationId: null })).not.toHaveProperty('noDumbbells');
    });
    it('sore joints are saved only when they answered that question', () => {
        expect(answersToSave(answers, { ask: false, level: 'full' })).not.toHaveProperty('joints');
        expect(answersToSave({ ...answers, joints: [] }, { ask: false, level: 'full' }).joints).toEqual([]);
    });
    it('knows if today is already trained', () => {
        expect(trainedOn([session(TODAY)], TODAY)).toBe(true);
        expect(trainedOn([{ ...session(TODAY), cancelledAt: 'x' }], TODAY)).toBe(false);
    });
});

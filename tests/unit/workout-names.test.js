// No workout the app names ends in a letter or a number, and a name only says
// what the day really trains.
import { describe, it, expect } from 'vitest';
import { freeName, LETTERED, withDayNames } from '../../js/core/features/workout-names.js';
import { dayThemes, dealThree, screenRules, shapedDraft } from '../../js/core/features/plan-shape.js';
import { firstAnswers, gymQuestion, rulesFrom } from '../../js/core/features/plan-start.js';
import { planWrites } from '../../js/core/features/plan-apply.js';
import { PROGRAMS } from '../../js/core/features/program-catalog.js';
import { STARTER_WORKOUTS } from '../../js/core/data/starter-workouts.js';
import { musclesOf } from '../../js/core/features/exercise-pool.js';
import { colorOf } from '../../js/core/features/order-view.js';
import { workoutType } from '../../js/core/features/history-view.js';
import library from '../../data/exercises.json';

const TODAY = '2027-01-13';
const nobody = { workouts: [], equipment: [], locations: [], library, plan: null };
const setup = (o) => {
    const answers = { ...firstAnswers({ today: TODAY }), experience: 'some', gymLevel: 'full', ...o };
    return [answers, screenRules(rulesFrom(nobody, answers, gymQuestion(nobody, { today: TODAY }), { today: TODAY }))];
};
const ENDS_BADLY = /\s([A-Z]|\d+)$/;
const SAYS = { chest: /chest/i, back: /back|lats/i, shoulders: /shoulders/i, quads: /quads/i, hamstrings: /hamstrings/i, glutes: /glutes/i, biceps: /biceps/i, triceps: /triceps/i, core: /core/i };

describe('names for the days of a plan', () => {
    it('every lettered day in the catalog has one', () => {
        const all = new Set(Object.values(PROGRAMS).flatMap(p => Object.values(p.days).map(d => d.name)).filter(n => ENDS_BADLY.test(n)));
        expect([...all].filter(n => !LETTERED.includes(n))).toEqual([]);
        expect(STARTER_WORKOUTS.filter(t => ENDS_BADLY.test(t.name))).toEqual([]);
    });
    it.each([[30, 'full'], [45, 'hotel'], [60, 'full'], [75, 'home']])('%i minutes, %s: no letters, no two the same, and nothing it doesn’t train', (minutes, gymLevel) => {
        for (const id of Object.keys(PROGRAMS)) for (const days of Object.keys(PROGRAMS[id].order).map(Number)) for (const bringUp of [[], ['shoulders'], ['calves', 'core']]) {
            const plan = shapedDraft(id, ...setup({ days, minutes, gymLevel, bringUp }));
            const names = plan.days.map(d => d.name);
            expect(names.filter(n => ENDS_BADLY.test(n))).toEqual([]);
            expect(new Set(names).size).toBe(names.length);
            for (const d of plan.days.filter(x => x.base)) {
                const trained = new Set(d.exercises.flatMap(r => Object.entries(musclesOf(r)).filter(([, s]) => s === 1).map(([m]) => m)));
                for (const [m, re] of Object.entries(SAYS)) if (re.test(d.name)) expect(trained, `${d.name} in ${id}`).toContain(m);
            }
        }
    });
    it('a plan with one push day keeps Push, and a day built on a lift keeps its name', () => {
        expect(shapedDraft('ppl-upper-lower', ...setup({ days: 5 })).days.map(d => d.name)).toEqual(['Push', 'Pull', 'Legs', 'Upper', 'Lower']);
        expect(shapedDraft('strength-first', ...setup({ days: 4 })).days.map(d => d.name)).toContain('Squat day');
    });
    it('push, pull and legs twice', () => {
        expect(shapedDraft('push-pull-legs', ...setup({ days: 6 })).days.map(d => d.name)).toEqual(
            ['Chest and triceps', 'Upper back and biceps', 'Quads and hamstrings', 'Shoulders and chest', 'Lats and biceps', 'Glutes and hamstrings']);
    });
    it('the kind of day stays: its color, what it could be instead, and the saved category', () => {
        const [answers, rules] = setup({ days: 6 });
        const plan = shapedDraft('push-pull-legs', answers, rules);
        expect(plan.days.map(d => colorOf(d))).toEqual(['push', 'pull', 'legs', 'push', 'pull', 'legs']);
        expect(dayThemes(plan, plan.days[3].key, answers, rules).fit.map(t => t.name)).not.toContain('Push');
        const { templates } = planWrites({ draft: { ...plan, answers, source: 'questions' }, today: TODAY, nowIso: `${TODAY}T12:00:00Z`, stamp: 'x' });
        expect(templates[1].data).toMatchObject({ name: 'Upper back and biceps', category: 'pull' });
        expect(templates[1].data.base).toBeUndefined();
    });
    it('all three choices, and naming twice changes nothing', () => {
        const [answers, rules] = setup({ days: 6 });
        for (const c of dealThree(answers, rules).choices) {
            expect(c.plan.days.filter(d => ENDS_BADLY.test(d.name))).toEqual([]);
            expect(withDayNames(c.plan).days).toEqual(c.plan.days);
        }
    });
    it('an upper back day isn’t an upper body day', () => {
        const row = { name: 'Cable Rows', bodyPart: 'Back' };
        expect(['back', 'pull']).toContain(workoutType({ exercises: [row, { name: 'Rope Hammer Curl', bodyPart: 'Arms' }] }, { name: 'Upper back and biceps' }));
        expect(workoutType({ exercises: [row] }, { name: 'Upper' })).toBe('upper');
    });
});

describe('a name that’s taken', () => {
    const rows = [{ name: 'Cable Crossover' }, { name: 'Pec Deck' }];
    it('is told apart by an exercise, never a number', () => {
        expect(freeName('Chest', rows)).toBe('Chest');
        expect(freeName('Chest', rows, ['chest'])).toBe('Chest with Cable Crossover');
        expect(freeName('Chest', rows, ['Chest', 'Chest with Cable Crossover'])).toBe('Chest with Pec Deck');
        expect(freeName('Chest', rows, ['Chest', 'Chest with Cable Crossover', 'Chest with Pec Deck'])).toBe('Chest with Cable Crossover and Pec Deck');
        expect(freeName('My workout', [], ['My workout'])).toBe('My workout, another one');
    });
});

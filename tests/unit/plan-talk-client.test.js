// The app's side of talking about a plan: what goes along with a message, and
// what a change from the trainer does to the plan that's open.
import { describe, it, expect } from 'vitest';
import { talkScreen, withChange, turnsFor, tryAsking } from '../../js/core/features/plan-talk.js';
import { talker, planFor, ANSWERS } from '../fixtures/coach-scenarios/talk-people.js';

const row = (name, sets = 3, more = {}) => ({ name, machine: name, sets, reps: 12, repRange: [8, 12], ...more });
const plan = {
    name: 'Mine', programId: 'one-area', order: ['legs', 'push', 'rest'], gentle: false,
    days: [
        { key: 'legs', name: 'Legs', exercises: [row('Leg Press', 4, { role: 'primary', equipment: 'Leg Press One', bodyPart: 'Legs' }), row('Machine Squat'), row('Leg Curl')] },
        { key: 'push', name: 'Push', exercises: [row('Bench Press', 4, { role: 'primary' }), row('Cable Fly')] },
    ],
};
const rules = { pool: [], library: [], mains: [], avoid: { joints: [], names: [] } };

describe('what the trainer gets', () => {
    it('the plan as it stands, the open day and the exercise they mean, without the app’s own notes', () => {
        const sent = talkScreen({ plan: { ...plan, check: { big: 'thing' } }, answers: ANSWERS, openDay: 'legs', picked: { day: 'legs', name: 'Machine Squat' }, fromCards: true });
        expect(sent.plan.order).toEqual(['legs', 'push', 'rest']);
        expect(sent.plan.days[0].exercises[0]).toEqual({ name: 'Leg Press', equipment: 'Leg Press One', sets: 4, reps: 12, repRange: [8, 12], main: true });
        expect(sent).toMatchObject({ openDay: 'legs', picked: { day: 'legs', name: 'Machine Squat' }, fromCards: true, answers: ANSWERS });
        expect(JSON.stringify(sent)).not.toContain('thing');
    });
    it('the talk so far, leaving out answers that never came', () => {
        const turns = turnsFor([{ who: 'me', text: 'Hi' }, { who: 'it', text: 'Hello' }, { who: 'me', text: 'Lost' }, { who: 'it', text: 'That didn’t go through.', failed: true }], 'Shorter please');
        expect(turns).toEqual([{ role: 'user', content: 'Hi' }, { role: 'assistant', content: 'Hello' }, { role: 'user', content: 'Shorter please' }]);
    });
    it('what they changed themselves since the last answer goes in front of their words', () => {
        expect(turnsFor([], 'Better?', ['Day 1, Legs: Leg Curl is out.'])[0].content).toBe('(Since your last answer they changed the plan themselves. Day 1, Legs: Leg Curl is out.)\n\nBetter?');
    });
});

describe('a change from the trainer', () => {
    const card = { kind: 'plan_change', days: [{ key: 'legs', name: 'Legs', exercises: [row('Leg Press', 3, { equipment: 'Leg Press One' }), row('Hip Thrust Machine'), row('Leg Curl')] }] };
    it('goes in the day it’s for and leaves the others as they were', () => {
        const next = withChange(plan, card, ANSWERS, rules);
        expect(next.days[0].exercises.map(e => e.name)).toEqual(['Leg Press', 'Hip Thrust Machine', 'Leg Curl']);
        expect(next.days[1]).toBe(plan.days[1]);
        expect(plan.days[0].exercises[1].name).toBe('Machine Squat');
        expect(next.check).toBeTruthy();
    });
    it('what stays keeps what the app knows about it, with the new sets', () => {
        expect(withChange(plan, card, ANSWERS, rules).days[0].exercises[0]).toMatchObject({ sets: 3, bodyPart: 'Legs', role: 'primary' });
    });
    it('a day can go, and a new one can come', () => {
        const next = withChange(plan, { order: ['push', 'arms', 'rest'], days: [{ key: 'arms', name: 'Arms', exercises: [row('Curl')] }] }, ANSWERS, rules);
        expect(next.order).toEqual(['push', 'arms', 'rest']);
        expect(next.days.map(d => d.key)).toEqual(['push', 'arms']);
    });
    it('a card that would leave a day with no workout changes nothing', () => {
        expect(withChange(plan, { order: ['legs', 'nope'], days: [] }, ANSWERS, rules)).toBeNull();
        expect(withChange(plan, { days: [{ key: 'legs', name: 'Legs', exercises: [] }] }, ANSWERS, rules)).toBeNull();
    });
    it('a real plan stays usable after it', () => {
        const { plan: real, rules: theirs } = planFor(talker());
        const [first] = real.days;
        const next = withChange(real, { days: [{ ...first, exercises: first.exercises.slice(1) }] }, ANSWERS, theirs);
        expect(next.days[0].exercises.length).toBe(first.exercises.length - 1);
    });
});

describe('something to ask', () => {
    it('gear nobody is sure of, and a shorter day: at most two', () => {
        const asks = tryAsking(plan, { push: { kind: 'ask', thing: 'ab wheel' } });
        expect(asks).toEqual(['Is there an ab wheel at my gym?', 'Make Legs shorter']);
        expect(tryAsking(plan, {})).toEqual(['Make Legs shorter']);
    });
});

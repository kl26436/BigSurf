import { describe, it, expect } from 'vitest';
import seed from '../../data/exercises.json';
import { PROGRAMS } from '../../js/core/features/program-catalog.js';
import { planOptions, offerPrograms, designPlan } from '../../functions/plan-design.js';

describe('the coach offers, then builds', () => {
    const data = (over = {}) => ({ plan: null, weekPlan: null, programs: [], templates: [], workouts: [], equipment: [], locations: [{ id: 'l', name: 'Gym', equipmentLevel: 'full' }], library: seed, events: [], settings: { profileExperience: 'advanced' }, ...over });
    const at = { today: '2026-12-27', nowIso: '2026-12-27T12:00:00Z' };
    const ref = { collection: () => ({ doc: () => ({ set: async () => {} }) }) };
    it('shows three cards, with the friend’s plan as one of them', () => {
        const out = offerPrograms({ answers: { days: 5, goal: 'both', bored: true }, ownIdea: { name: 'Your friend’s plan', days: ['Chest', 'Back', 'Legs', 'Shoulders', 'Arms', 'Legs', 'Chest', 'Back', 'Rest'], why: 'Nothing repeats for nine days.', catch: 'Eight days straight.' } }, data(), at);
        expect(out.actionCard).toMatchObject({ kind: 'program_choices' });
        expect(out.actionCard.choices.map(c => c.name)[0]).toBe('Your friend’s plan');
        expect(out.actionCard.choices).toHaveLength(3);
        expect(out.result.after.why).toBeTruthy();
        expect(offerPrograms({}, data(), at).error.code).toBe('ask_first');
    });
    it('changing from something: the next type leads, with the reason, and never the one they’re on', () => {
        const on = data({ plan: { programId: 'eight-workouts', startedOn: '2026-10-11', answers: { days: 5, minutes: 60, goal: 'both' } } });
        expect(planOptions(on, at).onNow).toEqual({ type: 'eight-workouts', name: 'Eight different workouts', weeks: 11 });
        const review = offerPrograms({ reason: 'review' }, on, at).actionCard.choices;
        expect(review[0]).toMatchObject({ id: 'strength-first', pick: true });
        expect(review[0].why).toContain('After 11 weeks');
        expect(review.map(c => c.id)).not.toContain('eight-workouts');
        expect(offerPrograms({ reason: 'back' }, on, at).actionCard.choices[0]).toMatchObject({ id: 'ease-back', days: ['Whole body A', 'Rest', 'Whole body B', 'Rest'] });
        expect(new Set(review.map(c => c.why)).size).toBe(3);
    });
    it('any type it offers can be sent straight on and passes', async () => {
        for (const type of Object.keys(PROGRAMS)) {
            const days = Math.max(...Object.keys(PROGRAMS[type].order).map(Number));
            const d = data({ plan: { answers: { days, minutes: 60, goal: 'both' } } });
            const { starter } = planOptions(d, { ...at, type });
            const out = await designPlan(ref, { type, name: 'X', why: 'Y', order: starter.order, days: starter.days }, d, at);
            expect(out.error, `${type}: ${out.error?.problems}`).toBeUndefined();
        }
    });
    it('remembers what they said', async () => {
        const d = data();
        const { starter } = planOptions(d, { ...at, type: 'eight-workouts' });
        let saved = null;
        const keep = { collection: () => ({ doc: () => ({ set: async (x) => { saved = x; } }) }) };
        await designPlan(keep, { type: 'eight-workouts', name: 'X', why: 'Y', order: starter ? starter.order : [], days: starter ? starter.days : [], answers: { days: 5, minutes: 60, bringUp: ['shoulders', 'nonsense'], date: '2027-04-18', bored: true, joints: [] } }, data({ plan: { answers: { days: 5 } } }), at);
        expect(saved?.answers).toMatchObject({ bringUp: ['shoulders'], date: '2027-04-18', bored: true, joints: [], likesAsked: true });
        expect(saved.programId).toBe('eight-workouts');
    });
});

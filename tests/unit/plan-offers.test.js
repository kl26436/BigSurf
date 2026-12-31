import { describe, it, expect } from 'vitest';
import seed from '../../data/exercises.json';
import { PROGRAMS } from '../../js/core/features/program-catalog.js';
import { planOptions, offerPrograms, designPlan } from '../../functions/plan-design.js';

const data = (over = {}) => ({ plan: null, weekPlan: null, programs: [], templates: [], workouts: [], equipment: [], locations: [{ id: 'l', name: 'Gym', equipmentLevel: 'full' }], library: seed, events: [], settings: { profileExperience: 'advanced' }, ...over });
const at = { today: '2026-12-27', nowIso: '2026-12-27T12:00:00Z' };
const ref = { collection: () => ({ doc: () => ({ set: async () => {} }) }) };

describe('the coach offers, then builds', () => {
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
        expect(offerPrograms({ reason: 'back' }, on, at).actionCard.choices[0]).toMatchObject({ id: 'ease-back', days: ['Whole body, quads and chest', 'Rest', 'Whole body, glutes and back', 'Rest'] });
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

describe('starting from a plan that’s already made', () => {
    const told = { days: 5, minutes: 60, goal: 'muscle', joints: [] };
    const store = () => { const saved = []; return { saved, collection: () => ({ doc: () => ({ set: async (x) => { saved.push(x); } }) }) }; };
    const say = { name: 'X', why: 'Y', answers: told };

    it('the look-up is worked out for what they’ve said in the chat, and doesn’t ask it again', () => {
        const three = planOptions(data(), { ...at, type: 'body-parts', answers: told });
        expect(three.told).toMatchObject({ days: 5, minutes: 60, goal: 'muscle' });
        expect(three.starter).toMatchObject({ type: 'body-parts', passes: true });
        expect(three.askFirst.join(' ')).not.toMatch(/how many days|how long do you have|anything hurt|want most/i);
        expect(planOptions(data(), at).askFirst.join(' ')).toMatch(/how many days.*anything hurt/i);
    });
    it('as it is: what the coach saw is what gets saved', async () => {
        const ref = store();
        const { starter } = planOptions(data(), { ...at, type: 'body-parts', answers: told });
        const out = await designPlan(ref, { startFrom: 'starter', type: 'body-parts', ...say }, data(), at);
        expect(out.error).toBeUndefined();
        expect(ref.saved[0].order).toEqual(starter.order);
        expect(ref.saved[0].days.map(d => d.exercises.map(e => [e.name, e.sets]))).toEqual(starter.days.map(d => d.exercises.map(e => [e.name, e.sets])));
    });
    it('a friend’s plan is the same eight workouts in another order', async () => {
        const ref = store();
        const { starter } = planOptions(data(), { ...at, type: 'eight-workouts', answers: told });
        const order = [...starter.order.filter(k => k !== 'rest'), 'rest'];
        expect((await designPlan(ref, { startFrom: 'starter', type: 'eight-workouts', order, ...say }, data(), at)).error).toBeUndefined();
        expect(ref.saved[0].order).toEqual(order);
        expect(ref.saved[0].days).toHaveLength(8);
    });
    it('a plan they described is the plan they get: their rest days win over the app’s', async () => {
        const saves = store();
        const theirs = { startFrom: 'starter', type: 'eight-workouts', theyDescribed: { workouts: 8, daysBeforeRepeat: 9 }, ...say };
        const back = await designPlan(saves, theirs, data(), at);
        expect(back.error).toMatchObject({ code: 'plan_failed_check', problems: [expect.stringContaining('9 days before it repeats, rest days included, and this is 10')] });
        expect(saves.saved).toHaveLength(0);
        const out = await designPlan(saves, { ...theirs, order: ['c1', 'b1', 'l1', 's1', 'c2', 'b2', 'l2', 's2', 'rest'] }, data(), at);
        expect(out.error).toBeUndefined();
        const six = await designPlan(saves, { startFrom: 'starter', type: 'body-parts', theyDescribed: { workouts: 8 }, ...say }, data(), at);
        expect(six.error.problems).toEqual([expect.stringContaining('8 different workouts, and this has 6')]);
        for (const theyDescribed of [null, 'eight', {}, { workouts: '8' }]) expect((await designPlan(saves, { startFrom: 'starter', type: 'body-parts', theyDescribed, ...say }, data(), at)).error).toBeUndefined();
    });
    it('says how long to stay on it and what comes next, so the coach doesn’t make it up', async () => {
        const { result } = await designPlan(store(), { startFrom: 'starter', type: 'upper-lower', ...say, answers: { ...told, days: 4 } }, data(), at);
        expect(result.stayOnIt).toBe('8 to 16 weeks');
        expect(Object.values(PROGRAMS).map(p => p.name)).toContain(result.probablyNext);
    });
    it('one workout sent takes the place of its old self, and the preview keeps the rest', async () => {
        const ref = store();
        await designPlan(ref, { startFrom: 'starter', type: 'body-parts', ...say }, data(), at);
        const [first] = ref.saved;
        const arms = { key: 'arms', name: 'Arms only', exercises: first.days.find(d => d.key === 'arms').exercises.slice(1).map(e => ({ name: e.name, sets: e.sets, repRange: e.repRange })) };
        const out = await designPlan(ref, { startFrom: 'preview', days: [arms], ...say }, data(), { ...at, preview: first });
        expect(out.error).toBeUndefined();
        expect(ref.saved[1]).toMatchObject({ programId: 'body-parts', order: first.order });
        expect(ref.saved[1].days.map(d => d.name)).toEqual(first.days.map(d => (d.key === 'arms' ? 'Arms only' : d.name)));
    });
    it('a workout dropped from the order goes, and one added without a place in it is sent back', async () => {
        const ref = store();
        const four = await designPlan(ref, { startFrom: 'starter', type: 'upper-lower', ...say, answers: { ...told, days: 4 }, order: ['u1', 'l1', 'rest', 'u2', 'rest'] }, data(), at);
        expect(four.error).toBeUndefined();
        expect(ref.saved[0].days.map(d => d.key)).toEqual(['u1', 'l1', 'u2']);
        const lost = await designPlan(ref, { startFrom: 'starter', type: 'body-parts', ...say, days: [{ key: 'extra', name: 'Extra', exercises: [{ name: 'Cable Crunch', sets: 3 }] }] }, data(), at);
        expect(lost.error.code).toBe('plan_failed_check');
    });
    it('nothing to start from is said plainly', async () => {
        expect((await designPlan(ref, { startFrom: 'starter', ...say }, data(), at)).error.hint).toMatch(/Pass type/);
        expect((await designPlan(ref, { startFrom: 'preview', ...say }, data(), at)).error.code).toBe('not_found');
    });
});

describe('what the coach’s plans call their days', () => {
    const lettered = (names) => names.filter(n => /\s([A-Z]|\d+)$/.test(n));
    it('no letters: not in what it looks up, not on its cards, not in the plan', async () => {
        const answers = { days: 6, minutes: 60, goal: 'muscle', experience: 'years' };
        for (const type of ['push-pull-legs', 'chest-back']) {
            const { starter } = planOptions(data(), { ...at, type, answers });
            expect(starter.days.length).toBeGreaterThan(4);
            expect(lettered(starter.days.map(d => d.name))).toEqual([]);
            expect(starter.days[0].base).toBeUndefined();
        }
        for (const c of offerPrograms({ answers }, data(), at).actionCard.choices) expect(lettered(c.days)).toEqual([]);
        let saved = null;
        const keep = { collection: () => ({ doc: () => ({ set: async (x) => { saved = x; } }) }) };
        await designPlan(keep, { startFrom: 'starter', type: 'push-pull-legs', name: 'X', why: 'Y', answers }, data(), at);
        expect(saved.days.map(d => [d.name, d.category])).toEqual([
            ['Chest and triceps', 'push'], ['Upper back and biceps', 'pull'], ['Quads and hamstrings', 'legs'], ['Shoulders and chest', 'push'], ['Lats and biceps', 'pull'], ['Glutes and hamstrings', 'legs']]);
    });
});

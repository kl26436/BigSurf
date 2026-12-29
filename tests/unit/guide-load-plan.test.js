import { describe, expect, it } from 'vitest';
import { guideId, guidesLost, planGuideLoad } from '../../scripts/lib/guide-load-plan.mjs';
import { makeToolExecutors } from '../../functions/coach-tools.js';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';

const g = (slug, more = {}) => ({ slug, steps: ['Go'], mistakes: ['Stop'], works: ['Shins'], also: [], searchNames: ['Other'], ...more });
const file = (kind, slug) => `exercise-media/${kind}-${slug}`;

describe('planGuideLoad', () => {
    it('uses the live library\'s spelling, and lists what it skips', () => {
        const p = planGuideLoad({ 'toe lift': g('a'), 'Not Yet': g('b') }, ['Toe Lift', 'My Row'], file);
        expect(p.docs).toHaveLength(1);
        expect(p.docs[0]).toMatchObject({ id: 'toe-lift', name: 'Toe Lift', clip: 'exercise-media/clip-a', names: ['Other'] });
        expect(p.notInLibrary).toEqual(['Not Yet']);
        expect(p.noGuide).toEqual(['My Row']);
    });

    it('allows a guide with no clip, but reports a clip that should be there and is not', () => {
        const p = planGuideLoad({ A: g(null), B: g('gone') }, ['A', 'B'], () => null);
        expect(p.docs[0].clip).toBeNull();
        expect(p.missingFiles).toHaveLength(2);
    });

    it('carries the small picture, and loads fine without one', () => {
        const noThumb = (kind, slug) => (kind === 'thumb' ? null : file(kind, slug));
        expect(planGuideLoad({ A: g('a') }, ['A'], file).docs[0].thumb).toBe('exercise-media/thumb-a');
        const p = planGuideLoad({ A: g('a') }, ['A'], noThumb);
        expect(p.docs[0].thumb).toBeNull();
        expect(p.missingFiles).toEqual([]);
    });

    it('refuses two names that would overwrite each other', () => {
        expect(() => planGuideLoad({ 'Pull-Up': g('a'), 'Pull Up': g('a') }, ['Pull-Up', 'Pull Up'], file)).toThrow(/share the id/);
        expect(guideId("Farmer's Carry (heavy)")).toBe('farmer-s-carry-heavy');
    });
});

describe('guidesLost', () => {
    it('names every exercise that has a guide today and would lose it', () => {
        const live = { guides: [{ name: 'Toe Lift' }, { name: 'My Row' }] };
        expect(guidesLost(live, [{ name: 'toe lift' }])).toEqual(['My Row']);
        expect(guidesLost(live, [{ name: 'Toe Lift' }, { name: 'My Row' }, { name: 'New' }])).toEqual([]);
        expect(guidesLost(undefined, [{ name: 'New' }])).toEqual([]);
    });
});

describe('get_exercise_guide', () => {
    const tools = (seed) => makeToolExecutors({ db: fakeAdminDb(seed), userId: 'u1' });
    const seed = {
        'exerciseGuides/_index': { guides: [{ id: 'toe-lift', name: 'Toe Lift', clip: 'https://x.test/a.mp4', still: null, names: ['Standing Toe Raise'] }] },
        'exerciseGuides/toe-lift': { steps: ['Go'], mistakes: ['Stop'], works: ['Shins'], also: [], clipNote: 'Use both feet.' },
    };

    it('finds the exercise by its name or another name', async () => {
        for (const exercise of ['toe lift', 'standing toe-raise']) {
            expect(await tools(seed).get_exercise_guide({ exercise })).toMatchObject({ exercise: 'Toe Lift', steps: ['Go'], commonMistakes: ['Stop'], animation: 'Use both feet.' });
        }
    });

    it('never hands the coach a file address', async () => {
        expect(JSON.stringify(await tools(seed).get_exercise_guide({ exercise: 'Toe Lift' }))).not.toContain('http');
    });

    it('says not_found when there is no guide, or none are loaded', async () => {
        expect((await tools(seed).get_exercise_guide({ exercise: 'Nope' })).error.code).toBe('not_found');
        expect((await tools({}).get_exercise_guide({ exercise: 'Toe Lift' })).error.code).toBe('not_found');
    });
});

// @vitest-environment jsdom
// Exercise guides: the index, search by other names, the row picture, the sheet
// and the page section. The guide text here is made up.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store, control } = vi.hoisted(() => ({ store: new Map(), control: {} }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store, control);
});
const { video } = vi.hoisted(() => ({ video: { url: null, source: null } }));
vi.mock('../../js/core/workout/form-video.js', async (orig) => ({ ...(await orig()), resolveFormVideo: async () => video }));

import { AppState } from '../../js/core/utils/app-state.js';
import { clearGuideCache, guideFor, guideNameMatches, loadGuideIndex } from '../../js/core/features/exercise-guides.js';
import {
    closeExerciseGuide, guideTextHtml, guideThumbHtml, hydrateGuideSection, setGuideTab, showExerciseGuide,
} from '../../js/core/ui/exercise-guide-ui.js';

const CLIP = 'https://firebasestorage.googleapis.com/v0/b/x/o/exercise-media%2Fa.mp4?alt=media&token=t';
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)); };
const sheet = () => document.getElementById('exercise-guide-sheet');

beforeEach(async () => {
    closeExerciseGuide();
    clearGuideCache();
    store.clear();
    vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    document.body.innerHTML = '<div id="app"></div>';
    AppState.currentUser = { uid: 'u1' };
    Object.assign(video, { url: null, source: null });
    store.set('exerciseGuides/_index', { guides: [
        { id: 'toe-lift', name: 'Toe Lift', still: 'https://x.test/a.webp', clip: CLIP, names: ['Standing Toe Raise'] },
        { id: 'farmer-s-lift', name: "Farmer's Lift", still: 'https://x.test/b.webp', clip: null, names: [] },
    ] });
    store.set('exerciseGuides/toe-lift', { steps: ['Lift <b>up</b>'], mistakes: ['Rushing'], works: ['Shins'], also: [], clipNote: 'Use both feet.' });
});

describe('the index', () => {
    it('finds a guide by name in any case, and nothing before it has loaded', async () => {
        expect(guideFor('Toe Lift')).toBeNull();
        expect(guideThumbHtml('Toe Lift')).toBe('');
        expect(await loadGuideIndex()).toBe(true);
        expect(guideFor(' toe LIFT ').id).toBe('toe-lift');
        expect(guideFor('My own exercise')).toBeNull();
    });

    it('matches a search on the other names only for that exercise', async () => {
        await loadGuideIndex();
        expect(guideNameMatches({ name: 'Toe Lift' }, 'standing toe')).toBe(true);
        expect(guideNameMatches({ name: "Farmer's Lift" }, 'standing toe')).toBe(false);
        expect(guideNameMatches({ name: 'My own exercise' }, 'standing')).toBe(false);
    });

    it('is quiet when nothing has been loaded into Firebase, or nobody is signed in', async () => {
        store.clear();
        expect(await loadGuideIndex()).toBe(false);
        AppState.currentUser = null;
        expect(await loadGuideIndex()).toBe(false);
    });
});

describe('the picture on a row', () => {
    it('opens the guide without also adding the exercise, and survives an apostrophe', async () => {
        await loadGuideIndex();
        const row = document.createElement('div');
        const added = vi.fn();
        row.addEventListener('click', added);
        row.innerHTML = guideThumbHtml("Farmer's Lift");
        document.body.append(row);
        globalThis.jsdom.window.showExerciseGuide = showExerciseGuide; // the page's own window, where inline handlers look
        row.querySelector('button').click();
        await flush();
        expect(added).not.toHaveBeenCalled();
        expect(sheet().textContent).toContain("Farmer's Lift");
    });
});

describe('the sheet', () => {
    beforeEach(loadGuideIndex);

    it('plays the clip with no browser controls (the license allows no download button)', async () => {
        await showExerciseGuide('Toe Lift');
        const v = sheet().querySelector('video');
        expect(v.getAttribute('src')).toBe(CLIP);
        expect(v.hasAttribute('controls')).toBe(false);
        expect(sheet().querySelector('a[href*="exercise-media"], a[download]')).toBeNull();
    });

    it('shows the note, steps and muscles, with mistakes closed and the text escaped', async () => {
        await showExerciseGuide('Toe Lift');
        await flush();
        expect(sheet().textContent).toContain('Use both feet.');
        expect(sheet().querySelector('.guide-steps li').textContent).toBe('Lift <b>up</b>');
        expect(sheet().querySelector('details').open).toBe(false);
        expect(sheet().querySelector('.guide-muscles').textContent).not.toContain('Also');
    });

    it('offers the machine tab only for a video of that machine, and loads its player on first open', async () => {
        Object.assign(video, { url: 'https://youtu.be/n8TOta_pfr4', source: 'exercise' });
        await showExerciseGuide('Toe Lift', { equipmentName: 'Shin Machine' });
        expect(sheet().querySelector('.guide-tabs')).toBeNull();

        video.source = 'equipment';
        await showExerciseGuide('Toe Lift', { equipmentName: 'Shin Machine', settings: [{ label: 'Seat', value: '4' }] });
        expect(sheet().querySelector('iframe')).toBeNull();
        HTMLMediaElement.prototype.pause = vi.fn();
        setGuideTab('machine');
        expect(sheet().querySelector('iframe').src).toContain('n8TOta_pfr4');
        expect(sheet().querySelector('[data-guide-tab="machine"]').textContent).toContain('Seat 4');
        expect(sheet().querySelector('[data-guide-tab="move"]').hidden).toBe(true);
    });

    it('opens nothing for an exercise with no guide', async () => {
        await showExerciseGuide('My own exercise');
        expect(sheet()).toBeNull();
    });
});

describe('the exercise page', () => {
    it('fills the section when there is a guide and leaves it empty when there is not', async () => {
        document.body.innerHTML = '<div id="a"></div><div id="b"></div>';
        await hydrateGuideSection(document.getElementById('a'), 'Toe Lift');
        await hydrateGuideSection(document.getElementById('b'), 'My own exercise');
        expect(document.getElementById('a').textContent).toContain('How to do it');
        expect(document.getElementById('b').innerHTML).toBe('');
    });

    it('draws nothing for empty lists', () => {
        expect(guideTextHtml({ steps: [], mistakes: [], works: [], also: [], clipNote: null }).trim()).toBe('');
    });
});

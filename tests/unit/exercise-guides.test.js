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
import { clearGuideCache, guideFor, guideNameMatches, loadGuide, loadGuideIndex, prepareGuides } from '../../js/core/features/exercise-guides.js';
import {
    closeExerciseGuide, guideHeroHtml, guideSmallHtml, guideTextHtml, guideThumbHtml, hydrateGuideSection, keepClips, muscleLabel, setGuideTab, showExerciseGuide, toggleGuideClip,
} from '../../js/core/ui/exercise-guide-ui.js';

const CLIP = 'https://firebasestorage.googleapis.com/v0/b/x/o/exercise-media%2Fa.mp4?alt=media&token=t';
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)); };
const sheet = () => document.getElementById('exercise-guide-sheet');

beforeEach(async () => {
    vi.restoreAllMocks();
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

describe('the steps, before they are asked for', () => {
    it('open from the phone, with a newer copy fetched for next time', async () => {
        await loadGuideIndex();
        const fb = await import('../../js/core/data/firebase-config.js');
        const old = store.get('exerciseGuides/toe-lift');
        const kept = vi.spyOn(fb, 'getDocFromCache').mockResolvedValue({ exists: () => true, data: () => ({ ...old, steps: ['Kept'] }) });
        vi.spyOn(fb, 'getDoc').mockImplementation(async () => { await new Promise(r => setTimeout(r, 5)); return { exists: () => true, data: () => old }; });
        expect((await loadGuide('Toe Lift')).steps).toEqual(['Kept']);
        expect(kept).toHaveBeenCalled();
        await vi.waitFor(async () => expect((await loadGuide('Toe Lift')).steps).toEqual(old.steps));
    });

    it('are read for the exercises that have a guide, and says when some could not be', async () => {
        expect(await prepareGuides(['Toe Lift', 'My own exercise'])).toBe(true);
        store.delete('exerciseGuides/toe-lift');
        expect((await loadGuide('Toe Lift')).steps).toHaveLength(1);
        AppState.currentUser = null;
        clearGuideCache();
        expect(await prepareGuides(['Toe Lift'])).toBe(false);
    });
});

describe('the picture on a row', () => {
    it('is the small picture when there is one; the clip keeps its own full-size still', async () => {
        store.set('exerciseGuides/_index', { guides: [
            { id: 'toe-lift', name: 'Toe Lift', still: 'https://x.test/a.webp', thumb: 'https://x.test/lit.webp', clip: CLIP, names: [] },
        ] });
        await loadGuideIndex();
        expect(guideThumbHtml('Toe Lift')).toContain('src="https://x.test/lit.webp"');
        await showExerciseGuide('Toe Lift');
        await flush();
        expect([...sheet().querySelectorAll('.guide-clip__still')].map(i => i.getAttribute('src'))).toEqual(['https://x.test/lit.webp', 'https://x.test/a.webp']);
    });

    // From the gym, Dec 29: a big empty box where the calf raise should have been.
    it('is never an empty box: the still, then the small picture, then a dumbbell', async () => {
        store.set('exerciseGuides/_index', { guides: [
            { id: 'toe-lift', name: 'Toe Lift', still: 'https://x.test/a.webp', thumb: 'https://x.test/lit.webp', clip: CLIP, names: [] },
        ] });
        await loadGuideIndex();
        await showExerciseGuide('Toe Lift');
        await flush();
        const pictures = () => [...sheet().querySelectorAll('.guide-clip__still')];
        const v = sheet().querySelector('.guide-clip video');
        expect(v.hasAttribute('data-has-frame')).toBe(false); // nothing of it is shown yet
        pictures()[1].dispatchEvent(new Event('error'));
        expect(pictures().map(i => i.getAttribute('src'))).toEqual(['https://x.test/lit.webp']);
        pictures()[0].dispatchEvent(new Event('error'));
        expect(pictures()).toEqual([]);
        expect(sheet().querySelector('.guide-clip .fa-dumbbell')).toBeTruthy();
        v.dispatchEvent(new Event('playing'));
        expect(v.hasAttribute('data-has-frame')).toBe(true);
        v.dispatchEvent(new Event('error'));
        expect(v.hasAttribute('data-has-frame')).toBe(false);
    });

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

describe('the picture beside an exercise', () => {
    beforeEach(async () => {
        store.set('exerciseGuides/_index', {
            guides: [
                { id: 'toe-raise', name: 'Toe Raise', still: 'https://x.test/a.webp', thumb: 'https://x.test/move.webp', clip: CLIP, names: [] },
                { id: 'rower', name: 'Rowing Machine', still: 'https://x.test/r.webp', clip: CLIP, names: [] },
                { id: 'words', name: 'Words Only', still: null, thumb: null, clip: null, names: [] },
            ],
        });
        await loadGuideIndex();
    });

    it('is its own, with the still as a fallback', () => {
        expect(guideThumbHtml('Toe Raise')).toContain('src="https://x.test/move.webp"');
        expect(guideThumbHtml('Rowing Machine')).toContain('src="https://x.test/r.webp"');
    });

    it('is an icon when there is none, and a button only when there is a guide to open', () => {
        const mine = guideThumbHtml('My Lat Pulldown');
        expect(mine).toContain('fa-dumbbell');
        expect(mine).not.toMatch(/<button|<img/);
        expect(guideThumbHtml('Words Only')).toMatch(/<button[\s\S]*<i class="fas/);
    });

    it('is nothing before the guides are loaded', () => {
        clearGuideCache();
        expect(guideThumbHtml('Toe Raise')).toBe('');
    });

    it('gives a large clip with its own button for the steps, and a small picture, only where there is a clip', () => {
        const root = document.createElement('div');
        root.innerHTML = guideHeroHtml('Toe Raise', { onclick: 'awToggleClip(0)' });
        expect(root.querySelector('.guide-clip').getAttribute('onclick')).toBe('awToggleClip(0)');
        expect(root.querySelector('.guide-clip button')).toBeNull();
        expect(root.querySelector('.guide-large__steps').getAttribute('onclick')).toContain('showExerciseGuide');
        expect(root.innerHTML).not.toContain('controls');
        const o = { onclick: 'x()' };
        expect(guideSmallHtml('Toe Raise', o)).toContain('aria-expanded="false"');
        expect(guideHeroHtml('Words Only', o) + guideSmallHtml('Words Only', o) + guideHeroHtml('Unknown', o)).toBe('');
    });

    it('keeps the same clip through a redraw, pointed at where the exercise is now', () => {
        const root = document.createElement('div');
        document.body.append(root);
        const draw = (name, i) => () => { root.innerHTML = guideHeroHtml(name, { onclick: `awShowGuide(${i})` }); };
        keepClips(root, draw('Toe Raise', 0));
        const video = root.querySelector('video');
        keepClips(root, draw('Toe Raise', 2));
        expect(root.querySelector('video')).toBe(video);
        expect(root.querySelector('.guide-clip').getAttribute('onclick')).toBe('awShowGuide(2)');
        keepClips(root, () => { root.innerHTML = ''; });
        expect(root.querySelector('video')).toBeNull();
        root.remove();
    });

    it('names the muscle, else the body part', () => {
        expect(muscleLabel('Cable Rear Delt Fly', 'Shoulders')).toBe('Rear delts');
        expect(muscleLabel('Treadmill', 'Cardio')).toBe('Cardio');
        expect(muscleLabel('Something odd')).toBe('');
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

    describe('keeping the clip moving (it froze after a visit to the machine tab, Dec 27)', () => {
        // jsdom has no player: keep `paused` ourselves and send the events a browser would.
        let blocked, moving;
        beforeEach(async () => {
            blocked = false;
            moving = new WeakSet();
            const P = HTMLMediaElement.prototype;
            vi.spyOn(P, 'paused', 'get').mockImplementation(function () { return !moving.has(this); });
            vi.spyOn(P, 'play').mockImplementation(async function () {
                if (blocked) throw new DOMException('blocked', 'NotAllowedError');
                moving.add(this);
                this.dispatchEvent(new Event('play'));
            });
            vi.spyOn(P, 'pause').mockImplementation(function () { if (moving.delete(this)) this.dispatchEvent(new Event('pause')); });
            Object.assign(video, { url: 'https://cdn.test/machine.mp4', source: 'equipment' });
            await showExerciseGuide('Toe Lift', { equipmentName: 'Shin Machine' });
        });
        const clip = () => sheet().querySelector('.guide-clip video');
        const mark = () => !clip().parentElement.querySelector('.guide-clip__play').hidden;
        const comeBack = () => document.dispatchEvent(new Event('visibilitychange'));

        it('starts again on the way back, and the machine\'s player is gone', async () => {
            await clip().play();
            setGuideTab('machine');
            expect(clip().paused).toBe(true);
            const machine = sheet().querySelector('[data-guide-player-slot] video');
            await machine.play();
            setGuideTab('move');
            expect(clip().paused).toBe(false);
            expect(mark()).toBe(false);
            expect(machine.paused).toBe(true);
            expect(machine.isConnected).toBe(false);
            setGuideTab('machine');
            expect(sheet().querySelectorAll('[data-guide-player-slot] video')).toHaveLength(1);
        });

        it('starts even when the first switch came before the clip had begun', () => {
            setGuideTab('machine');
            setGuideTab('move');
            expect(clip().paused).toBe(false);
        });

        it('stays paused when it was paused by a tap', async () => {
            await clip().play();
            toggleGuideClip(clip().parentElement);
            setGuideTab('machine');
            setGuideTab('move');
            comeBack();
            expect(clip().paused).toBe(true);
            expect(mark()).toBe(true);
        });

        it('starts again when the app comes back, but not behind the machine tab', async () => {
            await clip().play();
            clip().pause(); // the phone did this
            comeBack();
            expect(clip().paused).toBe(false);
            setGuideTab('machine');
            comeBack();
            expect(clip().paused).toBe(true);
        });

        it('shows the play mark when the phone blocks autoplay, and a tap plays it', async () => {
            clip().pause();
            blocked = true;
            comeBack();
            await flush();
            expect(mark()).toBe(true);
            blocked = false; // a tap is allowed to
            toggleGuideClip(clip().parentElement);
            expect(clip().paused).toBe(false);
            expect(mark()).toBe(false);
        });

        it('shows no play mark while a clip loads, and starts a failed one again by itself', async () => {
            expect(mark()).toBe(false);
            vi.useFakeTimers();
            try {
                const load = vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
                const v = clip();
                v.pause();
                v.play.mockImplementation(async () => { throw new DOMException('no signal', 'NotSupportedError'); });
                v.dispatchEvent(new Event('error'));
                await vi.advanceTimersByTimeAsync(1000);
                expect(load).toHaveBeenCalledTimes(1);
                expect(mark()).toBe(false);
                v.play.mockImplementation(async function () { moving.add(this); this.dispatchEvent(new Event('playing')); });
                await vi.advanceTimersByTimeAsync(2000);
                expect(load).toHaveBeenCalledTimes(2);
                expect(v.paused).toBe(false);
                await vi.advanceTimersByTimeAsync(60000);
                expect(load).toHaveBeenCalledTimes(2);
            } finally { vi.useRealTimers(); }
        });

        it('starts a blocked clip on the next tap anywhere, and a tap on the clip does only that', async () => {
            const block = async () => { clip().pause(); blocked = true; comeBack(); await flush(); blocked = false; };
            await block();
            document.getElementById('app').click();
            expect(clip().paused).toBe(false);
            await block();
            const onclick = vi.fn();
            clip().parentElement.removeAttribute('onclick');
            clip().parentElement.addEventListener('click', onclick);
            clip().click();
            expect(clip().paused).toBe(false);
            expect(onclick).not.toHaveBeenCalled(); // it would have shrunk or paused it
            clip().click();
            expect(onclick).toHaveBeenCalledTimes(1);
        });

        it('is fresh and moving after closing on the machine tab and reopening', async () => {
            setGuideTab('machine');
            closeExerciseGuide();
            await showExerciseGuide('Toe Lift', { equipmentName: 'Shin Machine' });
            expect(clip().hasAttribute('autoplay')).toBe(true);
            expect(clip().hasAttribute('data-wants-play')).toBe(true);
            expect(sheet().querySelector('[data-guide-tab="move"]').hidden).toBe(false);
        });

        it('never starts by itself with reduced motion', async () => {
            window.matchMedia = () => ({ matches: true });
            await showExerciseGuide('Toe Lift', { equipmentName: 'Shin Machine' });
            delete window.matchMedia;
            setGuideTab('machine');
            setGuideTab('move');
            comeBack();
            expect(clip().paused).toBe(true);
        });
    });

    it('opens nothing for an exercise with no guide', async () => {
        await showExerciseGuide('My own exercise');
        expect(sheet()).toBeNull();
    });
});

describe('the exercise page', () => {
    it('shows the clip and the steps, and says so when there are none', async () => {
        const at = (id) => document.getElementById(id);
        document.body.innerHTML = '<div id="clip"></div><div id="steps"></div><div id="clip2"></div><div id="steps2"></div>';
        await hydrateGuideSection(at('clip'), at('steps'), 'Toe Lift');
        await hydrateGuideSection(at('clip2'), at('steps2'), 'My own exercise');
        expect(at('clip').querySelector('.guide-clip video')).toBeTruthy();
        expect(at('steps').querySelector('.guide-steps')).toBeTruthy();
        expect(at('clip2').innerHTML).toBe('');
        expect(at('steps2').textContent).toBe('No animation or steps for this one yet.');
    });

    it('draws nothing for empty lists', () => {
        expect(guideTextHtml({ steps: [], mistakes: [], works: [], also: [], clipNote: null }).trim()).toBe('');
    });
});

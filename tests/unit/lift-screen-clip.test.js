// @vitest-environment jsdom
// The animation on the lift screen: large until the first set is in, then a play
// button, and not restarted by the redraw that follows every tap. Same clip in an
// opened exercise on the workout page. Real modules.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const { clearGuideCache, loadGuideIndex } = await import('../../js/core/features/exercise-guides.js');

Element.prototype.scrollIntoView = () => {};
HTMLMediaElement.prototype.play = () => Promise.resolve();
const $ = (sel) => document.querySelector(sel);

beforeEach(() => {
    document.body.innerHTML = '<div id="active-workout"></div>';
    store.clear();
    clearGuideCache();
    store.set('exerciseGuides/_index', { guides: [
        { id: 'press', name: 'Leg Press', still: 'https://x.test/p.webp', thumb: 'https://x.test/pm.webp', clip: 'https://x.test/p.mp4', names: [] },
        { id: 'words', name: 'Words Only', still: null, thumb: null, clip: null, names: [] },
    ] });
    Object.assign(AppState, {
        currentUser: { uid: 'u1' }, settings: {}, exerciseUnits: {}, globalUnit: 'lbs', workoutStartTime: new Date(),
        currentSessionBodyWeightLbs: 180, _cachedEquipment: [],
    });
});

function lift(name, sets) {
    AppState.currentWorkout = { name: 'Legs', exercises: [{ name, sets: 2, reps: 8, bodyPart: 'Legs' }] };
    AppState.savedData = { workoutType: 'Legs', date: '2026-12-28', exercises: { exercise_0: { sets } } };
    aw.renderAll();
}
const open = { reps: 8, weight: 100, completed: false };
const done = { ...open, completed: true };

describe('the animation on the lift screen', () => {
    it('is large before the first set, and a play button after it', async () => {
        await loadGuideIndex();
        lift('Leg Press', [open, open]);
        expect($('.aw-hero__clip video').getAttribute('src')).toBe('https://x.test/p.mp4');
        expect($('.guide-play')).toBeNull();
        lift('Leg Press', [done, open]);
        expect($('.aw-hero__clip video')).toBeNull();
        expect($('.aw-hero__pic .guide-play').getAttribute('onclick')).toBe('awShowGuide(0)');
    });

    it('carries on through a redraw', async () => {
        await loadGuideIndex();
        lift('Leg Press', [open, open]);
        const video = $('.aw-hero__clip video');
        aw.renderAll();
        expect($('.aw-hero__clip video')).toBe(video);
    });

    it('arrives on the first lift when the guides load after the screen', async () => {
        lift('Leg Press', [open, open]);
        expect($('.aw-hero__icon')).not.toBeNull();
        await vi.waitFor(() => expect($('.aw-hero__clip video')).not.toBeNull());
        expect($('.aw-hero__icon')).toBeNull();
    });

    it('leaves the icon where there is no guide, and the steps one tap away where there is no clip', async () => {
        await loadGuideIndex();
        lift('My own thing', [open]);
        expect($('.aw-hero__icon')).not.toBeNull();
        expect($('.aw-hero video')).toBeNull();
        lift('Words Only', [open]);
        expect($('.aw-hero__pic button.guide-thumb').getAttribute('onclick')).toBe('awShowGuide(0)');
    });
});

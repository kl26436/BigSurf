// @vitest-environment jsdom
// The animation on the lift screen: large for an exercise that's new to someone,
// small once a set is in or for one they've done, a tap changes it and that's
// remembered. Not restarted by the redraw that follows every tap. Same clip in an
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
        currentSessionBodyWeightLbs: 180, _cachedEquipment: [], workouts: [],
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
    const large = () => !!$('.aw-hero__clip video');
    const past = (over = {}) => [{ date: '2026-12-01', completedAt: '2026-12-01T10:00:00Z', exercises: { exercise_0: { name: 'Leg Press' } }, ...over }];

    it('is large for a new exercise, and small once a set is in', async () => {
        await loadGuideIndex();
        lift('Leg Press', [open, open]);
        expect($('.aw-hero__clip video').getAttribute('src')).toBe('https://x.test/p.mp4');
        expect($('.aw-hero__pic').children).toHaveLength(0);
        expect($('.guide-large__steps').getAttribute('onclick')).toBe('awShowGuide(0)');
        lift('Leg Press', [done, open]);
        expect(large()).toBe(false);
        expect($('.aw-hero__pic img').getAttribute('src')).toBe('https://x.test/pm.webp');
    });

    it('is small for one done in a finished workout, not for the one going on now', async () => {
        await loadGuideIndex();
        AppState.workouts = past();
        lift('Leg Press', [open]);
        expect(large()).toBe(false);
        AppState.workouts = past({ completedAt: null });
        lift('Leg Press', [open]);
        expect(large()).toBe(true);
    });

    it('changes size on a tap and stays that way, for that exercise only', async () => {
        await loadGuideIndex();
        AppState.workouts = past();
        lift('Leg Press', [open]);
        window.awToggleClip(0);
        expect(large()).toBe(true);
        lift('Leg Press', [done]);
        expect(large()).toBe(true);
        expect(AppState.settings.largeClips).toEqual({ press: true });
        window.awToggleClip(0);
        expect(large()).toBe(false);
        AppState.workouts = [];
        lift('Leg Press', [open]);
        expect(large()).toBe(false);
    });

    it('is started by the tap that enlarges it, and the steps of every lift are read ahead', async () => {
        await loadGuideIndex();
        store.set('exerciseGuides/press', { steps: ['Push'] });
        AppState.workouts = past();
        lift('Leg Press', [open]);
        const play = vi.spyOn(HTMLMediaElement.prototype, 'play');
        window.awToggleClip(0);
        expect(play.mock.contexts).toContain($('.aw-hero__clip video')); // before the tap is over: Low Power Mode allows only that
        await new Promise(r => setTimeout(r, 20));
        window.awShowGuide(0);
        await Promise.resolve(); await new Promise(r => setTimeout(r, 0));
        expect($('#exercise-guide-sheet .guide-steps').textContent).toBe('Push');
        window.closeExerciseGuide();
    });

    it('has the steps in the exercise menu at either size', async () => {
        await loadGuideIndex();
        AppState.workouts = past();
        lift('Leg Press', [open]);
        aw.awToggleExerciseMenu(0);
        expect($('.aw-ex-menu').textContent).toContain('How to do it');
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

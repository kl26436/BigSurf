// @vitest-environment jsdom
// Run sheet step 4: Settings had "Auto-start timer", "Rest timer sound" and
// "Timer vibration", and none of them did anything. The timer always started
// and always buzzed, and never made a sound. Real lift screen + settings page.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const { renderSettings } = await import('../../js/core/ui/settings-ui.js');

Element.prototype.scrollIntoView = () => {};

const banner = () => document.getElementById('aw-rest-banner');
const counting = () => !!banner() && !banner().classList.contains('hidden') && !!document.getElementById('aw-rest-time')
    && !banner().classList.contains('aw-rest-timer--offer');
const offered = () => !!banner()?.classList.contains('aw-rest-timer--offer') && !banner().classList.contains('hidden');

/** A stand-in for the browser's audio, counting the tones started. */
function fakeAudio() {
    const tones = [];
    class Ctx {
        constructor() { this.state = 'running'; this.currentTime = 0; this.destination = {}; }
        resume() { return Promise.resolve(); }
        createOscillator() { return { frequency: { value: 0 }, connect() {}, start: () => tones.push('tone'), stop() {} }; }
        createGain() { return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} }; }
    }
    window.AudioContext = Ctx;
    return tones;
}

function startWorkout(settings) {
    AppState.settings = { ...settings };
    AppState.currentWorkout = { name: 'Push A', exercises: [{ name: 'Bench Press', sets: 3, reps: 8 }] };
    AppState.savedData = { workoutType: 'Push A', exercises: { exercise_0: { sets: [{ reps: 8, weight: 135, originalUnit: 'lbs', completed: false }] } } };
    AppState.exerciseUnits = {};
    AppState.globalUnit = 'lbs';
    AppState.workoutStartTime = new Date();
    aw.renderAll();
    aw.awToggleSet(0, 0);
}

beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="active-workout"></div>';
    navigator.vibrate = vi.fn(() => true);
    window.matchMedia = () => ({ matches: false });
});
afterEach(() => {
    aw.awRestSkip();
    vi.useRealTimers();
    delete navigator.vibrate;
    delete window.AudioContext;
});

describe('Auto-start timer', () => {
    it('on (the default): ticking a set starts the rest', () => {
        startWorkout({});
        expect(counting()).toBe(true);
    });

    it('off: ticking a set offers the rest, and Start begins it', () => {
        startWorkout({ restTimerAutoStart: false });
        expect(counting()).toBe(false);
        expect(offered()).toBe(true);
        const start = banner().querySelector('button[onclick*="awRestStart"]');
        expect(start.textContent.trim()).toBe('Start rest');
        aw.awRestStart();
        expect(counting()).toBe(true);
    });
});

describe('when rest runs out', () => {
    const runOut = () => vi.advanceTimersByTime(91 * 1000);

    it('vibrates by default, and not when vibration is off', () => {
        startWorkout({});
        navigator.vibrate.mockClear(); // the tick's own tap
        runOut();
        expect(navigator.vibrate).toHaveBeenCalled();

        aw.awRestSkip();
        startWorkout({ restTimerVibration: false });
        navigator.vibrate.mockClear();
        runOut();
        expect(navigator.vibrate).not.toHaveBeenCalled();
    });

    it('is silent by default, and chimes when sound is on', () => {
        const tones = fakeAudio();
        startWorkout({});
        runOut();
        expect(tones).toEqual([]);

        aw.awRestSkip();
        startWorkout({ restTimerSound: true });
        runOut();
        expect(tones.length).toBeGreaterThan(0);
    });
});

describe('the vibration switch in Settings', () => {
    const row = () => {
        document.body.innerHTML = '<div id="settings-content"></div>';
        AppState.settings = {};
        renderSettings();
        return document.querySelector('[aria-label="Timer vibration"]');
    };

    it('is there where the phone can vibrate', () => {
        expect(row()).not.toBeNull();
    });

    it('is hidden where it cannot, as on an iPhone', () => {
        delete navigator.vibrate;
        expect(row()).toBeNull();
    });
});

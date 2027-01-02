// @vitest-environment jsdom
// The rest timer on the iPhone's lock screen: what the web code tells the app, and what it
// does with +30s and Skip tapped there. The app's own side is phone/ios/App/App/RestCard.swift.

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const { store, push } = vi.hoisted(() => ({
    store: new Map(),
    push: { scheduleRestNotification: vi.fn(async () => 'id'), cancelRestNotification: vi.fn(async () => {}), isFCMAvailable: () => true, initializeFCM: vi.fn(async () => false), unsubscribeThisDevice: async () => {} },
}));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/utils/push-notification-manager.js', () => push);
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');

const NOW = new Date('2026-12-31T17:42:00Z').getTime();
const sets = (done, open, weight = 195) => [...Array(done).fill(true), ...Array(open).fill(false)].map((completed) => ({ reps: 10, weight, originalUnit: 'lbs', completed }));
const rest = () => aw.whereInWorkout(AppState.currentWorkout.exercises, AppState.savedData.exercises).rest;
const card = () => phone.showRest.mock.lastCall?.[0];
const banner = () => document.getElementById('aw-rest-banner');
const settle = () => vi.advanceTimersByTimeAsync(0);
const comeBack = async () => { document.dispatchEvent(new Event('visibilitychange')); await settle(); };

let phone, change;
beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    vi.clearAllMocks();
    change = {};
    phone = {
        alerts: () => 'granted',
        buzz: vi.fn(async () => {}),
        chime: vi.fn(async () => {}),
        showRest: vi.fn(async () => {}),
        endRest: vi.fn(async () => {}),
        restOver: vi.fn(async () => {}),
        onRestChange: vi.fn(),
        takeRestChange: vi.fn(async () => { const c = change; change = {}; return c; }),
    };
    window.phoneApp = phone;
    window.matchMedia = () => ({ matches: false });
    Element.prototype.scrollIntoView = () => {};
    document.body.innerHTML = '<div id="active-workout"></div>';
    AppState.settings = { restTimerDuration: 90 };
    AppState.exerciseUnits = {};
    AppState.globalUnit = 'lbs';
    AppState.workoutStartTime = new Date();
    AppState.currentWorkout = { name: 'Push', exercises: [{ name: 'Bench Press', sets: 3, reps: 10 }, { name: 'Cable Fly', sets: 3, reps: 12 }] };
    AppState.savedData = { workoutType: 'Push', exercises: { exercise_0: { sets: sets(1, 2) }, exercise_1: { sets: sets(0, 3, 40) } } };
    aw.renderActiveWorkout();
});
afterEach(async () => {
    aw.stopRest();
    await settle();
    delete window.phoneApp;
    vi.useRealTimers();
});

describe('the rest on the lock screen', () => {
    it('a ticked set shows the next one, with its numbers', () => {
        aw.awToggleSet(0, 1);
        expect(card()).toEqual({ exercise: 'Bench Press', detail: 'Set 3 of 3 · 10 × 195 lb', startsAt: NOW, endsAt: NOW + 90000, alertBody: 'Time for Bench Press', alertSound: true, lateBody: 'You’re 2 minutes past your rest. Next: Bench Press, Set 3 of 3 · 10 × 195 lb' });
    });

    it('after the last set of an exercise the card and the alert name the next exercise', () => {
        aw.awToggleSet(0, 1);
        aw.awToggleSet(0, 2);
        expect(card()).toMatchObject({ exercise: 'Cable Fly', detail: 'Set 1 of 3 · 10 × 40 lb', alertBody: 'Time for Cable Fly' });
        expect(push.scheduleRestNotification).toHaveBeenLastCalledWith(90, 'Cable Fly', '');
        expect(card().lateBody).toBe(''); // on to another machine: no second buzz
    });

    it('a tick or Dismiss after the rest ran out drops the second alert', () => {
        aw.awToggleSet(0, 1);
        vi.advanceTimersByTime(91000);
        push.cancelRestNotification.mockClear();
        aw.awRestDismiss();
        expect(push.cancelRestNotification).toHaveBeenCalled();
    });

    it('a set keeps how long its rest was meant to be, with +30s', () => {
        aw.awToggleSet(0, 1);
        aw.awRestAdd30();
        expect(AppState.savedData.exercises.exercise_0.sets[1].restSec).toBe(120);
    });

    it('after the very last set it says so', () => {
        AppState.savedData.exercises.exercise_1.sets = sets(2, 1, 40);
        aw.awJumpTo(1);
        aw.awToggleSet(1, 2);
        expect(card()).toMatchObject({ exercise: 'Last set done', detail: '' });
    });

    it('locking the phone sends numbers changed during the rest', () => {
        aw.awToggleSet(0, 1);
        AppState.savedData.exercises.exercise_0.sets[2].weight = 200;
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        hidden.mockRestore();
        expect(card().detail).toBe('Set 3 of 3 · 10 × 200 lb');
    });

    it('+30s and Skip in the app change the card', () => {
        aw.awToggleSet(0, 1);
        aw.awRestAdd30();
        expect(card()).toMatchObject({ startsAt: NOW, endsAt: NOW + 120000 });
        phone.endRest.mockClear();
        aw.awRestSkip();
        expect(phone.endRest).toHaveBeenCalled();
    });

    it('+30s on the lock screen, back after the old end: still counting, no Go', async () => {
        aw.awToggleSet(0, 1);
        push.scheduleRestNotification.mockClear();
        change = { startsAt: NOW, endsAt: NOW + 120000 };
        vi.setSystemTime(NOW + 100000);
        await comeBack();
        expect(rest()).toMatchObject({ endsAt: NOW + 120000, duration: 120, over: false });
        expect(banner().textContent).toContain('0:20');
        expect(phone.chime).not.toHaveBeenCalled();
        expect(push.scheduleRestNotification).not.toHaveBeenCalled(); // the phone moved it itself
    });

    it('+30s after 0:00 starts the countdown again', async () => {
        aw.awToggleSet(0, 1);
        await vi.advanceTimersByTimeAsync(91000);
        expect(rest().over).toBe(true);
        change = { startsAt: Date.now(), endsAt: Date.now() + 30000 };
        await comeBack();
        expect(rest()).toMatchObject({ duration: 30, over: false });
        await vi.advanceTimersByTimeAsync(31000);
        expect(rest().over).toBe(true);
    });

    it('Skip on the lock screen ends the rest', async () => {
        aw.awToggleSet(0, 1);
        change = { skipped: true };
        await comeBack();
        expect(rest()).toBeNull();
        expect(banner().classList.contains('hidden')).toBe(true);
    });

    it('a tap left over from a rest that’s gone changes nothing', async () => {
        change = { startsAt: NOW, endsAt: NOW + 30000 };
        await comeBack();
        expect(rest()).toBeNull();
    });

    it('the end in the app tells the phone, and a browser needs none of it', async () => {
        aw.awToggleSet(0, 1);
        await vi.advanceTimersByTimeAsync(91000);
        expect(phone.restOver).toHaveBeenCalledTimes(1);
        delete window.phoneApp;
        aw.awToggleSet(0, 2);
        await vi.advanceTimersByTimeAsync(91000);
        expect(rest().over).toBe(true);
        expect(phone.showRest).toHaveBeenCalledTimes(1);
    });
});

describe('the app and its lock screen part', () => {
    const read = (path) => readFileSync(`phone/${path}`, 'utf8');

    it('have the same version, or Apple refuses the build', () => {
        const project = read('ios/App/App.xcodeproj/project.pbxproj');
        const versions = [...project.matchAll(/MARKETING_VERSION = (.+);/g)].map((m) => m[1]);
        expect(versions).toHaveLength(4);
        expect(new Set(versions).size).toBe(1);
    });

    it('phone.js and RestCard.swift mean the same alert and the same sound', () => {
        expect(read('src/phone.js')).toContain('const REST = 1;');
        expect(read('ios/App/App/RestCard.swift')).toContain('alertId = "1"');
        expect(read('src/phone.js')).toContain("sound: 'rest-chime.wav'");
        expect(read('ios/App/App/RestCard.swift')).toContain('"public/rest-chime.wav"');
    });
});

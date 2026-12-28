// @vitest-environment jsdom
// Finding the gym indoors: a second, rougher try; a saved gym's small radius;
// why it failed; and looking again when the gym list opens.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {}, openModal: () => {}, closeModal: () => {} }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const service = await import('../../js/core/features/location-service.js');
const session = await import('../../js/core/workout/workout-session.js');

Element.prototype.scrollIntoView = () => {};
const here = { latitude: 36.1, longitude: -115.17 };
const off300 = { latitude: 36.1027, longitude: -115.17 };
const off800 = { latitude: 36.1072, longitude: -115.17 };
let answers; // one per ask: coords, or an error code
const asks = [];
Object.defineProperty(navigator, 'geolocation', {
    value: {
        getCurrentPosition: (ok, fail, options) => {
            asks.push(options);
            const a = answers.length > 1 ? answers.shift() : answers[0];
            if (typeof a === 'number') fail({ code: a, message: '' });
            else ok({ coords: { accuracy: 20, ...a } });
        },
    },
});
const gym = (id, name, at = {}) => store.set(`users/u1/locations/${id}`, { name, radius: 150, visitCount: 1, lastVisit: '2026-12-01', ...at });
const status = () => document.getElementById('workout-location-status').textContent;
const picked = () => document.querySelector('.location-option.selected')?.dataset.locationName;

beforeEach(() => {
    store.clear();
    asks.length = 0;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    window.editingHistoricalWorkout = false;
    window.selectWorkoutLocationOption = session.selectWorkoutLocationOption;
    document.body.innerHTML = `<div id="active-workout"></div>
        <dialog id="workout-location-selector-modal"><p id="workout-location-status" class="hidden"></p>
        <div id="workout-saved-locations-list"></div><input id="workout-location-new-name"></dialog>`;
    service.resetLocationState();
    AppState.currentUser = { uid: 'u1' };
    AppState.settings = { seenTips: ['exercise-sets'] };
    AppState.savedData = {};
    AppState.currentWorkout = null;
    AppState.exerciseDatabase = [];
    AppState.workoutPlans = [{ id: 'push', name: 'Push', exercises: [{ machine: 'Bench Press', name: 'Bench Press', sets: 3, reps: 8 }] }];
});

describe('asking the phone', () => {
    it.each([3, 2])('no precise position (code %i): takes a rough one', async (code) => {
        answers = [code, here];
        expect(await service.getCurrentPosition()).toMatchObject(here);
        expect(asks.map((o) => o.enableHighAccuracy)).toEqual([true, false]);
        expect(service.getLastGeoError()).toBeNull();
    });

    it('refused: asks once and keeps the reason', async () => {
        answers = [1];
        expect(await service.getCurrentPosition()).toBeNull();
        expect(asks).toHaveLength(1);
        expect(service.getLastGeoError().label).toBe('permission-denied');
    });
});

describe('starting a workout', () => {
    it('300 m off, past the gym\'s own 150 m: finds it and asks', async () => {
        gym('g', 'Bellagio', here);
        answers = [off300];
        await session.startWorkout('Push');
        expect(AppState.savedData.location).toBe('Bellagio');
        expect(AppState.savedData.gymAsk.kind).toBe('confirm');
    });

    it('800 m off: only when the position is that rough', async () => {
        gym('g', 'Bellagio', here);
        const all = [{ name: 'Bellagio', radius: 150, ...here }];
        answers = [{ ...off800, accuracy: 900 }];
        expect((await service.detectLocation(all)).location?.name).toBe('Bellagio');
        answers = [{ ...off800, accuracy: 30 }];
        expect((await service.detectLocation(all)).location).toBeNull();
    });

    it('no position: the bar says so', async () => {
        gym('g', 'Bellagio', here);
        answers = [3];
        await session.startWorkout('Push');
        expect(document.getElementById('aw-gym-ask').textContent).toMatch(/Couldn't find you\. Which gym is this\?/);
    });

    it('looks again after a cancelled workout instead of keeping its gym', async () => {
        gym('g', 'Bellagio', here);
        answers = [here];
        await session.startWorkout('Push');
        await session.cancelWorkout(true);
        expect(service.getSessionLocation()).toBeNull();
    });

    it('closing an old workout does not leave its gym as today\'s', async () => {
        service.setSessionLocation('Old gym');
        await session.discardEditedWorkout();
        expect(service.getSessionLocation()).toBeNull();
    });
});

describe('the gym list', () => {
    beforeEach(() => {
        gym('b', 'Far Gym', { latitude: 37, longitude: -115.17, lastVisit: '2026-12-20' });
        gym('a', 'Bellagio', here);
        AppState.savedData = { exercises: {} };
    });

    it('looks again, picks the gym they are at, and keeps the order', async () => {
        answers = [here];
        await session.changeWorkoutLocation();
        await vi.waitFor(() => expect(status()).toBe("You're near Bellagio."));
        expect(picked()).toBe('Bellagio');
        expect([...document.querySelectorAll('.location-option')].map((r) => r.dataset.locationName)).toEqual(['Far Gym', 'Bellagio']);
    });

    it('never changes a gym already picked', async () => {
        service.setSessionLocation('Far Gym');
        answers = [here];
        await session.changeWorkoutLocation();
        await vi.waitFor(() => expect(status()).toMatch(/near Bellagio/));
        expect(picked()).toBe('Far Gym');
    });

    it('says why it could not', async () => {
        answers = [1];
        await session.changeWorkoutLocation();
        await vi.waitFor(() => expect(status()).toMatch(/blocked.*Pick your gym below/));
    });

    it.each([[20, here.latitude], [600, undefined]])('a gym with no place gets this one only from a good position (%i m)', async (accuracy, latitude) => {
        gym('c', 'No Place');
        answers = [{ ...here, accuracy }];
        await session.changeWorkoutLocation();
        await vi.waitFor(() => expect(status()).toMatch(/near/));
        session.selectWorkoutLocationOption(document.querySelector('[data-location-id="c"]'));
        await session.confirmWorkoutLocationChange();
        expect(store.get('users/u1/locations/c').latitude).toBe(latitude);
        expect(AppState.savedData.location).toBe('No Place');
    });

    it('does not look when an old workout is open', async () => {
        window.editingHistoricalWorkout = true;
        answers = [here];
        await session.changeWorkoutLocation();
        expect(asks).toHaveLength(0);
    });
});

describe('the gym name on the lift screen', () => {
    it('sits beside the clock, so the workout name has its line to itself', async () => {
        gym('g', 'Planet Fitness Waterbury Connecticut', here);
        answers = [here];
        await session.startWorkout('Push');
        expect(document.querySelector('.aw-title__name').textContent).toBe('Push');
        expect(document.querySelector('.aw-title__line .aw-title__loc').textContent).toBe('Planet Fitness Waterbury Connecticut');
    });
});

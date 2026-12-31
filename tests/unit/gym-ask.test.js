// @vitest-environment jsdom
// The gym question is a bar on the lift screen (simpler app, PR 2): when it
// asks, that a start never waits for it, and that closing it is remembered.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, gps } = vi.hoisted(() => ({ store: new Map(), gps: { coords: null, asked: 0 } }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return { ...createFirestoreMock(store), functions: {}, httpsCallable: () => async () => ({ data: {} }) };
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { clearlyAt, decideGym } = await import('../../js/core/features/gym-ask.js');
const { resetLocationState, getSessionLocation } = await import('../../js/core/features/location-service.js');
const { startWorkout, startFreestyleWorkout, awCloseGymAsk } = await import('../../js/core/workout/workout-session.js');
const { awAtListedGym, awFindGym, awNotAtListedGym, awNotAtGym, awSaveGymHere } = await import('../../js/core/workout/gym-ask-ui.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');
const { renderAll } = await import('../../js/core/workout/active-workout-ui.js');

Element.prototype.scrollIntoView = () => {};
Object.defineProperty(navigator, 'geolocation', {
    value: { getCurrentPosition: (ok, fail) => { gps.asked++; gps.coords ? ok({ coords: { accuracy: 10, ...gps.coords } }) : fail({ code: 1 }); } },
});

const here = { latitude: 36.1, longitude: -115.17 };
const near = { latitude: 36.1005, longitude: -115.17 }; // about 55 m
const away = { latitude: 36.103, longitude: -115.17 };  // about 330 m
const far = { latitude: 36.2, longitude: -115.17 };
const gymDoc = (id, name, at) => store.set(`users/u1/locations/${id}`, { name, ...at, radius: 500, visitCount: 1, lastVisit: '2026-12-01' });
const bar = () => document.getElementById('aw-gym-ask');

beforeEach(() => {
    store.clear();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    gps.coords = null;
    gps.asked = 0;
    document.body.innerHTML = '<div id="active-workout"></div>';
    resetLocationState();
    AppState.currentUser = { uid: 'u1' };
    AppState.settings = { seenTips: ['exercise-sets'] };
    AppState.savedData = {};
    AppState.currentWorkout = null;
    AppState.workouts = [];
    AppState.exerciseDatabase = [];
    AppState.workoutPlans = [{ id: 'push', name: 'Push', exercises: [{ machine: 'Bench Press', name: 'Bench Press', sets: 3, reps: 8, weight: 100 }] }];
    window.awAddExercise = undefined;
});

describe('when it asks', () => {
    const near40 = { name: 'A', distance: 40 };
    it.each([
        ['saved gym close by', { coords: here, nearbyMatches: [near40, { name: 'B', distance: 90 }] }, {}, 'A', null],
        ['saved gym farther off', { coords: here, nearbyMatches: [{ name: 'A', distance: 300 }] }, {}, 'A', 'confirm'],
        ['farther off, confirmed here before', { coords: here, nearbyMatches: [{ name: 'A', distance: 300 }] }, { closed: [near] }, 'A', null],
        ['nowhere saved', { coords: here }, {}, undefined, 'which'],
        ['nowhere saved, closed here before', { coords: here }, { closed: [near] }, undefined, null],
        ['nowhere saved, closed somewhere else', { coords: here }, { closed: [far] }, undefined, 'which'],
        ['no GPS', {}, { hasSavedGyms: true, closedWithoutGps: true }, undefined, 'which'],
        ['no GPS, no gyms, closed before', {}, { closedWithoutGps: true }, undefined, null],
    ])('%s', (_name, detected, known, gym, kind) => {
        const d = decideGym(detected, known);
        expect(d.gym?.name).toBe(gym);
        expect(d.ask?.kind ?? null).toBe(kind);
    });
});

describe('starting a workout', () => {
    it('somewhere new: goes straight to the first set, with the bar above it', async () => {
        gps.coords = here;
        await expect(startWorkout('Push')).resolves.toBe(true);
        expect(document.querySelector('dialog[open], .sheet')).toBeNull();
        expect(AppState.savedData.gymAsk).toEqual({ kind: 'which', ...here });
        expect(bar().textContent).toMatch(/Which gym is this\?\s*Find it/);
        expect(document.querySelector('.aw-set-row')).not.toBeNull();
    });

    it('at a saved gym: uses it and asks nothing', async () => {
        gymDoc('g', 'Bellagio', near);
        gps.coords = here;
        await startWorkout('Push');
        expect(AppState.savedData.location).toBe('Bellagio');
        expect(AppState.savedData.gymAsk).toBeUndefined();
        expect(bar()).toBeNull();
    });

    it('near a saved gym: uses it but asks', async () => {
        gymDoc('g', 'Bellagio', away);
        gps.coords = here;
        await startWorkout('Push');
        expect(getSessionLocation()).toBe('Bellagio');
        expect(bar().textContent).toMatch(/Are you at Bellagio\?\s*Yes\s*Change/);
    });

    it('at a gym where only some exercises have a machine: still straight to the first set', async () => {
        gymDoc('g', 'Bellagio', near);
        gps.coords = here;
        store.set('users/u1/equipment/e1', { name: 'Bench', locations: ['Bellagio'], exerciseTypes: ['Bench Press'] });
        AppState.workoutPlans[0].exercises.push({ machine: 'Pec Deck', name: 'Pec Deck', sets: 3, reps: 8 });
        await expect(startWorkout('Push')).resolves.toBe(true);
        expect(document.querySelector('.sheet')).toBeNull();
        expect(document.body.textContent).not.toMatch(/mapped/);
        expect(AppState.currentWorkout.exercises).toHaveLength(2);
    });

    it('adding as you go: the bar is on the empty screen too', async () => {
        await startFreestyleWorkout();
        expect(bar().textContent).toMatch(/Choose/);
    });

    it('never asks the phone for its position when Auto-detect gym is off', async () => {
        AppState.settings.autoDetectLocation = false;
        gps.coords = here;
        await startWorkout('Push');
        expect(gps.asked).toBe(0);
        expect(bar().textContent).toMatch(/Choose/);
    });
});

describe('clearly at one gym', () => {
    const at = (latitude, name) => ({ name, latitude, longitude: here.longitude });
    const sure = { ...here, accuracy: 20 };
    it.each([
        ['one right there', sure, [at(36.1002, 'A')], 'A'],
        ['the other well away', sure, [at(36.1002, 'A'), at(36.1012, 'B')], 'A'],
        ['two in one building', sure, [at(36.1002, 'A'), at(36.1004, 'B')], undefined],
        ['the phone is not sure enough to tell them apart', { ...here, accuracy: 120 }, [at(36.1002, 'A'), at(36.1012, 'B')], undefined],
        ['the phone is only roughly right', { ...here, accuracy: 400 }, [at(36.1002, 'A')], undefined],
        ['down the road', sure, [at(36.103, 'A')], undefined],
        ['none', sure, [], undefined],
        ['no position', null, [at(36.1002, 'A')], undefined],
    ])('%s', (_name, coords, gyms, want) => expect(clearlyAt(coords, gyms)?.name).toBe(want));
});

describe('a first workout at a gym that isn\'t saved', () => {
    const gymsSaved = () => [...store.entries()].filter(([k]) => /^users\/u1\/locations\/[^/]+$/.test(k)).map(([, d]) => d);
    const frame = () => document.querySelector('.map-frame');
    const says = (data) => window.dispatchEvent(new MessageEvent('message', { data, origin: location.origin, source: frame().contentWindow }));
    /** Apple's map answers with these gyms. */
    const mapUp = (places) => {
        vi.spyOn(frame().contentWindow, 'postMessage').mockImplementation((m) => { if (m.map === 'find') setTimeout(() => says({ map: 'found', n: m.n, places })); });
        says({ map: 'here' });
        says({ map: 'ready' });
    };
    const sheet = () => document.querySelector('#which-gym-sheet .sheet__footer')?.textContent.replace(/\s+/g, ' ');
    const publicGym = (at = near) => store.set('sharedGyms/S', { name: 'Iron Hall', town: 'Las Vegas, NV', ...at });
    beforeEach(() => { closeAllSheets(); gps.coords = here; });

    it('a public gym right there is named in the bar, and Yes makes it theirs without leaving the workout', async () => {
        publicGym();
        await startWorkout('Push');
        await vi.waitFor(() => expect(bar().textContent).toMatch(/Are you at Iron Hall\?\s*Yes\s*No/));
        expect(gymsSaved()).toEqual([]);
        await awAtListedGym();
        expect(gymsSaved()).toMatchObject([{ name: 'Iron Hall', sharedGymId: 'S', shared: true }]);
        expect(AppState.savedData.location).toBe('Iron Hall');
        expect(bar()).toBeNull();
    });

    it('No opens the map, and it isn\'t asked there again', async () => {
        publicGym();
        await startWorkout('Push');
        await vi.waitFor(() => expect(bar().textContent).toContain('Iron Hall'));
        awNotAtListedGym();
        expect(document.getElementById('which-gym-sheet')).toBeTruthy();
        await vi.waitFor(() => expect(AppState.settings.gymAskClosed).toEqual([here]));
        closeAllSheets();
        store.clear();
        publicGym();
        AppState.savedData = {};
        AppState.currentWorkout = null;
        resetLocationState();
        await startWorkout('Push');
        await new Promise((r) => { setTimeout(r, 60); });
        expect(bar()).toBeNull();
        expect(gymsSaved()).toEqual([]);
    });

    it('two public gyms about as close: neither is named', async () => {
        publicGym();
        store.set('sharedGyms/T', { name: 'Steel Hall', town: '', latitude: here.latitude - 0.0004, longitude: here.longitude });
        await startWorkout('Push');
        await new Promise((r) => { setTimeout(r, 60); });
        expect(bar().textContent).toMatch(/Which gym is this\?\s*Find it/);
    });

    it('one only Apple knows: the map has it picked, the person confirms and names it', async () => {
        await startWorkout('Push');
        awFindGym();
        mapUp([{ id: 'I1', name: 'Apple Name Gym', address: '1 Main St', ...near }, { id: 'I2', name: 'Other', address: '', ...away }]);
        await vi.waitFor(() => expect(sheet()).toMatch(/Apple Name Gym.*1 Main St.*Yes, I'm here/), { timeout: 3000 });
        const input = document.getElementById('add-location-name-input');
        expect(input.value).toBe(''); // Apple's name may be shown, not saved
        await awSaveGymHere();
        expect(gymsSaved()).toEqual([]);
        input.value = 'My Iron';
        await awSaveGymHere();
        expect(gymsSaved()).toMatchObject([{ name: 'My Iron', placeId: 'I1', ...here }]);
        expect(JSON.stringify([...store])).not.toContain('Apple Name');
        expect(AppState.savedData.location).toBe('My Iron');
    });

    it('one they are not at: saved by Apple\'s id with no position, and asked about right away, with no pin', async () => {
        await startWorkout('Push');
        awFindGym();
        mapUp([{ id: 'I2', name: 'Apple Name Gym', address: '9 Far St', latitude: here.latitude + 0.05, longitude: here.longitude }]);
        await new Promise((r) => { setTimeout(r, 900); });
        says({ map: 'tapped', id: 'I2' });
        document.getElementById('add-location-name-input').value = 'North';
        await awSaveGymHere();
        expect(gymsSaved()).toMatchObject([{ name: 'North', placeId: 'I2', latitude: null, longitude: null }]);
        await vi.waitFor(() => expect(document.getElementById('share-gym-sheet')?.textContent).toMatch(/Is this a public gym\?[\s\S]*North/));
        expect(JSON.stringify([...store])).not.toMatch(/Apple Name|Far St/);
    });

    it('several in one building: none is picked for them', async () => {
        await startWorkout('Push');
        awFindGym();
        mapUp([{ id: 'I1', name: 'One', address: '', ...near }, { id: 'I2', name: 'Two', address: '', latitude: 36.0996, longitude: here.longitude }]);
        await new Promise((r) => { setTimeout(r, 900); });
        expect(sheet()).toMatch(/Tap your gym on the map/);
    });

    it('not at a gym: nothing is saved but the spot, and it stays quiet there', async () => {
        await startWorkout('Push');
        awFindGym();
        awNotAtGym();
        await vi.waitFor(() => expect(AppState.settings.gymAskClosed).toEqual([here]));
        expect(bar()).toBeNull();
        expect(gymsSaved()).toEqual([]);
    });
});

describe('closing the bar', () => {
    it('remembers the place, keeps a number being typed, and stays quiet next time', async () => {
        gps.coords = here;
        await startWorkout('Push');
        const input = document.querySelector('.aw-set-row__input');
        input.value = '77';
        await awCloseGymAsk();
        expect(bar()).toBeNull();
        expect(input.isConnected).toBe(true);
        expect(input.value).toBe('77');
        expect(AppState.settings.gymAskClosed).toEqual([here]);

        renderAll();
        expect(bar()).toBeNull();

        store.clear();
        resetLocationState();
        gps.coords = near;
        await startWorkout('Push');
        expect(AppState.savedData.gymAsk).toBeUndefined();
    });

    it('keeps the newest 20 places', async () => {
        AppState.settings.gymAskClosed = Array.from({ length: 20 }, (_, i) => ({ latitude: i, longitude: 0 }));
        AppState.savedData = { gymAsk: { kind: 'which', ...here }, exercises: {} };
        await awCloseGymAsk();
        expect(AppState.settings.gymAskClosed).toHaveLength(20);
        expect(AppState.settings.gymAskClosed.at(-1)).toEqual(here);
        expect(AppState.settings.gymAskClosed[0].latitude).toBe(1);
    });

    it('with no position, remembers only that', async () => {
        AppState.savedData = { gymAsk: { kind: 'which' }, exercises: {} };
        await awCloseGymAsk();
        expect(AppState.settings.gymAskClosedNoGps).toBe(true);
        expect(AppState.settings.gymAskClosed).toBeUndefined();
    });
});

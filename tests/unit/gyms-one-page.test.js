// @vitest-environment jsdom
// Gyms & machines is the one gyms page: it says where you are, adds a gym,
// opens a gym's details, and the old Gyms page lands on it.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/confirm-sheet.js', async (orig) => ({ ...(await orig()), confirmSheet: async () => true }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const nav = await import('../../js/core/ui/navigation.js');
const lib = await import('../../js/core/ui/equipment-library-ui.js');
const loc = await import('../../js/core/features/location-ui.js');
const service = await import('../../js/core/features/location-service.js');
const context = await import('../../js/core/features/gym-session-context.js');

const here = { latitude: 36.1, longitude: -115.17 };
let answer; // coords, or an error code
let asks;
Object.defineProperty(navigator, 'geolocation', {
    value: { getCurrentPosition: (ok, fail) => { asks++; typeof answer === 'number' ? fail({ code: answer }) : ok({ coords: { accuracy: 20, ...answer } }); } },
});
HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };
const $ = (q) => document.querySelector(q);
const status = () => $('#gym-status')?.textContent.trim().replace(/\s+/g, ' ');
const list = () => $('#equipment-library-content').textContent;
const shown = (id) => !document.getElementById(id).classList.contains('hidden');
const HEADER = '<div class="page-header"><div class="page-header__title"></div></div>';

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store.clear();
    asks = 0;
    document.body.innerHTML = `<section id="settings-section"></section>
        <section id="equipment-library-section" class="hidden">${HEADER}<div id="equipment-library-content"></div></section>
        <section id="location-management-section" class="hidden">${HEADER}<div id="location-management-list"></div></section>
        <dialog id="add-location-modal"><input id="add-location-name-input"></dialog>`;
    AppState.currentUser = { uid: 'u1' };
    AppState.settings = {};
    AppState.savedData = {};
    AppState.equipmentCatalog = [];
    service.resetLocationState();
    context.resetSessionGym();
    Object.assign(window, {
        navigateTo: nav.navigateTo, openGymsAndMachines: lib.openGymsAndMachines, showGymDetails: loc.showGymDetails,
        detectAndAddLocation: loc.detectAndAddLocation,
    });
    store.set('users/u1/locations/a', { name: 'Gym A', ...here, address: 'Las Vegas, NV', radius: 150, lastVisit: '2026-12-01' });
    store.set('users/u1/locations/b', { name: 'Gym B', latitude: 40, longitude: -75, address: 'Philly, PA', lastVisit: '2026-12-02' });
    store.set('users/u1/equipment/e', { name: 'Row', locations: ['Gym B'] });
});

const open = async (want) => {
    lib.openGymsAndMachines();
    await vi.waitFor(() => expect(status()).toMatch(want));
};

describe('where you are', () => {
    it('at a saved gym: that gym leads, and a later workout still looks for itself', async () => {
        answer = here;
        lib.openGymsAndMachines();
        await vi.waitFor(() => expect($('.gym-hero')?.textContent).toMatch(/You're here[\s\S]*Gym A/));
        expect(status()).toBe('');
        expect(service.getSessionLocation()).toBeNull();
    });

    it('refused: says so, and Try again finds it', async () => {
        answer = 1;
        await open(/blocked.*Try again/);
        answer = here;
        await lib.retryFindMyGym();
        expect($('.gym-hero').textContent).toContain('Gym A');
    });

    it('nowhere near: says so', async () => {
        answer = { latitude: 10, longitude: 10 };
        await open(/Not near a saved gym Try again/);
    });

    it('in a workout at a gym picked by hand: that one stays', async () => {
        service.setSessionLocation('Gym B');
        answer = here;
        await open(/You're near Gym A/);
        expect($('.gym-hero').textContent).toContain('Gym B');
        expect(service.getSessionLocation()).toBe('Gym B');
    });

    it('Auto-detect gym off: only looks when asked', async () => {
        AppState.settings.autoDetectLocation = false;
        answer = here;
        await open(/Auto-detect gym is off Find me/);
        expect(asks).toBe(0);
        await lib.retryFindMyGym();
        expect($('.gym-hero').textContent).toContain('Gym A');
    });
});

describe('getting there', () => {
    it.each(['location', 'location-management'])('the old page (%s) lands on the gyms, and Back goes where you were', async (old) => {
        answer = here;
        nav.navigateTo(old);
        await vi.waitFor(() => expect(list()).toContain('Gym B'));
        expect(shown('equipment-library-section')).toBe(true);
        expect(nav.navStackSnapshot().at(-1)).toBe('settings-section');
    });

    it('details, a machine, and Back to the same details', async () => {
        answer = here;
        lib.openGymsAndMachines();
        await vi.waitFor(() => expect(list()).toContain('Gym B'));
        loc.openGymDetails('b');
        await vi.waitFor(() => expect($('#location-management-section .page-header__title').textContent).toBe('Gym B'));
        nav.navigateTo('equipment');
        await vi.waitFor(() => expect(shown('equipment-library-section')).toBe(true));
        nav.navigateTo('location-management-section');
        await vi.waitFor(() => expect($('#location-management-section .page-header__title').textContent).toBe('Gym B'));
        expect($('#location-management-list').textContent).toContain('Philly, PA');
    });
});

describe('changes show on the page', () => {
    it('a deleted gym leaves at once, though a machine still names it, and Undo brings it back', async () => {
        answer = here;
        lib.openGymsAndMachines();
        await vi.waitFor(() => expect(list()).toContain('Gym B'));
        loc.openGymDetails('b');
        await vi.waitFor(() => expect($('#location-management-list').textContent).toContain('Delete gym'));
        await loc.deleteLocation('b');
        await vi.waitFor(() => { expect(shown('equipment-library-section')).toBe(true); expect(list()).not.toContain('Gym B'); });
        $('.app-toast__undo').click();
        await vi.waitFor(() => expect(list()).toContain('Gym B'));
        expect(store.has('users/u1/locations/b')).toBe(true);
    });

    it('a new gym shows, and a name already used is caught', async () => {
        answer = { latitude: 10, longitude: 10 };
        await open(/Not near/);
        loc.detectAndAddLocation();
        $('#add-location-name-input').value = 'gym a';
        await loc.saveNewLocationFromModal();
        expect([...store.keys()].filter((k) => k.includes('/locations/'))).toHaveLength(2);
        $('#add-location-name-input').value = 'New Gym';
        await loc.saveNewLocationFromModal();
        await vi.waitFor(() => expect(list()).toContain('New Gym'));
    });
});

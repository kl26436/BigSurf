// @vitest-environment jsdom
// Simpler app PR 6: one gyms row, and plain words on the exercise chart and
// the gym page.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const detail = await import('../../js/core/ui/exercise-detail-ui.js');
const lib = await import('../../js/core/ui/equipment-library-ui.js');
const loc = await import('../../js/core/features/location-ui.js');

const iso = (daysAgo) => {
    const d = new Date(Date.now() - daysAgo * 864e5);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const logged = (machines) => machines.map((equipment, i) => ({
    date: iso(i + 1), completedAt: `${iso(i + 1)}T12:00:00Z`,
    exercises: { exercise_0: { name: 'Leg Press', equipment, sets: [{ weight: 200 + i, reps: 8, completed: true }] } },
}));

beforeEach(() => {
    store.clear();
    AppState.currentUser = { uid: 'u1' };
    AppState.exerciseDatabase = [{ name: 'Leg Press', bodyPart: 'Legs' }];
    AppState.globalUnit = 'lbs';
    AppState.dashboardRange = 'M';
    AppState._cachedEquipment = [];
});

describe('the exercise chart', () => {
    const chart = async (machines) => {
        document.body.innerHTML = '<div id="exercise-detail-section"><div id="exercise-detail-content"></div></div>';
        AppState.workouts = logged(machines);
        AppState.activeExercise = 'Leg Press';
        await detail.renderExerciseDetail('Leg Press');
        return document.querySelector('.d-chart-card');
    };

    it('counts the machines, with no warning sign', async () => {
        const card = await chart(['A', 'B', 'C', 'A']);
        expect(card.querySelector('.cc-badge').textContent).toBe('3 machines');
        expect(card.querySelector('.fa-exclamation-triangle')).toBeNull();
        expect(card.textContent).toContain('An orange dot means you used a different machine from the time before.');
    });

    it('says nothing with one machine, even when some sets have none', async () => {
        for (const machines of [['A', 'A'], ['A', null, 'A'], [null, null]]) {
            const card = await chart(machines);
            expect(card.querySelector('.cc-badge')).toBeNull();
            expect(card.textContent).not.toMatch(/orange dot|Mixed equipment/);
        }
    });
});

describe('Gyms & machines', () => {
    it('opens on the Gyms tab, whatever tab it was left on', async () => {
        document.body.innerHTML = '<div id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></div>';
        lib.setEquipmentTab('catalog');
        let opened;
        window.navigateTo = (page) => { opened = page; return lib.openEquipmentLibrary(); };
        lib.openGymsAndMachines();
        expect(opened).toBe('equipment');
        await vi.waitFor(() => expect(document.querySelector('.add-gym-btn')).not.toBeNull());
        const on = document.querySelector('#equipment-library-content [aria-selected="true"], #equipment-library-content [aria-pressed="true"]');
        expect(on.textContent).toContain('Gyms');
    });
});

describe('the gym page', () => {
    it('has no match distance, keeps the size, and leaves a saved distance alone', async () => {
        document.body.innerHTML = `<div id="location-management-section" class="content-section"><div class="page-header"></div>
            <div class="location-management-content"><div id="location-map-container"></div><div id="location-management-list"></div></div></div>`;
        store.set('users/u1/locations/a', { name: 'Gym A', latitude: 30.27, longitude: -97.74, radius: 100, cityState: 'Austin, TX' });
        navigator.geolocation = { getCurrentPosition: (_ok, fail) => fail({ code: 1 }) };
        await loc.showLocationManagement();
        loc.showLocationDetail('a');
        const page = document.getElementById('location-management-list').textContent;
        expect(page).not.toMatch(/Match radius|500m|Pin it here/);
        expect(page).toContain('Set to where I am now');
        expect(page).toContain('Size of this gym');
        expect(store.get('users/u1/locations/a').radius).toBe(100);
    });
});

describe('Gym details', () => {
    const page = () => document.getElementById('location-management-list').textContent;
    beforeEach(() => {
        document.body.innerHTML = `<div id="location-management-section" class="content-section"><div class="page-header"></div>
            <div class="location-management-content"><div id="location-map-container"></div><div id="location-management-list"></div></div></div>`;
        store.set('users/u1/locations/a', { name: 'Gym A', latitude: 30.27, longitude: -97.74 });
        store.set('users/u1/locations/b', { name: 'Gym B' });
    });

    it('opens that gym, and Back goes back to its machines', async () => {
        navigator.geolocation = { getCurrentPosition: (ok) => ok({ coords: { latitude: 30.27, longitude: -97.74, accuracy: 10 } }) };
        window.navigateTo = vi.fn(() => loc.showLocationManagement());
        loc.openGymDetails('b');
        expect(window.navigateTo).toHaveBeenCalledWith('location');
        await vi.waitFor(() => expect(page()).toContain('Size of this gym'));
        expect(document.querySelector('.page-header__title').textContent).toBe('Gym B');
        expect(document.querySelector('.page-header__back').getAttribute('onclick')).toBe('navigateBack()');
        expect(page()).toContain('Not on the map yet');
    });

    it('shows no coordinates, and the location answer never closes an open gym', async () => {
        let answer;
        navigator.geolocation = { getCurrentPosition: (ok) => { answer = () => ok({ coords: { latitude: 30.27, longitude: -97.74, accuracy: 10 } }); } };
        const loading = loc.showLocationManagement();
        await vi.waitFor(() => expect(answer).toBeTypeOf('function'));
        loc.showLocationDetail('a');
        answer();
        await loading;
        expect(page()).toContain('Size of this gym');
        expect(page()).toContain('On the map');
        expect(page()).not.toMatch(/30\.27|° N|GPS/);
    });
});

describe('Tidy up', () => {
    it('is folded at the end of the library, only when a machine has no exercise', async () => {
        document.body.innerHTML = '<div id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></div>';
        store.set('users/u1/equipment/e1', { name: 'Leg Press', exerciseTypes: ['Leg Press'] });
        await lib.openEquipmentLibrary();
        lib.setEquipmentTab('gyms');
        lib.setEquipmentTab('library');
        expect(document.querySelector('.eq-tidy')).toBeNull();
        store.set('users/u1/equipment/e2', { name: 'Mystery', exerciseTypes: [] });
        AppState._cachedEquipment = null;
        await lib.openEquipmentLibrary();
        const tidy = document.querySelector('.eq-tidy');
        expect(tidy.open).toBe(false);
        expect(tidy.querySelector('summary').textContent).toBe('Tidy up (1)');
        expect(tidy.textContent).toContain('Mystery');
        expect(document.getElementById('equipment-library-content').lastElementChild).toBe(tidy);
    });
});

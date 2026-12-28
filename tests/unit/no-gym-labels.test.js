// @vitest-environment jsdom
// Simpler app PR 1: no "is it here?" labels anywhere. They only knew where
// you'd logged before, so they flagged exercises you could do. What the old
// code did on the side stays: it loaded the machine list, and it worked out the
// gym that the machine photo check, Equipment page and history read.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const { store, gps } = vi.hoisted(() => ({ store: new Map(), gps: { calls: 0 } }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
const { AppState } = await import('../../js/core/utils/app-state.js');
const { showWorkoutSelector } = await import('../../js/core/ui/template-selection.js');
const gym = await import('../../js/core/features/gym-session-context.js');
const { setSessionLocation } = await import('../../js/core/features/location-service.js');

const soon = (fn) => vi.waitFor(fn, { timeout: 4000 });
const files = (dir) => readdirSync(dir, { withFileTypes: true })
    .flatMap(f => (f.isDirectory() ? files(join(dir, f.name)) : [join(dir, f.name)]));

beforeEach(() => {
    store.clear();
    gps.calls = 0;
    gym.resetSessionGym();
    setSessionLocation(null);
    navigator.geolocation = { getCurrentPosition: (ok) => { gps.calls++; ok({ coords: { latitude: 30.27, longitude: -97.74, accuracy: 10 } }); } };
    document.body.innerHTML = '<div id="workout-selector"><div id="category-pills"></div><div id="template-list"></div></div>';
    AppState.currentUser = { uid: 'u1' };
    AppState.savedData = {};
    AppState.settings = {};
    AppState._cachedEquipment = null;
    AppState._templatesStale = false;
    const legs = { id: 'legs', name: 'Legs', isCustom: true, exercises: [{ name: 'Leg Press', equipment: 'Leg Press' }, { name: 'Leg Curl', equipment: 'Leg Curl' }] };
    AppState.workoutPlans = [legs];
    store.set('users/u1/workoutTemplates/legs', legs);
    store.set('users/u1/locations/a', { name: 'Gym A', latitude: 30.27, longitude: -97.74, radius: 500 });
});

const open = async () => {
    showWorkoutSelector();
    await soon(() => expect(document.querySelector('.template-row')).not.toBeNull());
};

describe('no gym labels', () => {
    it('none of the old words are left in the app', () => {
        const old = /Works here|No machine here|Not done here yet|Set gym for availability|mapped at|Everything's here|Availability badges|exercises here/;
        const hits = files('js').filter(f => f.endsWith('.js') && old.test(readFileSync(f, 'utf8')));
        expect(hits).toEqual([]);
    });

    it('someone with machines sees a plain list: a name and one line', async () => {
        store.set('users/u1/equipment/e1', { name: 'Leg Press', locations: ['Gym A'], exerciseTypes: ['Leg Press'] });
        await open();
        const page = document.getElementById('workout-selector');
        expect(page.querySelector('.compat-badge, .gym-context-chip, .gym-new-banner')).toBeNull();
        expect([...page.querySelectorAll('.category-pill')].map(p => p.textContent.trim())).toEqual(['All', 'Legs']);
        expect(page.querySelector('.row-card__title').textContent).toBe('Legs');
        expect(page.querySelector('.row-card__subtitle').textContent).toBe('2 exercises, about 15 min');
    });
});

describe('what the old code did on the side', () => {
    it('still loads the machine list and works out the gym', async () => {
        store.set('users/u1/equipment/e1', { name: 'Leg Press', locations: ['Gym A'], exerciseTypes: ['Leg Press'] });
        await open();
        expect(AppState._cachedEquipment).toHaveLength(1);
        await soon(() => expect(gym.getSessionGym()).toBe('Gym A'));
    });

    it('never asks for your location when you have no machines', async () => {
        await open();
        await new Promise(r => setTimeout(r, 50));
        expect(gps.calls).toBe(0);
        expect(gym.getSessionGym()).toBeNull();
    });

    it('the gym picked in a workout wins over the one GPS guessed', async () => {
        await gym.resolveSessionGym();
        expect(gym.getSessionGym()).toBe('Gym A');
        setSessionLocation('Gym B');
        expect(gym.getSessionGym()).toBe('Gym B');
    });
});

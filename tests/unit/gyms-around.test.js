// "I'm at a different gym": which one the phone thinks it is, and what's on its
// list, so the coach can build today's workout around that.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
    coords: null, shared: [], lists: {}, asked: 0, added: [], fail: false, online: true,
    AppState: { currentUser: { uid: 'u1' }, getTodayDateString: () => '2027-01-06', settings: {}, exerciseDatabase: [], _cachedEquipment: [], _cachedLocations: [] },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(new Map()));
vi.mock('../../js/core/features/location-service.js', async (orig) => ({ ...(await orig()), getCurrentPosition: async () => { h.asked += 1; return h.coords; } }));
vi.mock('../../js/core/data/offline.js', async (orig) => ({ ...(await orig()), isOnline: () => h.online }));
vi.mock('../../js/core/data/shared-gyms-data.js', async (orig) => ({ ...(await orig()), sharedGymsNear: async () => { if (h.fail) throw new Error('no signal'); return h.shared; }, sharedMachinesAt: async (id) => h.lists[id] || [] }));
vi.mock('../../js/core/data/machine-add.js', async (orig) => ({
    ...(await orig()), exercisesOfListing: (l) => l.exercises || [],
    addFromGymList: async (l, gym) => { const equipment = { id: `new-${l.name}`, name: `${l.maker} ${l.name}` }; h.added.push([l.name, gym]); return { equipment, isNew: true, newHere: Boolean(gym), gym }; },
    undoAdded: async (a) => { h.added = h.added.filter(([n]) => a.equipment.id !== `new-${n}`); },
}));

const { placesFor, forgetPlaces, machinesTaken } = await import('../../js/core/features/gyms-around.js');

const HERE = { latitude: 40.0, longitude: -74.0, accuracy: 15 };
const at = (id, name, north = 0) => ({ id, name, latitude: 40 + north / 111000, longitude: -74 });
const listing = (name, ...exercises) => ({ id: `m-${name}`, maker: 'Matrix', name, loads: 'Machine', exercises });
beforeEach(() => {
    forgetPlaces();
    Object.assign(h, { coords: HERE, shared: [at('g1', 'Harbor Fitness', 20)], lists: { g1: [listing('Leg Press', 'Leg Press'), { ...listing('Pec Deck', 'Pec Deck Fly'), state: 'doubted' }] }, asked: 0, added: [], fail: false, online: true });
    Object.assign(h.AppState, { _cachedLocations: [{ id: 'l1', name: 'Downtown Gym', latitude: 41, longitude: -74, sharedGymId: 'g9' }], _cachedEquipment: [] });
});

describe('where they are', () => {
    it('is only looked up when it’s about another gym', async () => {
        expect(await placesFor('This one is boring')).toEqual([]);
        expect(h.asked).toBe(0);
    });
    it('is the gym the phone is clearly at, with what’s on its list', async () => {
        expect(await placesFor('I’m at a different gym today')).toEqual([{ name: 'Harbor Fitness', sure: true, machines: [
            { name: 'Matrix Leg Press', does: ['Leg Press'], doubted: false }, { name: 'Matrix Pec Deck', does: ['Pec Deck Fly'], doubted: true }] }]);
    });
    it('isn’t sure with another one right beside it', async () => {
        h.shared.push(at('g2', 'Pier Gym', 40));
        expect((await placesFor('I’m at another gym')).map(p => [p.name, p.sure])).toEqual([['Harbor Fitness', false], ['Pier Gym', false]]);
    });
    it('stays for what they say next, without looking again', async () => {
        await placesFor('I’m at a different gym');
        expect(await placesFor('There’s no leg press')).toHaveLength(1);
        expect(h.asked).toBe(1);
    });
    it('knows a gym of their own by its name, from anywhere', async () => {
        h.coords = null;
        h.AppState._cachedLocations.push({ id: 'l2', name: 'Pier Gym', latitude: 42, longitude: -74 });
        h.AppState._cachedEquipment = [{ id: 'e5', name: 'Old Leg Press', locations: ['Pier Gym'], exerciseTypes: ['Leg Press'] }];
        expect(await placesFor('I’ll train at another gym today, Pier Gym')).toEqual([{ name: 'Pier Gym', sure: false, machines: [{ name: 'Old Leg Press', does: ['Leg Press'], doubted: false }] }]);
    });
    it('nothing is known without a place or a signal, and the coach asks', async () => {
        h.fail = true;
        expect(await placesFor('I’m at a different gym')).toEqual([]);
        h.coords = null;
        forgetPlaces();
        expect(await placesFor('I’m at a different gym')).toEqual([]);
    });
});

describe('taking it', () => {
    const rows = () => [{ name: 'Leg Press', sets: 3, reps: 10, equipment: 'Matrix Leg Press' }, { name: 'Goblet Squats', sets: 3, reps: 10 }];
    it('puts that gym’s machines in their list, so the weights are right, and takes them out on Undo', async () => {
        await placesFor('I’m at a different gym');
        const got = await machinesTaken('Harbor Fitness', rows());
        expect(got.rows[0]).toMatchObject({ equipment: 'Matrix Leg Press', equipmentId: 'new-Leg Press' });
        expect(got.rows[1]).toEqual(rows()[1]);
        expect(h.added).toEqual([['Leg Press', null]]); // not a gym of theirs yet
        await got.undo();
        expect(h.added).toEqual([]);
    });
    it('without signal the workout still has the machine’s name', async () => {
        await placesFor('I’m at a different gym');
        h.online = false;
        expect((await machinesTaken('Harbor Fitness', rows())).rows).toEqual(rows());
    });
});

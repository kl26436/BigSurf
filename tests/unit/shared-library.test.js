// What the server puts on the shared lists - functions/shared-library.js, run
// against the Admin-SDK stand-in.
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { makeSharedLibrary, MACHINES_A_DAY } from '../../functions/shared-library.js';
import { deleteUserData } from '../../functions/account-deletion.js';

const OWNER = 'owner';
const AT = { latitude: 40, longitude: -80 };
const REF = 'northfield/pro/chest-press';
const CATALOG_ID = 'northfield--pro--chest-press';
const NEW_ID = 'new--oakline--belt-squat--plate-loaded';
const CATALOG = { name: 'Northfield', lines: [{ slug: 'pro', name: 'Pro', type: 'Plate-Loaded', machines: [{ slug: 'chest-press', name: 'Chest Press', startingWeight: { lb: 40, source: 'https://northfield.example/press' } }] }] };
const linked = (over = {}) => ({ name: 'My favourite press', brand: 'Northfield', catalogRef: REF, locationIds: ['g'], notes: 'seat 4', ...over });
const belt = (over = {}) => ({ name: 'Oakline — Belt Squat', brand: 'Oakline', function: 'Belt Squat', equipmentType: 'Plate-Loaded', locationIds: ['g'], exerciseTypes: ['Belt Squat', 'My secret lift'], baseWeight: 33, notes: 'private note', ...over });
const gym = (over = {}) => ({ name: 'Iron Hall', shared: true, visitCount: 40, lastVisit: '2027-01-01', ...AT, ...over });

function setup(people = {}, onMap = []) {
    const docs = { 'equipmentCatalog/northfield': CATALOG };
    for (const [uid, { place = gym(), gear = {}, settings } ] of Object.entries(people)) {
        docs[`users/${uid}/locations/g`] = place;
        for (const [id, eq] of Object.entries(gear)) docs[`users/${uid}/equipment/${id}`] = eq;
        if (settings) docs[`users/${uid}/preferences/settings`] = settings;
    }
    const db = fakeAdminDb(docs);
    let day = '2027-01-05';
    const lib = makeSharedLibrary({ db, ownerUid: OWNER, builtInExercises: ['Belt Squat'], findTown: async () => 'Springfield, OH', findPublicGym: async () => onMap, now: () => new Date(`${day}T15:00:00Z`) });
    const under = (p) => [...db._docs.entries()].filter(([k]) => k.startsWith(p));
    return { db, lib, under, on: (d) => { day = d; }, gyms: () => under('sharedGyms/').filter(([k]) => k.split('/').length === 2), lists: () => under('sharedGyms/').filter(([k]) => k.split('/').length === 4), line: (id) => under('sharedGyms/').find(([k]) => k.endsWith(`/${id}`))?.[1] };
}
const share = (t, uid, more) => t.lib.shareGym(uid, { locationId: 'g', ...more });
const say = (t, uid, said, more) => t.lib.reportMachine(uid, { locationId: 'g', said, ...more });
/** The owner's gym with both machines, then the others linked to it. */
async function shared(others = {}) {
    const t = setup({ [OWNER]: { gear: { a: linked(), b: belt() } }, ...others });
    await share(t, OWNER);
    for (const uid of Object.keys(others)) await share(t, uid);
    return t;
}

describe('what never leaves the account', () => {
    it.each([
        ['a home gym, even one marked to share', gym({ equipmentLevel: 'home' }), /home/],
        ['a gym nobody chose to share', gym({ shared: undefined }), /not-asked/],
        ['a name that sounds like a home', gym({ name: 'The Garage' }), /sounds-private/],
        ['a gym with no place', gym({ latitude: null }), /no-place/],
    ])('%s', async (_, place, why) => {
        for (const uid of [OWNER, 'ann']) {
            const t = setup({ [uid]: { place, gear: { b: belt() } } });
            await expect(share(t, uid)).rejects.toThrow(why);
            await expect(say(t, uid, 'used', { equipmentId: 'b' })).rejects.toThrow(why);
            expect(t.db.writes).toEqual([]);
        }
    });
    it('anything, once sharing is turned off', async () => {
        const t = setup({ ann: { settings: { shareGymLists: false } } });
        await expect(share(t, 'ann')).rejects.toThrow('off');
        expect(t.db.writes).toEqual([]);
    });
    it('names, notes, weights, visits, dates and who it was', async () => {
        const t = await shared({ ann: { gear: { b: belt() } } });
        await say(t, 'ann', 'used', { equipmentId: 'b' });
        const open = JSON.stringify(t.under('sharedGyms/'));
        for (const secret of ['favourite', 'seat 4', 'private note', 'My secret lift', OWNER, 'ann', '2027', '33', 'visit']) expect(open).not.toContain(secret);
        expect(t.gyms()[0][1]).toEqual({ name: 'Iron Hall', ...AT, town: 'Springfield, OH' });
        expect(t.line(NEW_ID)).toMatchObject({ maker: 'Oakline', name: 'Belt Squat', loads: 'Plate-Loaded', exercises: ['Belt Squat'] });
    });
    it('a machine with no maker, or a name strangers shouldn’t see', async () => {
        const t = setup({ [OWNER]: { gear: { a: belt({ brand: 'Unknown' }), b: belt({ function: 'call 555 123 4567' }), c: belt({ locationIds: ['other'] }) } } });
        expect(await share(t, OWNER)).toMatchObject({ added: 0, keptPrivate: 2 });
        expect(t.lists()).toEqual([]);
        expect(t.under('catalogSuggestions/')).toEqual([]);
    });
});

describe('a new gym waits for the owner', () => {
    it('shows nobody anything, and gives the owner a name and town, not the spot', async () => {
        const t = setup({ ann: { gear: { b: belt() } } });
        expect(await share(t, 'ann')).toEqual({ state: 'waiting' });
        expect(await share(t, 'ann')).toEqual({ state: 'waiting' });
        expect(t.under('sharedGyms/')).toEqual([]);
        expect(t.under('catalogSuggestions/')).toHaveLength(1);
        expect(JSON.stringify(t.under('catalogSuggestions/'))).not.toMatch(/latitude|longitude/);
    });
    it('goes up with its machines when approved, but not if it was made private or renamed since', async () => {
        const t = setup({ ann: { gear: { b: belt() } } });
        await share(t, 'ann');
        const id = t.under('catalogSuggestions/')[0][0].split('__')[1];
        const yes = () => t.lib.decideShared(OWNER, { action: 'approveGym', id });
        t.db._docs.get('users/ann/locations/g').shared = false;
        await expect(yes()).rejects.toThrow('private');
        Object.assign(t.db._docs.get('users/ann/locations/g'), { shared: true, name: 'Something Else' });
        await expect(yes()).rejects.toThrow('renamed');
        expect(t.gyms()).toEqual([]);
        expect(await yes()).toMatchObject({ state: 'shared', added: 1 });
        expect(t.gyms()[0][1].name).toBe('Something Else');
    });
    it('unless the public map has a gym of that name at that spot', async () => {
        const place = { name: 'Iron Hall', ...AT, kind: 'fitness_centre' };
        const t = setup({ ann: { gear: { b: belt() } } }, [place]);
        expect(await share(t, 'ann')).toMatchObject({ state: 'shared', added: 1 });
        const id = t.gyms()[0][0].split('/')[1];
        await t.lib.decideShared(OWNER, { action: 'removeGym', id });
        expect(await share(t, 'ann')).toEqual({ state: 'declined' });
        for (const wrong of [{ kind: 'residential' }, { name: 'Pat’s Place' }, { latitude: 40.01 }]) {
            expect(await share(setup({ ann: {} }, [{ ...place, ...wrong }]), 'ann')).toEqual({ state: 'waiting' });
        }
        const home = setup({ ann: { place: gym({ equipmentLevel: 'home' }) } }, [place]);
        await expect(share(home, 'ann')).rejects.toThrow('home');
    });
    it('stays declined, and only the owner decides', async () => {
        const t = setup({ ann: {} });
        await share(t, 'ann');
        const id = t.under('catalogSuggestions/')[0][0].split('__')[1];
        await expect(t.lib.decideShared('ann', { action: 'approveGym', id })).rejects.toThrow('owner');
        await t.lib.decideShared(OWNER, { action: 'declineGym', id });
        expect(await share(t, 'ann')).toEqual({ state: 'declined' });
        await expect(t.lib.decideShared(OWNER, { action: 'constructor', id })).rejects.toThrow('choice');
    });
});

describe('the same gym', () => {
    it('joins one that is there, and asks when it can’t tell', async () => {
        const t = await shared({ ann: { place: gym({ name: 'Iron Hall Gym' }) } });
        expect(t.gyms()).toHaveLength(1);
        const u = await shared({});
        u.db._docs.set('users/bob/locations/g', gym({ name: 'Other Place' }));
        expect(await share(u, 'bob')).toMatchObject({ state: 'ask', gyms: [{ name: 'Iron Hall', town: 'Springfield, OH' }] });
        expect(await share(u, 'bob', { gymId: 'made-up' })).toMatchObject({ state: 'ask' });
        expect(await share(u, 'bob', { isNew: true })).toEqual({ state: 'waiting' });
        const id = u.gyms()[0][0].split('/')[1];
        expect(await share(u, 'bob', { gymId: id })).toMatchObject({ state: 'shared', gymId: id });
    });
    it('a link to a gym across the country counts for nothing', async () => {
        const t = await shared({});
        const id = t.gyms()[0][0].split('/')[1];
        t.db._docs.set('users/eve/locations/g', gym({ latitude: 30, sharedGymId: id }));
        await expect(say(t, 'eve', 'gone', { machineId: CATALOG_ID })).rejects.toThrow('isn\'t shared');
    });
    it('sharing twice makes one gym and adds only what’s new', async () => {
        const t = await shared({});
        expect(await share(t, OWNER)).toMatchObject({ added: 0 });
        t.db._docs.set(`users/${OWNER}/equipment/c`, belt({ function: 'Row' }));
        expect(await share(t, OWNER)).toMatchObject({ added: 1 });
        expect(t.gyms()).toHaveLength(1);
        expect(t.lists()).toHaveLength(3);
    });
    it('one person adds so many a day, and the rest another day', async () => {
        const gear = Object.fromEntries(Array.from({ length: MACHINES_A_DAY + 5 }, (_, i) => [`m${i}`, belt({ function: `Machine ${i}` })]));
        const t = await shared({ ann: { gear } });
        expect(t.lists()).toHaveLength(MACHINES_A_DAY + 2);
        expect(await share(t, 'ann')).toMatchObject({ added: 0, later: 5 });
        t.on('2027-01-06');
        expect(await share(t, 'ann')).toMatchObject({ added: 5, later: 0 });
    });
});

describe('not checked yet', () => {
    it('a library machine is checked, a new one isn’t until a second person uses it', async () => {
        const t = await shared({ ann: {} });
        expect(t.line(CATALOG_ID).checked).toBe('library');
        expect(t.line(NEW_ID)).toMatchObject({ checked: null, proven: false, state: 'listed' });
        await say(t, OWNER, 'used', { equipmentId: 'b' });
        expect(t.line(NEW_ID)).toMatchObject({ checked: null, proven: true });
        t.db._docs.set('users/ann/equipment/b', belt());
        await say(t, 'ann', 'used', { equipmentId: 'b' });
        expect(t.line(NEW_ID).checked).toBe('people');
    });
    it('what the lookup found takes the mark off, and its weight is offered beside what people read', async () => {
        const t = await shared({ ann: { gear: { b: belt() } } });
        Object.assign(t.db._docs.get(`catalogSuggestions/machine__${NEW_ID}`), { makerPage: 'https://oakline.example/belt', published: { lb: 60, url: 'https://oakline.example/belt' } });
        await say(t, 'ann', 'here', { equipmentId: 'b', lb: 30 });
        expect(t.line(NEW_ID)).toMatchObject({ checked: 'maker', page: 'https://oakline.example/belt', weight: { state: 'differ', why: 'arms' } });
        expect(t.db._docs.get('users/ann/equipment/b').baseWeight).toBe(33);
    });
    it('the owner can check it, take that back, or hide it everywhere', async () => {
        const t = await shared({});
        const settle = (o) => t.lib.decideShared(OWNER, { action: 'settleMachine', id: NEW_ID, ...o });
        await settle({ checked: true });
        expect(t.line(NEW_ID).checked).toBe('owner');
        await settle({ checked: false });
        expect(t.line(NEW_ID).checked).toBe(null);
        await settle({ hidden: true });
        expect(JSON.stringify(t.under('sharedGyms/'))).not.toContain('Belt Squat');
        await settle({ hidden: false });
        expect(t.line(NEW_ID).name).toBe('Belt Squat');
    });
});

describe('is it still there?', () => {
    const people = { ann: {}, bob: {}, cal: {}, dee: {} };
    it('one "Not here" is a doubt, two take it off, using it brings it back, and then it’s up to the owner', async () => {
        const t = await shared({ ...people, cal: { gear: { a: linked() } } });
        t.on('2027-01-06');
        expect(await say(t, 'ann', 'gone', { machineId: CATALOG_ID })).toEqual({ state: 'doubted' });
        expect(await say(t, 'ann', 'gone', { machineId: CATALOG_ID })).toEqual({ state: 'doubted' });
        expect(await say(t, 'bob', 'gone', { machineId: CATALOG_ID })).toEqual({ state: 'gone' });
        expect(t.line(CATALOG_ID)).toBeUndefined();
        t.on('2027-01-07');
        expect(await say(t, 'cal', 'used', { equipmentId: 'a' })).toEqual({ state: 'listed' });
        t.on('2027-01-08');
        await say(t, 'ann', 'gone', { machineId: CATALOG_ID });
        expect(await say(t, 'dee', 'gone', { machineId: CATALOG_ID })).toEqual({ state: 'disputed' });
        expect(t.line(CATALOG_ID).state).toBe('disputed');
        expect(await say(t, OWNER, 'gone', { equipmentId: 'a' })).toEqual({ state: 'gone' });
    });
    it('using it and saying "Not here" the same day counts as using it', async () => {
        const t = await shared({ ann: { gear: { a: linked() } } });
        await say(t, 'ann', 'used', { equipmentId: 'a' });
        expect(await say(t, 'ann', 'gone', { machineId: CATALOG_ID })).toEqual({ state: 'listed' });
    });
    it('nobody can answer about a machine that isn’t listed', async () => {
        const t = await shared(people);
        await expect(say(t, 'ann', 'gone', { machineId: 'new--x--y--z' })).rejects.toThrow('list');
        await expect(say(t, 'ann', 'gone', { machineId: '../users' })).rejects.toThrow('list');
        await expect(say(t, 'ann', 'broken', { machineId: CATALOG_ID })).rejects.toThrow('answer');
    });
});

describe('starting weights', () => {
    it('shows both when they differ, settles when people agree, and touches nobody’s own', async () => {
        const t = await shared({ ann: { gear: { b: belt() } }, bob: { gear: { b: belt() } } });
        expect(t.line(CATALOG_ID).weight).toMatchObject({ state: 'one', offers: [{ lb: 40, url: 'https://northfield.example/press' }] });
        await say(t, 'ann', 'here', { equipmentId: 'b', lb: 25 });
        await say(t, OWNER, 'here', { equipmentId: 'b', lb: 50 });
        expect(t.line(NEW_ID).weight).toMatchObject({ state: 'differ', why: 'arms' });
        await say(t, 'bob', 'here', { equipmentId: 'b', lb: 50 });
        expect(t.line(NEW_ID).weight).toMatchObject({ state: 'checked', offers: [{ lb: 50, people: 2 }] });
        for (const uid of ['ann', 'bob']) expect(t.db._docs.get(`users/${uid}/equipment/b`).baseWeight).toBe(33);
        await expect(say(t, 'ann', 'here', { equipmentId: 'b', lb: -5 })).rejects.toThrow('right');
    });
});

describe('taking things back', () => {
    it('a removed gym is gone for everyone, can’t be re-shared around the owner, and comes back whole', async () => {
        const t = await shared({ ann: { gear: { b: belt() } } });
        const before = t.under('sharedGyms/');
        const id = t.gyms()[0][0].split('/')[1];
        await t.lib.decideShared(OWNER, { action: 'removeGym', id });
        expect(t.under('sharedGyms/')).toEqual([]);
        expect(await share(t, OWNER)).toEqual({ state: 'declined' });
        expect(await share(t, 'ann')).toEqual({ state: 'waiting' });
        await t.lib.decideShared(OWNER, { action: 'restoreGym', id });
        expect(new Map(t.under('sharedGyms/'))).toEqual(new Map(before));
    });
    it('deleting an account removes their answers and requests, and the lists stay', async () => {
        const t = await shared({ ann: { gear: { b: belt({ function: 'Row' }) } } });
        t.db._docs.set('users/bob/locations/g', gym({ latitude: 10 }));
        await share(t, 'bob');
        const before = t.under('sharedGyms/');
        for (const uid of ['ann', 'bob']) await deleteUserData(uid, { db: t.db });
        expect(JSON.stringify([...t.under('gymReports/'), ...t.under('catalogSuggestions/')])).not.toMatch(/"(ann|bob)"/);
        expect(t.under('sharedGyms/')).toEqual(before);
    });
});

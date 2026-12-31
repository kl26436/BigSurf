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
    it('words put in the type or the weight limit by hand', async () => {
        const t = setup({ [OWNER]: { gear: { b: belt({ equipmentType: 'Call me on 555', maxLoad: 'x'.repeat(5000) }), c: belt({ function: '<b>Row</b>' }), d: belt({ function: 'Ro\u202ew' }) } } });
        expect(await share(t, OWNER)).toMatchObject({ added: 1, keptPrivate: 2 });
        const [[, line]] = t.lists();
        expect(line).not.toHaveProperty('loads');
        expect(line).not.toHaveProperty('maxLoad');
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

describe('a gym picked from Apple\'s map', () => {
    const NOWHERE = { latitude: null, longitude: null };
    const apple = (over = {}) => gym({ placeId: 'IABC123', ...NOWHERE, ...over });
    const only = { name: 'Iron Hall', placeId: 'IABC123', town: null };
    it('goes up at once by its id, without a position, and the owner sees it went in', async () => {
        const t = setup({ ann: { place: apple(), gear: { b: belt() } } });
        expect(await share(t, 'ann')).toMatchObject({ state: 'shared', added: 1 });
        expect(t.gyms().map(([, g]) => g)).toEqual([only]);
        expect(t.under('catalogSuggestions/gym__')[0][1]).toMatchObject({ status: 'public', on: '2027-01-05' });
        expect(await say(t, 'ann', 'used', { equipmentId: 'b' })).toMatchObject({ state: expect.any(String) });
    });
    it('a saved position Apple didn\'t confirm stays in the account, the owner\'s too', async () => {
        for (const uid of ['ann', OWNER]) {
            const t = setup({ [uid]: { place: apple(AT) } });
            expect(await share(t, uid)).toMatchObject({ state: 'shared' });
            expect(t.gyms()[0][1]).toEqual(only);
        }
        const sure = setup({ ann: { place: apple({ ...AT, placeChecked: true }) } });
        await share(sure, 'ann');
        expect(sure.gyms()[0][1]).toEqual({ ...only, ...AT, town: 'Springfield, OH' });
    });
    it('the next person joins it, even one who says it is another gym, and the first phone there gives it its place', async () => {
        const t = setup({ ann: { place: apple() }, bob: { place: apple({ name: 'My Iron', publicPlace: true }) }, cat: { place: apple({ name: 'Hall', ...AT, placeChecked: true }) } });
        const { gymId } = await share(t, 'ann');
        expect(await share(t, 'bob', { isNew: true })).toMatchObject({ state: 'shared', gymId });
        expect(t.gyms()[0][1]).toEqual(only);
        expect(await share(t, 'cat')).toMatchObject({ gymId });
        expect(t.gyms().map(([, g]) => g)).toEqual([{ ...only, ...AT, town: 'Springfield, OH' }]);
        t.db._docs.set('users/ann/locations/g', apple({ latitude: 40.0003, longitude: -80, placeChecked: true, sharedGymId: gymId }));
        await share(t, 'ann');
        expect(t.gyms()[0][1]).toMatchObject(AT); // the first stays
    });
    it('homes and gyms nobody said are public stay private, whatever Apple lists', async () => {
        for (const [over, why] of [[{ equipmentLevel: 'home' }, 'home'], [{ shared: undefined }, 'not-asked'], [{ name: 'The Garage' }, 'sounds-private'], [{ placeId: 'not an id!' }, 'no-place'], [{ placeId: { a: 1 } }, 'no-place']]) {
            const t = setup({ ann: { place: apple(over) } });
            await expect(share(t, 'ann')).rejects.toThrow(why);
            expect(t.db.writes).toEqual([]);
        }
        const t = setup({ ann: { place: apple(AT) } });
        t.db._docs.set('users/ann/locations/h', { name: 'Mine', equipmentLevel: 'home', ...AT });
        expect(await share(t, 'ann')).toEqual({ state: 'private' });
        expect(t.gyms()).toEqual([]);
    });
    it('taken off by the owner, it is off for the next person too', async () => {
        const t = setup({ ann: { place: apple() }, bob: { place: apple() } });
        const { gymId } = await share(t, 'ann');
        await t.lib.decideShared(OWNER, { action: 'removeGym', id: gymId });
        for (const uid of ['ann', 'bob']) expect(await share(t, uid)).toEqual({ state: 'declined' });
    });
    it('one that was waiting before goes up now; a declined one doesn\'t', async () => {
        const t = setup({ ann: { place: gym() } });
        await share(t, 'ann');
        t.db._docs.set('users/ann/locations/g', apple(AT));
        expect(await share(t, 'ann')).toMatchObject({ state: 'shared' });
        const no = setup({ ann: { place: gym() } });
        await share(no, 'ann');
        await no.lib.decideShared(OWNER, { action: 'declineGym', id: no.under('catalogSuggestions/')[0][0].split('__')[1] });
        no.db._docs.set('users/ann/locations/g', apple());
        expect(await share(no, 'ann')).toEqual({ state: 'declined' });
    });
    it('close to a listed one it could be, the owner looks; next to another of Apple\'s, not', async () => {
        const next = (placeId) => ({ name: 'Steel Works', latitude: 40.001, longitude: -80, ...(placeId ? { placeId } : {}) });
        const t = setup({ ann: { place: apple(AT) } });
        t.db._docs.set('sharedGyms/x', next());
        expect(await share(t, 'ann', { isNew: true })).toEqual({ state: 'waiting' });
        t.db._docs.set('sharedGyms/x', next('IOTHER'));
        expect(await share(t, 'ann')).toMatchObject({ state: 'shared' });
    });
    it('ten a day from one person, then the owner looks', async () => {
        const t = setup({ ann: { place: apple() } });
        const states = [];
        for (let i = 0; i < 11; i++) {
            t.db._docs.set(`users/ann/locations/p${i}`, apple({ placeId: `IPLACE${i}` }));
            states.push((await t.lib.shareGym('ann', { locationId: `p${i}` })).state);
        }
        expect(states).toEqual([...Array(10).fill('shared'), 'waiting']);
    });
    it('a home or private gym after all: it comes off again', async () => {
        const t = setup({ ann: { place: apple(), gear: { b: belt() } } });
        await share(t, 'ann');
        expect(await t.lib.leaveGym('ann', { locationId: 'g' })).toEqual({ state: 'removed' });
        expect(t.under('sharedGyms/')).toEqual([]);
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
    it('"another gym" at a listed one\'s spot never joins it, and never goes up unseen', async () => {
        const found = [{ name: 'Iron Hall Gym', latitude: 40, longitude: -80 }];
        const t = setup({ [OWNER]: { gear: { a: linked() } }, ann: { place: gym({ name: 'Iron Hall Gym' }) } }, found);
        await share(t, OWNER);
        expect(await share(t, 'ann', { isNew: true })).toEqual({ state: 'waiting' });
        expect(t.gyms()).toHaveLength(1);
        const [key, asked] = t.under('catalogSuggestions/gym__').find(([, d]) => d.status === 'waiting');
        expect(asked).toMatchObject({ near: 'Iron Hall' });
        await t.lib.decideShared(OWNER, { action: 'approveGym', id: key.split('gym__')[1] });
        expect(t.gyms().map(([, g]) => g.name).sort()).toEqual(['Iron Hall', 'Iron Hall Gym']);
    });
    it('a machine copied from another gym waits until it is used here', async () => {
        const t = setup({ [OWNER]: { gear: { a: linked(), b: belt({ copiedTo: ['g'] }) } } });
        expect(await share(t, OWNER)).toMatchObject({ added: 1 });
        expect(t.line(NEW_ID)).toBeUndefined();
        await say(t, OWNER, 'used', { equipmentId: 'b' });
        expect(t.line(NEW_ID)).toBeTruthy();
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
    it('a "Not here" taken back leaves everything as it was, also after it left the list', async () => {
        const t = await shared({ ann: { gear: { a: linked() } }, bob: {} });
        const before = JSON.stringify([t.line(CATALOG_ID), t.db._docs.get(`gymReports/${t.gyms()[0][0].split('/')[1]}__${CATALOG_ID}__ann`)]);
        const now = () => JSON.stringify([t.line(CATALOG_ID), t.db._docs.get(`gymReports/${t.gyms()[0][0].split('/')[1]}__${CATALOG_ID}__ann`)]);
        t.on('2027-01-06');
        await say(t, 'ann', 'gone', { machineId: CATALOG_ID });
        await say(t, 'ann', 'gone', { machineId: CATALOG_ID });
        await say(t, 'bob', 'gone', { machineId: CATALOG_ID });
        expect(t.line(CATALOG_ID)).toBeUndefined();
        expect(await say(t, 'bob', 'undo', { machineId: CATALOG_ID })).toEqual({ state: 'doubted' });
        expect(await say(t, 'ann', 'undo', { machineId: CATALOG_ID })).toEqual({ state: 'listed' });
        const [line, answer] = JSON.parse(now());
        expect([line, answer]).toMatchObject([JSON.parse(before)[0], { said: 'here', on: '2027-01-05' }]);
        expect(await say(t, 'ann', 'undo', { machineId: CATALOG_ID })).toEqual({ state: 'listed' }); // nothing left to take back
    });
    it('a machine kept at another gym is never put here by using it', async () => {
        const t = await shared({ ann: { gear: { b: belt({ function: 'Row', locationIds: ['usual'] }) } } });
        expect(await say(t, 'ann', 'used', { equipmentId: 'b' })).toEqual({ state: 'elsewhere' });
        expect(t.lists()).toHaveLength(2);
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

describe('for the owner to look over', () => {
    it('notes what took the mark off, and when', async () => {
        const t = await shared({ ann: { gear: { b: belt() } } });
        await say(t, OWNER, 'used', { equipmentId: 'b' });
        const note = () => t.db._docs.get(`catalogSuggestions/machine__${NEW_ID}`);
        expect(note().checked ?? null).toBeNull();
        t.on('2027-01-09');
        await say(t, 'ann', 'used', { equipmentId: 'b' });
        expect(note()).toMatchObject({ checked: 'people', checkedOn: '2027-01-09' });
        t.on('2027-01-10');
        await say(t, 'ann', 'used', { equipmentId: 'b' });
        expect(note().checkedOn).toBe('2027-01-09');
    });
    it('a machine people keep disagreeing about is theirs to settle, either way', async () => {
        const t = await shared({ ann: { gear: { b: belt() } }, bob: {}, cat: {} });
        const gone = async (day) => { t.on(day); await say(t, 'bob', 'gone', { machineId: NEW_ID }); await say(t, 'cat', 'gone', { machineId: NEW_ID }); };
        const asks = () => t.under('catalogSuggestions/dispute__');
        await gone('2027-01-06');
        expect(t.line(NEW_ID)).toBeUndefined();
        t.on('2027-01-07');
        await say(t, 'ann', 'used', { equipmentId: 'b' });
        expect(asks()).toEqual([]);
        await gone('2027-01-08');
        expect(asks()).toHaveLength(1);
        expect(asks()[0][1]).toMatchObject({ kind: 'dispute', gym: 'Iron Hall', facts: { name: 'Belt Squat' } });
        const { gymId } = asks()[0][1];
        await expect(t.lib.decideShared('ann', { action: 'settleListing', id: gymId, machineId: NEW_ID, there: false })).rejects.toThrow('owner');
        await t.lib.decideShared(OWNER, { action: 'settleListing', id: gymId, machineId: NEW_ID, there: false });
        expect(t.line(NEW_ID)).toBeUndefined();
        expect(asks()).toEqual([]);
        await t.lib.decideShared(OWNER, { action: 'settleListing', id: gymId, machineId: NEW_ID, there: true });
        expect(t.line(NEW_ID).state).toBe('listed');
        expect(asks()).toEqual([]);
    });
    it('gives a person their own answers, and nobody else\'s', async () => {
        const t = await shared({ ann: { gear: { b: belt() } } });
        const { answers } = await t.lib.myAnswers('ann');
        expect(answers).toHaveLength(1);
        expect(answers[0].userId).toBe('ann');
    });
});

describe('stopping', () => {
    it('takes a gym nobody else added to off the lists, and it can be shared again', async () => {
        const t = await shared();
        expect(t.lists()).toHaveLength(2);
        expect(await t.lib.leaveGym(OWNER, { locationId: 'g' })).toEqual({ state: 'removed' });
        expect(t.under('sharedGyms/')).toEqual([]);
        expect(t.under('gymReports/')).toEqual([]);
        t.db._docs.get(`users/${OWNER}/locations/g`).shared = true; // the app saves this first
        expect(await share(t, OWNER)).toMatchObject({ state: 'shared', added: 2 });
        expect(t.lists()).toHaveLength(2);
    });
    it.each([0, 1, 12, 18])('while it is still going up, after %i answers: nothing stays behind', async (after) => {
        const gear = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`m${i}`, belt({ function: `Machine ${'abcdefghijklmnopqrstuvwxyzäöüß'[i]}x`, line: `L${i}`, brand: `Maker ${String.fromCharCode(65 + (i % 26))}${i > 25 ? 'q' : ''}` })]));
        const t = setup({ [OWNER]: { gear } });
        const run = t.db.runTransaction;
        t.db.runTransaction = async (fn) => { await new Promise((r) => setTimeout(r, 1)); return run(fn); };
        const answers = () => t.under('gymReports/').length;
        const going = share(t, OWNER).catch((e) => e.message);
        while (answers() < after) await new Promise((r) => setTimeout(r, 0));
        await t.lib.leaveGym(OWNER, { locationId: 'g' });
        expect(await going).toMatch(/stopped/);
        expect(t.under('gymReports/')).toEqual([]);
        expect(t.under('sharedGyms/')).toEqual([]);
        // Shared again, the whole list is there.
        t.db._docs.get(`users/${OWNER}/locations/g`).shared = true;
        const { added } = await share(t, OWNER);
        expect(added).toBe(30);
        expect(t.lists()).toHaveLength(30);
    });
    it('works for one marked a home since', async () => {
        const t = await shared();
        t.db._docs.get(`users/${OWNER}/locations/g`).equipmentLevel = 'home';
        expect(await t.lib.leaveGym(OWNER, { locationId: 'g' })).toEqual({ state: 'removed' });
        expect(t.under('sharedGyms/')).toEqual([]);
    });
    it('leaves a list others use alone, and one that was never yours', async () => {
        const t = await shared({ ann: { gear: { b: belt() } }, bob: {} });
        expect(await t.lib.leaveGym('ann', { locationId: 'g' })).toEqual({ state: 'stays' });
        expect(await t.lib.leaveGym('bob', { locationId: 'g' })).toEqual({ state: 'stays' });
        expect(t.lists()).toHaveLength(2);
        const who = [...t.db._docs].filter(([k]) => k.startsWith('gymReports/')).map(([, r]) => r.userId);
        expect(who).toContain(OWNER);
        expect(who).not.toContain('ann'); // what ann said is erased
    });
    it('the owner cleared the list, then stops: the gym stays for the others there, and goes when there are none', async () => {
        for (const [others, state] of [[{ ann: { gear: { b: belt() } } }, 'stays'], [{}, 'removed']]) {
            const t = await shared(others);
            await t.lib.decideShared(OWNER, { action: 'emptyGym', id: t.gyms()[0][0].split('/')[1] });
            await say(t, OWNER, 'used', { equipmentId: 'a' });
            expect(await t.lib.leaveGym(OWNER, { locationId: 'g' })).toEqual({ state });
            expect(t.gyms()).toHaveLength(state === 'stays' ? 1 : 0);
        }
    });
    it('takes back a gym still waiting for a check', async () => {
        const t = setup({ ann: { gear: { b: belt() } } });
        await share(t, 'ann');
        await t.lib.leaveGym('ann', { locationId: 'g' });
        expect(t.under('catalogSuggestions/gym__')).toEqual([]);
    });
});

describe('a gym by a private place of theirs', () => {
    const with2 = async (other, uid = OWNER, onMap = []) => {
        const t = setup({ [uid]: { gear: { b: belt() } } }, onMap);
        t.db._docs.set(`users/${uid}/locations/h`, { name: 'Elm Road', latitude: 40.0005, longitude: -80, ...other });
        return t;
    };
    it('right by a home: never shared, whoever asks', async () => {
        for (const uid of [OWNER, 'ann']) {
            for (const home of [{ equipmentLevel: 'home' }, { name: 'My House' }]) {
                const t = await with2(home, uid, [{ name: 'Iron Hall', ...AT, kind: 'gym' }]);
                expect(await share(t, uid)).toEqual({ state: 'private' });
                expect(t.gyms()).toEqual([]);
                expect(t.under('catalogSuggestions/')).toEqual([]);
            }
        }
    });
    it("close to a gym they don't share: waits, even for the owner, who can still say yes", async () => {
        const t = await with2({ latitude: 40.003 });
        expect(await share(t, OWNER)).toEqual({ state: 'waiting' });
        expect(t.gyms()).toEqual([]);
        const [key, asked] = t.under('catalogSuggestions/')[0];
        expect(asked.byPrivate).toBe(true);
        expect(JSON.stringify(asked)).not.toMatch(/Elm|latitude/);
        expect(await t.lib.decideShared(OWNER, { action: 'approveGym', id: key.split('__')[1] })).toMatchObject({ state: 'shared', added: 1 });
    });
    it("someone else's: waits as always, and nobody is told they have a private one", async () => {
        const t = await with2({ latitude: 40.003 }, 'ann');
        expect(await share(t, 'ann')).toEqual({ state: 'waiting' });
        expect(t.under('catalogSuggestions/')[0][1].byPrivate).toBeUndefined();
    });
    it('saved as a home since: a yes is refused', async () => {
        const t = await with2({});
        await share(t, OWNER);
        t.db._docs.get(`users/${OWNER}/locations/h`).equipmentLevel = 'home';
        const id = t.under('catalogSuggestions/')[0][0].split('__')[1];
        await expect(t.lib.decideShared(OWNER, { action: 'approveGym', id })).rejects.toThrow('home');
    });
    it('further away, or one they share: goes up as before', async () => {
        for (const other of [{ latitude: 40.006 }, { shared: true }, { latitude: null }]) expect(await share(await with2(other), OWNER)).toMatchObject({ state: 'shared', added: 1 });
    });
});

describe('clearing a list that went up by mistake', () => {
    const empty = (t, id) => t.lib.decideShared(OWNER, { action: 'emptyGym', id });
    it('takes the machines and answers, keeps the gym and everyone’s own machines', async () => {
        const t = await shared({ ann: { gear: { b: belt() } } });
        const id = t.gyms()[0][0].split('/')[1];
        await expect(t.lib.decideShared('ann', { action: 'emptyGym', id })).rejects.toThrow('owner');
        expect(await empty(t, id)).toEqual({ state: 'empty', removed: 2 });
        expect(t.lists()).toEqual([]);
        expect(t.under('gymReports/')).toEqual([]);
        expect(t.gyms()).toHaveLength(1);
        expect(t.db._docs.has(`users/${OWNER}/equipment/a`)).toBe(true);
        // Nobody has it any more, so nothing is spent looking it up.
        expect(t.under('catalogSuggestions/machine__')).toEqual([]);
        await say(t, 'ann', 'used', { equipmentId: 'b' });
        expect(t.lists()).toHaveLength(1);
    });
    it('leaves the same machine alone at other gyms', async () => {
        const t = await shared({ ann: { place: gym({ name: 'Far Club', latitude: 41 }), gear: { b: belt() } } });
        const far = t.under('catalogSuggestions/gym__')[0][0].split('__')[1];
        await t.lib.decideShared(OWNER, { action: 'approveGym', id: far });
        await empty(t, t.gyms().find(([, g]) => g.name === 'Iron Hall')[0].split('/')[1]);
        expect(t.lists().map(([k]) => k.split('/').at(-1))).toEqual([NEW_ID]);
        expect(t.under('catalogSuggestions/machine__')).toHaveLength(1);
    });
});

describe('a big gym', () => {
    const many = () => Object.fromEntries(Array.from({ length: 102 }, (_, i) => [`e${i}`, belt({ function: `Press ${String.fromCharCode(65 + (i % 26))}${Math.floor(i / 26)}` })]));
    it('all of it goes up, and one that fails neither stops the rest nor stays lost', async () => {
        const t = setup({ [OWNER]: { gear: many() } });
        const real = t.db.runTransaction;
        let n = 0;
        // From the 200th on, a stretch of saves fails: some machines have an answer but no line.
        t.db.runTransaction = (fn) => { n += 1; return n >= 200 && n < 240 ? Promise.reject(new Error('busy')) : real.call(t.db, fn); };
        const first = await share(t, OWNER);
        expect(first.missed).toBeGreaterThan(0);
        expect(first.added + first.missed).toBe(102);
        expect(t.lists()).toHaveLength(first.added);
        expect(await share(t, OWNER)).toMatchObject({ added: first.missed, missed: 0 });
        expect(t.lists()).toHaveLength(102);
        expect(await share(t, OWNER)).toMatchObject({ added: 0, missed: 0 });
    });
});

// Machines shared the moment they're added, and photos of them: what goes up,
// what never does, and what happens to a bad one - functions/gym-photos.js and shared-library.js.
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { makeSharedLibrary } from '../../functions/shared-library.js';
import { onlyThePicture } from '../../functions/gym-photos.js';
import { deleteUserData } from '../../functions/account-deletion.js';

const OWNER = 'owner';
const AT = { latitude: 40, longitude: -80 };
const BELT = 'new--oakline--belt-squat--plate-loaded';
const gym = (over = {}) => ({ name: 'Iron Hall', shared: true, visitCount: 40, lastVisit: '2027-01-01', ...AT, ...over });
const belt = (over = {}) => ({ name: 'Oakline — Belt Squat', brand: 'Oakline', function: 'Belt Squat', equipmentType: 'Plate-Loaded', locationIds: ['g'], ...over });

// A camera's file: a note with the place it was taken, a comment, then the picture.
const part = (kind, words) => Buffer.concat([Buffer.from([0xFF, kind, 0, words.length + 2]), Buffer.from(words)]);
const jpeg = (look = 'A') => `data:image/jpeg;base64,${Buffer.concat([
    Buffer.from([0xFF, 0xD8]), part(0xE0, 'JFIF'), part(0xE1, 'Exif GPS 40.123 -80.456'), part(0xED, 'Photoshop caption'), part(0xFE, 'my iPhone'), part(0xDB, 'q'.repeat(64)),
    part(0xDA, 'scan'), Buffer.from(look.repeat(200)), Buffer.from([0xFF, 0xD9]), Buffer.from('hidden after the end'),
]).toString('base64')}`;
const photo = (look = 'A', at = 'g') => ({ thumb: jpeg(look), full: jpeg(look), at });
const inside = (url) => Buffer.from(url.split(',')[1], 'base64').toString('latin1');

function setup(people = {}) {
    const docs = {};
    for (const [uid, { place = gym(), gear = {}, more = {}, shots = {} }] of Object.entries(people)) {
        docs[`users/${uid}/locations/g`] = place;
        for (const [id, l] of Object.entries(more)) docs[`users/${uid}/locations/${id}`] = l;
        for (const [id, eq] of Object.entries(gear)) docs[`users/${uid}/equipment/${id}`] = eq;
        for (const [id, p] of Object.entries(shots)) docs[`users/${uid}/machinePhotos/${id}`] = p;
    }
    const db = fakeAdminDb(docs);
    let day = '2027-01-05';
    const told = [];
    const out = [];
    const lib = makeSharedLibrary({ db, ownerUid: OWNER, builtInExercises: [], findTown: async () => 'Springfield, OH', findPublicGym: async () => [], tellOwner: async (what) => { told.push(what); }, shutOut: async (uid) => { out.push(uid); }, now: () => new Date(`${day}T15:00:00Z`) });
    const has = (p) => [...db._docs.entries()].filter(([k]) => k.includes(p));
    return {
        db, lib, has, told, out, on: (d) => { day = d; }, put: (p, v) => db.doc(p).set(v),
        lines: () => has('/machines/').map(([k]) => k.split('/').pop()),
        shown: () => has('/photos/').map(([, v]) => v),
        say: (uid, said, more) => lib.reportMachine(uid, { locationId: 'g', said, ...more }),
        settle: (action, machineId = BELT) => lib.decideShared(OWNER, { action, id: has('gymPhotos/').find(([k]) => k.includes(machineId))[1].gymId, machineId }),
        snap: (uid, action, more) => lib.machinePhoto(uid, { action, locationId: 'g', ...more }),
    };
}
/** The owner's gym, listed, with nothing on it. Ann and Bob are linked to it. */
async function open(people = { ann: { gear: { b: belt() } }, bob: { gear: { b: belt() } } }) {
    const t = setup({ [OWNER]: {}, ...people });
    const gear = [...t.db._docs.entries()].filter(([k]) => k.includes('/equipment/'));
    for (const [k] of gear) t.db._docs.delete(k); // linked before they had anything
    await t.lib.shareGym(OWNER, { locationId: 'g' });
    for (const uid of Object.keys(people)) await t.lib.shareGym(uid, { locationId: 'g' });
    for (const [k, v] of gear) t.db._docs.set(k, v);
    return t;
}
/** Ann's machine is on the list. The owner hasn't looked at the photo yet. */
async function withNewPhoto() {
    const t = await open();
    await t.say('ann', 'added', { equipmentId: 'b' });
    await t.put('users/ann/machinePhotos/b', photo());
    expect(await t.snap('ann', 'share', { equipmentId: 'b' })).toEqual({ state: 'waiting' });
    return t;
}
/** And now everyone sees it. */
async function withPhoto() {
    const t = await withNewPhoto();
    await t.settle('photoBack');
    return t;
}

describe('a machine added at a shared gym', () => {
    it('is on the list at once, and gone again after Undo', async () => {
        const t = await open();
        const { machineId, state } = await t.say('ann', 'added', { equipmentId: 'b' });
        expect(machineId).toBe(BELT);
        expect(state).not.toBe('gone');
        expect(t.lines()).toEqual([BELT]);
        expect(await t.say('ann', 'unadd', { machineId })).toEqual({ state: 'gone' });
        expect(t.lines()).toEqual([]);
        expect(t.has('gymReports/')).toEqual([]);
    });
    it('stays when somebody else has it too, or once it was used', async () => {
        const t = await open();
        await t.say('ann', 'added', { equipmentId: 'b' });
        await t.say('bob', 'added', { equipmentId: 'b' });
        await t.say('bob', 'unadd', { machineId: BELT });
        expect(t.lines()).toEqual([BELT]);
        await t.say('ann', 'used', { equipmentId: 'b' });
        await t.say('ann', 'unadd', { machineId: BELT });
        expect(t.lines()).toEqual([BELT]);
    });
    it('that left the list with "Not here" comes back once it’s used, as before', async () => {
        const t = await open();
        await t.say('ann', 'added', { equipmentId: 'b' });
        await t.say('ann', 'gone', { machineId: BELT });
        expect((await t.say('ann', 'added', { equipmentId: 'b' })).state).toBe('gone');
        expect(t.lines()).toEqual([]);
        await t.say('ann', 'used', { equipmentId: 'b' });
        expect(t.lines()).toEqual([BELT]);
    });
    it('never from another gym’s list, without a maker, or somebody else’s', async () => {
        const t = await open({ ann: { gear: { away: belt({ locationIds: ['home'] }), plain: belt({ brand: '' }) } }, bob: { gear: { b: belt() } } });
        for (const equipmentId of ['away', 'plain', 'b', '../../bob/equipment/b', null]) expect(await t.say('ann', 'added', { equipmentId })).toEqual({ state: 'private' });
        expect(t.lines()).toEqual([]);
    });
});

describe('a home or a private gym', () => {
    const nothingLeft = (t) => {
        expect(t.lines()).toEqual([]);
        expect(t.shown()).toEqual([]);
        expect(t.has('gymPhotos/')).toEqual([]);
    };
    it.each([
        ['a home', { equipmentLevel: 'home' }],
        ['a gym kept private', { shared: false }],
        ['a gym nobody answered for', { shared: undefined }],
        ['a name that sounds like a home', { name: 'The Garage' }],
    ])('%s shares no machine and no photo, even one that was linked before', async (_, over) => {
        const t = await open();
        const { sharedGymId } = t.db._docs.get('users/ann/locations/g');
        expect(sharedGymId).toBeTruthy();
        await t.put('users/ann/locations/g', { ...gym(over), sharedGymId });
        await t.put('users/ann/machinePhotos/b', photo());
        await expect(t.say('ann', 'added', { equipmentId: 'b' })).rejects.toThrow();
        await expect(t.snap('ann', 'share', { equipmentId: 'b' })).rejects.toThrow();
        nothingLeft(t);
    });
    it('right beside a shared gym keeps new machines and photos off it', async () => {
        const t = await open();
        await t.put('users/ann/locations/home', { name: 'Home', equipmentLevel: 'home', ...AT });
        await t.put('users/ann/machinePhotos/b', photo());
        expect(await t.say('ann', 'added', { equipmentId: 'b' })).toEqual({ state: 'private' });
        expect(await t.snap('ann', 'share', { equipmentId: 'b' })).toEqual({ state: 'private' });
        nothingLeft(t);
    });
    it('a photo taken at home stays there, though the gym has the same machine', async () => {
        const t = await open({ ann: { gear: { b: belt({ locationIds: ['g', 'home'] }) }, more: { home: { name: 'Home', equipmentLevel: 'home', latitude: 41, longitude: -81 } } } });
        await t.say('ann', 'added', { equipmentId: 'b' });
        for (const at of ['home', null, undefined]) {
            await t.put('users/ann/machinePhotos/b', { ...photo(), at: at ?? null });
            expect(await t.snap('ann', 'share', { equipmentId: 'b' })).toEqual({ state: 'private' });
        }
        await expect(t.lib.machinePhoto('ann', { action: 'share', locationId: 'home', equipmentId: 'b' })).rejects.toThrow('home');
        expect(t.shown()).toEqual([]);
    });
});

describe('what is in a shared photo', () => {
    it('the picture, and none of what the camera wrote', async () => {
        const t = await withPhoto();
        const files = [...t.has('/photos/'), ...t.has('/photosFull/')];
        expect(files).toHaveLength(2);
        for (const [, doc] of files) {
            expect(Object.keys(doc)).toHaveLength(1);
            const file = inside(Object.values(doc)[0]);
            for (const secret of ['Exif', 'GPS', '40.123', 'Photoshop', 'iPhone', 'hidden after']) expect(file).not.toContain(secret);
            expect(file).toContain('AAAA');
        }
        expect(JSON.stringify(t.has('sharedGyms/'))).not.toMatch(/ann|2027/);
    });
    it('anything that isn’t a photo is turned away', () => {
        expect(onlyThePicture(jpeg(), 5000)).toMatch(/^data:image\/jpeg/);
        for (const bad of [null, 5, 'https://x.example/a.jpg', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/jpeg;base64,PHN2Zz4=', jpeg('B'.repeat(40)), `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF]), Buffer.alloc(200)]).toString('base64')}`]) {
            expect(onlyThePicture(bad, 5000)).toBeNull();
        }
    });
});

describe('whose photo shows', () => {
    it('the first one, until that person changes it', async () => {
        const t = await withPhoto();
        await t.say('bob', 'added', { equipmentId: 'b' });
        await t.put('users/bob/machinePhotos/b', photo('B'));
        expect(await t.snap('bob', 'share', { equipmentId: 'b' })).toEqual({ state: 'taken' });
        await t.put('users/ann/machinePhotos/b', photo('C'));
        expect(await t.snap('ann', 'share', { equipmentId: 'b' })).toEqual({ state: 'waiting' });
        expect(t.shown()).toEqual([]);
        await t.settle('photoBack');
        expect(inside(t.shown()[0].thumb)).toContain('CCC');
    });
    it.each([
        ['taking it off', (t) => t.snap('ann', 'unshare', { equipmentId: 'b' })],
        ['the gym being private after all', (t) => t.lib.leaveGym('ann', { locationId: 'g' })],
        ['reporting your own', (t) => t.snap('ann', 'report', { machineId: BELT })],
        ['deleting the account', (t) => deleteUserData('ann', { db: t.db })],
        ['the gym’s list being taken off', (t) => t.lib.decideShared(OWNER, { action: 'removeGym', id: t.has('sharedGyms/')[0][0].split('/')[1] })],
    ])('%s takes it away for everyone', async (_, how) => {
        const t = await withPhoto();
        await how(t);
        expect([...t.shown(), ...t.has('/photosFull/'), ...t.has('gymPhotos/')]).toEqual([]);
    });
});

describe('a public gym deleted from somebody’s own gyms', () => {
    const left = (t) => t.has('gymReports/').filter(([, r]) => r.userId === 'ann');
    it('keeps its list and photos, erases what they said, and they can still delete the photo', async () => {
        const t = await withPhoto();
        for (let i = 0; i < 2; i += 1) { // the second is a lost answer, asked again
            expect(await t.lib.leaveGym('ann', { locationId: 'g', keep: true })).toEqual({ state: 'stays' });
            expect(t.shown()).toHaveLength(1);
            expect(t.lines()).toEqual([BELT]);
            expect(left(t)).toEqual([]);
        }
        expect(JSON.stringify(t.has('sharedGyms/'))).not.toContain('ann');
        t.db._docs.delete('users/ann/equipment/b');
        t.db._docs.delete('users/ann/machinePhotos/b');
        expect(t.shown()).toHaveLength(1);
        await t.put('users/ann/locations/g', { ...t.db._docs.get('users/ann/locations/g'), shared: true }); // added again
        expect(await t.snap('ann', 'report', { machineId: BELT })).toEqual({ state: 'deleted' });
        expect([...t.shown(), ...t.has('/photosFull/'), ...t.has('gymPhotos/')]).toEqual([]);
    });
    it('stays without its photos’ owner once the account goes, photo included', async () => {
        const t = await withPhoto();
        await t.lib.leaveGym('ann', { locationId: 'g', keep: true });
        await deleteUserData('ann', { db: t.db });
        expect([...t.shown(), ...t.has('/photosFull/'), ...t.has('gymPhotos/')]).toEqual([]);
        expect(t.lines()).toEqual([BELT]);
    });
    it.each([
        ['a home', { equipmentLevel: 'home' }],
        ['a name that sounds like a home', { name: 'The Garage' }],
        ['one they had just called private', { leaving: true, shared: false }],
    ])('%s takes everything of theirs along, whatever the phone says', async (_, over) => {
        const t = await withPhoto();
        await t.put('users/ann/locations/g', { ...t.db._docs.get('users/ann/locations/g'), ...over });
        await t.lib.leaveGym('ann', { locationId: 'g', keep: true });
        expect([...t.shown(), ...t.has('/photosFull/'), ...t.has('gymPhotos/'), ...t.lines()]).toEqual([]);
    });
    it('beside a home of theirs does too', async () => {
        const t = await withPhoto();
        await t.put('users/ann/locations/home', { name: 'Home', equipmentLevel: 'home', ...AT });
        await t.lib.leaveGym('ann', { locationId: 'g', keep: true });
        expect([...t.shown(), ...t.has('gymPhotos/'), ...t.lines()]).toEqual([]);
    });
    it('a gym with nothing on its list goes', async () => {
        const t = await open({});
        expect(await t.lib.leaveGym(OWNER, { locationId: 'g', keep: true })).toEqual({ state: 'removed' });
        expect(t.has('sharedGyms/')).toEqual([]);
    });
});

describe('a bad photo', () => {
    const reported = async () => {
        const t = await withPhoto();
        expect(await t.snap('bob', 'report', { machineId: BELT })).toEqual({ state: 'hidden' });
        return { t, gymId: t.has('gymPhotos/')[0][1].gymId };
    };
    it('is gone for everyone the moment it’s reported, and can’t just be put back up', async () => {
        const { t } = await reported();
        expect([...t.shown(), ...t.has('/photosFull/')]).toEqual([]);
        expect(await t.snap('ann', 'share', { equipmentId: 'b' })).toEqual({ state: 'taken' });
        await t.snap('ann', 'unshare', { equipmentId: 'b' });
        expect(await t.snap('ann', 'share', { equipmentId: 'b' })).toEqual({ state: 'refused' });
        expect(await t.snap('ann', 'report', { machineId: BELT, undo: true })).toEqual({ state: 'gone' });
        expect(t.shown()).toEqual([]);
    });
    it('comes back when whoever reported it says it was a mistake', async () => {
        const { t } = await reported();
        expect(await t.snap('bob', 'report', { machineId: BELT, undo: true })).toEqual({ state: 'shown' });
        expect(t.shown()).toHaveLength(1);
    });
    it('is for the owner to settle, and nobody else', async () => {
        const { t, gymId } = await reported();
        await expect(t.lib.decideShared('ann', { action: 'photoBack', id: gymId, machineId: BELT })).rejects.toThrow();
        await t.lib.decideShared(OWNER, { action: 'photoBack', id: gymId, machineId: BELT });
        expect(t.shown()).toHaveLength(1);
        await t.snap('bob', 'report', { machineId: BELT });
        await t.lib.decideShared(OWNER, { action: 'photoGone', id: gymId, machineId: BELT });
        expect(JSON.stringify(t.has('gymPhotos/'))).not.toContain('data:image');
        expect(await t.snap('ann', 'share', { equipmentId: 'b' })).toEqual({ state: 'refused' });
        // Somebody else may still show a good one.
        await t.say('bob', 'added', { equipmentId: 'b' });
        await t.put('users/bob/machinePhotos/b', photo('B'));
        expect(await t.snap('bob', 'share', { equipmentId: 'b' })).toEqual({ state: 'waiting' });
    });
});

describe('a new photo from somebody else', () => {
    it('is seen by nobody until the owner says yes', async () => {
        const t = await withNewPhoto();
        expect([...t.shown(), ...t.has('/photosFull/')]).toEqual([]);
        expect(t.has('gymPhotos/')[0][1]).toMatchObject({ state: 'waiting', name: 'Oakline Belt Squat', userId: 'ann' });
        expect(inside(t.has('gymPhotos/')[0][1].picture.full)).not.toContain('GPS');
        expect(await t.snap('bob', 'report', { machineId: BELT })).toEqual({ state: 'gone' });
        expect(await t.snap('bob', 'report', { machineId: BELT, undo: true })).toEqual({ state: 'gone' });
        await t.settle('photoBack');
        expect(t.shown()).toHaveLength(1);
        expect(t.has('gymPhotos/')[0][1].picture).toBeUndefined();
    });
    it('whoever reported the last one can’t let the next one in', async () => {
        const t = await withPhoto();
        await t.snap('bob', 'report', { machineId: BELT });
        await t.settle('photoGone');
        await t.say('cat', 'added', { equipmentId: 'b' }).catch(() => {});
        const [key, record] = t.has('gymPhotos/').find(([, r]) => !r.report);
        await t.put(key, { ...record, userId: 'cat', state: 'waiting', picture: photo() });
        expect(await t.snap('bob', 'report', { machineId: BELT, undo: true })).toEqual({ state: 'gone' });
        expect(t.shown()).toEqual([]);
    });
    it('no means no: the picture goes, and the same person can’t send another there', async () => {
        const t = await withNewPhoto();
        await t.settle('photoGone');
        expect(JSON.stringify(t.has('gymPhotos/'))).not.toContain('data:image');
        expect(await t.snap('ann', 'share', { equipmentId: 'b' })).toEqual({ state: 'refused' });
    });
    it('can be taken back while it waits, and goes with the account', async () => {
        for (const how of [(t) => t.snap('ann', 'unshare', { equipmentId: 'b' }), (t) => deleteUserData('ann', { db: t.db })]) {
            const t = await withNewPhoto();
            await how(t);
            expect(t.has('gymPhotos/')).toEqual([]);
        }
    });
    it('the owner’s own goes straight up, with no alert', async () => {
        const t = await open();
        await t.put(`users/${OWNER}/equipment/b`, belt());
        await t.say(OWNER, 'added', { equipmentId: 'b' });
        await t.put(`users/${OWNER}/machinePhotos/b`, photo());
        expect(await t.snap(OWNER, 'share', { equipmentId: 'b' })).toEqual({ state: 'shared' });
        expect(t.shown()).toHaveLength(1);
        expect(t.told).toEqual([]);
    });
    it('sends one alert while photos wait, and one for every report', async () => {
        const t = await open({ ann: { gear: { b: belt(), c: belt({ function: 'Row', name: 'Oakline — Row' }) } }, bob: {} });
        for (const equipmentId of ['b', 'c']) {
            await t.say('ann', 'added', { equipmentId });
            await t.put(`users/ann/machinePhotos/${equipmentId}`, photo());
            expect(await t.snap('ann', 'share', { equipmentId })).toEqual({ state: 'waiting' });
        }
        expect(t.told).toEqual(['waiting']);
        await t.settle('photoBack');
        await t.snap('bob', 'report', { machineId: BELT });
        expect(t.told).toEqual(['waiting', 'reported']);
    });
});

describe('removing whoever put up a photo', () => {
    it('shuts them out and takes down everything they put up', async () => {
        const t = await open({ ann: { gear: { b: belt(), c: belt({ function: 'Row', name: 'Oakline — Row' }) } }, bob: { gear: { d: belt({ function: 'Curl', name: 'Oakline — Curl' }) } } });
        for (const [uid, equipmentId] of [['ann', 'b'], ['ann', 'c'], ['bob', 'd']]) {
            await t.say(uid, 'added', { equipmentId });
            await t.put(`users/${uid}/machinePhotos/${equipmentId}`, photo());
            await t.snap(uid, 'share', { equipmentId });
        }
        await t.settle('photoBack');
        await t.settle('photoBack', 'new--oakline--curl--plate-loaded');
        await t.snap('bob', 'report', { machineId: BELT });
        expect(await t.settle('removePerson')).toEqual({ state: 'out' });
        expect(t.out).toEqual(['ann']);
        expect(t.shown()).toHaveLength(1); // Bob's
        expect(t.has('gymPhotos/').filter(([, r]) => r.userId === 'ann').map(([, r]) => [r.state, r.picture])).toEqual([['refused', undefined], ['refused', undefined]]);
    });
    it('is the owner’s alone, and never the owner', async () => {
        const t = await withNewPhoto();
        const [, { gymId }] = t.has('gymPhotos/')[0];
        await expect(t.lib.decideShared('ann', { action: 'removePerson', id: gymId, machineId: BELT })).rejects.toThrow('Only the owner');
        await expect(t.lib.decideShared(OWNER, { action: 'removePerson', id: gymId, machineId: 'nothing' })).rejects.toThrow('isn\'t there');
        const [key, record] = t.has('gymPhotos/')[0];
        await t.put(key, { ...record, userId: OWNER });
        await expect(t.settle('removePerson')).rejects.toThrow('your own');
        expect(t.out).toEqual([]);
    });
});

describe('listed twice', () => {
    it('goes to the owner once, and only for machines everyone sees already', async () => {
        const t = await open({ ann: { gear: { b: belt(), c: belt({ function: 'Squat Belt', name: 'Oakline — Squat Belt' }), secret: belt({ function: 'Garage Thing' }) } } });
        for (const equipmentId of ['b', 'c']) await t.say('ann', 'added', { equipmentId });
        expect(await t.snap('ann', 'same', { equipmentId: 'b', otherId: 'secret' })).toEqual({ state: 'private' });
        expect(t.has('catalogSuggestions/same__')).toEqual([]);
        expect(await t.snap('ann', 'same', { equipmentId: 'b', otherId: 'c' })).toEqual({ state: 'noted' });
        await t.snap('ann', 'same', { equipmentId: 'c', otherId: 'b' });
        const notes = t.has('catalogSuggestions/same__');
        expect(notes).toHaveLength(1);
        await t.lib.decideShared(OWNER, { action: 'doneSame', id: notes[0][0].split('/')[1] });
        expect(t.has('catalogSuggestions/same__')).toEqual([]);
    });
    it('knows no other request', async () => {
        const t = await open();
        for (const action of ['constructor', 'toString', undefined]) await expect(t.lib.machinePhoto('ann', { action })).rejects.toThrow('Missing choice');
    });
});

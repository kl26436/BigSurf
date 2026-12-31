// @vitest-environment jsdom
// Real situations at a shared gym, played out by several people. The phone's own
// code (shared-gyms-data.js, shared-gym-ui.js) talks to the server's own code
// (functions/shared-library.js) over an in-memory database.
//
// A new problem goes in as `it.fails` (what should happen, and doesn't yet).
// Once it's fixed that line goes red: change it to `it` with the fix.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { makeSharedLibrary, MACHINES_A_DAY } from '../../functions/shared-library.js';
import { deleteUserData } from '../../functions/account-deletion.js';

const { store, server } = vi.hoisted(() => ({ store: new Map(), server: {} }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return { ...createFirestoreMock(store), functions: {}, httpsCallable: (_, name) => async (data) => ({ data: await server.call(name, data) }) };
});
const { AppState } = await import('../../js/core/utils/app-state.js');
const phone = await import('../../js/core/data/shared-gyms-data.js');
const ui = await import('../../js/core/ui/shared-gym-ui.js');
const { openListedPage } = await import('../../js/core/ui/listed-machine-ui.js');
const { machinesListed, ownersList } = await import('../../js/core/features/gym-list.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');

HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };

const OWNER = 'owner'; // runs the app, and settles what people can't
const AT = { latitude: 40, longitude: -80 };
const north = (metres) => ({ latitude: 40 + metres / 111195, longitude: -80 });
const gym = (over = {}) => ({ name: 'Iron Hall', shared: true, ...AT, ...over });
const machine = (name, over = {}) => ({ name: `Oakline ${name}`, brand: 'Oakline', function: name, equipmentType: 'Plate-Loaded', locationIds: ['g'], ...over });
const idOf = (name, maker = 'oakline') => `new--${maker}--${name.toLowerCase().replace(/ /g, '-')}--plate-loaded`;

const ownId = (name) => name.replace(/ /g, '-');

/** A town of people, each with one saved gym 'g' and some machines. */
function town(people, onMap = []) {
    const docs = {};
    for (const [uid, { place = gym(), gear = [] }] of Object.entries(people)) {
        docs[`users/${uid}/locations/g`] = place;
        for (const m of gear) docs[`users/${uid}/equipment/${ownId(m.function)}`] = m;
    }
    const db = fakeAdminDb(docs);
    let day = '2027-01-05';
    const lib = makeSharedLibrary({ db, ownerUid: OWNER, findPublicGym: async () => onMap, now: () => new Date(`${day}T15:00:00Z`) });
    const under = (p) => [...db._docs.entries()].filter(([k]) => k.startsWith(p));
    const t = {
        db, lib, under,
        on: (d) => { day = d; },
        /** Tapping "Share": the phone marks the gym as shared, then asks the server. */
        share: (uid, more) => {
            const place = db._docs.get(`users/${uid}/locations/g`);
            if (place.shared === false) place.shared = true;
            return lib.shareGym(uid, { locationId: 'g', ...more });
        },
        leave: (uid) => lib.leaveGym(uid, { locationId: 'g' }),
        say: (uid, said, name, more) => lib.reportMachine(uid, { locationId: 'g', said, machineId: idOf(name), ...more }),
        use: (uid, name) => lib.reportMachine(uid, { locationId: 'g', said: 'used', equipmentId: ownId(name) }),
        decide: (action, more) => lib.decideShared(OWNER, { action, ...more }),
        gyms: () => under('sharedGyms/').filter(([k]) => k.split('/').length === 2).map(([k, g]) => ({ id: k.split('/')[1], ...g })),
        list: (gymId = t.gyms()[0]?.id) => under(`sharedGyms/${gymId}/machines/`).map(([k, l]) => ({ id: k.split('/').at(-1), ...l })),
        line: (name, gymId) => t.list(gymId).find((l) => l.id === idOf(name)),
        saved: (uid, path) => db._docs.get(`users/${uid}/${path}`),
        suggestions: () => under('catalogSuggestions/').map(([k, s]) => ({ ...s, id: k.split('/')[1] })),
    };
    return t;
}
/** Everyone joins the gym, the owner first, on Jan 5; the story starts on the 6th. */
async function together(people, onMap) {
    const t = town({ [OWNER]: { gear: [machine('Belt Squat')] }, ...people }, onMap);
    await t.share(OWNER);
    for (const uid of Object.keys(people)) if (uid !== OWNER) await t.share(uid);
    t.on('2027-01-06');
    return t;
}
/** This person's phone, talking to the server above. */
function phoneOf(t, uid) {
    AppState.currentUser = { uid };
    AppState.settings = {};
    AppState._cachedLocations = t.under(`users/${uid}/locations/`).map(([k, l]) => ({ ...l, id: k.split('/').at(-1) }));
    AppState._cachedEquipment = t.under(`users/${uid}/equipment/`).map(([k, e]) => ({ ...e, id: k.split('/').at(-1) }));
    server.call = (name, ask) => t.lib[name](uid, ask);
}
const workoutOn = (...names) => ({ location: 'Iron Hall', exercises: Object.fromEntries(names.map((n, i) => [`exercise_${i}`, { equipment: `Oakline ${n}`, equipmentId: ownId(n), sets: [{ reps: 8, weight: 100, completed: true }] }])) });

beforeEach(() => {
    closeAllSheets();
    store.clear();
    localStorage.clear();
    document.body.innerHTML = '';
    vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('when it goes right', () => {
    it('a friend at the same gym sees what is there, and the same machine is listed once', async () => {
        const t = await together({ ann: { place: gym({ name: 'Iron Hall Gym' }), gear: [machine('Belt Squat'), machine('Row')] } });
        expect(t.gyms()).toHaveLength(1);
        expect(t.list().map((l) => l.name).sort()).toEqual(['Belt Squat', 'Row']);
    });
    it('a finished workout says what is there, with nothing to press', async () => {
        const t = await together({ ann: { gear: [machine('Row', { locationIds: [] })] } });
        phoneOf(t, 'ann');
        await phone.workoutLogged(workoutOn('Row'));
        expect(t.line('Row')).toMatchObject({ state: 'listed', proven: true });
    });
    it('"not checked yet" goes once a second person has used it', async () => {
        const t = await together({ ann: { gear: [machine('Belt Squat')] } });
        await t.use(OWNER, 'Belt Squat');
        expect(t.line('Belt Squat').checked).toBe(null);
        await t.use('ann', 'Belt Squat');
        expect(t.line('Belt Squat').checked).toBe('people');
    });
    it('a machine that really left goes after two people say so', async () => {
        const t = await together({ ann: {}, bob: {} });
        expect(await t.say('ann', 'gone', 'Belt Squat')).toEqual({ state: 'doubted' });
        expect(await t.say('bob', 'gone', 'Belt Squat')).toEqual({ state: 'gone' });
    });
    it('twenty people finishing at the same moment make one line, not twenty', async () => {
        const crowd = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`p${i}`, { gear: [machine('Row', { locationIds: [] })] }]));
        const t = await together(crowd);
        await Promise.all(Object.keys(crowd).map((uid) => t.use(uid, 'Row')));
        expect(t.list()).toHaveLength(2);
        expect(t.line('Row')).toMatchObject({ state: 'listed', checked: 'people' });
    });
});

describe('a machine only one person has added', () => {
    const noteFor = (t, mine = []) => machinesListed(mine, t.list(), { exercisesOf: () => [] })[0].note || '';
    it('says "Added by one person", on your own machines too', async () => {
        const t = await together({ ann: {} });
        expect(noteFor(t)).toContain('Added by one person');
        expect(noteFor(t, [{ ...machine('Belt Squat'), id: 'Belt-Squat' }])).toContain('Added by one person');
    });
    it('stops saying so once anyone logs a set on it', async () => {
        const t = await together({ ann: {} });
        await t.use(OWNER, 'Belt Squat');
        expect(noteFor(t)).not.toContain('Added by one person');
    });
});

describe('nobody can touch what is yours', () => {
    it('your machine, weights and notes stay, whatever anyone does to the list', async () => {
        const own = machine('Belt Squat', { baseWeight: 33, notes: 'seat 4' });
        const t = await together({ [OWNER]: { gear: [own] }, ann: {}, bob: {} });
        for (const uid of ['ann', 'bob']) await t.say(uid, 'gone', 'Belt Squat');
        expect(t.line('Belt Squat')).toBeUndefined();
        expect(t.saved(OWNER, 'equipment/Belt-Squat')).toEqual(own);
        t.on('2027-01-07');
        expect(await t.use(OWNER, 'Belt Squat')).toEqual({ state: 'listed' });
    });
    it('600 random actions by six people: own data untouched, no names or dates on the lists', async () => {
        let seed = 7;
        const pick = (list) => { seed = (seed * 48271) % 2147483647; return list[seed % list.length]; };
        const names = ['Belt Squat', 'Row', 'Press', 'Curl'];
        const uids = [OWNER, 'ann', 'bob', 'cat', 'dee', 'eli'];
        const t = town(Object.fromEntries(uids.map((u) => [u, { gear: names.map((n) => machine(n, { notes: `secret of ${u}` })) }])));
        await t.share(OWNER);
        const before = JSON.stringify(t.under('users/').filter(([k]) => k.includes('/equipment/')));
        for (let i = 0; i < 600; i++) {
            if (i % 12 === 0) t.on(new Date(Date.UTC(2027, 0, 6 + i / 12)).toISOString().slice(0, 10));
            const uid = pick(uids);
            const name = pick(names);
            const act = pick(['share', 'use', 'use', 'here', 'gone', 'gone', 'leave']);
            // A refusal, like answering about a machine that isn't listed, is a fine outcome. A crash isn't.
            const run = act === 'share' ? t.share(uid) : act === 'use' ? t.use(uid, name) : act === 'leave' ? t.leave(uid) : t.say(uid, act, name);
            await run.catch((e) => { if (!e.code) throw e; });
            expect(t.gyms().length).toBeLessThanOrEqual(1);
        }
        expect(JSON.stringify(t.under('users/').filter(([k]) => k.includes('/equipment/')))).toBe(before);
        expect(JSON.stringify(t.under('sharedGyms/'))).not.toMatch(/secret|2027|owner|ann|bob|cat|dee|eli/);
    });
});

describe('honest mistakes', () => {
    it('one wrong "Not here" only leaves a note, and one "It\'s here" clears it', async () => {
        const t = await together({ ann: {}, bob: {} });
        await t.say('ann', 'gone', 'Belt Squat');
        expect(t.line('Belt Squat').state).toBe('doubted');
        await t.say('bob', 'here', 'Belt Squat');
        expect(t.line('Belt Squat').state).toBe('listed');
    });
    it('you added a machine that is not there: your own "Not here" takes it off at once', async () => {
        const t = await together({ ann: { gear: [machine('Row')] } });
        expect(await t.say('ann', 'gone', 'Row')).toEqual({ state: 'gone' });
    });
    it('a tap on "Not here" by mistake can be taken back', async () => {
        const t = await together({ ann: {} });
        phoneOf(t, 'ann');
        const g = AppState._cachedLocations[0];
        store.set('users/ann/locations/g', { ...g });
        document.body.innerHTML = '<section id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></section>';
        openListedPage(t.line('Belt Squat'), { gym: g, exercises: [], onUse: vi.fn(), onChange: vi.fn() });
        await window.sayListedMachine('gone');
        await vi.waitFor(() => expect(document.body.textContent).toContain('Hidden for you'));
        expect([...document.querySelectorAll('button')].some((b) => /undo/i.test(b.textContent))).toBe(true);
    });
    it('your usual workout done at another gym does not list your usual gym\'s machines there', async () => {
        // The plan's machine is filled in by itself (active-workout-ui.js, "Copy equipment from template").
        const t = await together({ ann: { gear: [machine('Hack Squat', { locationIds: ['my-usual-gym'] })] } });
        phoneOf(t, 'ann');
        await phone.workoutLogged(workoutOn('Hack Squat'));
        expect(t.line('Hack Squat')).toBeUndefined();
    });
    it('you picked the wrong gym: "Stop sharing" takes off what only you put there', async () => {
        const t = await together({ ann: { place: gym({ name: 'Zen Pilates', ...north(120), shared: true }), gear: [machine('Reformer')] } });
        await t.share('ann', { gymId: t.gyms()[0].id });
        expect(t.line('Reformer')).toBeTruthy();
        await t.leave('ann');
        expect(t.line('Reformer')).toBeUndefined();
        expect(t.line('Belt Squat')).toBeTruthy();
    });
    it('after that, "No, mine is another gym" does not put you back in the wrong one', async () => {
        const t = await together({ ann: { place: gym({ name: 'Zen Pilates', ...north(120) }), gear: [machine('Reformer')] } });
        await t.share('ann', { gymId: t.gyms()[0].id });
        await t.leave('ann');
        expect(await t.share('ann', { isNew: true })).toEqual({ state: 'waiting' });
    });
    it('two people read the weight for one arm: the maker\'s number is still shown', async () => {
        const t = await together({ ann: { gear: [machine('Belt Squat')] }, bob: { gear: [machine('Belt Squat')] } });
        const page = 'https://oakline.example/belt';
        Object.assign(t.db._docs.get(`catalogSuggestions/machine__${idOf('Belt Squat')}`), { makerPage: page, published: { lb: 60, url: page } });
        for (const uid of ['ann', 'bob']) await t.say(uid, 'here', 'Belt Squat', { lb: 30 });
        expect(t.line('Belt Squat').weight.offers.map((o) => o.lb)).toContain(60);
    });
    it('the same machine typed two ways shows twice, and nothing else goes wrong', async () => {
        const t = await together({ ann: { gear: [machine('Belt Squat Machine')] } });
        expect(t.list()).toHaveLength(2);
    });
    it.todo('typing a machine that looks like one already listed asks "Is it this one?"');
});

describe('which gym is it?', () => {
    it('a chain: another branch across town is its own gym', async () => {
        const t = await together({ ann: { place: gym({ ...north(3000) }) } });
        expect(t.gyms()).toHaveLength(1);
        expect(t.suggestions().find((s) => s.kind === 'gym')).toMatchObject({ status: 'waiting' });
    });
    it('a chain with two branches 300 m apart, or a different gym next door: asks', async () => {
        const t = await together({});
        t.db._docs.set('users/ann/locations/g', gym(north(300)));
        t.db._docs.set('users/bob/locations/g', gym({ name: 'Zen Pilates', ...north(100) }));
        for (const uid of ['ann', 'bob']) expect((await t.share(uid)).state).toBe('ask');
    });
    it('the person who added a gym moves to another one: the first stays where it was for everyone', async () => {
        for (const [uid, other] of [[OWNER, 'ann'], ['ann', OWNER]]) {
            const spots = [{ name: 'Iron Hall', ...AT, kind: 'gym' }, { name: 'Harbor Barbell', latitude: 41, longitude: -80, kind: 'gym' }];
            const t = town({ [uid]: { gear: [machine('Belt Squat')] }, [other]: { gear: [machine('Row')] } }, spots);
            await t.share(uid);
            await t.share(other);
            await t.leave(uid);
            Object.assign(t.saved(uid, 'locations/g'), { name: 'Harbor Barbell', latitude: 41 });
            await t.share(uid);
            expect(t.gyms().map((g) => g.name)).toContain('Iron Hall');
        }
    });
    it('the owner takes off a second copy of a gym: its people carry on at the one that stays', async () => {
        const t = await together({ ann: { place: gym({ name: 'Iron Hall Gym' }), gear: [machine('Row', { locationIds: [] })] } });
        t.saved('ann', 'locations/g').sharedGymId = null;
        await t.share('ann', { isNew: true });
        const asked = t.suggestions().find((s) => s.kind === 'gym');
        const { gymId } = await t.decide('approveGym', { id: asked.id.replace('gym__', '') });
        await t.decide('removeGym', { id: gymId });
        phoneOf(t, 'ann');
        await phone.workoutLogged({ ...workoutOn('Row'), location: 'Iron Hall Gym' });
        expect(t.line('Row')).toBeTruthy();
    });
    it('the owner clears a list, then the only other person leaves: the gym stays', async () => {
        const t = await together({ ann: { gear: [machine('Row')] } });
        await t.decide('emptyGym', { id: t.gyms()[0].id });
        await t.use('ann', 'Row');
        await t.leave('ann');
        expect(t.gyms()).toHaveLength(1);
    });
    it.todo('people can say a gym has closed, and the owner sees it');
});

describe('disagreeing, and answers that come late', () => {
    it('off, back when used, off again: stays listed and the owner decides', async () => {
        const t = await together({ ann: {}, bob: {} });
        const both = async (day) => { t.on(day); for (const uid of ['ann', 'bob']) await t.say(uid, 'gone', 'Belt Squat'); };
        await both('2027-01-07');
        expect(t.line('Belt Squat')).toBeUndefined();
        t.on('2027-01-08');
        await t.use(OWNER, 'Belt Squat');
        await both('2027-01-09');
        expect(t.line('Belt Squat').state).toBe('disputed');
        expect(t.suggestions().filter((s) => s.kind === 'dispute')).toHaveLength(1);
    });
    it('"Not here" on the day the owner shared the gym counts too', async () => {
        const t = await together({ ann: {}, bob: {} });
        t.on('2027-01-05');
        await t.say('ann', 'gone', 'Belt Squat');
        expect(t.line('Belt Squat').state).toBe('doubted');
    });
    it('a workout sent days late does not bring back a machine that left after it', async () => {
        const t = await together({ ann: {}, bob: {}, cat: { gear: [machine('Belt Squat')] } });
        phoneOf(t, 'cat');
        const real = server.call;
        server.call = async () => { throw Object.assign(new Error('down'), { code: 'functions/unavailable' }); };
        await phone.workoutLogged({ ...workoutOn('Belt Squat'), date: '2027-01-06' });
        t.on('2027-01-08');
        for (const uid of ['ann', 'bob']) await t.say(uid, 'gone', 'Belt Squat');
        t.on('2027-01-12');
        server.call = real;
        await phone.sendWaiting();
        expect(t.line('Belt Squat')).toBeUndefined();
    });
    it('no signal: the answer waits on the phone and goes later', async () => {
        const t = await together({ ann: { gear: [machine('Row', { locationIds: [] })] } });
        phoneOf(t, 'ann');
        const real = server.call;
        server.call = async () => { throw Object.assign(new Error('down'), { code: 'functions/unavailable' }); };
        await phone.workoutLogged(workoutOn('Row'));
        server.call = real;
        await phone.sendWaiting();
        expect(t.line('Row')).toBeTruthy();
    });
    it('the server is too busy or fails: the answer waits just the same', async () => {
        for (const code of ['functions/resource-exhausted', 'functions/internal']) {
            localStorage.clear();
            const t = await together({ ann: { gear: [machine('Row', { locationIds: [] })] } });
            phoneOf(t, 'ann');
            const real = server.call;
            server.call = async () => { throw Object.assign(new Error('busy'), { code }); };
            await phone.workoutLogged(workoutOn('Row'));
            server.call = real;
            await phone.sendWaiting();
            expect(t.line('Row')).toBeTruthy();
        }
    });
});

describe('on purpose', () => {
    it('one account can never take off what somebody else added', async () => {
        const t = await together({ eve: {} });
        for (let d = 10; d < 25; d++) { t.on(`2027-01-${d}`); await t.say('eve', 'gone', 'Belt Squat'); }
        expect(t.line('Belt Squat').state).toBe('doubted');
    });
    it('two accounts of one person cannot empty a gym in a day', async () => {
        const names = Array.from({ length: 60 }, (_, i) => `Machine ${i}`);
        const t = await together({ [OWNER]: { gear: names.map((n) => machine(n)) }, eve: {}, eve2: {} });
        for (const n of names) for (const uid of ['eve', 'eve2']) await t.say(uid, 'gone', n).catch((e) => { if (!e.code) throw e; });
        expect(t.list().length).toBeGreaterThan(30);
    });
    it('the owner can see what left a list by itself, to put it back', async () => {
        const t = await together({ eve: {}, eve2: {} });
        for (const uid of ['eve', 'eve2']) await t.say(uid, 'gone', 'Belt Squat');
        expect(JSON.stringify(ownersList(t.suggestions(), '2027-01-01'))).toContain('Belt Squat');
    });
    it('stopping and sharing again does not start a new day of adding', async () => {
        const batch = (n) => Array.from({ length: MACHINES_A_DAY }, (_, i) => machine(`Fake ${n} ${i}`));
        const t = await together({ eve: { gear: batch(1) } });
        t.on('2027-01-05');
        await t.leave('eve');
        for (const m of batch(1)) t.db._docs.delete(`users/eve/equipment/${ownId(m.function)}`);
        for (const m of batch(2)) t.db._docs.set(`users/eve/equipment/${ownId(m.function)}`, m);
        await t.share('eve');
        expect(t.list().length).toBeLessThanOrEqual(MACHINES_A_DAY + 1);
    });
    it('links, phone numbers and swear words never go up', async () => {
        const bad = ['Visit www.spam.example', 'Call 555 123 4567', 'Shit Press'];
        const t = await together({ eve: { gear: bad.map((n) => machine(n)) } });
        expect(t.list()).toHaveLength(1);
    });
    it('a mean name the filter lets through is on the owner\'s list, to take off', async () => {
        const t = await together({ eve: { gear: [machine('Pat Is A Loser')] } });
        expect(t.line('Pat Is A Loser')).toBeTruthy(); // nobody has to approve it first
        expect(JSON.stringify(ownersList(t.suggestions(), '2027-01-01'))).toContain('Pat Is A Loser');
    });
    it('a name the owner hides is gone everywhere, and nobody can bring it back', async () => {
        const t = await together({ eve: { gear: [machine('Pat Is A Loser')] }, bob: { gear: [machine('Pat Is A Loser')] } });
        await t.decide('settleMachine', { id: idOf('Pat Is A Loser'), hidden: true });
        t.on('2027-01-07');
        await t.use('bob', 'Pat Is A Loser');
        expect(t.line('Pat Is A Loser')).toBeUndefined();
    });
    it('the same, when whoever added it has deleted their account', async () => {
        const t = await together({ eve: { gear: [machine('Pat Is A Loser')] } });
        await deleteUserData('eve', { db: t.db });
        await t.decide('settleMachine', { id: idOf('Pat Is A Loser'), hidden: true });
        expect(t.line('Pat Is A Loser')).toBeUndefined();
    });
});

describe('leaving, and the owner\'s own mistakes', () => {
    it('someone deletes their account: the list stays, and others can still correct it', async () => {
        const t = await together({ ann: { gear: [machine('Row')] }, bob: {}, cat: {} });
        await deleteUserData('ann', { db: t.db });
        expect(t.line('Row')).toBeTruthy();
        for (const uid of ['bob', 'cat']) await t.say(uid, 'gone', 'Row');
        expect(t.line('Row')).toBeUndefined();
    });
    it('the owner takes a gym off by mistake and puts it back: the whole list returns, also what people who left had added', async () => {
        const t = await together({ ann: { gear: [machine('Row')] } });
        await deleteUserData('ann', { db: t.db });
        const { id } = t.gyms()[0];
        await t.decide('removeGym', { id });
        await t.decide('restoreGym', { id });
        expect(t.list().map((l) => l.name).sort()).toEqual(['Belt Squat', 'Row']);
    });
    it('the owner\'s own wrong "Not here" is put right by the next person who uses it', async () => {
        const t = await together({ ann: { gear: [machine('Belt Squat')] } });
        expect(await t.say(OWNER, 'gone', 'Belt Squat')).toEqual({ state: 'gone' });
        t.on('2027-01-07');
        expect(await t.use('ann', 'Belt Squat')).toEqual({ state: 'listed' });
    });
});

/**
 * Two things at once: start the first, and do the second after more and more of
 * it has run. `check` must hold whatever the moment was.
 */
async function atEveryMoment(start, { first, second, check }) {
    for (let steps = 0; steps < 400; steps += 3) {
        const t = await start();
        // The real database makes a delete wait for a transaction that has read the same gym. The stand-in doesn't.
        const wipe = t.db.recursiveDelete;
        t.db.recursiveDelete = (ref) => t.db.runTransaction(() => wipe(ref));
        const running = first(t).catch((e) => { if (!e.code) throw e; return { state: 'refused' }; });
        for (let i = 0; i < steps; i++) await Promise.resolve();
        await second(t);
        await check(t, await running, steps);
    }
}
const traces = (t, uid) => [...t.under(`users/${uid}`), ...t.under('gymReports/'), ...t.under('catalogSuggestions/')]
    .filter(([k, d]) => k.startsWith(`users/${uid}/`) || k.endsWith(`__${uid}`) || d.userId === uid).map(([k]) => k);

describe('at the same moment', () => {
    const spots = [{ name: 'Iron Hall', ...AT, kind: 'gym' }];
    const three = ['Row', 'Curl', 'Press'].map((n) => machine(n));
    it('two people share a gym nobody has listed yet: it is listed once', async () => {
        await atEveryMoment(async () => town({ ann: { gear: three }, bob: { gear: three } }, spots), {
            first: (t) => t.share('ann'), second: (t) => t.share('bob'),
            check: (t) => expect(t.gyms()).toHaveLength(1),
        });
    });
    it('one stops sharing while the other joins: whoever is told "shared" is on a list', async () => {
        await atEveryMoment(async () => {
            const t = town({ [OWNER]: { gear: [machine('Belt Squat')] }, bob: { gear: three } });
            await t.share(OWNER);
            return t;
        }, {
            first: (t) => t.share('bob'), second: (t) => t.leave(OWNER),
            check: (t, said, steps) => { if (said.state === 'shared') expect(t.line('Row'), `after ${steps} steps`).toBeTruthy(); },
        });
    });
    it('they stop while their own machines are going up: nothing of theirs stays behind', async () => {
        await atEveryMoment(async () => town({ [OWNER]: { gear: three } }), {
            first: (t) => t.share(OWNER), second: (t) => t.leave(OWNER),
            check: (t, said, steps) => {
                expect(t.gyms(), `after ${steps} steps`).toEqual([]);
                expect(t.under('gymReports/')).toEqual([]);
            },
        });
    });
    it('they delete their account while their machines are going up: nothing with their id is left', async () => {
        await atEveryMoment(async () => together({ ann: { gear: three } }).then((t) => { t.db._docs.set('users/ann/equipment/Dip', machine('Dip')); return t; }), {
            first: (t) => t.share('ann'),
            second: async (t) => { await deleteUserData('ann', { db: t.db }); },
            check: (t, said, steps) => expect(traces(t, 'ann'), `after ${steps} steps`).toEqual([]),
        });
    });
    it('they delete the gym while it joins a list: it does not come back as an empty gym', async () => {
        await atEveryMoment(async () => {
            const t = town({ [OWNER]: { gear: [machine('Belt Squat')] }, ann: { gear: three } });
            await t.share(OWNER);
            return t;
        }, {
            first: (t) => t.share('ann'),
            second: async (t) => { await t.leave('ann'); t.db._docs.delete('users/ann/locations/g'); },
            check: (t, said, steps) => expect(t.saved('ann', 'locations/g'), `after ${steps} steps`).toBeUndefined(),
        });
    });
    const joining = async () => {
        const t = town({ [OWNER]: { gear: [machine('Belt Squat')] }, ann: { gear: three } });
        await t.share(OWNER);
        return t;
    };
    it('the owner takes the gym off while someone adds to it: no machines are left without a gym', async () => {
        await atEveryMoment(joining, {
            first: (t) => t.share('ann'), second: (t) => t.decide('removeGym', { id: t.gyms()[0].id }),
            check: (t, said, steps) => expect(t.under('sharedGyms/'), `after ${steps} steps`).toEqual([]),
        });
    });
    it('the owner clears the list while someone adds to it: no machine stays that nobody vouches for', async () => {
        await atEveryMoment(joining, {
            first: (t) => t.share('ann'), second: (t) => t.decide('emptyGym', { id: t.gyms()[0].id }),
            check: (t, said, steps) => expect(t.list().map((l) => l.id).sort(), `after ${steps} steps`)
                .toEqual(t.under('gymReports/').map(([, r]) => r.machineId).sort()),
        });
    });
});

describe('many gyms', () => {
    it('one answer at one gym does not rewrite the machine at every other gym', async () => {
        const t = await together({});
        for (let i = 1; i <= 50; i++) {
            const uid = `p${i}`;
            t.db._docs.set(`users/${uid}/locations/g`, gym({ name: `Club ${i}`, latitude: 10 + i / 2 }));
            t.db._docs.set(`users/${uid}/equipment/Belt-Squat`, machine('Belt Squat'));
            await t.share(uid);
            await t.decide('approveGym', { id: t.suggestions().find((s) => s.userId === uid).id.replace('gym__', '') });
        }
        t.db.writes.length = 0;
        await t.use('p1', 'Belt Squat');
        expect(t.db.writes.length).toBeLessThan(10);
    });
});

describe('situations the first fixes were not written for', () => {
    const many = Array.from({ length: 60 }, (_, i) => `Machine ${i}`);
    const goneBy = async (t, uids, name) => { for (const uid of uids) await t.say(uid, 'gone', name).catch((e) => { if (!e.code) throw e; }); };

    it('two accounts cannot empty a gym in a day by leaving and joining again', async () => {
        const t = await together({ [OWNER]: { gear: many.map((n) => machine(n)) }, eve: {}, eve2: {} });
        for (let round = 0; round < 6; round++) {
            for (const n of many.slice(round * 10, round * 10 + 10)) await goneBy(t, ['eve', 'eve2'], n);
            for (const uid of ['eve', 'eve2']) { await t.leave(uid); await t.share(uid); }
        }
        expect(t.list().length).toBeGreaterThan(30);
    });
    it('a machine that left stays off when one of those who said so stops sharing', async () => {
        const t = await together({ ann: {}, bob: {}, cat: { place: gym({ name: 'Harbor Barbell', latitude: 41 }), gear: [machine('Belt Squat')] } }, [{ name: 'Harbor Barbell', latitude: 41, longitude: -80, kind: 'gym' }]);
        await goneBy(t, ['ann', 'bob'], 'Belt Squat');
        const home = t.gyms().find((g) => g.name === 'Iron Hall').id;
        expect(t.line('Belt Squat', home)).toBeUndefined();
        await t.leave('ann');
        await t.use('cat', 'Belt Squat'); // the same model, used at another gym
        expect(t.line('Belt Squat', home)).toBeUndefined();
    });
    it('the same, when they delete their account', async () => {
        const t = await together({ ann: {}, bob: {}, cat: { place: gym({ name: 'Harbor Barbell', latitude: 41 }), gear: [machine('Belt Squat')] } }, [{ name: 'Harbor Barbell', latitude: 41, longitude: -80, kind: 'gym' }]);
        await goneBy(t, ['ann', 'bob'], 'Belt Squat');
        const home = t.gyms().find((g) => g.name === 'Iron Hall').id;
        await deleteUserData('ann', { db: t.db });
        await t.use('cat', 'Belt Squat');
        expect(t.line('Belt Squat', home)).toBeUndefined();
    });
    it('a mean word in the series or model is on the owner\'s list too', async () => {
        const t = await together({ eve: { gear: [machine('Row', { line: 'Pat Is A Loser' })] } });
        expect(t.line('Row').line).toBe('Pat Is A Loser');
        expect(JSON.stringify(ownersList(t.suggestions(), '2027-01-01'))).toContain('Pat Is A Loser');
    });
    it('a gym the owner took off stays off, also one whose person had moved', async () => {
        const spots = [{ name: 'Iron Hall', ...AT, kind: 'gym' }, { name: 'Harbor Barbell', latitude: 41, longitude: -80, kind: 'gym' }];
        const t = town({ ann: { gear: [machine('Row')] }, bob: { gear: [machine('Row')] } }, spots);
        await t.share('ann');
        await t.share('bob');
        await t.leave('ann');
        Object.assign(t.saved('ann', 'locations/g'), { name: 'Harbor Barbell', latitude: 41 });
        await t.share('ann');
        await t.decide('removeGym', { id: t.gyms().find((g) => g.name === 'Harbor Barbell').id });
        await t.leave('ann');
        await t.share('ann');
        expect(t.gyms().map((g) => g.name)).toEqual(['Iron Hall']);
    });
    it('ten leave a list in one day, and what waited goes when someone says so the next day', async () => {
        const t = await together({ [OWNER]: { gear: many.slice(0, 12).map((n) => machine(n)) }, ann: {}, bob: {}, cat: {} });
        for (const n of many.slice(0, 5)) await goneBy(t, ['ann', 'bob'], n);
        for (const n of many.slice(5, 10)) await goneBy(t, ['ann', 'cat'], n);
        await goneBy(t, ['bob', 'cat'], many[10]);
        expect(t.line(many[10]).state).toBe('doubted');
        t.on('2027-01-09');
        await goneBy(t, ['bob', 'cat'], many[10]);
        expect(t.line(many[10])).toBeUndefined();
    });
    it('one that left comes back when somebody uses it there', async () => {
        const t = await together({ ann: {}, bob: {}, cat: { gear: [machine('Belt Squat')] } });
        await goneBy(t, ['ann', 'bob'], 'Belt Squat');
        await t.leave('ann');
        expect(t.line('Belt Squat')).toBeUndefined();
        await t.use('cat', 'Belt Squat');
        expect(t.line('Belt Squat')).toBeTruthy();
    });
    it('"Undo" after the second "Not here" puts the machine back', async () => {
        const t = await together({ ann: {}, bob: {} });
        await goneBy(t, ['ann', 'bob'], 'Belt Squat');
        expect(await t.say('bob', 'undo', 'Belt Squat')).toEqual({ state: 'doubted' });
        expect(t.line('Belt Squat')).toBeTruthy();
        expect(t.suggestions().filter((s) => s.kind === 'left')).toEqual([]);
    });
    it('"Undo" after the list was cleared brings nothing back', async () => {
        const t = await together({ ann: {} });
        await t.say('ann', 'gone', 'Belt Squat');
        await t.decide('emptyGym', { id: t.gyms()[0].id });
        await t.say('ann', 'undo', 'Belt Squat');
        expect(t.list()).toEqual([]);
    });
    it('"Undo" keeps that you used it before', async () => {
        const t = await together({ ann: { gear: [machine('Row')] } });
        await t.use('ann', 'Row');
        t.on('2027-01-08');
        await t.say('ann', 'gone', 'Row');
        await t.say('ann', 'undo', 'Row');
        expect(t.line('Row')).toMatchObject({ state: 'listed', proven: true });
    });
    it('the owner puts one back, two more say "Not here": it stays and the owner decides', async () => {
        const t = await together({ ann: {}, bob: {}, cat: {}, dee: {} });
        await goneBy(t, ['ann', 'bob'], 'Belt Squat');
        t.on('2027-01-07');
        await t.decide('settleListing', { id: t.gyms()[0].id, machineId: idOf('Belt Squat'), there: true });
        expect(t.line('Belt Squat')).toBeTruthy();
        t.on('2027-01-08');
        await goneBy(t, ['cat', 'dee'], 'Belt Squat');
        expect(t.line('Belt Squat')?.state).toBe('disputed');
    });
    it('the eleventh "Not here" in a day does not say the others were told', async () => {
        const t = await together({ [OWNER]: { gear: many.map((n) => machine(n)) }, ann: {} });
        for (const n of many.slice(0, 10)) await t.say('ann', 'gone', n);
        phoneOf(t, 'ann');
        const g = AppState._cachedLocations[0];
        store.set('users/ann/locations/g', { ...g });
        document.body.innerHTML = '<section id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></section>';
        openListedPage(t.line('Machine 20'), { gym: g, exercises: [], onUse: vi.fn(), onChange: vi.fn() });
        await window.sayListedMachine('gone');
        await vi.waitFor(() => expect(document.body.textContent).toMatch(/Undo/));
        expect(t.line('Machine 20').state).toBe('listed');
        expect(document.body.textContent).not.toMatch(/noted|told/i);
    });
    it('800 random actions with undo, late workouts and the owner\'s choices: nothing breaks', async () => {
        let seed = 11;
        const pick = (list) => { seed = (seed * 48271) % 2147483647; return list[seed % list.length]; };
        const names = ['Belt Squat', 'Row', 'Press', 'Curl'];
        const uids = [OWNER, 'ann', 'bob', 'cat', 'dee', 'eli'];
        const t = town(Object.fromEntries(uids.map((u) => [u, { gear: names.map((n) => machine(n, { notes: `secret of ${u}` })) }])));
        await t.share(OWNER);
        const own = () => JSON.stringify(t.under('users/').filter(([k]) => k.includes('/equipment/')));
        const before = own();
        const dayAt = (i) => new Date(Date.UTC(2027, 0, 6 + i / 12)).toISOString().slice(0, 10);
        for (let i = 0; i < 800; i++) {
            t.on(dayAt(i));
            const [uid, name] = [pick(uids), pick(names)];
            const id = t.gyms()[0]?.id || t.suggestions().find((s) => s.kind === 'removed-gym')?.id.replace('removed__', '') || 'none';
            const act = pick(['share', 'share', 'use', 'late', 'here', 'gone', 'gone', 'undo', 'leave', 'empty', 'remove', 'restore', 'settle']);
            const run = {
                share: () => t.share(uid), use: () => t.use(uid, name), leave: () => t.leave(uid),
                late: () => t.lib.reportMachine(uid, { locationId: 'g', said: 'used', equipmentId: ownId(name), on: dayAt(Math.max(0, i - 60)) }),
                empty: () => t.decide('emptyGym', { id }), remove: () => t.decide('removeGym', { id }), restore: () => t.decide('restoreGym', { id }),
                settle: () => t.decide('settleListing', { id, machineId: idOf(name), there: pick([true, false]) }),
            }[act] || (() => t.say(uid, act, name));
            await run().catch((e) => { if (!e.code) throw e; });
            expect(t.gyms().length).toBeLessThanOrEqual(1);
            const live = new Set(t.gyms().map((g) => g.id));
            for (const [k] of t.under('sharedGyms/')) expect(live.has(k.split('/')[1]), `${i} ${act}: a list without its gym`).toBe(true);
        }
        expect(own()).toBe(before);
        expect(JSON.stringify(t.under('sharedGyms/'))).not.toMatch(/secret|2027|owner|ann|bob|cat|dee|eli/);
    });
    const hiddenAt = async (mine) => {
        const listed = { maker: 'Oakline', loads: 'Plate-Loaded', state: 'listed', proven: true, checked: 'people' };
        store.set('users/ann/locations/g', gym({ sharedGymId: 'S', hiddenMachines: ['m1'] }));
        store.set('sharedGyms/S/machines/m1', { ...listed, name: 'Belt Squat' });
        if (mine) store.set('users/ann/equipment/Row', { ...machine('Row'), locations: ['Iron Hall'] });
        AppState.currentUser = { uid: 'ann' };
        AppState.settings = {};
        AppState.equipmentCatalog = [];
        document.body.innerHTML = '<section id="equipment-library-section"><div class="page-header"><div class="page-header__title"></div></div><div id="equipment-library-content"></div></section>';
        const machines = await import('../../js/core/ui/machines-page-ui.js');
        const nav = await import('../../js/core/ui/navigation.js');
        window.navigateTo = nav.navigateTo;
        AppState._cachedLocations = [{ id: 'g', ...store.get('users/ann/locations/g') }];
        machines.openGymMachines('g');
        await new Promise((r) => { setTimeout(r, 300); });
        return document.getElementById('equipment-library-content').textContent.replace(/\s+/g, ' ');
    };
    it('you hid a machine: the gym\'s page can show it again', async () => {
        expect(await hiddenAt(true)).toContain('Show the one you hid');
    });
    it('the same, when it was the only one there', async () => {
        expect(await hiddenAt(false)).toContain('Show the one you hid');
    });
    it('two people took it off, though someone tapped "It\'s here" that same day: it does not come back by itself', async () => {
        const t = await together({ ann: {}, bob: {}, cat: {}, dee: {} });
        await t.say('dee', 'here', 'Belt Squat');
        await goneBy(t, ['ann', 'bob', 'cat'], 'Belt Squat');
        expect(t.line('Belt Squat')).toBeUndefined();
        await t.lib.refresh(idOf('Belt Squat')); // what any answer about this model does, at any gym
        expect(t.line('Belt Squat')).toBeUndefined();
    });
    it('one that came back by use stays when the person who used it deletes their account', async () => {
        const t = await together({ ann: {}, bob: {}, cat: { gear: [machine('Belt Squat', { locationIds: [] })] } });
        await goneBy(t, ['ann', 'bob'], 'Belt Squat');
        t.on('2027-01-08');
        await t.use('cat', 'Belt Squat');
        expect(t.line('Belt Squat')).toBeTruthy();
        await deleteUserData('cat', { db: t.db });
        await t.lib.refresh(idOf('Belt Squat'));
        expect(t.line('Belt Squat')).toBeTruthy();
    });
    it('ten accounts at the same moment still take off ten machines at most', async () => {
        const crowd = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`eve${i}`, {}]));
        const t = await together({ [OWNER]: { gear: many.map((n) => machine(n)) }, ...crowd });
        await Promise.all(Object.keys(crowd).flatMap((uid, i) => many.slice((i >> 1) * 10, (i >> 1) * 10 + 10).map((n) => t.say(uid, 'gone', n).catch((e) => { if (!e.code) throw e; }))));
        expect(t.list()).toHaveLength(50);
    });
    it('past the ten a day, the person who added a wrong machine can still take it off', async () => {
        const t = await together({ [OWNER]: { gear: many.slice(0, 20).map((n) => machine(n)) }, ann: {}, bob: {}, cat: { gear: [machine('Row')] } });
        for (const n of many.slice(0, 10)) await goneBy(t, ['ann', 'bob'], n);
        expect(await t.say('cat', 'gone', 'Row')).toEqual({ state: 'gone' });
    });
    it('tapping "Show the one you hid" brings it onto the page', async () => {
        await hiddenAt(false);
        await window.showHiddenMachines();
        expect(document.getElementById('equipment-library-content').textContent).toContain('Belt Squat');
    });
    it('working a list out twice gives the same list, whatever happened before', async () => {
        let seed = 23;
        const pick = (list) => { seed = (seed * 48271) % 2147483647; return list[seed % list.length]; };
        const names = ['Belt Squat', 'Row', 'Press'];
        const uids = [OWNER, 'ann', 'bob', 'cat', 'dee', 'eli'];
        const t = town(Object.fromEntries(uids.map((u, i) => [u, { gear: i < 3 ? names.map((n) => machine(n)) : [] }])));
        await t.share(OWNER);
        const flips = [];
        for (let i = 0; i < 1500; i++) {
            t.on(new Date(Date.UTC(2027, 0, 6 + i / 12)).toISOString().slice(0, 10));
            const [uid, name, act] = [pick(uids), pick(names), pick(['share', 'use', 'here', 'gone', 'gone', 'gone', 'undo', 'leave'])];
            await ({ share: () => t.share(uid), use: () => t.use(uid, name), leave: () => t.leave(uid) }[act] || (() => t.say(uid, act, name)))()
                .catch((e) => { if (!e.code) throw e; });
            await t.lib.refresh(idOf(name));
            const once = JSON.stringify(t.line(name));
            await t.lib.refresh(idOf(name));
            if (JSON.stringify(t.line(name)) !== once) flips.push(`${i} ${act}`);
        }
        expect(flips).toEqual([]);
    });
});

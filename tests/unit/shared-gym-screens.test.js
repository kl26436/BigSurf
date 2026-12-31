// @vitest-environment jsdom
// The screens for shared gyms: what is asked, sent, kept and shown.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, server } = vi.hoisted(() => ({ store: new Map(), server: {} }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return {
        ...createFirestoreMock(store), functions: {},
        httpsCallable: (_, name) => async (data) => ({ data: await server.call(name, data) }),
    };
});

// Where Apple has the gym, or null when it can't be asked.
const { apple } = vi.hoisted(() => ({ apple: { at: null, asked: [] } }));
vi.mock('../../js/core/ui/gym-map.js', async (orig) => ({ ...(await orig()), whereIs: async (id) => { apple.asked.push(id); return apple.at; } }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { Config } = await import('../../js/core/utils/config.js');
const data = await import('../../js/core/data/shared-gyms-data.js');
const ui = await import('../../js/core/ui/shared-gym-ui.js');
const { openListedPage } = await import('../../js/core/ui/listed-machine-ui.js');
const owners = await import('../../js/core/ui/shared-lists-ui.js');
const { openNeedsYou } = await import('../../js/core/ui/needs-you-ui.js');
const { machinesListed, ownersList } = await import('../../js/core/features/gym-list.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');

HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };
const AT = { latitude: 40, longitude: -80 };
const text = () => [...document.querySelectorAll('.sheet:not(.sheet--closing)')].map((s) => s.textContent.replace(/\s+/g, ' ')).join(' | ');
const tap = (label) => {
    const el = [...document.querySelectorAll('.sheet:not(.sheet--closing) button')].find((b) => b.textContent.trim().startsWith(label));
    if (!el) throw new Error(`No "${label}" in: ${text()}`);
    el.click();
};
const gymDoc = (id = 'g') => store.get(`users/ann/locations/${id}`);
let offline, calls;

beforeEach(() => {
    closeAllSheets();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    store.clear();
    localStorage.clear();
    document.body.innerHTML = '';
    offline = false;
    calls = [];
    Object.assign(apple, { at: null, asked: [] });
    server.call = async (name, ask) => {
        calls.push([name, ask]);
        if (offline) throw Object.assign(new Error('down'), { code: 'functions/unavailable' });
        return server.answers[name](ask);
    };
    server.answers = { shareGym: () => ({ state: 'shared', gymId: 'S', added: 2 }), reportMachine: () => ({ state: 'listed' }), leaveGym: () => ({ state: 'removed' }), decideShared: () => ({ state: 'ok' }) };
    AppState.currentUser = { uid: 'ann' };
    AppState.settings = {};
    AppState._cachedLocations = null;
    AppState._cachedEquipment = null;
});
const saved = (over = {}) => {
    const gym = { id: 'g', name: 'Iron Hall', placeId: 'I1', ...AT, ...over };
    store.set('users/ann/locations/g', { ...gym });
    return gym;
};

describe('sharing a gym', () => {
    it('asks first, says what others see, and sends nothing until they choose', async () => {
        const gym = saved();
        await ui.askToShare(gym);
        expect(text()).toMatch(/Is this a public gym.*Your name, your workouts, your weights, or when you were there/);
        expect(calls).toEqual([]);
        tap("Yes, it's public");
        await vi.waitFor(() => expect(calls).toEqual([['shareGym', { locationId: 'g', isNew: true }]]));
        expect(gymDoc().shared).toBe(true);
    });
    it('keeps it private when they say so, and never asks again', async () => {
        const gym = saved();
        expect(ui.canOfferSharing(gym)).toBe(true);
        await ui.askToShare(gym);
        tap('No, keep it private');
        await vi.waitFor(() => expect(gymDoc().shared).toBe(false));
        expect(calls).toEqual([]);
        expect(ui.canOfferSharing(gym)).toBe(false);
    });
    it('never asks about a home, a gym with no place, or with sharing off', async () => {
        for (const over of [{ equipmentLevel: 'home' }, { latitude: null, placeId: null }]) {
            await ui.askToShare(saved(over));
            expect(ui.canOfferSharing(saved(over))).toBe(false);
        }
        expect(ui.sharingStatus(saved({ equipmentLevel: 'home', shared: true }))).toBeNull();
        expect(ui.sharingStatus(saved({ shared: false, sharedGymId: null })).text).toBe('Only you can see this gym.');
        // Others use it too, so its list is still up.
        expect(ui.sharingStatus(saved({ shared: false, sharedGymId: 'S' })).text).toMatch(/stays on their list, without your name/);
        AppState.settings.shareGymLists = false;
        await ui.askToShare(saved());
        expect(text()).toBe('');
        expect(ui.canOfferSharing(saved())).toBe(false);
    });
    it('a name that sounds like a home: isn\'t offered, and starts on private if they go looking', async () => {
        const gym = saved({ name: 'The Garage' });
        expect(ui.canOfferSharing(gym)).toBe(false);
        await ui.askToShare(gym);
        expect(document.querySelector('.sheet .btn-primary').textContent).toBe('No, keep it private');
        tap("Yes, it's public");
        await vi.waitFor(() => expect(gymDoc()).toMatchObject({ shared: true, publicPlace: true }));
    });
    it('put on the map by hand: starts on private whatever its name, and a home is marked as one', async () => {
        const gym = saved({ name: 'Iron Den', placeId: null });
        await ui.askToShare(gym);
        expect(document.querySelector('.sheet .btn-primary').textContent).toBe('No, keep it private');
        expect(text()).toContain('Never for a home');
        tap("It's a home gym");
        await vi.waitFor(() => expect(gymDoc()).toMatchObject({ shared: false, equipmentLevel: 'home' }));
        expect(calls).toEqual([]);
        AppState._cachedLocations = [gym];
        const again = { id: 'h', name: 'Second Den', placeId: null, ...AT }; // the same home under another name
        expect(ui.canOfferSharing(again)).toBe(false);
    });
    it('offers the shared gym that\'s already there', async () => {
        store.set('sharedGyms/S', { name: 'Iron Hall Fitness', town: 'Springfield, OH', ...AT });
        store.set('sharedGyms/far', { name: 'Iron Hall', latitude: 41, longitude: -80 });
        await ui.askToShare(saved());
        expect(text()).toMatch(/Is this Iron Hall\?.*Iron Hall Fitness.*Springfield, OH.*Yes, use Iron Hall Fitness.*No, ask to list mine as well/);
        tap('Yes, use Iron Hall Fitness');
        await vi.waitFor(() => expect(calls).toEqual([['shareGym', { locationId: 'g', gymId: 'S' }]]));
    });
    it('a picked gym is linked at once, before the server answers', async () => {
        store.set('sharedGyms/S', { name: 'Iron Hall Fitness', ...AT });
        let answer;
        server.answers.shareGym = () => new Promise((r) => { answer = r; });
        const onDone = vi.fn();
        await ui.askToShare(saved(), { onDone });
        tap('Yes, use');
        await vi.waitFor(() => expect(answer).toBeTruthy());
        expect(gymDoc()).toMatchObject({ shared: true, sharedGymId: 'S' });
        expect(onDone).toHaveBeenCalledTimes(1);
        answer({ state: 'shared', gymId: 'S', added: 0 });
        await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(2));
    });
    it('a pick made with no signal is unlinked again, so your machines still go up later', async () => {
        store.set('sharedGyms/S', { name: 'Iron Hall Fitness', ...AT });
        await ui.askToShare(saved());
        offline = true;
        tap('Yes, use');
        await vi.waitFor(() => expect(gymDoc()).toMatchObject({ shared: true, sharedGymId: null, shareAnswer: { gymId: 'S' } }));
    });
    it('a machine the plan filled in is not said to be here, unless there is only one gym it could be at', () => {
        const gym = { id: 'g', name: 'Iron Hall', shared: true, ...AT };
        const workout = { location: 'Iron Hall', exercises: { exercise_0: { equipment: 'Row', equipmentId: 'e', sets: [{ reps: 8 }] } } };
        const used = (machine, ...more) => data.machinesUsed(workout, { locations: [gym, ...more], equipment: [{ id: 'e', name: 'Row', ...machine }] }).length;
        expect(used({ locationIds: ['g'] }, { id: 'h' })).toBe(1);
        expect(used({ locationIds: ['h'] }, { id: 'h' })).toBe(0);
        expect(used({ locations: ['Harbor'] })).toBe(0);
        expect(used({}, { id: 'h' })).toBe(0);
        expect(used({})).toBe(1);
    });
    it('a machine copied from another gym is not counted as one that goes up', async () => {
        AppState._cachedEquipment = [{ id: 'e', locationIds: ['g'] }, { id: 'f', locationIds: ['g'], copiedTo: ['g'] }];
        await ui.askToShare(saved());
        expect(text()).toContain('the machine you have here goes on a list');
    });
    it('with no signal, stays chosen and goes up after the next workout there', async () => {
        const gym = saved();
        await ui.askToShare(gym);
        offline = true;
        tap("Yes, it's public");
        await vi.waitFor(() => expect(document.querySelector('.app-toast')?.textContent).toMatch(/back online/));
        AppState._cachedLocations = [gym];
        AppState._cachedEquipment = [{ id: 'e', name: 'Row' }];
        const workout = { location: 'Iron Hall', exercises: { exercise_0: { equipment: 'Row', equipmentId: 'e', sets: [{ reps: 8 }] } } };
        await data.workoutLogged(workout);
        offline = false;
        calls = [];
        await data.workoutLogged(workout);
        expect(calls).toEqual([['shareGym', { locationId: 'g', isNew: true }], ['reportMachine', { locationId: 'g', equipmentId: 'e', said: 'used' }]]);
        calls = [];
        await data.sendWaiting();
        expect(calls).toEqual([]);
    });
    it('a refusal puts it back to private', async () => {
        server.answers.shareGym = () => { throw Object.assign(new Error('no'), { code: 'functions/internal' }); };
        await ui.askToShare(saved());
        tap("Yes, it's public");
        await vi.waitFor(() => expect(gymDoc().shared).toBe(false));
    });
});

describe('before a gym is saved', () => {
    const typed = { name: 'Iron Club', ...AT };
    beforeEach(() => store.set('sharedGyms/S', { name: 'Iron Hall', town: 'Springfield, OH', ...AT }));
    it('asks if it is the listed one, with how many machines it has', async () => {
        store.set('sharedGyms/S/machines/a', { state: 'listed', maker: 'Oakline', name: 'Row' });
        const asked = ui.askIfListed(typed);
        await vi.waitFor(() => expect(text()).toMatch(/Is this your gym\?.*Iron Hall.*Springfield, OH · 1 machine listed.*Yes, use Iron Hall.*No, add Iron Club/));
        tap('Yes, use Iron Hall');
        expect(await asked).toMatchObject({ gym: { id: 'S', name: 'Iron Hall' }, asked: true });
        expect(calls).toEqual([]);
    });
    it('another gym, and closing it, are two different answers', async () => {
        let asked = ui.askIfListed(typed);
        await vi.waitFor(() => expect(text()).toContain('No, add Iron Club'));
        tap('No, add Iron Club');
        expect(await asked).toEqual({ other: true, asked: true });
        asked = ui.askIfListed(typed);
        await vi.waitFor(() => expect(text()).toContain('No, add Iron Club'));
        closeAllSheets();
        expect(await asked).toBeNull();
    });
    it('says nothing where nothing is listed, for a home, or with sharing off', async () => {
        for (const over of [{ latitude: 50 }, { latitude: null }, { name: 'My garage' }]) expect(await ui.askIfListed({ ...typed, ...over })).toEqual({ other: true });
        AppState.settings.shareGymLists = false;
        expect(await ui.askIfListed(typed)).toEqual({ other: true });
        expect(text()).toBe('');
    });
    it('takes the listed name, unless you already have a gym called that', () => {
        const listed = { name: 'Iron Hall', town: 'Springfield, OH' };
        expect(ui.nameForListed(listed, ['Gym A'])).toBe('Iron Hall');
        expect(ui.nameForListed(listed, ['iron hall'])).toBe('Iron Hall, Springfield, OH');
        expect(ui.nameForListed({ name: 'Iron Hall' }, ['Iron Hall'])).toBeNull();
    });
});

describe('stopping', () => {
    it('goes back to private, and says when others keep the list', async () => {
        const gym = saved({ shared: true, sharedGymId: 'S' });
        await ui.stopSharing(gym);
        expect(gymDoc().shared).toBe(false);
        expect(gym.sharedGymId).toBeNull();
        expect(document.querySelector('.app-toast').textContent).toBe('Only you can see Iron Hall now');
        server.answers.leaveGym = () => ({ state: 'stays' });
        await ui.stopSharing(saved({ shared: true, sharedGymId: 'S' }));
        expect(document.querySelector('.app-toast').textContent).toMatch(/others use too stays/);
    });
    it('doesn\'t claim it stopped when the server couldn\'t be told', async () => {
        offline = true;
        vi.setSystemTime(Date.now() + 60000); // errors only show once in ten seconds
        expect(await ui.stopSharing(saved({ shared: true, sharedGymId: 'S' }))).toBe(false);
        vi.useRealTimers();
        // Never shared again by itself: it stays off, and the page keeps the button.
        expect(gymDoc()).toMatchObject({ shared: false, leaving: true });
        expect(ui.sharingStatus({ id: 'g', ...gymDoc() })).toMatchObject({ action: 'stop' });
        expect(document.querySelector('.app-toast').textContent).toMatch(/Couldn't take it off/);
        offline = false;
        expect(await ui.stopSharing({ id: 'g', ...gymDoc() })).toBe(true);
        expect(gymDoc()).toMatchObject({ shared: false, leaving: null, sharedGymId: null });
    });
    it('a workout kept for a gym you stopped sharing is dropped, and the others still go', async () => {
        localStorage.setItem('bigsurf-gym-answers:ann', JSON.stringify([{ locationId: 'g', equipmentId: 'e' }, { locationId: 'h', equipmentId: 'f' }]));
        AppState._cachedLocations = [{ id: 'g', name: 'A', ...AT, shared: false, leaving: true }, { id: 'h', name: 'B', ...AT, shared: true, sharedGymId: 'S' }];
        await data.sendWaiting();
        expect(calls).toEqual([['reportMachine', { locationId: 'h', equipmentId: 'f', said: 'used' }]]);
        expect(localStorage.getItem('bigsurf-gym-answers:ann')).toBeNull();
    });
    const held = () => { let go; const p = new Promise((r) => { go = r; }); return { p, go }; };
    const lost = () => Object.assign(new Error('internal'), { code: 'functions/internal' });
    it('says it is working, and a second tap asks nothing more', async () => {
        const gym = saved({ shared: true, sharedGymId: 'S' });
        const wait = held();
        server.answers.leaveGym = async () => { await wait.p; return { state: 'removed' }; };
        const first = ui.stopSharing(gym);
        expect(ui.sharingStatus(gym)).toEqual({ text: expect.stringMatching(/Taking it off/), action: null });
        expect(await ui.stopSharing({ ...gym })).toBe(false);
        wait.go();
        expect(await first).toBe(true);
        expect(calls.map(([n]) => n)).toEqual(['leaveGym']);
        expect(ui.sharingStatus(gym).action).toBe('share');
    });
    it('while it is still going up: no error, and it stays stopped', async () => {
        const gym = saved();
        const wait = held();
        server.answers.shareGym = async () => { await wait.p; throw Object.assign(new Error('Sharing was stopped'), { code: 'functions/failed-precondition' }); };
        await ui.askToShare(gym);
        tap("Yes, it's public");
        await vi.waitFor(() => expect(calls).toHaveLength(1));
        expect(ui.sharingStatus(gym)).toMatchObject({ text: expect.stringMatching(/Putting its machines/), action: 'stop' });
        await ui.stopSharing({ id: 'g', ...gymDoc() }); // the page's own copy of the gym
        wait.go();
        await new Promise((r) => { setTimeout(r, 20); });
        expect(document.body.textContent).not.toMatch(/Couldn't share/);
        expect(gymDoc().shared).toBe(false);
    });
    it('a lost answer is asked again, for stopping and for sharing', async () => {
        data.AGAIN.waits = [1, 1];
        let n = 0;
        server.answers.leaveGym = () => { n += 1; if (n === 1) throw lost(); return { state: 'removed' }; };
        expect(await ui.stopSharing(saved({ shared: true, sharedGymId: 'S' }))).toBe(true);
        expect(n).toBe(2);
        let m = 0;
        server.answers.shareGym = () => {
            m += 1;
            if (m === 1) throw lost();
            if (m === 2) throw Object.assign(new Error('This gym stays private (not-asked)'), { code: 'functions/failed-precondition' });
            return { state: 'shared', gymId: 'S', added: 2 };
        };
        const gym = saved();
        await ui.askToShare(gym);
        tap("Yes, it's public");
        await vi.waitFor(() => expect(gym.sharedGymId).toBe('S'));
        expect(gymDoc().shared).toBe(true);
        expect(document.body.textContent).not.toMatch(/Couldn't share/);
    });
});

describe('what a finished workout says', () => {
    const equipment = [{ id: 'e', name: 'Row' }, { id: 'f', name: 'Press' }];
    const workout = { location: 'Iron Hall', exercises: { a: { equipmentId: 'e', sets: [{ reps: 8 }] }, b: { equipmentId: 'f', sets: [] }, c: { equipment: null, sets: [{ reps: 5 }] } } };
    it('only machines with a logged set, only at a shared gym', () => {
        const at = (over) => data.machinesUsed(workout, { equipment, locations: [{ id: 'g', name: 'Iron Hall', ...AT, ...over }] });
        expect(at({ shared: true })).toEqual([{ locationId: 'g', equipmentId: 'e' }]);
        for (const over of [{}, { shared: false }, { shared: true, equipmentLevel: 'home' }]) expect(at(over)).toEqual([]);
    });
});

describe('the list at a gym', () => {
    const listing = (over = {}) => ({ id: 'new--oakline--belt-squat--plate-loaded', maker: 'Oakline', name: 'Belt Squat', loads: 'Plate-Loaded', state: 'listed', checked: null, exercises: ['Belt Squat'], ...over });
    const list = (mine, listings, hidden) => machinesListed(mine, listings, { hidden, exercisesOf: (l) => l.exercises });
    it('has each machine once: yours stays yours', () => {
        const mine = { id: 'e', brand: 'Oakline', function: 'Belt Squat', equipmentType: 'Plate-Loaded' };
        expect(list([mine], [listing()])).toEqual([{ ...mine, listedIds: [listing().id] }]);
        expect(list([{ id: 'e', catalogRef: 'a/b/c' }], [listing({ id: 'a--b--c', state: 'doubted' })])).toMatchObject([{ id: 'e', note: "Someone couldn't find this" }]);
        expect(list([], [listing()])).toMatchObject([{ note: 'Not checked yet', brand: 'Oakline', function: 'Belt Squat' }]);
        expect(list([], [listing({ checked: 'maker' })])[0].note).toBe('');
        expect(list([], [listing()], [listing().id])).toEqual([]);
    });
    const open = (l, over = {}) => {
        const o = { gym: saved({ shared: true, sharedGymId: 'S' }), exercises: ['Belt Squat'], onUse: vi.fn(async () => ({ id: 'e', isNew: true, baseWeight: 0 })), onChange: vi.fn(), ...over };
        document.body.innerHTML = '<section id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></section>';
        Object.assign(AppState, { currentWorkout: { exercises: [] }, savedData: { location: o.gym.name } }); // a workout running there: photos are only taken at the gym
        openListedPage(l, o);
        return o;
    };
    const onPage = () => document.getElementById('equipment-library-section').textContent.replace(/\s+/g, ' ');
    const press = (label) => new Function([...document.querySelectorAll('#equipment-library-section button')].find((b) => b.textContent.trim().startsWith(label)).getAttribute('onclick'))();
    it('opens as a page like your own machine, and looking saves nothing', () => {
        const o = open(listing({ proven: false }));
        expect(text()).toBe('');
        expect(onPage()).toMatch(/Belt Squat.*Oakline.*Take a photo.*Starting weight Not set.*How it loads.*Used for.*My notes.*Add to my machines.*Added by one person/);
        expect(o.onUse).not.toHaveBeenCalled();
        expect(calls).toEqual([]);
        expect([...store.keys()].some((k) => k.includes('/equipment/'))).toBe(false);
    });
    it('"It\'s here" stays on the page and says thanks', async () => {
        open(listing());
        press("It's here");
        await vi.waitFor(() => expect(onPage()).toContain("You said it's here"));
        expect(calls).toEqual([['reportMachine', { locationId: 'g', machineId: listing().id, said: 'here' }]]);
    });
    it.each([['Starting weight', '#equip-bw-input'], ['My notes', '[data-part="notes"][open] textarea']])('"%s" puts it in your machines and opens right there', async (label, there) => {
        store.set('users/ann/equipment/e', { name: 'Oakline Belt Squat', brand: 'Oakline', function: 'Belt Squat', equipmentType: 'Plate-Loaded', baseWeight: 0 });
        const o = open(listing());
        press(label);
        await vi.waitFor(() => expect(document.querySelector(there)).toBeTruthy());
        expect(o.onUse).toHaveBeenCalledTimes(1);
        expect(document.querySelector('.equipment-detail').dataset.equipmentId).toBe('e');
    });
    it('Undo takes it back out', async () => {
        store.set('users/ann/equipment/e', { name: 'Oakline Belt Squat', equipmentType: 'Plate-Loaded' });
        const undo = vi.fn(async () => {});
        open(listing(), { onUse: vi.fn(async () => ({ id: 'e', isNew: true, baseWeight: 0, undo })) });
        press('Add to my machines');
        await vi.waitFor(() => expect(document.querySelector('.equipment-detail').dataset.equipmentId).toBe('e'));
        document.querySelector('.app-toast__undo').click();
        await vi.waitFor(() => expect(document.querySelector('.equipment-detail')).toBeNull());
        expect(undo).toHaveBeenCalled();
    });
    it('a photo: the camera opens from the tap, and closing it adds nothing', () => {
        const o = open(listing());
        const camera = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
        press('Take a photo');
        expect(camera).toHaveBeenCalledTimes(1);
        camera.mockRestore();
        expect(o.onUse).not.toHaveBeenCalled();
    });
    it('"Not here" hides it for you right away, even if telling the others fails', async () => {
        offline = true;
        const o = open(listing());
        expect(onPage()).toMatch(/Not checked yet.*It's here.*Not here/);
        press('Not here');
        await vi.waitFor(() => expect(o.onChange).toHaveBeenCalled());
        expect(gymDoc().hiddenMachines).toEqual([listing().id]);
        expect(calls).toEqual([['reportMachine', { locationId: 'g', machineId: listing().id, said: 'gone' }]]);
    });
    it('Undo shows it again and takes the answer back', async () => {
        const o = open(listing());
        press('Not here');
        await vi.waitFor(() => expect(document.querySelector('.app-toast__undo')).toBeTruthy());
        document.querySelector('.app-toast__undo').click();
        await vi.waitFor(() => expect(calls.at(-1)).toEqual(['reportMachine', { locationId: 'g', machineId: listing().id, said: 'undo' }]));
        expect(gymDoc().hiddenMachines).toEqual([]);
        expect(o.onChange.mock.calls.length).toBeGreaterThan(1);
    });
    it('without sharing you can use a machine but not answer about it', () => {
        open(listing(), { gym: saved({ shared: false, sharedGymId: 'S' }) });
        expect(onPage()).toContain('Add to my machines');
        expect(onPage()).not.toContain('Not here');
    });
    it('names from strangers are shown as words, never as markup', () => {
        open(listing({ maker: '<img src=x>', name: '<b>x</b>' }));
        expect(document.querySelector('#equipment-library-section img, #equipment-library-section b')).toBeNull();
    });
    it('two starting weights: shows both, and changes nothing until they pick', async () => {
        store.set('users/ann/equipment/e', { name: 'Belt Squat', baseWeight: 0 });
        const weight = { state: 'differ', why: 'arms', offers: [{ lb: 20, people: 0, url: 'https://oakline.example' }, { lb: 40, people: 1, url: null }] };
        open(listing({ weight }));
        press('Add to my machines');
        await vi.waitFor(() => expect(text()).toMatch(/We have two different numbers.*From Oakline's page.*exactly double/));
        expect(store.get('users/ann/equipment/e').baseWeight).toBe(0);
        tap('Use 40 lb, both arms');
        await vi.waitFor(() => expect(store.get('users/ann/equipment/e')).toMatchObject({ baseWeight: 40, baseWeightUnit: 'lbs' }));
    });
    it('a machine you already had keeps its own number', async () => {
        const o = open(listing({ weight: { state: 'one', offers: [{ lb: 40, people: 1 }] } }), { onUse: vi.fn(async () => ({ id: 'e', isNew: false, baseWeight: 0 })) });
        press('Add to my machines');
        await vi.waitFor(() => expect(o.onChange).toHaveBeenCalled());
        expect(text()).toBe('');
    });
});

describe("the owner's list", () => {
    const facts = { maker: 'Oakline', name: 'Belt Squat' };
    const docs = [
        { id: 'dispute__S__m', kind: 'dispute', gymId: 'S', gym: 'Iron Hall', machineId: 'm', facts },
        { id: 'gym__q', kind: 'gym', status: 'waiting', name: 'Fourth Street', town: 'Riverton', on: '2027-01-01' },
        { id: 'gym__p', kind: 'gym', status: 'public', gymId: 'p', name: 'Mill Club', on: '2027-01-04' },
        { id: 'gym__r', kind: 'gym', status: 'public', gymId: 'r', name: 'Gone Club', on: '2027-01-04' },
        { id: 'removed__r', kind: 'removed-gym' },
        { id: 'machine__a', kind: 'machine', machineId: 'a', status: 'new', facts, checked: 'maker', checkedOn: '2027-01-05', makerPage: 'https://oakline.example/a' },
        { id: 'machine__b', kind: 'machine', machineId: 'b', status: 'new', facts, checked: null },
        { id: 'machine__c', kind: 'machine', machineId: 'c', status: 'new', facts, checked: 'people', checkedOn: '2026-12-01' },
    ];
    it('is what went in lately', () => {
        const l = ownersList(docs, '2027-01-01');
        expect(l.takenOff.map((x) => x.id)).toEqual(['r']);
        expect(l.lately.map((x) => [x.id, x.why])).toEqual([['a', "Found on Oakline's page"], ['p', 'Listed as a public gym']]);
    });
    it('opens for the owner only, and every choice can be undone', async () => {
        for (const d of docs) store.set(`catalogSuggestions/${d.id}`, { ...d, ...(d.checkedOn === '2027-01-05' || d.status === 'public' ? { checkedOn: '2999-01-01', on: '2999-01-01' } : {}) });
        await owners.openSharedLists();
        await openNeedsYou();
        expect(text()).toBe('');
        AppState.currentUser = { uid: Config.ADMIN_UID };
        await owners.openSharedLists();
        expect(text()).toMatch(/Went in by itself/);
        expect(text()).not.toMatch(/People disagree|Fourth Street/);
        closeAllSheets();
        await openNeedsYou();
        expect(text()).toMatch(/People disagree.*Fourth Street, Riverton/);
        tap('Take it off');
        await vi.waitFor(() => expect(text()).toContain('Off the list'));
        tap('Undo');
        await vi.waitFor(() => expect(text()).toContain('Stays on the list'));
        tap('Show it');
        await vi.waitFor(() => expect(text()).toContain('Others can see it'));
        expect(calls.map(([, d]) => d)).toEqual([
            { action: 'settleListing', id: 'S', machineId: 'm', there: false },
            { action: 'settleListing', id: 'S', machineId: 'm', there: true },
            { action: 'approveGym', id: 'q' },
        ]);
    });
    it('new machines from others can go, and one that left can come back', async () => {
        const facts = { maker: 'Oakline', name: 'Pat Press' };
        store.set('catalogSuggestions/machine__x', { kind: 'machine', machineId: 'x', facts, status: 'new', on: '2999-01-01' });
        store.set('catalogSuggestions/machine__y', { kind: 'machine', machineId: 'y', facts: { maker: 'Oakline', name: 'My Own' }, status: 'new', byOwner: true, on: '2999-01-01' });
        store.set('catalogSuggestions/left__S__z', { kind: 'left', gymId: 'S', gym: 'Iron Hall', machineId: 'z', facts: { maker: 'Oakline', name: 'Row' }, on: '2999-01-01' });
        AppState.currentUser = { uid: Config.ADMIN_UID };
        await owners.openSharedLists();
        expect(text()).toMatch(/Left a list this week 1.*Oakline Row, Iron Hall.*New machines from others 1.*Oakline Pat Press/);
        expect(text()).not.toContain('My Own');
        tap('Put it back');
        await vi.waitFor(() => expect(text()).toContain('Back on the list'));
        tap('Take it off');
        await vi.waitFor(() => expect(text()).toContain('Off the shared lists'));
        expect(calls.map(([, d]) => d)).toEqual([
            { action: 'settleListing', id: 'S', machineId: 'z', there: true },
            { action: 'settleMachine', id: 'x', hidden: true },
        ]);
    });
    it('has new photos and reported ones, and can remove whoever took one', async () => {
        const picture = { thumb: 'data:image/jpeg;base64,AA', full: 'data:image/jpeg;base64,BB' };
        store.set('sharedGyms/S', { name: 'Iron Hall', town: 'Riverton' });
        store.set('gymPhotos/S__m', { gymId: 'S', machineId: 'm', userId: 'ann', name: 'Oakline Row', state: 'waiting', picture });
        store.set('gymPhotos/S__n', { gymId: 'S', machineId: 'n', userId: 'bob', state: 'reported', picture });
        store.set('gymPhotos/S__o', { gymId: 'S', machineId: 'o', userId: 'bob', state: 'shown' });
        AppState.currentUser = { uid: Config.ADMIN_UID };
        await openNeedsYou();
        await vi.waitFor(() => expect(text()).toMatch(/reported a photo.*Show it again.*New photo.*Oakline Row, Iron Hall.*Show it/));
        const press = (label) => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === label).at(-1).click();
        press('Show it');
        await vi.waitFor(() => expect(text()).toContain('Others see it now'));
        press('Remove this person');
        await vi.waitFor(() => expect(document.body.textContent).toContain('Remove whoever took this?'));
        press('Remove them');
        await vi.waitFor(() => expect(text()).toContain('They’re out'));
        expect(calls.map(([, d]) => d)).toEqual([{ action: 'photoBack', id: 'S', machineId: 'm' }, { action: 'removePerson', id: 'S', machineId: 'n' }]);
    });
    it('has every shared gym, and clears one\'s machines after asking', async () => {
        store.set('sharedGyms/T', { name: 'Test Hall', town: 'Riverton' });
        store.set('sharedGyms/T/machines/a', { state: 'listed', maker: 'Oakline', name: 'Row' });
        AppState.currentUser = { uid: Config.ADMIN_UID };
        await owners.openSharedLists();
        expect(text()).toMatch(/Shared gyms 1.*Test Hall, Riverton.*1 machine listed.*Take gym off.*Clear machines/);
        const press = (label) => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === label).at(-1).click();
        tap('Clear machines');
        await vi.waitFor(() => expect(document.body.textContent).toContain('Clear 1 machine from Test Hall?'));
        press('Keep them');
        await new Promise((r) => { setTimeout(r, 20); });
        expect(calls).toEqual([]);
        tap('Clear machines');
        await vi.waitFor(() => expect(document.body.textContent).toContain('Clear 1 machine from Test Hall?'));
        press('Clear 1 machine');
        await vi.waitFor(() => expect(text()).toContain('No machines listed now'));
        expect(calls).toEqual([['decideShared', { action: 'emptyGym', id: 'T' }]]);
    });
});

describe('a gym picked from Apple\'s map', () => {
    const none = { latitude: null, longitude: null };
    const everyone = async (gym, o) => { await ui.askToShare(gym, o); tap("Yes, it's public"); await vi.waitFor(() => expect(gym.sharedGymId).toBe('S')); };

    it('is shared without a pin, and nothing of Apple\'s position is saved or sent', async () => {
        const gym = saved(none);
        expect(ui.canOfferSharing(gym)).toBe(true);
        expect(ui.sharingStatus(gym)).toMatchObject({ action: 'share' });
        await ui.askToShare(gym, { at: { name: 'Apple Name', latitude: 41.123, longitude: -81.456 } });
        expect(text()).toMatch(/goes up right away, because the gym is on Apple's map/);
        tap("Yes, it's public");
        await vi.waitFor(() => expect(gym.sharedGymId).toBe('S'));
        expect(JSON.stringify([gymDoc(), calls])).not.toMatch(/41\.123|81\.456|Apple Name/);
        expect(calls).toHaveLength(1);
    });
    it('is not offered when Apple has it right by a home of yours', async () => {
        const gym = saved(none);
        AppState._cachedLocations = [gym, { id: 'h', name: 'Mine', equipmentLevel: 'home', ...AT }];
        await ui.askToShare(gym, { at: AT });
        expect(text()).toBe('');
    });
    it('finds the shared one that has no position yet', async () => {
        store.set('sharedGyms/S', { name: 'Iron Hall Austin', placeId: 'I1', town: null });
        await ui.askToShare(saved(none));
        expect(text()).toContain('Yes, use Iron Hall Austin');
        expect(await ui.listedAs({ id: 'I1', name: 'Other words', ...AT })).toMatchObject({ id: 'S', count: 0 });
        expect(await ui.listedByPlace([{ id: 'I1' }, { id: 'I2' }])).toMatchObject([{ id: 'S' }]);
    });
    it('a position goes along only when Apple has the gym there too', async () => {
        for (const [at, sent] of [[{ latitude: 40.001, longitude: -80 }, 2], [{ latitude: 40.01, longitude: -80 }, 1], [null, 1]]) {
            calls = [];
            Object.assign(apple, { at, asked: [] });
            const gym = saved({ shared: undefined, sharedGymId: null, placeChecked: null });
            await everyone(gym);
            await vi.waitFor(() => expect(apple.asked).toEqual(['I1']));
            await new Promise((r) => { setTimeout(r, 20); });
            expect(calls).toHaveLength(sent);
            expect(gymDoc().placeChecked === true).toBe(sent === 2);
        }
    });
    it('gets its position from the phone at the gym, never from a phone at home', async () => {
        const here = { ...AT, accuracy: 20 };
        const gym = saved({ ...none, shared: true, sharedGymId: 'S' });
        apple.at = { latitude: 40.05, longitude: -80 };
        await ui.placeFromPhone(gym, here);
        await ui.placeFromPhone(gym, { ...here, accuracy: 5000 });
        expect(gymDoc().latitude).toBeNull();
        expect(calls).toEqual([]);
        apple.at = { latitude: 40.001, longitude: -80 };
        await ui.placeFromPhone(gym, here);
        await vi.waitFor(() => expect(calls).toEqual([['shareGym', { locationId: 'g' }]]));
        expect(gymDoc()).toMatchObject({ ...AT, placeChecked: true });
    });
});

describe('a gym by a private place of yours', () => {
    const HOME = { id: 'h', name: 'Elm Road', ...AT };
    it('right by a home gym: not offered, and says why', async () => {
        AppState._cachedLocations = [{ ...HOME, equipmentLevel: 'home' }];
        const gym = saved();
        expect(ui.canOfferSharing(gym)).toBe(false);
        expect(ui.sharingStatus(gym)).toEqual({ text: expect.stringMatching(/home gym right there/), action: null });
        await ui.askToShare(gym);
        expect(text()).toBe('');
    });
    it("by a gym you don't share: says it waits first, for the owner too", async () => {
        AppState._cachedLocations = [HOME];
        AppState.currentUser = { uid: Config.ADMIN_UID };
        await ui.askToShare(saved({ placeId: null }));
        expect(text()).toMatch(/private gym close by, so this one waits under Needs you/);
        expect(text()).not.toContain('goes up right away');
    });
    it('the server knows of a home this phone has not read: it stays private', async () => {
        server.answers.shareGym = () => ({ state: 'private' });
        await ui.askToShare(saved());
        tap("Yes, it's public");
        await vi.waitFor(() => expect(gymDoc().shared).toBe(false));
    });
});

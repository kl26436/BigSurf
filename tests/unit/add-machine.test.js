// @vitest-environment jsdom
// Finding and adding a machine: one search, one form, asked which one it is while adding,
// on a shared gym's list at once, and nothing from a home or private gym ever leaves.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { store, sent, photoAnswer } = vi.hoisted(() => ({ store: new Map(), sent: [], photoAnswer: { now: 'waiting' } }));
vi.mock('../../js/core/data/firebase-config.js', async () => ({
    ...(await import('../fixtures/firestore-mock.js')).createFirestoreMock(store), functions: {}, deleteField: () => null,
    httpsCallable: (_, name) => async (ask) => { sent.push({ name, ...ask }); return { data: { state: name === 'machinePhoto' ? photoAnswer.now : 'listed', machineId: 'acme--row' } }; },
}));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { openedFrom, machineShotHTML: shotOf } = await import('../../js/core/ui/machine-more-ui.js');
const { resetSessionGym, getSessionGym, resolveSessionGym, gymNow } = await import('../../js/core/features/gym-session-context.js');
const service = await import('../../js/core/features/location-service.js');
const { hasQuestion } = await import('../../js/core/features/find-machine.js');
const { closeAllSheets, sheetById } = await import('../../js/core/ui/sheet.js');
const { photoIsForAll, photoWaitsFor, whyOnlyYou, savePhoto, dropPhotoOf, removePhoto } = await import('../../js/core/data/machine-photos-data.js');
const { addOwned, addTyped } = await import('../../js/core/data/machine-add.js');
const { answerPhoto, takePhoto } = await import('../../js/core/ui/machine-photo.js');
const form = await import('../../js/core/ui/add-machine-ui.js');
const find = await import('../../js/core/ui/find-machine-ui.js');
const page = await import('../../js/core/ui/machines-page-ui.js');
const lib = await import('../../js/core/ui/equipment-library-ui.js');

const REF = (id) => `hammer/iso/${id}`;
const m = (id, name, lb, uses) => ({ id: REF(id), slug: id, name, type: 'Plate-Loaded', startingWeight: lb ? { lb } : undefined, uses: uses.map((exercise) => ({ exercise })), page: 'https://maker.test/x' });
const CATALOG = [
    { id: 'hammer', slug: 'hammer', name: 'Hammer Strength', lines: [{ id: 'iso', slug: 'iso', name: 'Plate-Loaded', type: 'Plate-Loaded', machines: [
        m('incline', 'Iso-Lateral Incline Press', 20, ['Incline Press']), m('decline', 'Iso-Lateral Decline Press', 10, ['Decline Press']), m('row', 'Iso-Lateral Row', 5, ['Row']),
    ] }] },
    { id: 'acme', slug: 'acme', name: 'Acme', lines: [{ id: 'x', slug: 'x', name: 'Plate-Loaded', type: 'Plate-Loaded', machines: [{ id: 'acme/x/squat', slug: 'squat', name: 'Belt Squat', type: 'Plate-Loaded' }] }] },
];
const GYMS = {
    shared: { name: 'Iron Hall', latitude: 10, longitude: 10, shared: true, sharedGymId: 'S', equipmentLevel: 'full' },
    mine: { name: 'Quiet Gym', latitude: 20, longitude: 20 },
    home: { name: 'Garage', latitude: 30, longitude: 30, equipmentLevel: 'home', shared: true, sharedGymId: 'H' }, // marked a home later: still never
};
const PHOTO = { thumb: 'data:image/jpeg;base64,AAAA', full: 'data:image/jpeg;base64,BBBB', nobody: true };
const machines = () => [...store.entries()].filter(([k]) => k.startsWith('users/u1/equipment/')).map(([, d]) => d);
const sheet = () => sheetById('add-machine-sheet')?.el.textContent.replace(/\s+/g, ' ') ?? null;
const added = () => sent.filter((s) => s.name === 'reportMachine');
const stand = (name) => { AppState.currentWorkout = { exercises: [] }; service.setSessionLocation(name); }; // a workout running there
const settle = () => new Promise((r) => { setTimeout(r, 20); });

beforeEach(() => {
    HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    closeAllSheets({ immediate: true });
    store.clear();
    sent.length = 0;
    photoAnswer.now = 'waiting';
    localStorage.clear();
    service.resetLocationState();
    resetSessionGym();
    AppState.reset();
    openedFrom(null);
    document.body.innerHTML = `<section id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></section>
        <section id="find-machine-section"><div class="page-header"><div id="find-machine-field"></div></div><div id="find-machine-content"></div><div id="find-machine-add" class="hidden"></div></section>`;
    window.navigateTo = vi.fn();
    AppState.currentUser = { uid: 'u1' };
    AppState.settings = {};
    AppState.globalUnit = 'lbs';
    AppState.equipmentCatalog = CATALOG;
    AppState.exerciseDatabase = ['Incline Press', 'Decline Press', 'Row'].map((name) => ({ name, bodyPart: 'Chest' }));
    AppState._cachedEquipment = [];
    AppState._cachedLocations = Object.entries(GYMS).map(([id, g]) => ({ id, ...g }));
    for (const [id, g] of Object.entries(GYMS)) store.set(`users/u1/locations/${id}`, { ...g });
});

describe('the form', () => {
    it('starts with what was typed, the maker apart from the name, and asks which one it is right there', () => {
        form.openAddMachine({ typed: 'hammer strength iso press', gym: 'Quiet Gym' });
        expect(document.getElementById('add-machine-name').value).toBe('Iso press');
        expect(sheet()).toContain('Hammer Strength');
        expect(sheet()).toMatch(/Is it one of these\?.*Iso-Lateral Decline Press.*Iso-Lateral Incline Press/);
        expect(sheet()).toMatch(/How it loads.*Starting weight/);
    });

    it('knows a maker by the first word of its name, unless machines are called that too', () => {
        const typed = (t) => { form.openAddMachine({ typed: t, gym: 'Quiet Gym' }); return [document.getElementById('add-machine-name').value, !!document.querySelector('.add-machine__maker')]; };
        expect(typed('Hammer iso press')).toEqual(['Iso press', true]);
        expect(sheet()).toContain('Is it one of these?');
        expect(typed('hammer curl')).toEqual(['Hammer curl', false]);
        AppState.equipmentCatalog = [...CATALOG, { id: 'pl', slug: 'pl', name: 'Belt Works', lines: [{ id: 'a', slug: 'a', name: 'A', machines: [{ id: 'pl/a/b', slug: 'b', name: 'Row' }] }] }];
        expect(typed('belt squat')).toEqual(['Belt squat', false]);
    });

    it('asks as soon as the maker is known', () => {
        form.openAddMachine({ typed: 'iso press', gym: 'Quiet Gym' });
        expect(sheet()).not.toContain('Is it one of these?');
        form.addMachineTap('maker', 'Hammer Strength');
        expect(sheet()).toContain('Is it one of these?');
        expect(document.getElementById('add-machine-name').value).toBe('Iso press');
    });

    it('picking one adds that machine with its weight and exercise; a double tap adds one', async () => {
        const onAdded = vi.fn();
        form.openAddMachine({ typed: 'hammer strength iso press', gym: 'Quiet Gym', onAdded });
        form.addMachineTap('pick', REF('incline'));
        expect(document.getElementById('add-machine-lb').value).toBe('20');
        await Promise.all([form.addMachineTap('add'), form.addMachineTap('add')]);
        expect(machines()).toHaveLength(1);
        expect(machines()[0]).toMatchObject({ catalogRef: REF('incline'), baseWeight: 20, exerciseTypes: ['Incline Press'], locations: ['Quiet Gym'] });
        expect(onAdded).toHaveBeenCalledTimes(1);
    });

    it('a picked machine says how it loads, and the others stay to choose from', () => {
        AppState.equipmentCatalog = [{ ...CATALOG[0], lines: [{ ...CATALOG[0].lines[0], machines: [...CATALOG[0].lines[0].machines,
            ...['Chest', 'Bench', 'Wide', 'Leg', 'Shoulder'].map((n) => ({ ...m(n.toLowerCase(), `Iso-Lateral ${n} Press`, 0, [`${n} Press`]), type: n === 'Chest' ? 'Selectorized' : 'Plate-Loaded' }))] }] }];
        form.openAddMachine({ typed: 'hammer strength iso press', gym: 'Quiet Gym' });
        const rows = () => [...document.querySelectorAll('#add-machine-sheet .which-box__name')].map((e) => e.textContent);
        const before = rows();
        expect(sheet()).toContain('3 more fit. Add a word from the label to see yours.');
        form.addMachineTap('pick', REF('chest'));
        expect(document.querySelector('#add-machine-sheet [data-slot="loads"] .active').textContent).toBe('Weight stack');
        expect(rows()).toEqual(before);
        form.addMachineTyped('name', 'Iso wide press');
        expect(rows()).toEqual([]); // the name says it now, so it's told, not asked
        expect(document.querySelector('.add-machine__known').textContent).toContain('Iso-Lateral Wide Press');
        form.addMachineTap('unsure');
        expect(document.querySelector('.add-machine__known')).toBeNull();
    });

    it('not sure: it is added all the same, and stays a question in the list until somebody says', async () => {
        form.openAddMachine({ typed: 'hammer strength iso press', gym: 'Quiet Gym', onAdded: () => {} });
        form.addMachineTap('unsure');
        await form.addMachineTap('add');
        const [eq] = machines();
        expect(eq.catalogRef).toBeFalsy();
        expect(hasQuestion(eq, CATALOG)).toBe(true);
        page.openGymDetail('mine');
        page.drawMachines();
        expect(document.querySelector('.machine-line').textContent).toContain('Which one?');
        expect(document.querySelector('.which-ask').textContent).toMatch(/Which .* is it\?/);
    });

    it('a weight and how it loads are kept as said, and the name is enough', async () => {
        form.openAddMachine({ typed: 'Mystery Row', gym: 'Quiet Gym', onAdded: () => {} });
        form.addMachineTap('type', 'Selectorized');
        form.addMachineTyped('lb', '12,5');
        await form.addMachineTap('add');
        expect(machines()[0]).toMatchObject({ name: 'Mystery Row', equipmentType: 'Selectorized', baseWeight: 12.5 });
    });

    it('without a name nothing is added, and closing it adds nothing', async () => {
        const onClose = vi.fn();
        form.openAddMachine({ gym: 'Quiet Gym', onClose });
        await form.addMachineTap('add');
        sheetById('add-machine-sheet').close();
        expect(onClose).toHaveBeenCalledTimes(1);
        expect(machines()).toEqual([]);
    });
});

describe('the search', () => {
    const body = () => document.getElementById('find-machine-content').textContent.replace(/\s+/g, ' ');
    const open = (o) => { find.openFindMachine(o); find.showFindMachine(); };

    it('a maker is found by its first letters, and becomes what the search is within', () => {
        open({ gym: 'Quiet Gym' });
        find.findMachineTyped('hamm');
        expect(body()).toMatch(/Hammer Strength.*3 machines/);
        find.findMachineMaker('Hammer Strength');
        expect(document.getElementById('find-machine-field').textContent).toContain('Hammer Strength');
        expect(document.getElementById('find-machine-input').value).toBe('');
        find.findMachineTyped('row');
        expect(body()).toContain('Iso-Lateral Row');
        expect(body()).not.toContain('Incline');
    });

    it('a machine without a label can still be named from a photo', () => {
        open({ gym: 'Quiet Gym' });
        expect(document.querySelector('#find-machine-content [onclick="openMachineIdCamera()"]')).toBeTruthy();
    });

    it('nothing found: Add takes along what is in the search', () => {
        open({ gym: 'Quiet Gym' });
        find.findMachineTyped('acme zebra press');
        expect(document.getElementById('find-machine-add').textContent).toContain('zebra press');
        window.findMachineNew();
        expect(document.getElementById('add-machine-name').value).toBe('Zebra press');
        expect(sheet()).toContain('Acme');
    });
});

describe('who sees it', () => {
    it('at a shared gym it goes on the list at once, and Undo takes it off again', async () => {
        const one = await addTyped({ name: 'Row', maker: 'Acme', type: 'Plate-Loaded', gym: 'Iron Hall' });
        await one.shared;
        expect(added()).toEqual([expect.objectContaining({ locationId: 'shared', equipmentId: one.equipment.id, said: 'added' })]);
        form.sayAdded(one);
        document.querySelector('.app-toast__undo').click();
        await vi.waitFor(() => expect(added().at(-1)).toMatchObject({ locationId: 'shared', said: 'unadd', machineId: 'acme--row' }));
        await vi.waitFor(() => expect(machines()).toEqual([]));
    });

    it.each(['Quiet Gym', 'Garage'])('at %s nothing is sent', async (gym) => {
        const one = await addTyped({ name: 'Row', maker: 'Acme', type: 'Plate-Loaded', gym });
        await one.shared;
        const again = await addTyped({ name: 'Press', maker: 'Acme', type: 'Plate-Loaded', gym: null });
        await (await addOwned(again.equipment, gym)).shared;
        await settle();
        expect(sent).toEqual([]);
    });

    it('sharing off in Settings: nothing is sent', async () => {
        AppState.settings = { shareGymLists: false, helpFillLists: false };
        const { helpsFillLists } = await import('../../js/core/data/shared-gyms-data.js');
        expect(helpsFillLists()).toBe(false);
        await (await addTyped({ name: 'Row', maker: 'Acme', type: 'Plate-Loaded', gym: 'Iron Hall' })).shared;
        expect(sent).toEqual([]);
    });
});

describe('photos', () => {
    // Another test's photo of the same machine is still in memory.
    beforeEach(async () => { const { gymPhotos } = await import('../../js/core/data/shared-gyms-data.js'); await gymPhotos('S', { fresh: true }); });
    const gym = (id) => ({ id, ...GYMS[id] });
    const eq = (over = {}) => { const e = { id: 'e1', name: 'Row', brand: 'Acme', function: 'Row', locations: ['Iron Hall', 'Garage'], locationIds: ['shared', 'home'], ...over }; store.set('users/u1/equipment/e1', e); AppState._cachedEquipment = [e]; return e; };
    const photoCalls = () => sent.filter((s) => s.name === 'machinePhoto');

    it('are for others only at the shared gym they are standing in', () => {
        expect(photoIsForAll(gym('shared'), 'Iron Hall')).toBe(true);
        expect(photoIsForAll(gym('shared'), 'Garage')).toBe(false);
        expect(photoIsForAll(gym('shared'), null)).toBe(false); // nobody knows where this is
        expect(photoIsForAll(gym('mine'), 'Quiet Gym')).toBe(false);
        expect(photoIsForAll(gym('home'), 'Garage')).toBe(false);
    });

    it('from the shared gym: the server is told, without the picture', async () => {
        await savePhoto(eq(), PHOTO, gym('shared'));
        await vi.waitFor(() => expect(photoCalls()).toHaveLength(1));
        expect(photoCalls()[0]).toMatchObject({ action: 'share', locationId: 'shared', equipmentId: 'e1' });
        expect(JSON.stringify(sent)).not.toContain('base64');
        expect(store.get('users/u1/equipment/e1')).toMatchObject({ photo: PHOTO.thumb, photoAt: 'shared' });
    });

    it('taken at home of the same machine: stays theirs, and the shared one comes down', async () => {
        const e = eq();
        await savePhoto(e, PHOTO, null);
        await settle();
        expect(sent).toEqual([]);
        expect(store.get('users/u1/machinePhotos/e1')).toMatchObject({ at: null });
        await savePhoto(e, PHOTO, gym('shared'));
        await vi.waitFor(() => expect(photoCalls()).toHaveLength(1));
        await savePhoto(e, PHOTO, null);
        await vi.waitFor(() => expect(photoCalls().at(-1)).toMatchObject({ action: 'unshare', equipmentId: 'e1' }));
    });

    it('in the add form at a home gym nothing goes out, even with that gym marked as shared before', async () => {
        stand('Garage');
        form.openAddMachine({ typed: 'Row', maker: 'Acme', gym: 'Garage', onAdded: () => {} });
        expect(sheet()).not.toContain('People at this gym see it');
        await form.addMachineTap('add');
        await settle();
        expect(sent).toEqual([]);
    });

    it('under your photo: who sees it, whether it is only you, waiting, or up', async () => {
        const { machineShotHTML } = await import('../../js/core/ui/machine-more-ui.js');
        const { gymPhotos } = await import('../../js/core/data/shared-gyms-data.js');
        const { idsOf } = await import('../../js/core/features/gym-list.js');
        const picture = (start) => `data:image/jpeg;base64,${btoa(start.padEnd(12) + 'x'.repeat(300))}`;
        const own = (over) => eq({ locations: ['Iron Hall'], locationIds: ['shared'], photo: picture('with notes '), ...over });
        const S = GYMS.shared.sharedGymId;
        stand('Garage');
        expect(machineShotHTML(own({ photoAt: null }))).toContain("Only you see this photo. Take a new one while you're at Iron Hall to share it");
        const m = own({ photoAt: 'shared' });
        await gymPhotos(S, { fresh: true });
        expect(machineShotHTML(m)).toMatch(/People at Iron Hall see it once we.*ve checked it/);
        store.set(`sharedGyms/${S}/photos/${idsOf(m)[0]}`, { thumb: picture('') });
        await gymPhotos(S, { fresh: true });
        expect(machineShotHTML(m)).toContain('People at Iron Hall see this photo');
    });

    it('a photo on the list under another id is on the page of yours, before any list was read, and one let in since', async () => {
        const more = await import('../../js/core/ui/machine-more-ui.js');
        const data = await import('../../js/core/data/shared-gyms-data.js');
        data.forgetSharedLists();
        const S = GYMS.shared.sharedGymId;
        store.set(`sharedGyms/${S}`, { name: 'Iron Hall' });
        store.set(`sharedGyms/${S}/machines/acme--sec--row`, { maker: 'Acme', line: 'SEC', name: 'Row', loads: 'Selectorized', state: 'listed' });
        store.set(`sharedGyms/${S}/photos/another`, { thumb: PHOTO.thumb });
        const mine = eq({ locations: ['Iron Hall'], locationIds: ['shared'], line: 'SEC', equipmentType: 'Selectorized' });
        const open = async () => { document.body.innerHTML = more.machineShotHTML(mine); await more.fillMachineShot(mine); return document.querySelector('.machine-shot')?.getAttribute('src'); };
        expect(await open()).toBeUndefined();
        store.set(`sharedGyms/${S}/photos/acme--sec--row`, { thumb: PHOTO.thumb });
        await data.decideShared({ action: 'showPhoto', id: S });
        expect(await open()).toBe(PHOTO.thumb);
    });

    it('before a photo: others see it once it is checked, and the maker of the app has nobody to wait for', async () => {
        const { machineShotHTML } = await import('../../js/core/ui/machine-more-ui.js');
        const { Config } = await import('../../js/core/utils/config.js');
        stand('Iron Hall');
        const e = eq({ locations: ['Iron Hall'], locationIds: ['shared'] });
        const both = () => { form.openAddMachine({ typed: 'Row', maker: 'Acme', gym: 'Iron Hall' }); return [machineShotHTML(e), sheet()]; };
        for (const words of both()) expect(words).toContain("People at this gym see it once we've checked it");
        AppState.currentUser = { uid: Config.ADMIN_UID };
        for (const words of both()) { expect(words).toContain('People at this gym see it'); expect(words).not.toContain('checked'); }
    });

    it('no camera at a gym they are not at, home gyms too: one line says where, and a workout there counts', async () => {
        const more = await import('../../js/core/ui/machine-more-ui.js');
        expect(photoWaitsFor(['Iron Hall'], null)).toBe('Iron Hall');
        expect(photoWaitsFor(['Garage'], 'Iron Hall')).toBe('Garage');
        expect(photoWaitsFor(['Quiet Gym'], null)).toBe('Quiet Gym');
        expect(photoWaitsFor(['Iron Hall', 'Garage'], 'garage ')).toBeNull();
        expect(photoWaitsFor([], null)).toBeNull(); // at no gym: anywhere
        const click = vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(() => {});
        const more$ = (e) => { more.openMachineMore(e.id); return sheetById('machine-more').el.textContent; };
        const e = eq({ locations: ['Iron Hall'], locationIds: ['shared'] });
        expect(more.machineShotHTML(e)).not.toContain('<button');
        expect(more.machineShotHTML(e)).toContain("You can add a photo when you're at Iron Hall. Starting a workout there counts too");
        expect(more$(e)).not.toMatch(/Take a/);
        const had = eq({ locations: ['Iron Hall'], locationIds: ['shared'], photo: PHOTO.thumb });
        expect(more$(had)).not.toMatch(/Take a/);
        expect(more$(had)).toContain('Remove the photo');
        more.takeMachinePhoto('e1');
        form.openAddMachine({ typed: 'Row', maker: 'Acme', gym: 'Iron Hall' });
        expect(document.querySelector('#add-machine-sheet [data-slot="photo"] button')).toBeNull();
        expect(click).not.toHaveBeenCalled();
        stand('Iron Hall'); // a workout started there
        expect(more.machineShotHTML(eq({ locations: ['Iron Hall'], locationIds: ['shared'] }))).toContain('People at this gym see it');
        more.takeMachinePhoto('e1');
        expect(click).toHaveBeenCalledTimes(1);
        expect(more$(eq({ locations: ['Iron Hall'], locationIds: ['shared'], photo: PHOTO.thumb }))).toContain('Take a new photo');
        click.mockRestore();
    });

    it('the camera comes once the phone knows they are there, and goes when they left', async () => {
        const more = await import('../../js/core/ui/machine-more-ui.js');
        let spot = { latitude: 10, longitude: 10, accuracy: 10 };
        const had = Object.getOwnPropertyDescriptor(navigator, 'geolocation');
        Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: (ok) => ok({ coords: spot }), watchPosition: (ok) => { setTimeout(() => ok({ coords: spot })); return 1; }, clearWatch: () => {} } });
        const e = eq({ locations: ['Iron Hall'], locationIds: ['shared'] });
        const open = async () => { document.body.innerHTML = more.machineShotHTML(e); await more.fillMachineShot(e); };
        await open();
        await vi.waitFor(() => expect(document.querySelector('.machine-shoot')).toBeTruthy());
        spot = { latitude: 50, longitude: 50, accuracy: 10 };
        const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60 * 1000);
        await open();
        await vi.waitFor(() => expect(document.querySelector('.machine-shoot')).toBeNull());
        now.mockRestore();
        if (had) Object.defineProperty(navigator, 'geolocation', had); else delete navigator.geolocation;
    });

    describe('at a gym they are not at now', () => {
        const row = (over) => eq({ locations: ['Iron Hall'], locationIds: ['shared'], ...over });
        const camera = (m) => shotOf(m).includes('Take a photo');

        it('the workout there is over: the app does not go on thinking they are there', async () => {
            stand('Iron Hall');
            await resolveSessionGym(); // the workouts list asks while it runs
            expect(camera(row())).toBe(true);
            AppState.reset();
            service.resetLocationState();
            expect(getSessionGym()).toBeNull();
            expect(camera(row())).toBe(false);
        });

        it('correcting an old workout there, or one left open for hours, is not being there', () => {
            stand('Iron Hall');
            window.editingHistoricalWorkout = true;
            expect(gymNow()).toBeNull();
            window.editingHistoricalWorkout = false;
            AppState.savedData = { startedAt: new Date(Date.now() - 5 * 3600000).toISOString() };
            expect(camera(row())).toBe(false);
            AppState.savedData = { startedAt: new Date().toISOString() };
            expect(camera(row())).toBe(true);
        });

        it('opened from its list, being at another gym with the same machine does not count', () => {
            stand('Garage');
            const both = row({ locations: ['Iron Hall', 'Garage'], locationIds: ['shared', 'home'] });
            openedFrom('Iron Hall');
            expect(camera(both)).toBe(false);
            expect(shotOf(both)).toContain("when you're at Iron Hall.");
            openedFrom('Garage');
            expect(camera(both)).toBe(true);
        });

        it('tapped in the list on show, all the way from the page', async () => {
            stand('Garage');
            store.set('users/u1/equipment/both', { name: 'Row', brand: 'Acme', function: 'Row', locations: ['Iron Hall', 'Garage'], locationIds: ['shared', 'home'] });
            page.openGymDetail('shared');
            await lib.openEquipmentDetail('both');
            expect(document.querySelector('.equipment-detail').textContent).not.toContain('Take a photo');
            page.openGymDetail('home');
            await lib.openEquipmentDetail('both');
            expect(document.querySelector('.equipment-detail').textContent).toContain('Take a photo');
            page.showAllMachines();
        });

        it('saved there by name only, or written a little differently', () => {
            const m = row({ locations: ['iron hall '], locationIds: [] });
            expect(camera(m)).toBe(false);
            stand('Iron Hall');
            expect(camera(m)).toBe(true);
        });
    });

    it('turned down by the server: it stays theirs, and the page says why', async () => {
        const { machineShotHTML } = await import('../../js/core/ui/machine-more-ui.js');
        const e = eq({ locations: ['Iron Hall'], locationIds: ['shared'] });
        photoAnswer.now = 'taken';
        expect(await (await savePhoto(e, PHOTO, gym('shared'))).answer).toBe('taken');
        expect(store.get('users/u1/equipment/e1')).toMatchObject({ photoAt: null, photoNo: 'taken' });
        expect(machineShotHTML(e)).toContain('The gym already has one of this machine');
        photoAnswer.now = 'waiting';
        expect(await (await savePhoto(e, PHOTO, gym('shared'))).answer).toBe('waiting');
        expect(store.get('users/u1/equipment/e1')).toMatchObject({ photoAt: 'shared', photoNo: null });
        expect(machineShotHTML(e)).not.toContain('The gym already has one');
    });

    it('a second photo while the first is still being sent goes too', async () => {
        const { sharePhoto } = await import('../../js/core/data/shared-gyms-data.js');
        const e = eq();
        const first = sharePhoto(e, gym('shared'));
        await Promise.resolve();
        await Promise.all([first, sharePhoto(e, gym('shared'))]);
        expect(photoCalls()).toHaveLength(2);
        expect(localStorage.getItem('bigsurf-gym-answers:u1')).toBeNull();
    });

    it('two saved gyms named alike: the machine is at the one it was added at, and its photo gets there', async () => {
        for (const old of ['Iron Hall ', 'iron hall', 'Iron Hall']) {
            sent.length = 0;
            AppState._cachedLocations = [...AppState._cachedLocations.filter((l) => l.id !== 'old'), { ...gym('shared'), id: 'old', name: old }];
            const e = eq({ locations: ['Quiet Gym'], locationIds: ['mine'] });
            store.set('users/u1/equipment/e1', { ...e });
            AppState._cachedEquipment = [e];
            const { equipment } = await addOwned(e, 'Iron Hall');
            if (old !== 'Iron Hall') expect(equipment.locationIds).toEqual(['mine', 'shared']);
            await (await savePhoto(equipment, PHOTO, gym('shared'))).answer;
            // The server turns down a photo from a gym the machine isn't saved at.
            expect(store.get('users/u1/equipment/e1').locationIds).toEqual(['mine', 'shared']);
            expect(sent.filter((x) => x.name === 'machinePhoto')).toMatchObject([{ action: 'share', locationId: 'shared', equipmentId: 'e1' }]);
        }
    });

    it('says why a photo stays theirs at a gym others use', () => {
        const [iron, quiet, garage] = [gym('shared'), gym('mine'), gym('home')];
        expect(whyOnlyYou([iron], null)).toBe("Only you see it. Take it while you're at Iron Hall to share it there");
        expect(whyOnlyYou([quiet], 'Quiet Gym')).toBe('Only you see it, until you say if Quiet Gym is a public gym');
        expect(whyOnlyYou([garage], 'Garage')).toBe('Only you see it');
        expect(whyOnlyYou([{ ...quiet, shared: false }], 'Quiet Gym')).toBe('Only you see it');
    });

    it('nobody said there is no one in it: it stays theirs, even at the shared gym', async () => {
        for (const nobody of [undefined, false]) {
            sent.length = 0;
            await savePhoto(eq(), { ...PHOTO, nobody }, gym('shared'));
            await settle();
            expect(photoCalls().filter((c) => c.action === 'share')).toEqual([]);
            expect(store.get('users/u1/machinePhotos/e1')).toEqual({ thumb: PHOTO.thumb, full: PHOTO.full, at: null });
        }
    });

    describe('a look at the photo before others see it', () => {
        const ask = () => sheetById('photo-people-sheet');
        let cameras;
        const snap = async (opts) => {
            const done = vi.fn();
            takePhoto(done, opts);
            await shoot();
            return done;
        };
        const shoot = async () => {
            Object.defineProperty(cameras.at(-1), 'files', { value: [new Blob(['x'])], configurable: true });
            await cameras.at(-1).onchange();
        };
        beforeEach(() => {
            cameras = [];
            vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function () { cameras.push(this); });
            vi.stubGlobal('createImageBitmap', async () => ({ width: 40, height: 30 }));
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {} });
            vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,CCCC');
        });
        afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

        it('is on show first, and only "Use photo" uses it', async () => {
            const done = await snap({ gymName: 'Iron Hall' });
            expect(done).not.toHaveBeenCalled();
            expect(ask().el.textContent).toContain("Make sure nobody's in the photo");
            expect([...ask().el.querySelectorAll('.sheet__action')].map((b) => b.textContent.trim())).toEqual(['Retake', 'Use photo']);
            expect(ask().el.querySelector('img').src).toContain('CCCC');
            answerPhoto('use');
            await vi.waitFor(() => expect(done).toHaveBeenCalledWith(expect.objectContaining({ nobody: true })));
        });

        it('closing it means no photo', async () => {
            const done = await snap({ gymName: 'Iron Hall' });
            ask().close();
            await settle();
            expect(ask()).toBeFalsy();
            expect(done).not.toHaveBeenCalled();
        });

        it('"Retake" opens the camera, drops the first one, and shows the new one', async () => {
            const done = await snap({ gymName: 'Iron Hall' });
            answerPhoto('again');
            expect(cameras).toHaveLength(2);
            await settle();
            expect(done).not.toHaveBeenCalled();
            await shoot();
            expect(ask()).toBeTruthy();
            answerPhoto('use');
            await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
        });

        it('is not asked for a photo only they see', async () => {
            const done = await snap();
            expect(ask()).toBeFalsy();
            expect(done).toHaveBeenCalledTimes(1);
        });
    });

    it('undoing the add takes its photo down too, even right away', async () => {
        const { undoAdded } = await import('../../js/core/data/machine-add.js');
        const one = await addTyped({ name: 'Row', maker: 'Acme', type: 'Plate-Loaded', gym: 'Iron Hall' });
        one.photoSaved = savePhoto(one.equipment, PHOTO, gym('shared')).then(() => true);
        await undoAdded(one);
        await vi.waitFor(() => expect(photoCalls().at(-1)).toMatchObject({ action: 'unshare', equipmentId: one.equipment.id }));
        await settle();
        expect(photoCalls().at(-1).action).toBe('unshare');
        expect([...store.keys()].filter((k) => k.includes('machinePhotos') || k.includes('/equipment/'))).toEqual([]);
    });

    it('deleting the machine, or taking it off the gym, leaves a shared photo on the list', async () => {
        for (const drop of [dropPhotoOf, (e) => removePhoto(e, { listed: false })]) {
            const e = eq();
            await savePhoto(e, PHOTO, gym('shared'));
            await drop(e);
            await new Promise((r) => { setTimeout(r, 20); });
            expect(photoCalls().map((c) => c.action)).not.toContain('unshare');
            expect(store.has('users/u1/machinePhotos/e1')).toBe(false);
        }
    });
    it('undoing the add takes it down', async () => {
        const e = eq();
        await savePhoto(e, PHOTO, gym('shared'));
        await vi.waitFor(() => expect(photoCalls()).toHaveLength(1));
        await dropPhotoOf(e, { listed: true });
        await vi.waitFor(() => expect(photoCalls().at(-1)).toMatchObject({ action: 'unshare' }));
        expect(store.has('users/u1/machinePhotos/e1')).toBe(false);
    });
});

describe('looking before adding', () => {
    beforeEach(() => { find.openFindMachine({ gym: 'Quiet Gym' }); find.showFindMachine(); find.findMachineTyped('incline'); });
    const row = () => document.querySelector('#find-machine-content .machine-split');
    const look = () => sheetById('machine-look-sheet');

    it('a tap shows it and adds nothing, and its button adds it', async () => {

        eval(row().querySelector('.machine-line').getAttribute('onclick'));
        expect(look().el.textContent.replace(/\s+/g, ' ')).toMatch(/Hammer Strength.*View on Hammer Strength.*Incline Press.*Plates.*20 lb.*Add to Quiet Gym/);
        await settle();
        expect(machines()).toEqual([]);
        await eval(look().el.querySelector('.sheet__action--primary').getAttribute('onclick'));
        await vi.waitFor(() => expect(machines()).toHaveLength(1));
        expect(look()).toBeFalsy();
    });

    it('"+" adds it straight away', async () => {
        eval(row().querySelector('.machine-split__add').getAttribute('onclick'));
        await vi.waitFor(() => expect(machines()).toHaveLength(1));
        expect(machines()[0]).toMatchObject({ catalogRef: REF('incline'), locations: ['Quiet Gym'] });
    });
});

describe('its page', () => {
    it('is short, links to the brand on top, and shows only our own kind of picture', async () => {
        store.set('users/u1/equipment/e1', { name: 'Iso-Lateral Row', brand: 'Hammer Strength', function: 'Iso-Lateral Row', equipmentType: 'Plate-Loaded', catalogRef: REF('row'), baseWeight: 5, photo: 'https://tracker.test/x.jpg', locations: ['Quiet Gym'] });
        AppState._cachedEquipment = null;
        await lib.openEquipmentDetail('e1');
        const box = document.querySelector('.equipment-detail');
        expect(box.innerHTML).not.toContain('tracker.test');
        expect(box.textContent.replace(/\s+/g, ' ')).toMatch(/View on Hammer Strength.*You can add a photo when you're at Quiet Gym.*Starting weight 5 lb.*How it loads Plates.*Used for.*My notes/);
        const link = box.querySelector('a');
        expect([link.href, link.target, link.rel]).toEqual(['https://maker.test/x', '_blank', 'noopener noreferrer']);
    });

    it('in the iPhone app the maker’s page opens over the app; an older app follows the link', async () => {
        const { openOver } = await import('../../js/core/utils/phone-app.js');
        const event = { preventDefault: vi.fn() };
        window.phoneApp = {};
        openOver(event, { href: 'https://maker.test/x' });
        expect(event.preventDefault).not.toHaveBeenCalled();
        window.phoneApp = { openPage: vi.fn(async () => {}) };
        openOver(event, { href: 'https://maker.test/x' });
        expect(window.phoneApp.openPage).toHaveBeenCalledWith('https://maker.test/x');
        expect(event.preventDefault).toHaveBeenCalled();
        delete window.phoneApp;
    });
});

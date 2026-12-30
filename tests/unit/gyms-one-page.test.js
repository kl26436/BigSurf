// @vitest-environment jsdom
// Gyms & machines is the one gyms page: it says where you are, adds a gym,
// opens a gym's details, and the old Gyms page lands on it.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, said } = vi.hoisted(() => ({ store: new Map(), said: { confirm: null, leave: null, left: [] } }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return {
        ...createFirestoreMock(store), functions: {},
        httpsCallable: (_, name) => async (ask) => {
            if (name !== 'leaveGym') return { data: {} };
            said.left.push([ask.locationId, store.has(`users/u1/locations/${ask.locationId}`)]);
            return { data: await said.leave() };
        },
    };
});
vi.mock('../../js/core/ui/confirm-sheet.js', async (orig) => ({ ...(await orig()), confirmSheet: async (o) => { said.confirm = o.message; return true; } }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const nav = await import('../../js/core/ui/navigation.js');
const lib = await import('../../js/core/ui/equipment-library-ui.js');
const loc = await import('../../js/core/features/location-ui.js');
const place = await import('../../js/core/ui/gym-place.js');
const service = await import('../../js/core/features/location-service.js');
const guides = await import('../../js/core/features/exercise-guides.js');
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
        <section id="location-management-section" class="hidden">${HEADER}<div id="location-management-list"></div></section>`;
    AppState.currentUser = { uid: 'u1' };
    AppState.settings = {};
    AppState.savedData = {};
    AppState.equipmentCatalog = [];
    service.resetLocationState();
    context.resetSessionGym();
    Object.assign(window, { openGymDetail: lib.openGymDetail, commitGymPick: lib.commitGymPick,
        navigateTo: nav.navigateTo, openGymsAndMachines: lib.openGymsAndMachines, showGymDetails: loc.showGymDetails,
        detectAndAddLocation: loc.detectAndAddLocation, openEquipmentDetail: lib.openEquipmentDetail,
    });
    store.set('users/u1/locations/a', { name: 'Gym A', ...here, address: 'Las Vegas, NV', radius: 150, lastVisit: '2026-12-01' });
    store.set('users/u1/locations/b', { name: 'Gym B', latitude: 40, longitude: -75, address: 'Philly, PA', lastVisit: '2026-12-02' });
    store.set('users/u1/equipment/e', { name: 'Row', locations: ['Gym B'] });
});

/** "It's not on the map": the pin goes where the phone is, and there's a name to type. */
const putPin = async (name) => {
    loc.detectAndAddLocation();
    await place.placeFound();
    for (const step of ['place', 'spot']) $(`[data-step="${step}"]`).click();
    $('#add-location-name-input').value = name;
};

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

    describe('deleting one that is shared', () => {
        const remove = async (id = 'b') => {
            lib.openGymsAndMachines();
            await vi.waitFor(() => expect(list()).toContain('Gym B'));
            loc.openGymDetails(id);
            await vi.waitFor(() => expect($('#location-management-list').textContent).toContain('Delete gym'));
            await loc.deleteLocation(id);
        };
        beforeEach(() => {
            answer = here;
            said.left = [];
            said.leave = () => ({ state: 'removed' });
            store.set('users/u1/locations/b', { ...store.get('users/u1/locations/b'), shared: true, sharedGymId: 'S9' });
        });
        it('says so first, and stops sharing before the gym goes', async () => {
            await remove();
            expect(said.confirm).toMatch(/also stops sharing it/);
            expect(said.left).toEqual([]); // Undo is still up
            await loc.finishGymDelete();
            expect(said.left).toEqual([['b', true]]);
            expect(store.has('users/u1/locations/b')).toBe(false);
        });
        it('brings the gym back when sharing could not be stopped, and stops first the next time too', async () => {
            said.leave = () => { throw Object.assign(new Error('down'), { code: 'functions/unavailable' }); };
            await remove();
            vi.setSystemTime(Date.now() + 60000); // errors only show once in ten seconds
            await loc.finishGymDelete();
            vi.useRealTimers();
            expect(store.get('users/u1/locations/b')).toMatchObject({ shared: false, leaving: true });
            await vi.waitFor(() => expect(list()).toContain('Gym B'));
            expect($('.app-toast').textContent).toMatch(/Couldn't stop sharing the gym/);
        });
        it('Stop sharing says it is working, with no button to tap twice, then that only you see it', async () => {
            let go;
            said.leave = () => new Promise((r) => { go = () => r({ state: 'removed' }); });
            lib.openGymsAndMachines();
            await vi.waitFor(() => expect(list()).toContain('Gym B'));
            loc.openGymDetails('b');
            await vi.waitFor(() => expect($('.loc-share')?.textContent).toBe('Stop sharing'));
            const stopping = loc.changeGymSharing('b');
            expect($('#location-management-list').textContent).toContain('Taking it off the shared list');
            expect($('.loc-share')).toBeNull();
            await vi.waitFor(() => expect(go).toBeTruthy());
            go();
            await stopping;
            expect($('#location-management-list').textContent).toContain('Only you can see this gym');
            expect(store.get('users/u1/locations/b')).toMatchObject({ shared: false, leaving: null, sharedGymId: null });
        });
        it('a gym that isn’t shared is deleted as before', async () => {
            store.set('users/u1/locations/b', { ...store.get('users/u1/locations/b'), shared: false });
            await remove();
            expect(said.confirm).not.toMatch(/sharing/);
            await loc.finishGymDelete();
            expect(said.left).toEqual([]);
            expect(store.has('users/u1/locations/b')).toBe(false);
        });
    });

    it('a new gym shows, and a name already used is caught', async () => {
        answer = { latitude: 10, longitude: 10 };
        await open(/Not near/);
        await putPin('gym a');
        await loc.saveNewLocationFromModal();
        expect([...store.keys()].filter((k) => k.includes('/locations/'))).toHaveLength(2);
        $('#add-location-name-input').value = 'New Gym';
        await loc.saveNewLocationFromModal();
        await vi.waitFor(() => expect(list()).toContain('New Gym'));
    });

    it('copying another gym\'s machines asks first, and marks them as copied', async () => {
        await open(/./);
        lib.openCopyFromGymSheet('Gym A');
        window.commitGymPick('Gym B');
        await vi.waitFor(() => expect(store.get('users/u1/equipment/e').locations).toEqual(['Gym B', 'Gym A']));
        expect(said.confirm).toMatch(/Only if Gym A really has them/);
        expect(store.get('users/u1/equipment/e').copiedTo).toEqual(['a']);
    });

    describe('a gym that other people listed', () => {
        const at = { latitude: 10, longitude: 10 };
        const sheet = () => [...document.querySelectorAll('.sheet:not(.sheet--closing) button')];
        const gyms = () => [...store.keys()].filter((k) => k.startsWith('users/u1/locations/'));
        beforeEach(async () => {
            store.set('sharedGyms/S', { name: 'Iron Hall', town: 'Springfield, OH', ...at });
            store.set('sharedGyms/S/machines/new--oakline--belt-squat--plate-loaded', { state: 'listed', maker: 'Oakline', name: 'Belt Squat', loads: 'Plate-Loaded', exercises: ['Belt Squat'] });
            answer = at;
            await open(/Not near/);
            await putPin('Iron Club');
        });
        it('is asked about first; yes saves that one gym and opens its machines', async () => {
            const saving = loc.saveNewLocationFromModal();
            await vi.waitFor(() => expect(sheet().some((b) => b.textContent.includes('Yes, use Iron Hall'))).toBe(true));
            expect(gyms()).toHaveLength(2);
            sheet().find((b) => b.textContent.includes('Yes, use Iron Hall')).click();
            await saving;
            expect(gyms()).toHaveLength(3);
            expect([...store.values()].find((d) => d.sharedGymId === 'S')).toMatchObject({ name: 'Iron Hall', shared: true });
            await vi.waitFor(() => expect(list()).toContain('Belt Squat'));
            expect(list()).not.toContain('Copy from another gym');
        });
        it('no saves theirs, private, and asks nothing more', async () => {
            const saving = loc.saveNewLocationFromModal();
            await vi.waitFor(() => expect(sheet().some((b) => b.textContent.includes('No, add'))).toBe(true));
            sheet().find((b) => b.textContent.includes('No, add Iron Club')).click();
            await saving;
            const mine = [...store.entries()].find(([k, d]) => k.startsWith('users/u1/') && d.name === 'Iron Club')[1];
            expect(mine.shared).toBeFalsy();
            expect(mine.sharedGymId).toBeFalsy();
            expect(document.querySelectorAll('.sheet:not(.sheet--closing)')).toHaveLength(0);
        });
        it('closing it saves nothing and goes back to what they typed', async () => {
            const saving = loc.saveNewLocationFromModal();
            await vi.waitFor(() => expect(sheet().some((b) => b.textContent.includes('No, add'))).toBe(true));
            (await import('../../js/core/ui/sheet.js')).closeTopSheet();
            await saving;
            expect(gyms()).toHaveLength(2);
            expect($('#add-gym-sheet')).toBeTruthy();
            expect($('#add-location-name-input').value).toBe('Iron Club');
        });
        it('details show the whole list, open it, and name the machines only you see', async () => {
            store.set('users/u1/locations/b', { name: 'Mill Club', ...at, shared: true, sharedGymId: 'S' });
            const mine = (over) => ({ equipmentType: 'Plate-Loaded', locations: ['Mill Club'], locationIds: ['b'], brand: 'Oakline', ...over });
            store.set('users/u1/equipment/e', mine({ name: 'Oakline Belt Squat', function: 'Belt Squat' }));
            const count = () => $('#loc-machines .count').textContent;
            loc.openGymDetails('b');
            await vi.waitFor(() => expect($('#loc-machines').textContent).toContain('See the machine'));
            expect($('#loc-machines').textContent).not.toMatch(/Others see|No machines saved/);
            store.set('users/u1/equipment/f', mine({ name: 'Copied Row', function: 'Row', copiedTo: ['b'] }));
            store.set('users/u1/equipment/h', mine({ name: 'Mystery', function: 'Mystery', brand: 'Unknown' }));
            store.set('users/u1/equipment/i', mine({ name: 'Oakline Curl', function: 'Curl' }));
            AppState._cachedEquipment = null;
            await loc.showGymDetails();
            await vi.waitFor(() => expect(count()).toBe('4'));
            const said4 = $('#loc-machines').textContent.replace(/\s+/g, ' ');
            expect(said4).toMatch(/See all 4 machines.*Others see 1 of your 4 machines here.*Add 1 to the shared list.*The 3 only you see.*Copied Row.*once you use it here.*Mystery.*needs a maker.*Oakline Curl.*isn't on the list yet/);
            lib.openGymMachines('b');
            await vi.waitFor(() => expect($('#equipment-library-section .page-header').textContent).toMatch(/Mill Club\s*4 machines ·/));
        });
        it('View opens the machine, and Back returns to the gym', async () => {
            store.set('users/u1/locations/b', { name: 'Mill Club', ...at, shared: true, sharedGymId: 'S' });
            store.set('users/u1/equipment/h', { name: 'ISO Press', brand: 'Unknown', equipmentType: 'Plate-Loaded', locations: ['Mill Club'], locationIds: ['b'] });
            AppState._cachedEquipment = null;
            loc.openGymDetails('b');
            await vi.waitFor(() => expect($('#loc-machines .link-row-action')).toBeTruthy());
            // The markup's own handler: jsdom runs it outside this file's window.
            new Function('w', `with (w) { ${$('#loc-machines .link-row-action').getAttribute('onclick')} }`)(window);
            await vi.waitFor(() => expect($('.equipment-detail')?.dataset.equipmentId).toBe('h'));
            expect(shown('equipment-library-section')).toBe(true);
            expect(shown('location-management-section')).toBe(false);
            lib.backToEquipmentList();
            await vi.waitFor(() => expect(shown('location-management-section')).toBe(true));
            expect(shown('equipment-library-section')).toBe(false);
        });
        it('the card counts what the page does, with or without a machine of your own', async () => {
            store.set('users/u1/locations/b', { name: 'Mill Club', ...at, shared: true, sharedGymId: 'S' });
            store.set('users/u1/equipment/e', { name: 'Row', brand: 'Millstone', function: 'Row', locations: ['Mill Club'], locationIds: ['b'] });
            lib.openGymsAndMachines();
            await vi.waitFor(() => expect($('.gym-hero').textContent.replace(/\s+/g, ' ')).toMatch(/Mill Club 2 machines/));
            store.delete('users/u1/equipment/e');
            await lib.refreshGymsPage();
            expect($('.gym-hero').textContent.replace(/\s+/g, ' ')).toMatch(/Mill Club 1 listed/);
        });
        it.each([['a shared', { shared: true, sharedGymId: 'S' }], ['a private', {}]])('%s gym opened first thing: the body part pictures come by themselves', async (_, over) => {
            guides.clearGuideCache();
            store.set('exerciseGuides/_index', { guides: [], muscles: { quads: 'https://x.test/legs.webp' } });
            store.set('users/u1/locations/b', { name: 'Mill Club', ...at, ...over });
            store.set('users/u1/equipment/e', { name: 'Oakline Belt Squat', brand: 'Oakline', function: 'Belt Squat', exerciseTypes: ['Belt Squat'], equipmentType: 'Plate-Loaded', locations: ['Mill Club'], locationIds: ['b'] });
            AppState.exerciseDatabase = [{ name: 'Belt Squat', bodyPart: 'Legs' }];
            lib.openGymsAndMachines();
            await lib.refreshGymsPage();
            lib.openGymDetail('b');
            await vi.waitFor(() => expect($('.machine-muscles img')?.getAttribute('src')).toBe('https://x.test/legs.webp'));
        });
        it('linked while its page is open: the machines come in by themselves', async () => {
            store.set('users/u1/locations/b', { name: 'Mill Club', ...at });
            await lib.refreshGymsPage();
            lib.openGymDetail('b');
            expect(list()).not.toContain('Belt Squat');
            store.set('users/u1/locations/b', { name: 'Mill Club', ...at, shared: true, sharedGymId: 'S' });
            await lib.refreshGymsPage();
            await vi.waitFor(() => expect(list()).toContain('Belt Squat'));
        });
    });
});

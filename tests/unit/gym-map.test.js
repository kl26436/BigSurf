// @vitest-environment jsdom
// The gym map: a frame with Apple's map in it, and the sheet that puts the pin on a gym.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { asked } = vi.hoisted(() => ({ asked: { places: [], shared: [], byPlace: [] } }));
vi.mock('../../js/core/data/firebase-config.js', () => ({ functions: {}, httpsCallable: () => async () => ({ data: { results: asked.places } }) }));

vi.mock('../../js/core/data/shared-gyms-data.js', async (orig) => ({ ...(await orig()), helpsFillLists: () => true, sharedGymsNear: async () => asked.shared, sharedGymsByPlace: async (ids) => asked.byPlace.filter((g) => ids.includes(g.placeId)), sharedMachinesAt: async () => [{ id: 'm1' }, { id: 'm2' }] }));

const { gymMap, pinchToZoom, whereIs } = await import('../../js/core/ui/gym-map.js');
const { openPlacePicker, phoneAt, pickedGym, pickedHTML, pickedPlace, placeFound, searchRows } = await import('../../js/core/ui/gym-place.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');

const page = readFileSync('clip/map/index.html', 'utf8');
const frame = () => document.querySelector('.map-frame');
const says = (data, over = {}) => window.dispatchEvent(new MessageEvent('message', { data, origin: location.origin, source: frame().contentWindow, ...over }));
let phone; // where the phone is, or null for "not allowed"
Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: (ok, no) => (phone ? ok({ coords: phone }) : no({ code: 1 })) } });

beforeEach(() => { document.body.innerHTML = '<div id="host"></div>'; phone = null; vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { closeAllSheets(); vi.useRealTimers(); delete window.phoneApp; });

describe('the frame', () => {
    const make = (on) => gymMap(document.getElementById('host'), { latitude: 1, longitude: 2 }, on);

    it('is our own page: this address in a browser, bigsurf.fit in the iPhone app', () => {
        make().remove();
        expect(frame()).toBeNull();
        window.phoneApp = {};
        make();
        expect(frame().src).toBe('https://bigsurf.fit/clip/map/');
    });

    it('listens only to that page', () => {
        const onMove = vi.fn();
        make({ onMove });
        const move = { map: 'moved', latitude: 3, longitude: 4, span: 0.01 };
        says(move, { origin: 'https://evil.example' });
        says(move, { source: window });
        expect(onMove).not.toHaveBeenCalled();
        says(move);
        expect(onMove).toHaveBeenCalledWith({ latitude: 3, longitude: 4, span: 0.01, close: true });
    });

    it('goes away when the map can’t come, at once or after a wait', () => {
        vi.useFakeTimers();
        const onFail = vi.fn();
        make({ onFail });
        says({ map: 'failed' });
        expect(onFail).toHaveBeenCalledTimes(1);
        expect(frame()).toBeNull();
        make({ onFail });
        vi.advanceTimersByTime(13000);
        expect(onFail).toHaveBeenCalledTimes(2);
    });
});

describe('where Apple has a gym', () => {
    it('is asked in a frame nobody sees, which goes away with the answer', async () => {
        const answer = whereIs('I1');
        const sent = vi.spyOn(frame().contentWindow, 'postMessage');
        says({ map: 'here' });
        expect(sent.mock.lastCall[0]).toMatchObject({ map: 'show', place: 'I1' });
        says({ map: 'place', address: '1 Main St', latitude: 3, longitude: 4 });
        expect(await answer).toEqual({ latitude: 3, longitude: 4 });
        expect(frame()).toBeNull();
        const none = whereIs('I1');
        says({ map: 'failed' });
        expect(await none).toBeNull();
    });
});

describe('two fingers on the picture', () => {
    const host = () => document.getElementById('host');
    const touch = (type, ...xs) => {
        const e = new Event(type, { bubbles: true, cancelable: true });
        e.touches = xs.map((clientX) => ({ clientX, clientY: 0 }));
        host().dispatchEvent(e);
        return e;
    };
    let show;
    beforeEach(() => {
        vi.stubGlobal('requestAnimationFrame', (f) => f());
        show = vi.fn();
        pinchToZoom(host(), { show }, { latitude: 1, longitude: 2, span: 0.006 });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('zoom it around the pin, and the next pinch goes on from there', () => {
        touch('touchstart', 100, 200);
        expect(touch('touchmove', 50, 250).defaultPrevented).toBe(true);
        expect(show).toHaveBeenLastCalledWith({ latitude: 1, longitude: 2, span: 0.003, still: true });
        touch('touchend', 50);
        touch('touchend');
        touch('touchstart', 50, 250);
        touch('touchmove', 100, 200);
        expect(show.mock.lastCall[0].span).toBeCloseTo(0.006);
    });

    it('stop where the pin would go, and at a few houses', () => {
        touch('touchstart', 0, 400);
        touch('touchmove', 0, 1);
        expect(show.mock.lastCall[0].span).toBeLessThan(0.1);
        touch('touchmove', 0, 90000);
        expect(show.mock.lastCall[0].span).toBeGreaterThan(0);
    });

    it('leave one finger to the page', () => {
        touch('touchstart', 100);
        expect(touch('touchmove', 150).defaultPrevented).toBe(false);
        expect(show).not.toHaveBeenCalled();
    });
});

const step = (name) => document.querySelector(`[data-step="${name}"]`).click();
const tick = () => new Promise((r) => { setTimeout(r, 20); });
/** The sheet with a button for every step, as the frame's last answer left it. */
const open = (over) => {
    const footer = vi.fn(() => ['look', 'place', 'spot'].map((s) => `<button data-step="${s}"></button>`).join(''));
    const { body } = openPlacePicker({ id: 'x', title: 'A gym', footer, ...over });
    says({ map: 'here' });
    says({ map: 'ready' });
    const sent = vi.spyOn(frame().contentWindow, 'postMessage');
    const told = (what) => sent.mock.calls.map(([m]) => m).filter((m) => what in m).at(-1)?.[what];
    const search = (text) => {
        body.querySelector('input').value = text;
        body.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    };
    return { body, footer, sent, told, search };
};
const drag = (latitude, longitude, span = 0.004) => says({ map: 'moved', latitude, longitude, span });

describe('putting the pin on a gym', () => {
    beforeEach(() => { asked.places = []; asked.shared = []; asked.byPlace = []; });

    it('moving the map while looking drops nothing and moves nothing', async () => {
        phone = { latitude: 10, longitude: 20, accuracy: 30 };
        const { told } = open({ add: true });
        await placeFound();
        drag(10.01, 20);
        expect(pickedPlace()).toBeNull();
        step('place');
        expect(told('pin')).toBe(true);
        drag(10.02, 20);
        expect(pickedPlace()).toEqual({ latitude: 10.02, longitude: 20 });
        step('spot');
        expect(told('pin')).toBe(false);
        expect(told('fixed')).toEqual({ latitude: 10.02, longitude: 20 });
        drag(10.05, 20); // the pin is down: it stays
        expect(pickedPlace()).toEqual({ latitude: 10.02, longitude: 20 });
        step('look');
        expect(pickedPlace()).toBeNull();
    });

    it('a pin nobody moved is where the phone is', async () => {
        phone = { latitude: 10, longitude: 20, accuracy: 30 };
        open({ add: true });
        await placeFound();
        step('place');
        expect(pickedPlace().accuracy).toBe(30);
    });

    it('a map far out is no place to save', async () => {
        const { footer } = open({ add: true });
        await placeFound();
        step('place');
        drag(40, -98, 30);
        expect(pickedPlace()).toBeNull();
        step('spot');
        expect(footer.mock.lastCall[0]).toBe('place');
    });

    it('goes to an address, and puts no pin there by itself', async () => {
        asked.places = [{ lat: '30.5', lon: '-97.5', display_name: '1 <b>Main</b> St, Austin, Texas' }];
        const { body, search } = open({ add: true });
        search('main st');
        says({ map: 'found', n: 1, places: [] });
        await vi.waitFor(() => { says({ map: 'found', n: 1, places: [] }); expect(body.querySelector('[data-place]')).toBeTruthy(); });
        expect(body.querySelector('[data-place] b')).toBeNull();
        body.querySelector('[data-place]').click();
        expect(pickedPlace()).toBeNull();
        step('place');
        expect(pickedPlace()).toEqual({ latitude: 30.5, longitude: -97.5 });
    });

    it('a gym that has a pin: looking keeps it, moving starts from it', () => {
        phone = { latitude: 10, longitude: 20, accuracy: 30 };
        open({ at: { latitude: 5, longitude: 6 } });
        drag(5.1, 6);
        expect(pickedPlace()).toBeNull();
        closeAllSheets();
        open({ at: { latitude: 5, longitude: 6 }, start: 'place' });
        expect(pickedPlace()).toEqual({ latitude: 5, longitude: 6 });
    });

    it('no map: the gym can still be added, where the phone is', async () => {
        phone = { latitude: 10, longitude: 20, accuracy: 30 };
        const { footer } = open({ add: true });
        says({ map: 'failed' });
        await placeFound();
        expect(footer.mock.lastCall).toMatchObject(['spot', { failed: true }]);
        expect(pickedPlace()).toMatchObject(phone);
    });
});

describe('finding a gym', () => {
    const iron = { id: 'I1', name: 'Iron House', address: '1 Main St, Austin, TX', latitude: 30.5, longitude: -97.5 };
    const spin = { id: 'I2', name: 'Spin Studio', address: '9 Oak St, Austin, TX', latitude: 30.51, longitude: -97.5 };
    const list = { id: 'g1', name: 'Iron House Gym', latitude: 30.5001, longitude: -97.5 };
    /** Opened at a gym's town, with what Apple says is on the map there. */
    const around = async (places) => {
        const it = open({ add: true, near: { latitude: 30.5, longitude: -97.5 } });
        await vi.waitFor(() => expect(it.sent.mock.calls.some(([m]) => m.map === 'find')).toBe(true), 2000);
        const ask = it.sent.mock.calls.map(([m]) => m).find((m) => m.map === 'find');
        expect(ask).toMatchObject({ query: 'gym', here: true });
        says({ map: 'found', n: ask.n, places });
        await vi.waitFor(() => expect(it.told('gyms')?.length).toBeGreaterThan(0));
        return it;
    };
    beforeEach(() => { asked.places = []; asked.shared = []; asked.byPlace = []; });

    it('the map marks the gyms there, a shared one once and with its machines', async () => {
        asked.shared = [list];
        const { told } = await around([iron, spin]);
        expect(told('gyms')).toMatchObject([
            { id: 'listed-g1', name: 'Iron House Gym', count: 2, other: false, on: false },
            { id: 'I2', name: 'Spin Studio', count: 0, other: true, on: false },
        ]);
    });

    it('a shared one nobody has been to yet is marked where Apple has it', async () => {
        asked.byPlace = [{ id: 'g2', name: 'Spin and Lift', placeId: 'I2' }];
        const { told } = await around([iron, spin]);
        expect(told('gyms')).toMatchObject([{ id: 'I1', other: true }, { id: 'listed-g2', name: 'Spin and Lift', count: 2, latitude: 30.51, longitude: -97.5 }]);
        says({ map: 'tapped', id: 'listed-g2' });
        expect(pickedGym()).toMatchObject({ placeId: 'I2', listed: { id: 'g2' } });
    });

    it('a tap picks one: its id to save, never its position, and moving the map keeps it', async () => {
        const { told, footer } = await around([iron, spin]);
        says({ map: 'tapped', id: 'I1' });
        await tick();
        expect(pickedGym()).toMatchObject({ placeId: 'I1', listed: null });
        expect(footer.mock.lastCall[0]).toBe('gym');
        expect(pickedHTML(pickedGym())).toContain('Nobody has listed');
        expect(told('gyms').map((g) => g.on)).toEqual([true, false]);
        drag(30.6, -97.5, 0.02);
        expect(pickedGym().placeId).toBe('I1');
        expect(pickedPlace()).toBeNull();
        says({ map: 'tapped', id: 'I2' });
        expect(pickedGym().placeId).toBe('I2');
    });

    it('found by name, with what they typed', async () => {
        asked.shared = [list];
        const { body, footer, sent, search } = open({ add: true });
        search('iron house');
        await vi.waitFor(() => expect(sent.mock.calls.some(([m]) => m.query === 'iron house')).toBe(true));
        says({ map: 'found', n: sent.mock.calls.map(([m]) => m).find((m) => m.query === 'iron house').n, places: [iron] });
        await vi.waitFor(() => expect(body.querySelector('[data-place]')?.textContent).toContain('2 machines listed'));
        body.querySelector('[data-place]').click();
        expect(pickedGym().listed.id).toBe('g1');
        expect(footer.mock.lastCall).toMatchObject(['gym', { searched: 'iron house' }]);
    });

    it('the phone there gives the position; the phone at home doesn’t', async () => {
        phone = { latitude: 30.5005, longitude: -97.5, accuracy: 20 };
        open({ add: true });
        expect(await phoneAt(iron)).toMatchObject(phone);
        expect(await phoneAt({ latitude: 31, longitude: -97.5 })).toBeNull();
    });

    it('gyms with that name, then places; a town typed in full leads, a gym across the world doesn’t', () => {
        const town = (name, lat, over) => ({ display_name: `${name}, Texas`, lat, lon: '-97.5', class: 'boundary', ...over });
        const names = (q, gyms, places, from) => searchRows(q, gyms, places, from).map((r) => r.id || r.text);
        expect(names('iron house', [spin, iron], [town('Ironwood', '32')])).toEqual(['I1', 'Ironwood, Texas']);
        expect(names('iron', [iron], [town('Iron', '32')])).toEqual(['Iron, Texas', 'I1']);
        expect(names('iron house', [iron], [town('Iron House', '30.5')])).toEqual(['I1']); // the same place on the other map
        const singapore = { display_name: 'Iron House, Orchard Road, Singapore', lat: '1.3', lon: '103.8', class: 'leisure' };
        expect(names('iron house', [iron], [singapore])).toEqual(['I1']);
        expect(names('iron house', null, [singapore, town('Iron House Road', '30.6')], iron)).toEqual(['Iron House Road, Texas', singapore.display_name]); // no answer from Apple
        expect(names('cycling', [spin], [])).toEqual(['I2']);
    });
});

describe('the map page', () => {
    it('answers only the app and the website itself', () => {
        const app = new RegExp(page.match(/APP = \/(.*)\/;/)[1]);
        for (const o of ['capacitor://localhost', 'capacitor://dev.bigsurf.fit']) expect(app.test(o)).toBe(true);
        for (const o of ['https://evil.example', 'capacitor://evil', 'https://localhost', 'null']) expect(app.test(o)).toBe(false);
    });

    it('has a token for each address we run on, each made for that address and for maps only', () => {
        const tokens = [...page.matchAll(/'([\w.-]+)': '([\w-]+\.[\w-]+\.[\w-]+)'/g)];
        expect(tokens.map((t) => t[1])).toEqual(['bigsurf.fit', 'dev.bigsurf.fit', 'workout-tracker-b94b6.web.app', 'bigsurfdev.web.app']);
        for (const [, address, token] of tokens) {
            const says = JSON.parse(Buffer.from(token.split('.')[1], 'base64url'));
            expect(says).toMatchObject({ origin: address, scope: 'mapkit_js' });
            expect(says.exp).toBeUndefined();
        }
    });
});

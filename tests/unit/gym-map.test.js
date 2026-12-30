// @vitest-environment jsdom
// The gym map: a frame with Apple's map in it, and the sheet that puts the pin on a gym.
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { asked } = vi.hoisted(() => ({ asked: { places: [], shared: [] } }));
vi.mock('../../js/core/data/firebase-config.js', () => ({ functions: {}, httpsCallable: () => async () => ({ data: { results: asked.places } }) }));

vi.mock('../../js/core/data/shared-gyms-data.js', async (orig) => ({ ...(await orig()), helpsFillLists: () => true, sharedGymsNear: async () => asked.shared, sharedMachinesAt: async () => [{ id: 'm1' }, { id: 'm2' }] }));

const { gymMap, pinchToZoom } = await import('../../js/core/ui/gym-map.js');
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
        expect(onMove).toHaveBeenCalledWith({ latitude: 3, longitude: 4, close: true });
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

describe('putting the pin on a gym', () => {
    const open = (over) => openPlacePicker({ id: 'x', title: 'Add a gym', footerHTML: '', ...over });

    it('starts where the phone is, and follows the map from there', async () => {
        phone = { latitude: 10, longitude: 20, accuracy: 30 };
        open();
        expect(await placeFound()).toMatchObject(phone);
        says({ map: 'moved', latitude: 10, longitude: 20, span: 0.004 }); // its own move arriving
        expect(pickedPlace().accuracy).toBe(30);
        says({ map: 'moved', latitude: 10.01, longitude: 20, span: 0.004 });
        expect(pickedPlace()).toEqual({ latitude: 10.01, longitude: 20 });
    });

    it('a map moved from far out is no place to save', async () => {
        open();
        await placeFound();
        says({ map: 'moved', latitude: 40, longitude: -98, span: 30 });
        expect(pickedPlace()).toBeNull();
    });

    it('goes to an address', async () => {
        asked.places = [{ lat: '30.5', lon: '-97.5', display_name: '1 <b>Main</b> St, Austin, Texas' }];
        const { body } = open();
        body.querySelector('input').value = 'main st';
        body.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
        await vi.waitFor(() => expect(body.querySelector('[data-place]')).toBeTruthy());
        expect(body.querySelector('[data-place] b')).toBeNull();
        body.querySelector('[data-place]').click();
        expect(pickedPlace()).toEqual({ latitude: 30.5, longitude: -97.5 });
    });

    it('a gym that has a pin keeps it until the map moves', () => {
        phone = { latitude: 10, longitude: 20, accuracy: 30 };
        open({ at: { latitude: 5, longitude: 6 } });
        expect(pickedPlace()).toEqual({ latitude: 5, longitude: 6 });
    });
});

describe('finding a gym', () => {
    const iron = { id: 'I1', name: 'Iron House', address: '1 Main St, Austin, TX', latitude: 30.5, longitude: -97.5 };
    const list = { id: 'g1', name: 'Iron House Gym', latitude: 30.5001, longitude: -97.5 };
    let onGym;
    const search = async (places = [iron]) => {
        onGym = vi.fn();
        const { body } = openPlacePicker({ id: 'x', title: 'Add a gym', footerHTML: '', onGym });
        says({ map: 'here' });
        says({ map: 'ready' });
        const sent = vi.spyOn(frame().contentWindow, 'postMessage');
        body.querySelector('input').value = 'iron house';
        body.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
        const ask = sent.mock.calls.map(([m]) => m).find((m) => m.map === 'find');
        expect(ask.query).toBe('iron house');
        says({ map: 'found', n: ask.n, places });
        await vi.waitFor(() => expect(body.querySelector('[data-place]')).toBeTruthy());
        await new Promise((r) => { setTimeout(r, 20); });
        return body;
    };
    beforeEach(() => { asked.places = []; asked.shared = []; });

    it('picked by name: never gives its position to save, only its id', async () => {
        (await search()).querySelector('[data-place]').click();
        expect(pickedPlace()).toBeNull();
        expect(pickedGym()).toMatchObject({ placeId: 'I1', listed: null });
        expect(onGym).toHaveBeenLastCalledWith(pickedGym(), 'iron house');
        expect(pickedHTML(pickedGym())).toContain('Nobody has listed');
        expect(await phoneAt(iron)).toBeNull();
    });

    it('the phone there gives the position; the phone at home doesn’t', async () => {
        phone = { latitude: 30.5005, longitude: -97.5, accuracy: 20 };
        await search();
        expect(await phoneAt(iron)).toMatchObject(phone);
        expect(await phoneAt({ latitude: 31, longitude: -97.5 })).toBeNull();
    });

    it('a small move keeps the gym and saves the pin, a long one lets it go', async () => {
        (await search()).querySelector('[data-place]').click();
        says({ map: 'moved', latitude: 39.5, longitude: -98.35, span: 45 }); // where it was, said late
        expect(pickedGym()).toBeTruthy();
        says({ map: 'moved', latitude: 30.501, longitude: -97.5, span: 0.004 });
        expect(pickedGym().placeId).toBe('I1');
        expect(pickedPlace()).toEqual({ latitude: 30.501, longitude: -97.5 });
        says({ map: 'moved', latitude: 30.52, longitude: -97.5, span: 0.004 });
        expect(pickedGym()).toBeNull();
        expect(onGym).toHaveBeenLastCalledWith(null, '');
    });

    it('one on the shared list says so', async () => {
        asked.shared = [list];
        const body = await search();
        expect(body.querySelector('[data-place]').textContent).toContain('2 machines listed');
        body.querySelector('[data-place]').click();
        expect(pickedGym().listed.id).toBe('g1');
        expect(pickedPlace()).toBeNull();
    });

    it('gyms with that name, then places; a town typed in full leads', () => {
        const town = (name, lat) => ({ display_name: `${name}, Texas`, lat, lon: '-97.5' });
        const other = { ...iron, id: 'I2', name: 'Spin Studio', latitude: 31 };
        const names = (q, gyms, places) => searchRows(q, gyms, places).map((r) => r.id || r.text);
        expect(names('iron house', [other, iron], [town('Ironwood', '32')])).toEqual(['I1', 'Ironwood, Texas']);
        expect(names('iron', [iron], [town('Iron', '32')])).toEqual(['Iron, Texas', 'I1']);
        expect(names('iron house', [iron], [town('Iron House', '30.5')])).toEqual(['I1']); // the same place on the other map
        expect(names('cycling', [other], [])).toEqual(['I2']);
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

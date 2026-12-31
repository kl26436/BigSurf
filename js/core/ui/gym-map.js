// A gym on Apple's map, in a frame (clip/map/index.html says why). Two uses: the
// picture on a gym's page, which only zooms, and a big one to put the pin on a gym.
// The app asks the frame to show a place; the frame says where the middle is.
// The picture gets no touches itself, or the page couldn't scroll past it: pinchToZoom()
// reads two fingers on it here and asks the frame for a closer or wider view.

import { phoneApp, WEBSITE } from '../utils/phone-app.js';

const WAIT_MS = 12000;
const SEARCH_MS = 6000;

/** Further out than this, the pin isn't on a building, so it's not a place to save. */
const CLOSE_ENOUGH = 0.05;

/**
 * @param {HTMLElement} host - gets `map-frame--on` once there's a map to see
 * @param {{latitude?, longitude?, place?, address?, span?, radius?, still?, pin?, fixed?, gyms?, gymsOnly?}} at - span in degrees; radius in meters ·
 *   place: Apple's id for it, enough without a position · address: say the street address too ·
 *   pin: false hides the one in the middle · fixed: { latitude, longitude }, a pin that stays there while the map moves ·
 *   gyms: to mark, [{ id, name, latitude, longitude, count, on, mine, other }], mine: their own · other: Apple's, not on the shared list · gymsOnly: no shops
 * @param {{onMove?: Function, onFail?: Function, onTap?: Function, onPlace?: Function, onReady?: Function}} [on] - onMove gets { latitude, longitude, span, close } ·
 *   onTap a marked gym's id · onPlace { address, latitude, longitude }, Apple's words: to show, never to save
 * @returns {{show: Function, find: Function, remove: Function}}
 */
export function gymMap(host, at, { onMove = () => {}, onFail = () => {}, onTap = () => {}, onPlace = () => {}, onReady = () => {} } = {}) {
    const home = phoneApp() ? WEBSITE : window.location.origin;
    const frame = document.createElement('iframe');
    frame.className = 'map-frame';
    frame.title = 'Map';
    if (at.still) {
        frame.tabIndex = -1; // a picture: taps and scrolling belong to the page under it
        frame.setAttribute('aria-hidden', 'true');
    }
    let up = false;
    let next = at;
    let gone = false;
    let asked = 0;
    const answers = new Map(); // search number → what to do with its answer
    const send = (what) => frame.contentWindow?.postMessage({ map: 'show', ...what }, home);
    const end = () => { window.removeEventListener('message', hear); clearTimeout(late); };
    const fail = (why) => {
        if (gone) return;
        gone = true;
        console.error('❌ Map:', why);
        end();
        frame.remove();
        host.classList.remove('map-frame--on');
        onFail();
    };
    function hear(e) {
        if (e.source !== frame.contentWindow || e.origin !== home) return;
        const { map, latitude, longitude, span, why, n, places, id, address } = e.data || {};
        if (map === 'here') { up = true; send(next); }
        else if (map === 'ready') { clearTimeout(late); host.classList.add('map-frame--on'); onReady(); }
        else if (map === 'failed') fail(why);
        else if (map === 'found') answers.get(n)?.(Array.isArray(places) ? places : null);
        else if (map === 'tapped') onTap(id);
        else if (map === 'place') onPlace({ address: String(address || ''), latitude, longitude });
        else if (map === 'moved' && Number.isFinite(latitude) && Number.isFinite(longitude)) onMove({ latitude, longitude, span, close: span < CLOSE_ENOUGH });
    }
    const late = setTimeout(() => fail('took too long'), WAIT_MS);
    window.addEventListener('message', hear);
    frame.src = `${home}/clip/map/`;
    host.append(frame);
    return {
        /** Go somewhere else, or change how it looks. */
        show(what) {
            next = { ...next, ...what };
            if (up && !gone) send(what);
        },
        /**
         * Gyms with this name, the near ones first. here: only what's on the map now. Apple's: to show, only the id may be saved.
         * @returns {Promise<Array<{id, name, address, latitude, longitude}>|null>} null: no answer
         */
        find(query, { here = false } = {}) {
            if (!up || gone) return Promise.resolve(null);
            const n = ++asked;
            return new Promise((resolve) => {
                const done = (found) => { clearTimeout(giveUp); answers.delete(n); resolve(found); };
                const giveUp = setTimeout(() => done(null), SEARCH_MS);
                answers.set(n, done);
                frame.contentWindow?.postMessage({ map: 'find', query, here, n }, home);
            });
        },
        remove() { gone = true; end(); frame.remove(); },
    };
}

/**
 * Where Apple has a gym now. To compare with, never to save.
 * @param {string} place - Apple's id for it
 * @returns {Promise<{latitude, longitude}|null>} null: no answer
 */
export function whereIs(place) {
    if (navigator.onLine === false) return Promise.resolve(null);
    return new Promise((resolve) => {
        const host = document.createElement('div');
        host.className = 'hidden';
        document.body.append(host);
        const done = (where) => { map.remove(); host.remove(); resolve(where); };
        const map = gymMap(host, { place, still: true }, {
            onPlace: ({ latitude, longitude }) => done(Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null),
            onFail: () => done(null),
        });
    });
}

/** As close and as far as the picture goes, in degrees. Further out the frame hides the pin. */
const CLOSEST = 0.0008;
const WIDEST = 0.09;

/**
 * Two fingers on the picture zoom it around the pin. One finger still scrolls the page.
 * @param {HTMLElement} host - the picture's box
 * @param {{show: Function}} map - from gymMap()
 * @param {{latitude, longitude, span}} at - what it shows now
 */
export function pinchToZoom(host, map, { latitude, longitude, span }) {
    let from = null; // the fingers' distance and the span when they landed
    let asked = false;
    const apart = ([a, b]) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    const mine = (e) => { if (e.cancelable) e.preventDefault(); e.stopPropagation(); };
    const start = (e) => {
        from = e.touches.length === 2 ? { apart: apart(e.touches) || 1, span } : null;
        if (from) mine(e);
    };
    host.addEventListener('touchstart', start, { passive: false });
    host.addEventListener('touchmove', (e) => {
        if (!from || e.touches.length !== 2) return;
        mine(e);
        span = Math.min(WIDEST, Math.max(CLOSEST, (from.span * from.apart) / (apart(e.touches) || 1)));
        if (asked) return;
        asked = true;
        requestAnimationFrame(() => { asked = false; map.show({ latitude, longitude, span, still: true }); });
    }, { passive: false });
    for (const by of ['touchend', 'touchcancel']) host.addEventListener(by, start, { passive: false });
}

// A gym on Apple's map, in a frame (clip/map/index.html says why). Two uses: the
// picture on a gym's page, which only zooms, and a big one to put the pin on a gym.
// The app asks the frame to show a place; the frame says where the middle is.
// The picture gets no touches itself, or the page couldn't scroll past it: pinchToZoom()
// reads two fingers on it here and asks the frame for a closer or wider view.

import { phoneApp, WEBSITE } from '../utils/phone-app.js';

const WAIT_MS = 12000;

/** Further out than this, the pin isn't on a building, so it's not a place to save. */
const CLOSE_ENOUGH = 0.05;

/**
 * @param {HTMLElement} host - gets `map-frame--on` once there's a map to see
 * @param {{latitude, longitude, span?, radius?, still?}} at - span in degrees; radius in meters
 * @param {{onMove?: Function, onFail?: Function}} [on] - onMove gets { latitude, longitude, close }
 * @returns {{show: Function, remove: Function}}
 */
export function gymMap(host, at, { onMove = () => {}, onFail = () => {} } = {}) {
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
        const { map, latitude, longitude, span, why } = e.data || {};
        if (map === 'here') { up = true; send(next); }
        else if (map === 'ready') { clearTimeout(late); host.classList.add('map-frame--on'); }
        else if (map === 'failed') fail(why);
        else if (map === 'moved' && Number.isFinite(latitude) && Number.isFinite(longitude)) onMove({ latitude, longitude, close: span < CLOSE_ENOUGH });
    }
    const late = setTimeout(() => fail('took too long'), WAIT_MS);
    window.addEventListener('message', hear);
    frame.src = `${home}/clip/map/`;
    host.append(frame);
    return {
        /** Go somewhere else, or change how it looks. */
        show(what) {
            next = { ...next, ...what };
            if (up) send(what);
        },
        remove() { gone = true; end(); frame.remove(); },
    };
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

// Putting a gym on the map: one sheet for adding a gym and for moving its pin.
// The pin stays in the middle and the map moves under it. The sheet starts where
// the phone is, and the search goes to an address or a town.
//
// Adding a gym also finds gyms by name (Apple) and marks the ones on Big Surf's
// shared list. Apple's terms: what it finds may be shown beside its map, but only
// a place's id may be saved. So a gym picked from its search has no position of
// ours until the person moves the pin or their phone is there.

import { gymMap } from './gym-map.js';
import { openSheet } from './sheet.js';
import { listedAround, listedAs } from './shared-gym-ui.js';
import { escapeHtml, showNotification } from './ui-helpers.js';
import { functions, httpsCallable } from '../data/firebase-config.js';
import { helpsFillLists } from '../data/shared-gyms-data.js';
import { calculateDistance, geoErrorText, getCurrentPosition, getLastGeoError } from '../features/location-service.js';
import { Config } from '../utils/config.js';

const STILL_IT = 300;  // meters the pin can be moved and still be on the gym they picked
const LOOK_AGAIN = 1000; // meters the map moves before shared gyms are looked up again

let map = null;
let spot = null;     // the place to save: exact, or as the phone gave it (with accuracy)
let gym = null;      // the gym they picked: { listed } from the shared list, or { placeId } from Apple's search
let phone = null;    // where the phone is
let finding = null;  // the phone looking for itself
let moved = false;   // they moved the map, so a late answer from the phone doesn't
let satellite = false;

const metres = (a, b) => calculateDistance(a.latitude, a.longitude, b.latitude, b.longitude);

/** Where the pin is, or null when it isn't on anything yet. */
export const pickedPlace = () => spot;

/** The gym they picked on the map or from the search: { listed, placeId, name, latitude, longitude } or null. */
export const pickedGym = () => gym;

/** The phone's own position, when it's still looking or there's no map. */
export async function placeFound() {
    await finding;
    return spot;
}

/** The phone's own position if it's at this gym now. That one is ours to save. */
export async function phoneAt(place) {
    await finding;
    return phone && phone.accuracy <= Config.GPS_CONFIDENT_MATCH_METERS && metres(phone, place) <= STILL_IT ? phone : null;
}

const near = (a, b) => a && Math.abs(a.latitude - b.latitude) < 0.00005 && Math.abs(a.longitude - b.longitude) < 0.00005;

const words = (s) => String(s).toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);

/** Gyms named like what they typed first, then addresses and towns, but a town they typed in full leads. Other gyms only when there's nothing else. */
export function searchRows(query, gyms, places) {
    const typed = words(query);
    const named = gyms.filter((g) => { const n = words(g.name).join(' '); return typed.some((w) => n.includes(w)); });
    const elsewhere = places.map((p) => ({ latitude: Number(p.lat), longitude: Number(p.lon), text: String(p.display_name) }))
        .filter((p) => !named.some((g) => metres(g, p) < 150)); // the same gym, on the other map
    const whole = (p) => words(p.text.split(',')[0]).join(' ') === typed.join(' ');
    const rows = [...elsewhere.filter(whole).slice(0, 1), ...named.slice(0, 4), ...elsewhere.filter((p) => !whole(p)).slice(0, 2)];
    return rows.length ? rows : gyms.slice(0, 4);
}

const machines = (n) => `${n} machine${n === 1 ? '' : 's'} listed`;

const rowHTML = (r, i) => {
    const [title, ...rest] = r.text ? r.text.split(', ') : [r.name, r.address];
    return `<button type="button" class="row-card row-card--flat" data-place="${i}"><span class="row-card__content"><span class="row-card__title">${escapeHtml(title)}</span><span class="row-card__subtitle">${escapeHtml(rest.join(', '))}</span>${r.listed?.count ? `<span class="place-map__listed">${machines(r.listed.count)}</span>` : ''}</span></button>`;
};

/** What the sheet says about the gym they picked. */
export const pickedHTML = (g) => `
    <div class="place-gym">
        <p class="place-gym__name">${escapeHtml(g.name)}</p>
        ${g.address ? `<p class="place-gym__where">${escapeHtml(g.address)}</p>` : ''}
        ${g.listed?.count ? `<p class="place-map__listed">${machines(g.listed.count)} by people who train here</p>` : ''}
        ${g.listed === null && helpsFillLists() ? '<p class="place-gym__where">Nobody has listed its machines yet.</p>' : ''}
    </div>`;

/**
 * @param {{id: string, title: string, footerHTML: string, at?: object, near?: object, place?: string, onGym?: Function}} options
 *   at - where the pin is now; without it the phone is asked. near - a gym to start at when the phone can't say.
 *   place - Apple's id for a gym that has no position yet. onGym - finds gyms too, and is told which one they
 *   picked (or null) and what they searched for.
 */
export function openPlacePicker({ id, title, footerHTML, at = null, near: start = null, place = null, onGym = null }) {
    map?.remove();
    spot = at;
    gym = null;
    phone = null;
    moved = false;
    satellite = false;
    const placeholder = onGym ? 'Search a gym, an address or a town…' : 'Search an address or a town…';
    const sheet = openSheet({
        id, title, size: 'full', className: 'place-sheet', footerHTML,
        bodyHTML: `
            <div class="place-map" id="place-map">
                <p class="place-map__none"></p>
                <form class="field-search place-map__search">
                    <i class="fas fa-search" aria-hidden="true"></i>
                    <input type="search" enterkeyhint="search" placeholder="${placeholder}" aria-label="${placeholder.slice(0, -1)}" autocomplete="off"${onGym ? ' autocapitalize="words"' : ''}>
                </form>
                <div class="place-map__results" role="status"></div>
                <div class="place-map__tools">
                    <button type="button" class="btn-icon btn-icon--filled" data-do="satellite" aria-label="Satellite picture" aria-pressed="false"><i class="fas fa-layer-group" aria-hidden="true"></i></button>
                    <button type="button" class="btn-icon btn-icon--filled" data-do="here" aria-label="Go to where I am"><i class="fas fa-crosshairs" aria-hidden="true"></i></button>
                </div>
            </div>`,
        onClose: () => { map?.remove(); map = null; },
    });
    // A search takes the footer's room while the keyboard is up. The gym's name is
    // typed in that footer, and hiding it closed the keyboard at once.
    sheet.el.addEventListener('focusin', (e) => sheet.el.classList.toggle('sheet--keep-footer', !!e.target.closest('.sheet__footer')));
    const box = sheet.body.querySelector('.place-map');
    const results = box.querySelector('.place-map__results');
    const input = box.querySelector('input');

    const first = at || start || { latitude: 39.5, longitude: -98.35, span: 45 }; // the whole country
    let shown = place ? null : first;
    let left = null;        // where the map was before our own move: it can say so once more on its way
    let listed = [];        // shared gyms marked on the map
    let lookedAt = null;    // where they were looked up
    const go = (to, more = {}) => { left = shown; shown = to; map?.show({ latitude: to.latitude, longitude: to.longitude, span: to.span || 0.004, ...more }); lookAround(to); };
    const mark = () => map?.show({ gyms: listed.map((g) => ({ id: g.id, name: g.name, latitude: g.latitude, longitude: g.longitude, count: g.count, on: g.id === gym?.listed?.id })), pin: !gym?.listed });

    async function lookAround(around) {
        if (!onGym || around.span > 1 || (lookedAt && metres(lookedAt, around) < LOOK_AGAIN)) return;
        lookedAt = around;
        const found = await listedAround(around);
        if (lookedAt !== around || !document.contains(box)) return;
        // The one they picked stays, however far they look.
        listed = [...found, ...(gym?.listed && !found.some((g) => g.id === gym.listed.id) ? [gym.listed] : [])];
        if (listed.length) mark();
    }
    function pick(it) {
        gym = it;
        spot = null;
        moved = true;
        if (it.listed && !listed.some((g) => g.id === it.listed.id)) listed = [...listed, it.listed];
        go({ latitude: it.latitude, longitude: it.longitude });
        mark();
        onGym(it, input.value.trim());
    }
    function unpick() {
        if (!gym) return;
        gym = null;
        mark();
        onGym(null, '');
    }

    map = gymMap(box, place ? { place, span: 0.004 } : { latitude: first.latitude, longitude: first.longitude, span: first.span || 0.004 }, {
        onPlace: (to) => { shown = shown || to; },
        onMove(to) {
            if (near(shown, to)) { left = null; return; } // our own move arriving
            if (near(left, to)) return;
            moved = true;
            shown = to;
            if (gym && metres(gym, to) > STILL_IT) unpick();
            spot = to.close && !gym?.listed ? { latitude: to.latitude, longitude: to.longitude } : null;
            if (to.close) lookAround(to);
        },
        onTap(gymId) {
            const it = listed.find((g) => g.id === gymId);
            if (it && gym?.listed?.id !== gymId) pick({ listed: it, name: it.name, address: it.town, latitude: it.latitude, longitude: it.longitude });
        },
        onFail() {
            box.classList.add('place-map--none');
            box.querySelector('.place-map__none').textContent = at
                ? "The map didn't load. At the gym now? Tap the crosshairs, then save."
                : "The map didn't load. You can still add the gym.";
        },
    });
    if (!place) lookAround(first);

    async function goWhereIAm(asked) {
        const found = await getCurrentPosition();
        if (!document.contains(box)) return;
        if (!found) {
            if (asked) showNotification(geoErrorText(getLastGeoError()?.label), 'warning');
            return;
        }
        phone = found;
        if (moved && !asked) return;
        moved = false;
        unpick();
        spot = found;
        go(found);
        if (asked && box.classList.contains('place-map--none')) showNotification('Found you', 'success');
    }
    finding = at || place ? null : goWhereIAm(false);

    box.querySelector('[data-do="here"]').addEventListener('click', () => { finding = goWhereIAm(true); });
    box.querySelector('[data-do="satellite"]').addEventListener('click', (e) => {
        satellite = !satellite;
        e.currentTarget.setAttribute('aria-pressed', String(satellite));
        map?.show({ satellite });
    });

    let rows = [];
    const say = (text) => { results.innerHTML = `<div class="place-map__say">${text}</div>`; };
    const showRows = () => { results.innerHTML = rows.map(rowHTML).join(''); };
    input.addEventListener('input', () => { if (!input.value) results.innerHTML = ''; });
    box.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const query = input.value.trim();
        if (!query) return;
        say('Searching…');
        const [gyms, places] = await Promise.all([
            onGym ? map?.find(query) : [],
            httpsCallable(functions, 'geocodeAddress')({ query }).then(({ data }) => (Array.isArray(data?.results) ? data.results : []))
                .catch((error) => { console.error('❌ Address search failed:', error); return null; }),
        ]);
        if (input.value.trim() !== query || !document.contains(box)) return;
        rows = searchRows(query, gyms || [], places || []);
        if (!rows.length) {
            say(!places && !gyms?.length ? "Search didn't work. Try again." : `${onGym ? 'Nothing found' : 'No address matches'}. Try the street and the town.`);
            return;
        }
        showRows();
        // Which of them are on the shared list, once that's known.
        const these = rows;
        await Promise.all(these.map(async (r) => { if (r.id) r.listed = await listedAs(r); }));
        if (rows === these && results.children.length && these.some((r) => r.listed)) showRows();
    });
    results.addEventListener('click', (e) => {
        const it = rows[e.target.closest('[data-place]')?.dataset.place];
        if (!it) return;
        results.innerHTML = '';
        input.blur();
        if (it.id) {
            pick({ listed: it.listed, placeId: it.id, name: it.name, address: it.address, latitude: it.latitude, longitude: it.longitude });
            return;
        }
        unpick();
        moved = true;
        spot = { latitude: it.latitude, longitude: it.longitude };
        go(spot);
    });
    return sheet;
}

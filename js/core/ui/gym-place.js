// Putting a gym on the map: one sheet for adding a gym and for moving its pin.
// The pin stays in the middle and the map moves under it. The sheet starts where
// the phone is, and the search goes to an address or a town.

import { gymMap } from './gym-map.js';
import { openSheet } from './sheet.js';
import { escapeHtml, showNotification } from './ui-helpers.js';
import { functions, httpsCallable } from '../data/firebase-config.js';
import { geoErrorText, getCurrentPosition, getLastGeoError } from '../features/location-service.js';

let map = null;
let spot = null;     // the place to save: exact, or as the phone gave it (with accuracy)
let finding = null;  // the phone looking for itself
let moved = false;   // they moved the map, so a late answer from the phone doesn't
let satellite = false;

/** Where the pin is, or null when it isn't on anything yet. */
export const pickedPlace = () => spot;

/** The phone's own position, when it's still looking or there's no map. */
export async function placeFound() {
    await finding;
    return spot;
}

const near = (a, b) => a && Math.abs(a.latitude - b.latitude) < 0.00005 && Math.abs(a.longitude - b.longitude) < 0.00005;

/**
 * @param {{id: string, title: string, footerHTML: string, at?: object, near?: object}} options
 *   at - where the pin is now; without it the phone is asked. near - a gym to start at when the phone can't say.
 */
export function openPlacePicker({ id, title, footerHTML, at = null, near: start = null }) {
    map?.remove();
    spot = at;
    moved = false;
    satellite = false;
    const sheet = openSheet({
        id, title, size: 'full', className: 'place-sheet', footerHTML,
        bodyHTML: `
            <div class="place-map" id="place-map">
                <p class="place-map__none"></p>
                <form class="field-search place-map__search">
                    <i class="fas fa-search" aria-hidden="true"></i>
                    <input type="search" enterkeyhint="search" placeholder="Search an address or a town…" aria-label="Search an address or a town" autocomplete="off">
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
    let shown = first;
    const go = (to) => { shown = to; map?.show({ latitude: to.latitude, longitude: to.longitude, span: to.span || 0.004 }); };
    map = gymMap(box, { latitude: first.latitude, longitude: first.longitude, span: first.span || 0.004 }, {
        onMove(to) {
            if (near(shown, to)) return; // our own move arriving
            moved = true;
            shown = to;
            spot = to.close ? { latitude: to.latitude, longitude: to.longitude } : null;
        },
        onFail() {
            box.classList.add('place-map--none');
            box.querySelector('.place-map__none').textContent = at
                ? "The map didn't load. At the gym now? Tap the crosshairs, then save."
                : "The map didn't load. You can still add the gym.";
        },
    });

    async function goWhereIAm(asked) {
        const found = await getCurrentPosition();
        if (!document.contains(box)) return;
        if (!found) {
            if (asked) showNotification(geoErrorText(getLastGeoError()?.label), 'warning');
            return;
        }
        if (moved && !asked) return;
        moved = false;
        spot = found;
        go(found);
        if (asked && box.classList.contains('place-map--none')) showNotification('Found you', 'success');
    }
    finding = at ? null : goWhereIAm(false);

    box.querySelector('[data-do="here"]').addEventListener('click', () => { finding = goWhereIAm(true); });
    box.querySelector('[data-do="satellite"]').addEventListener('click', (e) => {
        satellite = !satellite;
        e.currentTarget.setAttribute('aria-pressed', String(satellite));
        map?.show({ satellite });
    });
    input.addEventListener('input', () => { if (!input.value) results.innerHTML = ''; });
    let places = [];
    box.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const query = input.value.trim();
        if (!query) return;
        results.innerHTML = '<div class="place-map__say">Searching…</div>';
        try {
            const { data } = await httpsCallable(functions, 'geocodeAddress')({ query });
            if (input.value.trim() !== query) return;
            places = Array.isArray(data?.results) ? data.results : [];
            results.innerHTML = places.map((p, i) => {
                const [name, ...rest] = String(p.display_name).split(', ');
                return `<button type="button" class="row-card row-card--flat" data-place="${i}"><span class="row-card__content"><span class="row-card__title">${escapeHtml(name)}</span><span class="row-card__subtitle">${escapeHtml(rest.join(', '))}</span></span></button>`;
            }).join('') || '<div class="place-map__say">No address matches. Try the street and the town.</div>';
        } catch (error) {
            console.error('❌ Address search failed:', error);
            results.innerHTML = '<div class="place-map__say">Search didn\'t work. Try again.</div>';
        }
    });
    results.addEventListener('click', (e) => {
        const place = places[e.target.closest('[data-place]')?.dataset.place];
        if (!place) return;
        results.innerHTML = '';
        input.blur();
        moved = true;
        spot = { latitude: Number(place.lat), longitude: Number(place.lon) };
        go(spot);
    });
    return sheet;
}

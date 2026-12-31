// A gym on the big map: finding and adding one on the Gyms page, and a sheet for looking at one and moving its pin.
//
// Moving the map never moves a pin. Adding a gym starts by looking: the map shows
// your own gyms, the ones on Big Surf's shared list and the ones Apple knows, and a
// tap picks one.
// Only "It's not on the map" or "Move the pin" brings a pin that sits in the middle
// while the map moves under it, and it stays only when they press the button for it.
//
// Apple's terms: what it finds may be shown beside its map, but only a place's id
// may be saved. So a gym picked from Apple's has no position of ours until the
// phone is there or the person puts the pin on it.

import { gymMap } from './gym-map.js';
import { openSheet } from './sheet.js';
import { listedAround, listedAs, listedByPlace, sameListed } from './shared-gym-ui.js';
import { escapeHtml, showNotification } from './ui-helpers.js';
import { functions, httpsCallable } from '../data/firebase-config.js';
import { helpsFillLists } from '../data/shared-gyms-data.js';
import { hasPlace } from '../features/shared-gyms.js';
import { clearlyAt } from '../features/gym-ask.js';
import { calculateDistance, geoErrorText, getCurrentPosition, getLastGeoError } from '../features/location-service.js';
import { Config } from '../utils/config.js';

const AT_IT = 300;       // meters the phone can be from a gym's place on the map and still be at it
const LOOK_AGAIN = 1000; // meters the map moves before shared gyms are looked up again
const REST_MS = 400;     // the map has stopped moving
const AREA = 0.02;       // degrees: about 2 km, a few gyms in most towns
const DOOR = 0.004;      // degrees: close enough to see buildings
const TOO_WIDE = 0.4;    // degrees: further out, the gyms on it would be a random few
const FAR = 100000;      // meters: another town

let map = null;
let step = 'look';   // look · gym (picked one) · place (the pin follows the map) · spot (the pin is down)
let spot = null;     // the place to save: exact, or as the phone gave it (with accuracy)
let gym = null;      // the gym they picked: { listed } from the shared list, or { placeId } from Apple's
let phone = null;    // where the phone is
let finding = null;  // the phone looking for itself

const metres = (a, b) => calculateDistance(a.latitude, a.longitude, b.latitude, b.longitude);

/** Where the pin is, or null when there's none to save. */
export const pickedPlace = () => (step === 'place' || step === 'spot' ? spot : null);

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
    return phone && phone.accuracy <= Config.GPS_CONFIDENT_MATCH_METERS && metres(phone, place) <= AT_IT ? phone : null;
}

const near = (a, b) => a && Math.abs(a.latitude - b.latitude) < 0.00005 && Math.abs(a.longitude - b.longitude) < 0.00005;

const words = (s) => String(s).toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);

/** What OpenStreetMap calls a business. Those come from Apple's search, which knows which are near. */
const BUSINESS = new Set(['leisure', 'shop', 'amenity', 'sport', 'club', 'office', 'tourism', 'craft', 'healthcare']);

/**
 * Gyms named like what they typed first, then addresses and towns, but a town they typed in full leads.
 * Other gyms only when there's nothing else.
 * @param {string} query
 * @param {Array|null} gyms - Apple's, near ones first; null: it didn't answer
 * @param {Array} places - OpenStreetMap's, from anywhere in the world
 * @param {{latitude, longitude}|null} [from] - where the map is: near places go first
 */
export function searchRows(query, gyms, places, from = null) {
    const typed = words(query);
    const has = (name) => { const n = words(name).join(' '); return typed.some((w) => n.includes(w)); };
    const named = (gyms || []).filter((g) => has(g.name));
    const isNear = (p) => !!from && metres(from, p) < FAR;
    const elsewhere = places
        .map((p) => ({ latitude: Number(p.lat), longitude: Number(p.lon), text: String(p.display_name), business: BUSINESS.has(p.class) }))
        .filter((p) => !(p.business && gyms && has(p.text.split(',')[0]))) // a gym with that name, maybe on the other side of the world
        .filter((p) => !named.some((g) => metres(g, p) < 150)) // the same gym, on the other map
        .sort((a, b) => isNear(b) - isNear(a));
    const whole = (p) => !p.business && words(p.text.split(',')[0]).join(' ') === typed.join(' ');
    const rows = [...elsewhere.filter(whole).slice(0, 1), ...named.slice(0, 4), ...elsewhere.filter((p) => !whole(p)).slice(0, 2)];
    return rows.length ? rows : (gyms || []).slice(0, 4);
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
 * @param {object} options
 * @param {(step: string, about: {gym: object|null, searched: string, failed: boolean}) => string} options.footer - what's under the
 *   map at each step. A button with data-step goes to that step.
 * @param {boolean} [options.add] - adding a gym: shows and finds gyms, and one can be picked
 * @param {string} [options.start] - the first step
 * @param {object} [options.at] - where the pin is now; without it the phone is asked
 * @param {object} [options.near] - a gym to start at when the phone can't say
 * @param {string} [options.place] - Apple's id for a gym that has no position yet
 */
export function openPlacePicker({ id, title, ...options }) {
    let close = () => {};
    const sheet = openSheet({ id, title, size: 'full', className: 'place-sheet', footerHTML: ' ', bodyHTML: '<div class="place-map" id="place-map"></div>', onClose: () => close() });
    // A search takes the footer's room while the keyboard is up. The gym's name is
    // typed in that footer, and hiding it closed the keyboard at once.
    sheet.el.addEventListener('focusin', (e) => sheet.el.classList.toggle('sheet--keep-footer', !!e.target.closest('.sheet__footer')));
    close = placeMap({ el: sheet.el, box: sheet.body.querySelector('.place-map'), setFooter: sheet.setFooter }, options).remove;
    return sheet;
}

/**
 * The map itself, in a sheet or on a page.
 * @param {{el: HTMLElement, box: HTMLElement, setFooter: (html: string) => void}} surface - el holds both the map's box and what's under it
 * @param {object} options - as for openPlacePicker, and:
 * @param {() => Array<{id, name, count, latitude?, longitude?, placeId?, sharedGymId?}>} [options.mine] - their own gyms, to mark in white
 * @param {(id: string) => void} [options.onMine] - one of them was picked
 * @param {boolean} [options.locate] - false: the phone is only asked when they tap for it
 * @param {boolean} [options.still] - the phone's answer doesn't move the map
 * @param {boolean} [options.nearest] - they say they're at a gym now: the one they're clearly at is picked, for them to confirm
 * @param {boolean} [options.stays] - on a page: without a map it still starts by looking, at the list under it
 * @returns {{back: Function, mark: Function, view: Function, isOn: Function, remove: Function}} back: to looking, as it was left · view: what the map shows
 */
export function placeMap({ el, box, setFooter }, { footer, add = false, start = 'look', at = null, near: around = null, place = null, mine = () => [], onMine = () => {}, locate = true, stays = false, still = false, nearest = false }) {
    map?.remove();
    step = start;
    spot = at;
    gym = null;
    phone = null;
    let moved = still;     // they moved the map, so a late answer from the phone doesn't
    let satellite = false;
    let failed = false;
    const placeholder = add ? 'Search a gym, an address or a town…' : 'Search an address or a town…';
    setFooter(footer(step, { gym, searched: '', failed }));
    box.innerHTML = `
                <p class="place-map__none"></p>
                <form class="field-search place-map__search">
                    <i class="fas fa-search" aria-hidden="true"></i>
                    <input type="search" enterkeyhint="search" placeholder="${placeholder}" aria-label="${placeholder.slice(0, -1)}" autocomplete="off"${add ? ' autocapitalize="words"' : ''}>
                </form>
                <div class="place-map__results" role="status"></div>
                <div class="place-map__tools">
                    <button type="button" class="btn-icon btn-icon--filled" data-do="satellite" aria-label="Satellite picture" aria-pressed="false"><i class="fas fa-layer-group" aria-hidden="true"></i></button>
                    <button type="button" class="btn-icon btn-icon--filled" data-do="here" aria-label="Go to where I am"><i class="fas fa-crosshairs" aria-hidden="true"></i></button>
                </div>`;
    const results = box.querySelector('.place-map__results');
    const input = box.querySelector('input');
    const here = () => document.contains(box) && map === own;

    const wide = !add ? DOOR : nearest ? AREA / 2 : AREA;
    const first = at || around || { latitude: 39.5, longitude: -98.35, span: 45 }; // the whole country
    let shown = place ? null : { latitude: first.latitude, longitude: first.longitude, span: first.span || wide };
    let left = null;        // where the map was before our own move: it can say so once more on its way
    let listed = [];        // shared gyms around here
    let apples = [];        // gyms Apple knows, on the map now
    const byId = new Map(); // Apple's id → the shared gym with it, or null
    let lookedAt = null;    // where shared gyms were looked up
    let resting = null;
    let own = null;         // this one's map: another may have taken its place

    const go = (to, span = wide) => {
        left = shown;
        shown = { latitude: to.latitude, longitude: to.longitude, span };
        map?.show(shown);
        rested();
    };

    // ── Gyms on the map ──
    const isPicked = (g) => !!gym && ((!!g.id && g.id === gym.placeId) || (!!g.listed && g.listed.id === gym.listed?.id));
    /** Everything to mark: a shared gym once, with Apple's id and address when Apple knows it too. */
    function onMap() {
        const both = apples.map((a) => ({ ...a, listed: sameListed(a, listed) }));
        const alone = listed.filter((l) => hasPlace(l) && !both.some((b) => b.listed?.id === l.id)).map((l) => ({ id: null, name: l.name, address: l.town, latitude: l.latitude, longitude: l.longitude, listed: l }));
        const all = [...alone, ...both].map((g) => ({ ...g, mine: ownOf(g) }));
        if (gym && !all.some(isPicked)) all.push({ ...gym, id: gym.placeId });
        // Theirs where they put it, once. One without a place of its own is where Apple has it.
        const placed = mine().filter((m) => m.latitude && m.longitude);
        return [...placed.map((m) => ({ id: null, name: m.name, latitude: m.latitude, longitude: m.longitude, mine: m })),
            ...all.filter((g, i) => !g.mine || (!placed.some((m) => m.id === g.mine.id) && all.findIndex((o) => o.mine?.id === g.mine.id) === i))];
    }
    /** Which of their own gyms a place is, or null. */
    function ownOf(g) {
        const all = mine();
        const same = all.find((m) => (!!g.id && m.placeId === g.id) || (!!g.listed && m.sharedGymId === g.listed.id));
        if (same) return same;
        const close = sameListed(g, all.filter((m) => m.latitude && m.longitude).map(({ id, name, latitude, longitude }) => ({ id, name, latitude, longitude })));
        return (close && all.find((m) => m.id === close.id)) || null;
    }
    /** Where people put it, or where Apple has it while nobody has been there. */
    const placeOf = (g) => { const { latitude, longitude } = hasPlace(g.listed) ? g.listed : g; return { latitude, longitude }; };
    const markId = (g) => (g.mine ? `mine-${g.mine.id}` : g.listed ? `listed-${g.listed.id}` : g.id);
    function mark() {
        if (!add) return;
        const gyms = step === 'look' || step === 'gym' ? onMap() : [];
        map?.show({ gyms: gyms.map((g) => ({ id: markId(g), name: g.mine?.name || g.listed?.name || g.name, ...placeOf(g), count: (g.mine || g.listed)?.count || 0, on: isPicked(g), mine: !!g.mine, other: !g.listed && !g.mine })) });
    }
    /** The map has stopped somewhere: which gyms are there? */
    function rested() {
        clearTimeout(resting);
        if (add) resting = setTimeout(lookAround, REST_MS);
    }
    async function lookAround() {
        const spotNow = shown;
        if (!here() || !spotNow || spotNow.span > TOO_WIDE || step === 'place' || step === 'spot') return;
        const shared = lookedAt && metres(lookedAt, spotNow) < LOOK_AGAIN ? null : listedAround(spotNow);
        if (shared) lookedAt = spotNow;
        const [found, known] = await Promise.all([map?.find('gym', { here: true }), shared]);
        if (!here()) return;
        if (known && lookedAt === spotNow) listed = known;
        if (found && shown === spotNow) apples = found;
        // Shared by Apple's id only: those have no position to be found near.
        const fresh = (found || []).filter((a) => !byId.has(a.id));
        if (fresh.length) {
            const more = await listedByPlace(fresh);
            if (!here()) return;
            fresh.forEach((a) => byId.set(a.id, more.find((l) => l.placeId === a.id) || null));
        }
        const also = [...byId.values()].filter((l) => l && !listed.some((o) => o.id === l.id));
        if (also.length) listed = [...listed, ...also];
        mark();
        if (!nearest || !found || !phone || moved || step !== 'look') return;
        nearest = false; // once: after that it's up to them
        const it = clearlyAt(phone, onMap());
        if (it && !it.mine) pickMarked(it);
    }

    // ── Steps ──
    function to(next, about = {}) {
        step = next;
        if (step !== 'gym') gym = null;
        if (step === 'place') {
            // Where the map is now, close enough to find the door. Nobody moved it: as good as the phone says.
            spot = phone && near(shown, phone) ? phone : at && near(shown, at) ? at : shown && shown.span < TOO_WIDE && !place ? { latitude: shown.latitude, longitude: shown.longitude } : null;
            if (shown && shown.span < TOO_WIDE && shown.span > DOOR) go(shown, DOOR);
        }
        showPins();
        setFooter(footer(step, { gym, searched: '', failed, ...about }));
    }
    function showPins() {
        const down = step === 'spot' ? spot : step === 'look' && at ? at : null;
        map?.show({ pin: step === 'place', fixed: down && { latitude: down.latitude, longitude: down.longitude } });
        mark();
    }
    const pickMarked = (it) => pick({ listed: it.listed || undefined, placeId: it.id || null, name: it.name, address: it.address, latitude: it.latitude, longitude: it.longitude });
    function pick(it) {
        gym = it;
        showPicked();
        if (it.listed !== undefined) return;
        // The near ones were compared already; this asks for the rest.
        listedAs(it).then((found) => {
            if (gym !== it || !here()) return;
            it.listed = found;
            if (found && !listed.some((l) => l.id === found.id)) listed = [...listed, found];
            showPicked();
        });
    }
    const showPicked = () => to('gym', { searched: input.value.trim() });

    const onStep = (e) => {
        let next = e.target.closest('[data-step]')?.dataset.step;
        if (!next) return;
        if (next === 'place' && failed && add) next = 'spot'; // no map to put a pin on
        if (next === 'spot' && !spot && !failed) {
            showNotification('Zoom in and put the pin on the gym first', 'warning');
            return;
        }
        if (next === 'place' && step === 'spot' && spot) go(spot, DOOR);
        to(next);
        if (next === 'look') rested();
    };
    el.addEventListener('click', onStep);

    map = gymMap(box, { ...(place ? { place, span: DOOR } : shown), pin: step === 'place', gymsOnly: add, ...(step === 'look' && at ? { fixed: at } : {}) }, {
        onReady: rested,
        onPlace: (where) => { shown = shown || { latitude: where.latitude, longitude: where.longitude, span: DOOR }; },
        onMove(where) {
            if (box.closest('.hidden')) return; // another page is up, and a map without a size says odd things
            const { latitude, longitude, span, close } = where;
            if (near(shown, where)) { // our own move arriving, or a zoom
                left = null;
                shown = { latitude, longitude, span };
                if (step === 'place' && close && !place) spot = spot || { latitude, longitude };
                rested();
                return;
            }
            if (near(left, where)) return;
            moved = true;
            shown = { latitude, longitude, span };
            if (step === 'place') spot = close ? { latitude, longitude } : null;
            rested();
        },
        onTap(markedId) {
            if (step !== 'look' && step !== 'gym') return;
            const it = onMap().find((g) => markId(g) === markedId);
            if (!it || isPicked(it)) return;
            moved = true;
            if (it.mine) onMine(it.mine.id);
            else pickMarked(it);
        },
        onFail() {
            failed = true;
            box.classList.add('place-map--none');
            box.querySelector('.place-map__none').textContent = add
                ? "The map didn't load. You can still add the gym."
                : "The map didn't load. At the gym now? Tap the crosshairs, then save.";
            to(!add ? 'place' : stays ? 'look' : 'spot');
        },
    });
    own = map;

    async function goWhereIAm(asked) {
        const found = await getCurrentPosition();
        if (!here()) return;
        if (!found) {
            if (asked) showNotification(geoErrorText(getLastGeoError()?.label), 'warning');
            return;
        }
        phone = found;
        if (moved && !asked) return;
        moved = false;
        if (failed || step === 'place') spot = found;
        if (step === 'spot' && !failed) return; // the pin is down: it stays, and so does the map
        go(found, step === 'place' ? DOOR : wide);
        if (asked && failed) showNotification('Found you', 'success');
    }
    finding = at || place || !locate ? null : goWhereIAm(false);

    box.querySelector('[data-do="here"]').addEventListener('click', () => { finding = goWhereIAm(true); });
    box.querySelector('[data-do="satellite"]').addEventListener('click', (e) => {
        satellite = !satellite;
        e.currentTarget.setAttribute('aria-pressed', String(satellite));
        map?.show({ satellite });
    });

    // ── Search ──
    let rows = [];
    const say = (text) => { results.innerHTML = `<div class="place-map__say">${text}</div>`; };
    const showRows = () => { results.innerHTML = rows.map(rowHTML).join(''); };
    input.addEventListener('input', () => { if (!input.value) results.innerHTML = ''; });
    box.querySelector('form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const query = input.value.trim();
        if (!query) return;
        say('Searching…');
        // Near means near the phone, or near what the map shows while that isn't known.
        if (add && !moved) await Promise.race([finding, new Promise((r) => { setTimeout(r, 3000); })]);
        const [gyms, places] = await Promise.all([
            add ? map?.find(query) : [],
            httpsCallable(functions, 'geocodeAddress')({ query }).then(({ data }) => (Array.isArray(data?.results) ? data.results : []))
                .catch((error) => { console.error('❌ Address search failed:', error); return null; }),
        ]);
        if (input.value.trim() !== query || !here()) return;
        // Their own first: this search is also how they find one again.
        const theirs = mine().filter((m) => words(query).some((w) => words(m.name).join(' ').includes(w))).slice(0, 3);
        rows = [...theirs.map((m) => ({ mine: m, name: m.name, address: 'One of your gyms' })),
            ...searchRows(query, add ? gyms || null : null, places || [], shown && shown.span < TOO_WIDE ? shown : phone).filter((r) => !r.id || !theirs.some((m) => m.id === ownOf(r)?.id))];
        if (!rows.length) {
            say(!places && !gyms?.length ? "Search didn't work. Try again." : `${add ? 'Nothing found' : 'No address matches'}. Try the street and the town.`);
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
        if (it.mine || (it.id && ownOf(it))) { onMine((it.mine || ownOf(it)).id); return; }
        moved = true;
        if (it.id) {
            go(it, AREA / 2);
            pick({ listed: it.listed, placeId: it.id, name: it.name, address: it.address, latitude: it.latitude, longitude: it.longitude });
            return;
        }
        // An address or a town: look there. The pin comes along only while they're placing it.
        const placing = step === 'place' || failed;
        if (placing) spot = { latitude: it.latitude, longitude: it.longitude };
        else if (step !== 'look') to('look');
        go(it, placing ? DOOR : wide);
    });
    return {
        back() {
            input.value = '';
            results.innerHTML = '';
            to('look');
            if (shown) map?.show(shown); // it had no size while another page was up
            rested();
        },
        mark,
        view: () => shown,
        isOn: () => map === own && !failed,
        remove() {
            clearTimeout(resting);
            el.removeEventListener('click', onStep);
            own?.remove();
            if (map === own) map = null;
        },
    };
}

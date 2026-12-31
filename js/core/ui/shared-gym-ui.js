// Sharing a gym's machine list: "Is this your gym?" before a new one is saved,
// the choice to share, and the sheet for a machine somebody else added. What may be
// shared is features/shared-gyms.js; the server checks it again.

import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { isOfflineError } from '../data/offline.js';
import { gymPhoto, gymPhotosNow, helpsFillLists, sharedGymsByPlace, sharedGymsNear, sharedMachinesAt, shareGym, leaveGym, reportMachine } from '../data/shared-gyms-data.js';
import { calculateDistance } from '../features/location-service.js';
import { byPrivatePlace, hasPlace, isHomeGym, onAppleMap, soundsPrivate, whichGym } from '../features/shared-gyms.js';
import { machineTypeLabel } from '../features/machine-display.js';
import { escapeHtml, escapeAttr, convertWeight, unitLabel, showNotification } from './ui-helpers.js';
import { whereIs } from './gym-map.js';
import { openSheet, closeSheet } from './sheet.js';
import { promptSheet } from './confirm-sheet.js';
import { once } from './busy.js';
import { reportPhotoOf } from './machine-more-ui.js';
import { isPhoto } from './machine-row.js';

const CHOICE_ID = 'share-gym-sheet';
const MACHINE_ID = 'shared-machine-sheet';
const WEIGHT_ID = 'shared-weight-sheet';

let manager = null;
const save = (gym, changes) => {
    manager = manager || new FirebaseWorkoutManager(AppState);
    return manager.updateLocation(gym.id, changes).then(() => Object.assign(gym, changes));
};
const canBeFound = (gym) => hasPlace(gym) || onAppleMap(gym);
const AT_IT = 300; // meters from where Apple has a gym, and still at it

/** Shared gyms this one could be: listed near it, or under Apple's id for it. Not reached is none. */
async function sharedAround(gym) {
    const found = await Promise.all([
        hasPlace(gym) ? sharedGymsNear(gym).catch(() => []) : [],
        onAppleMap(gym) ? sharedGymsByPlace([gym.placeId]).catch(() => []) : [],
    ]);
    return [...new Map(found.flat().map((g) => [g.id, g])).values()];
}

/** Handlers for the sheet on top, by name. Each sheet sets its own. */
const onTap = {};
function wire(sheet, handlers) {
    onTap[sheet.el.id] = handlers;
    sheet.body.addEventListener('click', (e) => {
        const button = e.target.closest('[data-share]');
        if (button) onTap[sheet.el.id]?.[button.dataset.share]?.(button);
    });
}
const button = (name, label, kind = 'secondary', more = '') =>
    `<button type="button" class="btn ${kind === 'primary' ? 'btn-primary' : 'btn-secondary'} btn-full" data-share="${name}" ${more}>${escapeHtml(label)}</button>`;

// ── Sharing a gym ────────────────────────────────────────────────────

// By gym id, not on the gym: the lists are read again meanwhile, so there can be two copies of one.
const working = new Map(); // → 'sharing' | 'stopping'
/** Not off the lists yet. Kept with the gym, so a stop that failed never turns into sharing again. */
export const isShared = (gym) => gym?.shared === true || gym?.leaving === true;

/** A home of yours right there, or a gym you don't share close by. The server checks it again. */
const privatePlaceBy = (gym) => byPrivatePlace(gym, AppState._cachedLocations || []);

/**
 * Where a gym stands, in words, for its details page. null: say nothing.
 * @returns {{text: string, action: 'share'|'stop'|null}|null}
 */
export function sharingStatus(gym) {
    if (!Config.SHARED_GYMS_ENABLED || !gym || isHomeGym(gym)) return null; // home gyms: the size field says it
    if (working.get(gym.id) === 'stopping') return { text: 'Taking it off the shared list…', action: null };
    if (gym.leaving) return { text: "It may still be on the shared list: we couldn't finish taking it off.", action: 'stop' };
    if (working.get(gym.id) === 'sharing') return { text: 'Putting its machines on the shared list…', action: 'stop' };
    if (gym.shared === true && gym.sharedGymId) return { text: 'A public gym. Its machines, and the photos taken there, are on a list everyone sees, without your name.', action: 'stop' };
    if (gym.shared === true && gym.shareState === 'declined') return { text: "This gym stays private. We couldn't tell that it's a public gym.", action: null };
    if (gym.shared === true) return { text: "Only you can see this gym until we've checked that it's a public one.", action: 'stop' };
    if (gym.shared === false && gym.sharedGymId) return { text: 'You keep this gym private. What others added here stays on their list, without your name.', action: helpsFillLists() ? 'share' : null };
    if (privatePlaceBy(gym) === 'home') return { text: 'Only you can see this gym. You have a home gym right there, so it stays private.', action: null };
    if (!helpsFillLists()) return { text: 'Only you can see this gym. Sharing is off in Settings.', action: null };
    if (!canBeFound(gym)) return { text: 'Only you can see this gym. Set its place on the map if it\'s a public one.', action: null };
    return { text: 'Only you can see this gym.', action: 'share' };
}

/** Is there something to ask about this gym? Never for a home, and only once. */
export const canOfferSharing = (gym) => helpsFillLists() && !!gym && gym.shared === undefined && canBeFound(gym)
    && !isHomeGym(gym) && !soundsPrivate(gym.name) && privatePlaceBy(gym) !== 'home';

const isOwner = () => AppState.currentUser?.uid === Config.ADMIN_UID;
/** How many of your machines would go on the list now. One copied from another gym goes once you've used it here. */
const machinesAt = (gym) => (AppState._cachedEquipment || []).filter((e) => (e.locationIds || []).includes(gym.id) && !(e.copiedTo || []).includes(gym.id)).length;
const yours = (n) => (n === 1 ? 'The machine you have here goes' : `The ${n} machines you have here go`);

const whatIsSeen = (checked = !isOwner(), apple = false) => `
    <details class="block-rationale__more share-gym__more"><summary>What others can see</summary>
    <p class="share-gym__label">They see</p>
    <p class="share-gym__text">The gym's name, where it is, which machines it has, and photos you take of them there.</p>
    <p class="share-gym__label">They never see</p>
    <p class="share-gym__text">Your name, your workouts, your weights, or when you were there.</p>
    <p class="share-gym__small">${apple ? "This goes up right away, because the gym is on Apple's map." : checked ? "We check that it's a public gym before others see it." : 'This goes up right away, because you run the app.'} Home gyms stay private.${isOwner() ? '' : ' Only the maker of Big Surf can see who asked, and which machines they used on which day, to keep the list right.'} If you picked the wrong kind of gym, change it in the gym's details.</p></details>`;

/**
 * The choice, when a gym is added or from its page.
 * @param {object} gym - the saved gym
 * @param {{onDone?: Function, at?: object|null}} [o] - onDone: called once something changed ·
 *   at: where Apple has it, for a gym saved without a position. Only to look around with, never saved
 */
export async function askToShare(gym, { onDone = () => {}, at = null } = {}) {
    if (!helpsFillLists() || !gym?.id || isHomeGym(gym) || !canBeFound(gym)) return;
    const there = hasPlace(gym) || !at ? gym : { ...gym, latitude: at.latitude, longitude: at.longitude };
    if (privatePlaceBy(there) === 'home') return;
    // Nothing found is fine: the server looks again.
    const near = whichGym({ ...there, accuracy: 0 }, await sharedAround(there)).gyms;
    if (near.length && !soundsPrivate(gym.name)) await showNearby(gym, near, onDone);
    else showNewGym(gym, onDone);
}

const keepPrivate = (gym, onDone) => once('share-gym', async () => {
    closeSheet(CHOICE_ID);
    try {
        await save(gym, { shared: false });
        onDone();
    } catch (error) {
        console.error('❌ Keeping a gym private failed:', error); // it's private anyway until they say otherwise
    }
});

/** It's a home: marked as one, so neither it nor another gym right there is ever shared. */
const itsAHome = (gym, onDone) => once('share-gym', async () => {
    closeSheet(CHOICE_ID);
    try {
        await save(gym, { shared: false, equipmentLevel: 'home' });
        showNotification(`${gym.name} is a home gym. Only you can see it`, 'success');
        onDone();
    } catch (error) {
        console.error('❌ Marking a home gym failed:', error);
        showNotification("Couldn't save that. Only you can see it anyway", 'error');
    }
});

/** Could it be somebody's home? By its name, or because it was put on the map by hand: Apple's map doesn't vouch for it. */
const mayBeAHome = (gym) => soundsPrivate(gym.name) || !gym.placeId;

function showNewGym(gym, onDone) {
    const n = machinesAt(gym);
    const apple = onAppleMap(gym);
    const closeBy = isOwner() && !apple && !!privatePlaceBy(gym);
    const unsure = mayBeAHome(gym);
    const everyone = button('everyone', "Yes, it's public", unsure ? 'secondary' : 'primary');
    const me = button('me', 'No, keep it private', unsure ? 'primary' : 'secondary');
    const sheet = openSheet({
        id: CHOICE_ID,
        title: 'Is this a public gym?',
        subtitle: gym.name,
        bodyHTML: `<div class="share-gym">
            <p class="share-gym__text">${unsure
        ? "Only say yes if anyone can join or walk in. Then its machines go on a list everyone sees, without your name, and photos you take of them there can too. Never for a home: others would see where it is."
        : `Then ${n ? `${yours(n).replace(/^The/, 'the')} on a list everyone sees, and so does each new one you add` : 'each machine you add here goes on a list everyone sees'}, without your name. Photos you take of them there can too.`}</p>
            ${closeBy ? `<p class="share-gym__text">You have a private gym close by, so this one waits in Shared lists until you say yes there.</p>` : ''}
            <div class="share-gym__buttons">${unsure ? me + button('home', "It's a home gym") + everyone : everyone + me}</div>
            ${whatIsSeen(closeBy || !isOwner(), apple)}
        </div>`,
    });
    wire(sheet, {
        everyone: () => join(gym, { isNew: true }, onDone),
        me: () => keepPrivate(gym, onDone),
        home: () => itsAHome(gym, onDone),
    });
}

/** How many machines each has listed, to recognise it by. No number is fine. */
const withCounts = (gyms) => Promise.all(gyms.map(async (g) => ({ ...g, count: await sharedMachinesAt(g.id).then((m) => m.length).catch(() => 0) })));

const MARKED = 5; // each costs reading its machine list

/** The nearest shared gyms around a spot, for the map, with how many machines each lists. */
export async function listedAround(spot) {
    if (!helpsFillLists()) return [];
    const away = (g) => Math.hypot(g.latitude - spot.latitude, (g.longitude - spot.longitude) * Math.cos((spot.latitude * Math.PI) / 180));
    const gyms = await sharedGymsNear(spot).catch(() => []);
    return withCounts(gyms.sort((a, b) => away(a) - away(b)).slice(0, MARKED));
}

/** Shared gyms among these places of Apple's, by its ids: also the ones that have no position yet. */
export async function listedByPlace(places) {
    if (!helpsFillLists()) return [];
    return withCounts(await sharedGymsByPlace(places.map((p) => p.id)).catch(() => []));
}

/** Which of these shared gyms a place on the map is, or null. place.id: Apple's */
export function sameListed(place, gyms) {
    const { answer, gyms: [first] } = whichGym({ ...place, placeId: place.id, accuracy: 0 }, gyms);
    return answer === 'same' ? first : null;
}

/** The shared gym that a place on the map is, or null. */
export async function listedAs(place) {
    if (!helpsFillLists()) return null;
    const same = sameListed(place, await sharedAround({ ...place, placeId: place.id }));
    return same ? (await withCounts([same]))[0] : null;
}

/** Gyms other people added at this spot, and one button for each. */
function nearbyHTML(near, no, afterwards) {
    const about = (g) => [g.town, g.count ? `${g.count} machine${g.count === 1 ? '' : 's'} listed` : ''].filter(Boolean).join(' · ');
    const one = near.length === 1;
    return `<div class="share-gym">
        <p class="share-gym__text">${one ? 'Someone already added a gym here:' : 'People already added these gyms here:'}</p>
        ${near.map((g) => `<div class="share-gym__found">
            <p class="share-gym__name">${escapeHtml(g.name)}</p>
            ${about(g) ? `<p class="share-gym__where">${escapeHtml(about(g))}</p>` : ''}
            ${button('this', `Yes, use ${g.name}`, one ? 'primary' : 'secondary', `data-gym="${escapeAttr(g.id)}"`)}
        </div>`).join('')}
        <div class="share-gym__buttons">${button('new', no)}</div>
        <p class="share-gym__small">${afterwards}</p>
        ${whatIsSeen()}
    </div>`;
}
const YES = "Yes shows you its machines, and the ones you add or use there go on its list. Others never see your name or workouts.";

/**
 * Before a new gym is saved: is it one that's listed already? Picking it saves
 * a second one nobody needs, and brings its machines.
 * @param {{name: string, latitude: number, longitude: number, placeId?: string}} typed
 * @param {{before?: Function}} [o] - called just before the question shows
 * @returns {Promise<{gym?: object, other?: boolean, asked?: boolean}|null>} gym: the listed one ·
 *   other: a different gym, or nothing is listed there · null: closed without choosing
 */
export async function askIfListed(typed, { before = () => {} } = {}) {
    if (!helpsFillLists() || !canBeFound(typed) || soundsPrivate(typed.name)) return { other: true };
    const near = await withCounts(whichGym({ ...typed, accuracy: 0 }, await sharedAround(typed)).gyms);
    if (!near.length) return { other: true };
    before();
    return new Promise((resolve) => {
        const pick = (answer) => { resolve({ ...answer, asked: true }); closeSheet(CHOICE_ID); };
        const sheet = openSheet({
            id: CHOICE_ID,
            title: near.length === 1 ? 'Is this your gym?' : 'Is one of these your gym?',
            bodyHTML: nearbyHTML(near, `No, add ${typed.name}`, `${YES} No adds a separate gym that only you see.`),
            onClose: () => resolve(null), // after a choice this changes nothing
        });
        wire(sheet, {
            this: (el) => pick({ gym: near.find((g) => g.id === el.dataset.gym) }),
            new: () => pick({ other: true }),
        });
    });
}

/** What to call a listed gym in your own list, where every name is used once. */
export function nameForListed(listed, taken) {
    const used = new Set(taken.map((n) => n.toLowerCase()));
    return [listed.name, listed.town && `${listed.name}, ${listed.town}`].filter(Boolean).find((n) => !used.has(n.toLowerCase())) || null;
}

/** A gym just saved from a listed one. Its machines can be read right away; the server checks the link whenever something is sent. */
export const linkToListed = (gym, listed) => save(gym, { shared: true, shareAnswer: { gymId: listed.id }, sharedGymId: listed.id });

/** The same question about a gym you already have. */
async function showNearby(gym, found, onDone) {
    const near = await withCounts(found);
    const sheet = openSheet({
        id: CHOICE_ID,
        title: near.length === 1 ? `Is this ${gym.name}?` : `Is one of these ${gym.name}?`,
        bodyHTML: nearbyHTML(near, isOwner() ? 'No, list mine as well' : 'No, ask to list mine as well',
            `${YES} Your gym keeps its own name for you.${isOwner() ? '' : ' If you say No, we check it by hand before others see a second gym here.'}`),
    });
    wire(sheet, {
        this: (el) => join(gym, { gymId: el.dataset.gym }, onDone),
        new: () => join(gym, { isNew: true }, onDone),
    });
}

const sharedWords = ({ added, missed }, gym) => (missed ? `${added} of your machines went on the list, ${missed} didn't. Gym details has them, to try again`
    : added ? `${added} of your machines ${added === 1 ? 'is' : 'are'} on the list` : `${gym.name} is on the list`);

/** Machines of yours that could be on a shared gym's list and aren't. @returns {Promise<boolean>} */
export const addTheRest = (gym) => once('share-gym', async () => {
    showNotification('Adding your machines…', 'info');
    try {
        const result = await shareGym({ locationId: gym.id });
        showNotification(result.added || result.missed ? sharedWords(result, gym) : 'Nothing new went on the list', result.added && !result.missed ? 'success' : 'info', 4000);
        return true;
    } catch (error) {
        if (!isOfflineError(error)) console.error('❌ Adding machines to a shared list failed:', error);
        showNotification("Couldn't add them — try again", 'error');
        return false;
    }
});

const join = (gym, answer, onDone) => once('share-gym', async () => {
    closeSheet(CHOICE_ID);
    if (working.has(gym.id)) return; // still being taken off
    working.set(gym.id, 'sharing');
    // Stopping while this runs is their last word: nothing here may undo it, or call it an error.
    const wanted = () => working.get(gym.id) === 'sharing';
    try {
        await joinNow(gym, answer, onDone, wanted);
    } finally {
        if (wanted()) {
            working.delete(gym.id);
            onDone();
        }
    }
});

async function joinNow(gym, answer, onDone, wanted) {
    try {
        // Saved first, so with no signal it still goes up after the next workout there.
        await save(gym, { shared: true, leaving: null, shareAnswer: answer, ...(answer.gymId ? { sharedGymId: answer.gymId } : {}), ...(soundsPrivate(gym.name) ? { publicPlace: true } : {}) });
        if (!wanted()) return;
        onDone(); // the page says so now, however long the server takes
        showNotification('Sharing its machines…', 'info');
        const result = await shareGym({ locationId: gym.id, ...answer }, { wanted });
        if (!wanted()) return;
        if (result.state === 'ask') {
            await save(gym, { shared: undefined, sharedGymId: null }).catch(() => {});
            await showNearby(gym, result.gyms, onDone);
            return;
        }
        if (result.state === 'shared') {
            gym.sharedGymId = result.gymId; // the server saved it
            tellPlace(gym);
        }
        else if (result.state === 'private') await save(gym, { shared: false });
        else await save(gym, { shareState: result.state });
        showNotification({
            shared: sharedWords(result, gym),
            waiting: `Others see ${gym.name} once we've checked it`,
            declined: `${gym.name} stays private`,
            private: `${gym.name} stays private: you have a home gym right there`,
        }[result.state], result.missed ? 'info' : 'success', 4000);
    } catch (error) {
        if (!wanted()) return;
        // Not linked until the server has it, or your machines would never go up.
        if (isOfflineError(error)) {
            await save(gym, { sharedGymId: null }).catch(() => {});
            showNotification("Saved. It goes up when you're back online", 'info');
        } else {
            console.error('❌ Sharing a gym failed:', error);
            await save(gym, { shared: false, sharedGymId: null }).catch(() => {});
            showNotification("Couldn't share the gym — try again", 'error');
        }
    }
}

/**
 * A gym from Apple's map is shared by Apple's id. Its saved position goes along once Apple has the gym
 * there too: a pin can be on somebody's home by mistake. Nothing waits for this, and it says nothing.
 */
export async function tellPlace(gym) {
    if (!helpsFillLists() || gym?.shared !== true || !gym.sharedGymId || !onAppleMap(gym) || !hasPlace(gym) || gym.placeChecked) return;
    const { latitude, longitude } = gym;
    const apple = await whereIs(gym.placeId);
    // Not reached, somewhere else, or the pin moved meanwhile.
    if (!apple || calculateDistance(latitude, longitude, apple.latitude, apple.longitude) > AT_IT || gym.latitude !== latitude || gym.longitude !== longitude) return;
    try {
        await save(gym, { placeChecked: true });
        await shareGym({ locationId: gym.id });
    } catch (error) {
        if (!isOfflineError(error)) console.error('❌ A shared gym got no position:', error);
        await save(gym, { placeChecked: null }).catch(() => {}); // the next time
    }
}

/**
 * A gym saved without a position, and they say they're at it now: here is where the phone is.
 * One from Apple's map takes it only if Apple has the gym here, or can't be asked.
 */
export async function placeFromPhone(gym, here) {
    if (!gym || hasPlace(gym) || !hasPlace(here) || !(here.accuracy <= Config.GPS_CONFIDENT_MATCH_METERS)) return;
    const apple = onAppleMap(gym) ? await whereIs(gym.placeId) : null;
    const isThere = apple && calculateDistance(here.latitude, here.longitude, apple.latitude, apple.longitude) <= AT_IT;
    if (apple && !isThere) return;
    try {
        await save(gym, { latitude: here.latitude, longitude: here.longitude, radius: null });
        tellPlace(gym);
    } catch (error) {
        console.error("❌ Saving a gym's position failed:", error); // the next workout there tries again
    }
}

/**
 * Not a public gym after all. It comes off the lists too, unless others have added to it. Says nothing.
 * When it fails, it throws. Nothing more goes up, and the gym stays marked as not off the lists yet.
 * @returns {Promise<'removed'|'stays'>}
 */
export async function takeOffLists(gym) {
    working.set(gym.id, 'stopping');
    try {
        await save(gym, { shared: false, shareState: null, leaving: true });
        const { state } = await leaveGym(gym.id);
        // It's off now, whether or not this last save arrives.
        const done = { leaving: null, ...(state === 'removed' ? { sharedGymId: null } : {}) };
        await save(gym, done).catch(() => Object.assign(gym, done));
        return state;
    } finally {
        working.delete(gym.id);
    }
}

/** Deleting a public gym from your own gyms: what you said about it is erased, and its list stays for everyone. */
export async function leaveListed(gym) {
    if (gym.leaving) { await takeOffLists(gym); return; } // they said it's private, and that never got through
    await leaveGym(gym.id, { keep: true });
    gym.shared = false;
}

/** "It's a home or private gym". @returns {Promise<'home'|'private'|null>} null: closed without choosing */
export const askWhichPrivate = (gym) => new Promise((resolve) => {
    const pick = (kind) => { resolve(kind); closeSheet(CHOICE_ID, { immediate: true }); };
    const sheet = openSheet({
        id: CHOICE_ID,
        title: 'Which kind is it?',
        subtitle: gym.name,
        bodyHTML: `<div class="share-gym">
            <p class="share-gym__text">Either way, the machines and photos you added come off the shared list. Machines others have here too stay on theirs.</p>
            <div class="share-gym__buttons">${button('home', "It's a home gym") + button('private', "It's private, like a gym at work") + button('no', "It's public, leave it")}</div>
        </div>`,
        onClose: () => resolve(null), // after a choice this changes nothing
    });
    wire(sheet, { home: () => pick('home'), private: () => pick('private'), no: () => pick(null) });
});

export async function stopSharing(gym) {
    if (working.get(gym.id) === 'stopping') return false; // a second tap
    try {
        const state = await takeOffLists(gym);
        showNotification(state === 'removed' ? `Only you can see ${gym.name} now`
            : 'Nothing more is added from here. What others use too stays listed, without your name', 'success', 4000);
        return true;
    } catch (error) {
        console.error('❌ Stopping sharing failed:', error);
        showNotification("Couldn't take it off the shared list. Try again", 'error');
        return false;
    }
}

/** Taking your own machine off a shared gym may mean it's gone, or only that you added it by mistake: so it's a tap, not automatic. */
export function offerToTellOthers(machine, gym) {
    if (!helpsFillLists() || gym?.shared !== true || !gym.sharedGymId) return;
    showNotification(`Removed from ${gym.name}`, 'info', 6000, {
        label: "Tell others it's gone",
        onClick: () => reportMachine({ locationId: gym.id, equipmentId: machine.id, said: 'gone' })
            .then(() => showNotification("Thanks, that's noted", 'success'))
            .catch(() => showNotification("Couldn't tell the others — try again", 'error')),
    });
}

// ── A machine somebody else added ────────────────────────────────────

/**
 * @param {object} l - its line on the shared list
 * @param {{gym: object, exercises: string[], onUse: Function, onChange: Function}} o
 *   onUse: puts it in your own library and returns it, or null. Left out, it's only to look at: the gym isn't one of yours · onChange: the list changed
 */
export function openSharedMachine(l, { gym, exercises, onUse, onChange }) {
    const name = `${l.maker} ${l.name}`;
    const doubted = l.state === 'doubted' || l.state === 'disputed';
    const about = doubted
        ? ["Someone couldn't find this", 'It may have moved or gone.']
        : l.proven === false ? ['Added by one person', `Nobody has logged a set on it here yet. If you find it, use it like any other machine.`]
        : l.checked ? null
            : ['Not checked yet', `We haven't found it on ${l.maker}'s page, and only one person has added or used it.${onUse ? ' You can use it like any other machine.' : ''}`];
    const row = (label, value) => (value ? `<div class="srow"><div class="srow-info"><div class="srow-name">${label}</div></div><span class="srow-value">${escapeHtml(value)}</span></div>` : '');
    // Answers need sharing on; using the machine doesn't.
    const answers = helpsFillLists() && gym.shared === true;
    const photo = gymPhotosNow(gym.sharedGymId).get(l.id);
    const sheet = openSheet({
        id: MACHINE_ID,
        title: name,
        subtitle: [l.line, gym.name].filter(Boolean).join(' · '),
        bodyHTML: `<div class="share-gym">
            ${isPhoto(photo) ? `<img class="machine-shot" src="${escapeAttr(photo)}" alt="Photo of this machine">` : ''}
            ${about ? `<p class="share-gym__label">${about[0]}</p><p class="share-gym__text">${escapeHtml(about[1])}</p>` : ''}
            ${l.loads || exercises.length ? `<div class="group">${row('Type', l.loads ? machineTypeLabel(l.loads) : '')}${row('Used for', exercises.slice(0, 3).join(', '))}${row('Model', l.model)}</div>` : ''}
            <div class="share-gym__buttons">
                ${onUse ? button('use', 'Use this machine', 'primary') : ''}
                ${answers ? `<div class="share-gym__pair">${button('here', "It's here")}${button('gone', 'Not here')}</div>` : ''}
            </div>
            ${answers ? `<p class="share-gym__small">${doubted
        ? '"Not here" hides it for you right away. If two people say so and nobody uses it after that, it leaves the list. The next set logged on it brings it back.'
        : 'Logging a set on it counts as "It\'s here", so you never have to answer.'}</p>` : ''}
            ${isPhoto(photo) && gym.id ? '<button type="button" class="btn-text" data-share="photo">Report this photo</button>' : ''}
            ${Config.PROBLEM_REPORTS_ENABLED ? '<button type="button" class="btn-text" data-share="wrong">Something\'s wrong with this</button>' : ''}
        </div>`,
    });
    if (isPhoto(photo)) {
        gymPhoto(gym.sharedGymId, l.id).then((large) => { if (isPhoto(large)) sheet.body.querySelector('.machine-shot').src = large; })
            .catch((error) => console.warn('A machine photo did not load:', error)); // the small one stays
    }
    const undo = { label: 'Undo', onClick: () => once('shared-machine', async () => {
        try {
            await save(gym, { hiddenMachines: (gym.hiddenMachines || []).filter((id) => id !== l.id) });
            onChange();
            await reportMachine({ locationId: gym.id, machineId: l.id, said: 'undo' });
            showNotification(`${name} is back`, 'success');
        } catch (error) {
            if (!isOfflineError(error)) console.error('❌ Taking back an answer failed:', error);
            showNotification("You see it again. We couldn't tell the others", 'info');
        }
        onChange();
    }) };
    const say = (said, done) => once('shared-machine', async () => {
        closeSheet(MACHINE_ID);
        const back = said === 'gone' ? undo : null;
        try {
            if (said === 'gone') await save(gym, { hiddenMachines: [...new Set([...(gym.hiddenMachines || []), l.id])] });
            else if (gym.hiddenMachines?.includes(l.id)) await save(gym, { hiddenMachines: gym.hiddenMachines.filter((id) => id !== l.id) });
            const { state } = await reportMachine({ locationId: gym.id, machineId: l.id, said });
            showNotification(state === 'gone' ? `${name} is off the list` : done, 'success', 4000, back);
        } catch (error) {
            const offline = isOfflineError(error);
            if (!offline) console.error('❌ Answer about a machine failed:', error);
            showNotification(said === 'gone' ? "Hidden for you. We couldn't tell the others" : "Couldn't save that — try again", offline || back ? 'info' : 'error', 4000, back);
        }
        onChange();
    });
    wire(sheet, {
        use: () => once('shared-machine', async () => {
            closeSheet(MACHINE_ID);
            const machine = await onUse();
            if (!machine) {
                showNotification("Couldn't add that machine — try again", 'error');
                return;
            }
            showNotification(`${name} is in your machines`, 'success');
            onChange();
            if (machine.isNew && !(machine.baseWeight > 0)) offerStartingWeight(l, { gym, machine, onChange });
        }),
        here: () => say('here', "Thanks, that's noted"),
        gone: () => say('gone', 'Hidden for you'),
        photo: () => { closeSheet(MACHINE_ID); reportPhotoOf({ gym, machineId: l.id }, onChange); },
        wrong: () => {
            closeSheet(MACHINE_ID);
            window.openProblemReport?.(`${name} at ${gym.name}: `);
        },
    });
}

// ── Its starting weight ──────────────────────────────────────────────

const WHY = {
    arms: ['One is exactly double the other', 'The smaller one may be for one arm. Big Surf counts both arms together.'],
    kg: ['One of them may be in kilograms', 'The label on the machine settles it.'],
    version: ['It may come in two versions', 'The label on the machine settles it.'],
};

/** Only for a machine just added, so no past workout can change. */
export function offerStartingWeight(l, { gym, machine, onChange = () => {} }) {
    const { state, offers = [], why } = l.weight || {};
    if (!offers.length) return;
    const unit = AppState.globalUnit || 'lbs';
    const shown = (lb) => `${Math.round(convertWeight(lb, 'lbs', unit) * 10) / 10} ${unitLabel(unit)}`;
    const from = (o) => [
        o.url ? `From ${l.maker}'s page` : '',
        o.people ? `Typed by ${o.people === 1 ? 'someone who uses' : `${o.people} people who use`} this machine` : '',
    ].filter(Boolean).join(', ') || 'From the list';
    const arms = state === 'differ' && why === 'arms';
    const best = arms ? [...offers].sort((a, b) => b.lb - a.lb) : offers;
    const sheet = openSheet({
        id: WEIGHT_ID,
        title: state === 'differ' ? 'We have two different numbers' : `Does it start at ${shown(best[0].lb)}?`,
        subtitle: `Starting weight, ${l.maker} ${l.name}`,
        bodyHTML: `<div class="share-gym">
            <div class="group">${offers.map((o) => `
                <div class="srow"><div class="srow-info"><div class="srow-name">${escapeHtml(shown(o.lb))}</div><div class="srow-desc">${escapeHtml(from(o))}</div></div></div>`).join('')}
            </div>
            ${state === 'differ' && WHY[why] ? `<p class="share-gym__label">${WHY[why][0]}</p><p class="share-gym__text">${WHY[why][1]}</p>` : ''}
            <div class="share-gym__buttons">
                ${best.map((o, i) => button('take', `Use ${shown(o.lb)}${arms && i === 0 ? ', both arms' : ''}`, i === 0 && (arms || state !== 'differ') ? 'primary' : 'secondary', `data-lb="${Number(o.lb)}"`)).join('')}
                ${button('type', 'Type what mine says')}
                ${button('skip', 'Not sure, leave it out')}
            </div>
            <p class="share-gym__small">This only changes your own workouts. Nobody else's answer can change your number.</p>
        </div>`,
    });
    const keep = async (baseWeight, baseWeightUnit) => {
        try {
            await manager.updateEquipment(machine.id, { baseWeight, baseWeightUnit });
            showNotification(`Starts at ${baseWeight} ${unitLabel(baseWeightUnit)}`, 'success');
            onChange();
        } catch (error) {
            console.error('❌ Starting weight not saved:', error);
            showNotification("Couldn't save the starting weight — try again", 'error');
        }
    };
    manager = manager || new FirebaseWorkoutManager(AppState);
    wire(sheet, {
        take: (el) => { closeSheet(WEIGHT_ID); keep(Number(el.dataset.lb), 'lbs'); },
        skip: () => closeSheet(WEIGHT_ID),
        type: async () => {
            closeSheet(WEIGHT_ID);
            const typed = await promptSheet({ title: 'What does the label say?', message: `In ${unitLabel(unit)}, both arms together.`, placeholder: 'Starting weight', confirmLabel: 'Save weight', cancelLabel: 'Leave it out' });
            if (typed === null) return;
            const n = Number(typed.replace(',', '.'));
            const lb = convertWeight(n, unit, 'lbs');
            if (!(lb > 0)) { // convertWeight: 0 for anything that isn't a real weight
                showNotification('Add a weight, like 40', 'warning');
                return;
            }
            await keep(n, unit);
            // Read off the machine, so it helps the next person.
            if (helpsFillLists() && gym.shared === true) reportMachine({ locationId: gym.id, equipmentId: machine.id, said: 'here', lb }).catch(() => {});
        },
    });
}

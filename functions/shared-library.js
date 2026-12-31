// Sharing gyms and machines: everything that writes to the shared lists - functions/shared-library.js
//
// Server-only (not mirrored). The rules are in shared-gyms.js; this reads the
// person's OWN saved gym and machines, never what the phone claims about them,
// and writes only what others may see. index.js wires it to `shareGym`,
// `reportMachine` and `decideShared`, with the uid from context.auth.
//
//   sharedGyms/{id}                  name, place, town. Anyone signed in reads it. Never a uid or a date.
//                                    One from Apple's map has its placeId, and no position until somebody's phone was there.
//   sharedGyms/{id}/machines/{mid}   what the machine is, and how sure the list is
//   gymReports/{gym}__{mid}__{uid}   one person's newest answer. Only the owner reads these.
//   gymReports/{gym}__{mid}          that it left this list once (a uid-less note)
//   catalogSuggestions/{id}          kind 'gym' | 'machine' | 'dispute' | 'removed-gym' | 'same': what the owner can settle
// Photos of the machines there are in gym-photos.js.
const { createHash } = require('crypto');
const { isDeepStrictEqual } = require('util');
const {
    mayShareGym, sharedMachine, nameIsFit, whichGym, machineAtGym, provenAtGym, checkedBy, startingWeightOffer,
    catalogListingId, newListingId, canBeListed, asListed, byPrivatePlace,
    isHomeGym, soundsPrivate, hasPlace, onAppleMap,
} = require('./shared-gyms');
const { makeGymPhotos } = require('./gym-photos');

const MACHINES_A_DAY = 40; // that one person can add to shared lists
const AT_ONCE = 10;
const GONE_A_DAY = 10; // "Not here" per person and gym: a few machines leave a gym at once, not all of them
const LEAVE_A_DAY = 10; // how many machines people can take off one gym's list a day
const APPLE_GYMS_A_DAY = 10; // gyms one person can list from Apple's map before the owner looks
const SAME_A_DAY = 10; // "Listed twice" per person
const LATE_DAYS = 30; // a workout sent later than this counts from the day it arrives
const SAID = ['used', 'here', 'gone', 'undo', 'added', 'unadd'];

/** Something to tell the person, as opposed to a bug. */
class ShareError extends Error {
    constructor(code, message) { super(message); this.code = code; }
}
/** Somebody else listed or took off a gym here at the same moment: look again. */
class GymsChanged extends ShareError {
    constructor() { super('aborted', 'That gym just changed. Try again.'); }
}

/**
 * Is this gym on the public map, at this spot, under this name? Any doubt is a no, and the owner looks.
 * @param {Array<{name: string, latitude: number, longitude: number, kind: string}>} places
 */
const isPublicGym = (location, places) => whichGym({ ...location, accuracy: 0 }, places
    .filter(p => ['fitness_centre', 'sports_centre', 'gym'].includes(p.kind)).map((p, i) => ({ ...p, id: String(i) }))).answer === 'same';

const REF = /^[a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+$/;
const isId = (v) => typeof v === 'string' && /^[\w-]{1,300}$/.test(v);
const dayOf = (now) => now.toISOString().slice(0, 10);

function makeSharedLibrary({ db, ownerUid, builtInExercises = [], findTown = async () => null, findPublicGym = async () => [], shutOut = async () => {}, isApprover = async () => false, now = () => new Date() }) {
    const builtIn = new Set(builtInExercises);
    const reports = () => db.collection('gymReports');
    const suggestions = () => db.collection('catalogSuggestions');
    const gymRef = (id) => db.collection('sharedGyms').doc(id);
    const listingRef = (gymId, machineId) => gymRef(gymId).collection('machines').doc(machineId);
    const photos = makeGymPhotos({ db, ownerUid, today: () => dayOf(now()) });
    const mine = (uid, name) => db.collection('users').doc(uid).collection(name);
    const dataOf = async (ref, tx = null) => { const s = await (tx ? tx.get(ref) : ref.get()); return s.exists ? s.data() : null; };

    // ── What a machine is ────────────────────────────────────────────

    async function catalogFacts(ref, tx = null) {
        if (!REF.test(ref || '')) return null;
        const [brandSlug, lineSlug, machineSlug] = ref.split('/');
        const brand = await dataOf(db.collection('equipmentCatalog').doc(brandSlug), tx);
        for (const line of (brand?.lines || []).filter(l => l.slug === lineSlug)) {
            const m = (line.machines || []).find(x => x.slug === machineSlug);
            if (m) {
                return {
                    facts: { ...sharedMachine({ maker: brand.name, line: line.name, name: m.name, loads: m.type || line.type }), catalogRef: ref },
                    checked: 'library',
                    published: m.startingWeight?.lb > 0 ? { lb: m.startingWeight.lb, url: m.startingWeight.source || null } : null,
                };
            }
        }
        return null;
    }

    /** What the lists say a machine is, or null when nobody else may see it. */
    async function factsOf(machineId, tx) {
        if (!machineId.startsWith('new--')) return catalogFacts(machineId.split('--').join('/'), tx);
        const s = await dataOf(suggestions().doc(`machine__${machineId}`), tx);
        if (!s || s.hidden) return null;
        return {
            facts: { ...s.facts, ...(s.makerPage ? { page: s.makerPage } : {}), ...(s.video ? { video: s.video } : {}) },
            checked: null, makerPage: s.makerPage || null, owner: s.owner === true, published: s.published || null,
            noted: s.checked || null,
        };
    }

    /** One of the person's machines as others may see it, or null when it stays with them. */
    async function machineToShare(eq) {
        const known = await catalogFacts(eq.catalogRef);
        if (known) return { id: catalogListingId(eq.catalogRef), facts: known.facts, isNew: false };
        const facts = asListed(eq);
        // Without a maker it could be anything, and others couldn't recognise it.
        if (!facts.maker || !facts.name) return null;
        if (![facts.maker, facts.name, facts.line, facts.model].every(t => !t || nameIsFit(t))) return null;
        if (!canBeListed(facts)) return null;
        const exercises = (eq.exerciseTypes || []).filter(n => builtIn.has(n)).slice(0, 12);
        return { id: newListingId(facts), facts: { ...facts, ...(exercises.length ? { exercises } : {}) }, isNew: true };
    }

    // ── What the lists say ───────────────────────────────────────────

    /**
     * Work out a machine's line at every gym that has it, from everyone's
     * answers. Always from scratch, so running it twice changes nothing.
     * Reads all of a machine's reports: fine for hundreds, not for tens of thousands.
     */
    async function refresh(machineId, at = null) {
        await db.runTransaction(async (tx) => {
            const what = await factsOf(machineId, tx);
            const all = (await tx.get(reports().where('machineId', '==', machineId))).docs.map(d => d.data());
            const answers = all.filter(r => r.userId).map(r => ({ ...r, uid: r.userId }));
            const checked = what && (what.checked || checkedBy({ makerPage: what.makerPage, owner: what.owner, usedBy: answers.filter(r => r.used).map(r => r.uid) }));
            const weight = startingWeightOffer(answers.filter(r => r.lb > 0).map(r => ({ uid: r.uid, lb: r.lb, on: r.lbOn })), what?.published || null);
            const gyms = [...new Set([...answers.map(r => r.gymId), ...(at ? [at] : [])])]; // at: a gym that may have no answers left
            const there = await Promise.all(gyms.map(id => tx.get(gymRef(id))));
            const lines = await Promise.all(gyms.map(id => tx.get(listingRef(id, machineId))));
            // A list never empties in a day, however many accounts say "Not here": the rest waits for tomorrow, marked.
            const today = dayOf(now());
            const leftToday = await Promise.all(gyms.map(async (id, i) => (lines[i].exists && answers.some(r => r.gymId === id && r.said === 'gone')
                ? (await tx.get(reports().where('gymId', '==', id).where('on', '==', today))).docs.filter(d => d.data().byPeople).length : 0)));
            // For the owner's list: what took the mark off, and when.
            if (what && !what.checked && checked !== what.noted) {
                tx.set(suggestions().doc(`machine__${machineId}`), { checked: checked || null, checkedOn: checked ? dayOf(now()) : null }, { merge: true });
            }
            gyms.forEach((gymId, i) => {
                const listing = listingRef(gymId, machineId);
                if (!there[i].exists) return;
                const here = answers.filter(r => r.gymId === gymId).map(r => ({ ...r, onlyAdded: r.said === 'here' && !r.chose }));
                const addedBy = here.filter(r => r.addedOn).sort((a, b) => a.addedOn.localeCompare(b.addedOn))[0]?.uid || null;
                // Adding it with the whole gym decides nothing. Tapping "It's here" or "Not here" does.
                const own = here.find(r => r.uid === ownerUid && r.said !== 'used' && (r.said === 'gone' || r.chose));
                const left = all.find(r => r.wasGone && r.gymId === gymId);
                const wasGone = left ? left.on || true : false;
                const byPeople = own?.said !== 'gone' && here.some(r => r.said === 'gone' && r.uid !== addedBy);
                const said = machineAtGym(here, { addedBy, wasGone, owner: own ? { said: own.said, on: own.on } : null });
                const state = said === 'gone' && byPeople && leftToday[i] >= LEAVE_A_DAY ? 'doubted' : said;
                // People can only disagree about one that left the list before.
                const dispute = suggestions().doc(`dispute__${gymId}__${machineId}`);
                if (what && state === 'disputed') tx.set(dispute, { kind: 'dispute', gymId, gym: there[i].data().name, machineId, facts: what.facts });
                else if (wasGone) tx.delete(dispute);
                // For the owner's list too: what people took off, to put back.
                const note = suggestions().doc(`left__${gymId}__${machineId}`);
                if (wasGone && state !== 'gone') tx.delete(note);
                // Back for good: only new "Not here" answers count against it from now on.
                if (what && typeof wasGone === 'string' && state !== 'gone') tx.set(reports().doc(`${gymId}__${machineId}`), { gymId, machineId, wasGone: true });
                if (!what || state === 'gone') {
                    // The name goes too, not just the line: this may be here because the name was the problem.
                    tx.delete(listing);
                    photos.hide(tx, gymId, machineId);
                    if (state === 'gone' && lines[i].exists) {
                        tx.set(reports().doc(`${gymId}__${machineId}`), { gymId, machineId, wasGone: true, on: today, byPeople });
                        if (what && byPeople) tx.set(note, { kind: 'left', gymId, gym: there[i].data().name, machineId, facts: what.facts, on: today });
                    }
                    return;
                }
                const line = { ...what.facts, state, proven: provenAtGym(here, addedBy), checked: checked || null, weight };
                if (!isDeepStrictEqual(lines[i].data(), line)) tx.set(listing, line); // one answer leaves every other gym alone
            });
        });
    }

    /** Their saved gym as it is now, so nothing more goes up once they stopped sharing or deleted it. */
    async function stillShared(tx, uid, locationId, gymId = null) {
        const snap = await tx.get(mine(uid, 'locations').doc(locationId));
        if (!snap.exists || !mayShareGym(snap.data()).ok) throw new ShareError('failed-precondition', 'Sharing was stopped');
        if (gymId && !(await tx.get(gymRef(gymId))).exists) throw new GymsChanged();
    }

    const lateDay = (on) => (typeof on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(on) && on < dayOf(now())
        && on >= dayOf(new Date(now().getTime() - LATE_DAYS * 86400000)) ? on : null);

    /** Save one person's answer. It replaces their last one about this machine at this gym. */
    async function answer(uid, gymId, machineId, said, { lb = null, adding = false, final = false, from = null, on = null } = {}) {
        const ref = reports().doc(`${gymId}__${machineId}__${uid}`);
        const today = dayOf(now());
        await db.runTransaction(async (tx) => {
            if (from) await stillShared(tx, uid, from, gymId);
            const snap = await tx.get(ref);
            const had = snap.exists ? snap.data() : null;
            if (adding && had) return; // sharing the gym again says nothing new
            // Sent days late: it counts for the day of the workout, and never beats what they said since.
            const day = lateDay(on) || today;
            if (day < today && had && had.on > day && (had.said !== 'here' || had.chose)) {
                if (said === 'used' && !had.used) tx.set(ref, { used: true }, { merge: true });
                return;
            }
            const keep = !final && had?.said === 'used' && had.on === today; // using it beats an opinion the same day
            tx.set(ref, {
                userId: uid, gymId, machineId,
                said: keep ? 'used' : said, on: keep ? today : day,
                used: said === 'used' || had?.used === true,
                chose: !adding && !keep && said === 'here',
                addedOn: had?.addedOn || (adding ? today : null),
                // What "Undo" goes back to.
                ...(said === 'gone' && !keep ? { before: had?.said === 'gone' ? had.before || null : had && { said: had.said, on: had.on, chose: had.chose === true } } : {}),
                lb: lb ?? had?.lb ?? null, lbOn: lb !== null ? today : had?.lbOn ?? null,
            });
        });
    }

    /** Take back a "Not here", as if it was never tapped. */
    async function takeBack(uid, gymId, machineId) {
        const ref = reports().doc(`${gymId}__${machineId}__${uid}`);
        const taken = await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const { before = null, ...had } = snap.exists ? snap.data() : {};
            if (had.said !== 'gone') return false;
            const line = await tx.get(listingRef(gymId, machineId));
            if (!line.exists) { // it left on this answer, so it never left
                tx.delete(reports().doc(`${gymId}__${machineId}`));
                tx.delete(suggestions().doc(`left__${gymId}__${machineId}`));
            }
            if (before) tx.set(ref, { ...had, ...before });
            else tx.delete(ref);
            return true;
        });
        if (taken) await refresh(machineId, gymId);
    }

    /** A machine they added today by mistake. Once they've used it, or said more about it, it stays. */
    async function takeOff(uid, gymId, machineId) {
        const ref = reports().doc(`${gymId}__${machineId}__${uid}`);
        const said = await dataOf(ref);
        if (said?.said !== 'here' || said.chose || said.used || said.addedOn !== dayOf(now())) return;
        await ref.delete();
        await dropIfAlone(gymId, machineId);
        await settleAfter(machineId);
    }

    /** After answers were deleted: a line nobody's answer stands behind goes too. */
    async function dropIfAlone(gymId, machineId) {
        await db.runTransaction(async (tx) => {
            const left = await tx.get(reports().where('gymId', '==', gymId).where('machineId', '==', machineId));
            if (left.docs.some(d => d.data().userId)) return;
            tx.delete(listingRef(gymId, machineId));
            photos.hide(tx, gymId, machineId);
        });
    }

    /** After answers were deleted. A machine nobody has any more needn't be looked up either. */
    async function settleAfter(machineId) {
        await refresh(machineId);
        const ref = suggestions().doc(`machine__${machineId}`);
        const s = await dataOf(ref);
        if (s?.status === 'new' && s.lookup === 'waiting' && (await reports().where('machineId', '==', machineId).limit(1).get()).empty) await ref.delete();
    }

    async function addMachines(uid, location, gymId, only = null) {
        const today = dayOf(now());
        const snap = await mine(uid, 'equipment').get();
        const here = snap.docs.map(d => ({ ...d.data(), id: d.id }))
            // Copied from another gym in one tap: nobody has seen it here until it's used.
            .filter(eq => (only ? eq.id === only : (eq.locationIds || []).includes(location.id) && !(eq.copiedTo || []).includes(location.id)));
        const listed = new Set((await gymRef(gymId).collection('machines').get()).docs.map(d => d.id));
        const already = new Set((await reports().where('userId', '==', uid).where('gymId', '==', gymId).get()).docs.map(d => d.data().machineId));
        const addedToday = uid === ownerUid ? 0 : (await reports().where('userId', '==', uid).where('addedOn', '==', today).get()).size;
        const room = uid === ownerUid ? Infinity : Math.max(0, MACHINES_A_DAY - addedToday);

        const found = new Map();
        const unfinished = new Map(); // their answer is saved, but it never reached the list
        let kept = 0;
        for (const eq of here) {
            const m = await machineToShare(eq);
            if (!m) { kept += 1; continue; }
            if (!already.has(m.id)) found.set(m.id, m);
            else if (!listed.has(m.id)) unfinished.set(m.id, m);
        }
        const adding = [...found.values()].slice(0, room);
        const put = async (m) => {
            await answer(uid, gymId, m.id, 'here', { adding: true, from: location.id }); // first: it stops here once they stopped sharing
            if (m.isNew) await noteNewMachine(m, uid === ownerUid);
            await refresh(m.id);
        };
        const todo = [...adding, ...unfinished.values()].map(m => () => put(m));
        // One that fails is tried once more, and never takes the rest down with it.
        let missed = 0;
        let stopped = null;
        for (let i = 0; i < todo.length && !stopped; i += AT_ONCE) {
            await Promise.all(todo.slice(i, i + AT_ONCE).map(async (run) => {
                try {
                    await run().catch((e) => { if (e instanceof ShareError) throw e; return run(); });
                } catch (error) {
                    if (error instanceof ShareError) { stopped = error; return; }
                    missed += 1;
                    console.error(`❌ A machine didn't reach gym ${gymId}'s list:`, error);
                }
            }));
        }
        if (stopped) throw stopped;
        return { added: Math.max(0, todo.length - missed), keptPrivate: kept, later: found.size - adding.length, missed };
    }

    /** The first person's words for a new machine stand; nobody after them can reword it. */
    async function noteNewMachine(m, byOwner) {
        const ref = suggestions().doc(`machine__${m.id}`);
        await db.runTransaction(async (tx) => {
            if ((await tx.get(ref)).exists) return;
            tx.set(ref, { kind: 'machine', machineId: m.id, facts: m.facts, status: 'new', lookup: 'waiting', on: dayOf(now()), ...(byOwner ? { byOwner: true } : {}) });
        });
    }

    // ── Gyms ─────────────────────────────────────────────────────────

    async function myGym(uid, locationId) {
        if (!isId(locationId)) throw new ShareError('invalid-argument', 'Missing gym');
        const location = await dataOf(mine(uid, 'locations').doc(locationId));
        if (!location) throw new ShareError('not-found', 'That gym isn\'t saved');
        const settings = await dataOf(mine(uid, 'preferences').doc('settings'));
        if (settings?.shareGymLists === false) throw new ShareError('failed-precondition', 'Sharing is off');
        const may = mayShareGym(location);
        if (!may.ok) throw new ShareError('failed-precondition', `This gym stays private (${may.why})`);
        return { ...location, id: locationId };
    }

    async function gymsNear(location, tx = null) {
        const span = 0.02; // degrees, a little over 2 km: more than whichGym ever looks
        const gyms = db.collection('sharedGyms');
        const queries = [
            ...(hasPlace(location) ? [gyms.where('latitude', '>=', location.latitude - span).where('latitude', '<=', location.latitude + span)] : []),
            ...(onAppleMap(location) ? [gyms.where('placeId', '==', location.placeId)] : []),
        ];
        const snaps = await Promise.all(queries.map(q => (tx ? tx.get(q) : q.get())));
        return [...new Map(snaps.flatMap(s => s.docs).map(d => [d.id, { ...d.data(), id: d.id }])).values()];
    }

    /** The shared gym this saved gym is linked to, if it's really there. The link is in the person's own data, so check it. */
    async function linkedGym(location) {
        if (!isId(location.sharedGymId)) return null;
        const gym = await dataOf(gymRef(location.sharedGymId));
        if (!gym) return null;
        if (onAppleMap(location) && gym.placeId === location.placeId) return location.sharedGymId;
        const near = whichGym({ ...location, placeId: null, accuracy: 1000 }, [{ ...gym, id: location.sharedGymId }]);
        return near.gyms.length ? location.sharedGymId : null;
    }

    /** A home of theirs right there, or a gym they don't share close by? */
    const privateBy = async (uid, location) => byPrivatePlace(location, (await mine(uid, 'locations').get()).docs.map(d => ({ ...d.data(), id: d.id })));

    // The same saved gym always gets the same id, so a second tap can't make a second gym.
    const idFor = (uid, locationId) => createHash('sha256').update(`${uid}/${locationId}`).digest('hex').slice(0, 20);
    const link = (uid, locationId, gymId) => db.runTransaction(async (tx) => {
        await stillShared(tx, uid, locationId, gymId);
        tx.set(mine(uid, 'locations').doc(locationId), { sharedGymId: gymId }, { merge: true });
    });
    const townOf = async (l) => ({ town: (await findTown(l.latitude, l.longitude).catch(() => null)) || null });

    /** Their saved gym moved since it was listed: that one is other people's now, so this is a new gym. */
    async function newGymId(uid, location, seen) {
        const first = idFor(uid, location.id);
        return await dataOf(gymRef(first)) && !seen.includes(first) ? idFor(first, hasPlace(location) ? `${location.latitude},${location.longitude}` : location.placeId) : first;
    }
    /** Taken off by the owner. One on Apple's map is off for everybody: nobody looks before the next person lists it. */
    const wasTakenOff = async (gymId, location) => !!(await dataOf(suggestions().doc(`removed__${gymId}`)))
        || (onAppleMap(location) && !(await suggestions().where('gym.placeId', '==', location.placeId).limit(1).get()).empty);

    /** Where a gym from Apple's map was saved goes along only once the app saw that Apple has it there too: somebody may have put the pin on their home. */
    const placeIsSure = (location) => hasPlace(location) && (!onAppleMap(location) || location.placeChecked === true);

    /**
     * @param {string[]} seen - the shared gyms near here when this was decided
     * @param {{looked?: boolean}} [o] - looked: the public map or the owner agreed with the spot
     */
    async function publish(uid, location, seen, { looked = false } = {}) {
        const id = await newGymId(uid, location, seen);
        const withPlace = hasPlace(location) && (looked || placeIsSure(location));
        const gym = {
            name: location.name.trim(),
            ...(onAppleMap(location) ? { placeId: location.placeId } : {}),
            ...(withPlace ? { latitude: location.latitude, longitude: location.longitude, ...(await townOf(location)) } : { town: null }),
        };
        await db.runTransaction(async (tx) => {
            await stillShared(tx, uid, location.id);
            if ((await gymsNear(location, tx)).some(g => whichGym(location, [g]).gyms.length && !seen.includes(g.id))) throw new GymsChanged();
            tx.set(gymRef(id), gym);
            tx.set(mine(uid, 'locations').doc(location.id), { sharedGymId: id, listedGymId: id }, { merge: true });
        });
        return { state: 'shared', gymId: id, ...(await addMachines(uid, location, id)) };
    }

    /** Listed by Apple's id only, and now somebody's phone was there: from here on it's found by place too. */
    async function fillPlace(location, gymId) {
        const missing = (gym) => !!gym && !hasPlace(gym) && gym.placeId === location.placeId;
        if (!onAppleMap(location) || !placeIsSure(location) || !missing(await dataOf(gymRef(gymId)))) return;
        const town = await townOf(location);
        await db.runTransaction(async (tx) => {
            if (missing(await dataOf(gymRef(gymId), tx))) tx.set(gymRef(gymId), { latitude: location.latitude, longitude: location.longitude, ...town }, { merge: true });
        });
    }

    /**
     * Share a saved gym, or add what's new at one that's shared already.
     * @param {{locationId: string, gymId?: string, isNew?: boolean}} ask - gymId or isNew: the answer to "Are you at this gym?"
     * @returns {Promise<{state: 'shared'|'ask'|'waiting'|'declined'|'private', gymId?: string, gyms?: Array, added?: number, keptPrivate?: number, later?: number, missed?: number}>}
     *   private: there's a home of theirs right there
     */
    async function shareGym(uid, ask = {}) {
        const once = async () => {
            const result = await shareOnce(uid, ask);
            if (result.gymId && !(await gymRef(result.gymId).get()).exists) throw new GymsChanged();
            return result;
        };
        return once().catch((e) => { if (e instanceof GymsChanged) return once(); throw e; });
    }

    const appleGymsToday = async (uid, but) => (await suggestions().where('userId', '==', uid).where('on', '==', dayOf(now())).get()).docs
        .filter(d => d.data().apple === true && d.id !== but).length;

    async function shareOnce(uid, { locationId, gymId = null, isNew = false } = {}) {
        const location = await myGym(uid, locationId);
        // What they just answered beats the gym it was linked to before.
        const linked = !isNew && (!gymId || gymId === location.sharedGymId) && await linkedGym(location);
        if (linked) {
            await fillPlace(location, linked);
            return { state: 'shared', gymId: linked, ...(await addMachines(uid, location, linked)) };
        }

        const { answer: found, gyms } = whichGym(location, await gymsNear(location));
        const apple = onAppleMap(location);
        // They said it's another gym: never joined to the listed one behind their back, unless Apple says it's the same.
        const picked = apple && gyms[0]?.placeId === location.placeId ? gyms[0] : found === 'same' && !isNew && !gymId ? gyms[0]
            : gyms.find(g => g.id === (isNew ? idFor(uid, locationId) : gymId)) || (found === 'same' && !isNew ? gyms[0] : null);
        if (picked) {
            await link(uid, locationId, picked.id);
            await fillPlace(location, picked.id);
            return { state: 'shared', gymId: picked.id, ...(await addMachines(uid, location, picked.id)) };
        }
        if (found === 'ask' && !isNew) return { state: 'ask', gyms: gyms.map(({ id, name, town }) => ({ id, name, town: town || null })) };
        if (!nameIsFit(location.name)) throw new ShareError('invalid-argument', 'That name can\'t be shown to others');

        // A new gym waits: a home address shown to strangers can't be taken back. One on Apple's map
        // goes up at once (Kevin, Dec 31, 2026): all it shows is Apple's id, never a spot from an account.
        const id = idFor(uid, locationId);
        const seen = gyms.map(g => g.id);
        const newId = await newGymId(uid, location, seen);
        if (await wasTakenOff(newId, location)) return { state: 'declined' };
        const by = await privateBy(uid, location);
        if (by === 'home') return { state: 'private' };
        // Everyone else's is looked at anyway, and that they keep a gym private is theirs to know.
        if (uid === ownerUid && (!by || apple)) return publish(uid, location, seen);
        const ref = suggestions().doc(`gym__${id}`);
        const had = await dataOf(ref);
        if (had?.status === 'declined') return { state: 'declined' };
        // A second gym at a listed one's spot is most often the same gym, so that's always looked at.
        const near = gyms[0]?.name || null;
        const listNow = async (o) => {
            await ref.set({ kind: 'gym', status: 'public', userId: uid, locationId, name: location.name.trim(), gymId: newId, on: dayOf(now()), ...(apple ? { apple } : {}) });
            return publish(uid, location, seen, o);
        };
        if (apple && !near && await appleGymsToday(uid, ref.id) < APPLE_GYMS_A_DAY) return listNow();
        if (!had && !near && hasPlace(location) && isPublicGym(location, await findPublicGym(location).catch(() => []))) return listNow({ looked: true });
        // Name and town only. The exact spot stays in the person's account until it's approved.
        if (!had) await ref.set({ kind: 'gym', status: 'waiting', userId: uid, locationId, name: location.name.trim(), near, ...(by && uid === ownerUid ? { byPrivate: true } : {}), ...(hasPlace(location) ? await townOf(location) : { town: null }), on: dayOf(now()) });
        return { state: 'waiting' };
    }

    /**
     * It's a home or a private gym after all: everything they put on its list comes off, photos
     * too. If nobody else has added anything, the gym goes as well, as if it was never shared.
     * With `keep` they only took a public gym out of their own list: what they said is erased, and
     * the list, which is everyone's, stays as it is. Never for a home, whatever the phone says.
     * @returns {Promise<{state: 'removed'|'stays'}>} stays: it's other people's list as well
     */
    async function leaveGym(uid, { locationId, keep = false } = {}) {
        // Marked first: a share still running adds nothing after this, so what is read below is all there is.
        const location = isId(locationId) && await db.runTransaction(async (tx) => {
            const ref = mine(uid, 'locations').doc(locationId);
            const snap = await tx.get(ref);
            if (snap.exists && snap.data().shared === true) tx.set(ref, { shared: false }, { merge: true });
            return snap.exists ? snap.data() : null;
        });
        if (!location) throw new ShareError('not-found', 'That gym isn\'t saved');
        const asked = suggestions().doc(`gym__${idFor(uid, locationId)}`);
        if (['waiting', 'public', 'approved'].includes((await dataOf(asked))?.status)) await asked.delete();
        const gymId = isId(location.sharedGymId) ? location.sharedGymId : null;
        if (!gymId) return { state: 'removed' };
        // Read before `shared` went off, and the same when a lost answer is asked again.
        const isPublic = keep === true && location.leaving !== true && !isHomeGym(location)
            && !(soundsPrivate(location.name) && location.publicPlace !== true) && await privateBy(uid, location) !== 'home';
        if (!isPublic) await photos.takeBack(uid, { gymId });
        // In one step with taking the gym away, so nobody can join it in between.
        const { all, own, stays } = await db.runTransaction(async (tx) => {
            const all = (await tx.get(reports().where('gymId', '==', gymId))).docs;
            const own = all.filter(d => d.data().userId === uid);
            // Only whoever listed it takes the gym itself off. The others may have nothing on its list right now.
            const theirs = gymId === idFor(uid, locationId) || (own.length > 0 && location.listedGymId === gymId);
            const cleared = (await tx.get(suggestions().doc(`cleared__${gymId}`))).exists;
            const hasList = isPublic && !(await tx.get(gymRef(gymId).collection('machines').limit(1))).empty;
            const stays = hasList || !theirs || cleared || all.some(d => d.data().userId && d.data().userId !== uid);
            if (!stays) tx.delete(gymRef(gymId));
            return { all, own, stays };
        });
        if (stays) {
            const added = own.map(d => d.data()).filter(a => a.addedOn).map(a => a.machineId);
            for (const d of own) await d.ref.delete();
            if (isPublic) return { state: 'stays' };
            // What only they added goes. The rest stays as it is: no refresh, which would work it out without their answers.
            for (const machineId of added) {
                await dropIfAlone(gymId, machineId);
                await settleAfter(machineId);
            }
            return { state: 'stays' };
        }
        const machineIds = new Set(own.map(d => d.data().machineId));
        await photos.dropGym(gymId);
        await db.recursiveDelete(gymRef(gymId));
        for (const d of all) await d.ref.delete();
        for (const id of machineIds) await settleAfter(id);
        await mine(uid, 'locations').doc(locationId).set({ sharedGymId: null }, { merge: true });
        return { state: 'removed' };
    }

    // ── Answers about one machine ────────────────────────────────────

    /** They just put a machine in their own list at a gym they share: it joins the gym's list at once. */
    async function addNow(uid, location, gymId, equipmentId) {
        const eq = isId(equipmentId) && await dataOf(mine(uid, 'equipment').doc(equipmentId));
        if (!eq || !(eq.locationIds || []).includes(location.id) || await privateBy(uid, location) === 'home') return { state: 'private' };
        const m = await machineToShare(eq);
        if (!m) return { state: 'private' };
        const said = async () => dataOf(reports().doc(`${gymId}__${m.id}__${uid}`));
        if ((await said())?.said === 'gone') await answer(uid, gymId, m.id, 'here', { from: location.id });
        else if ((await dataOf(listingRef(gymId, m.id)))) await answer(uid, gymId, m.id, 'here', { adding: true, from: location.id });
        else await addMachines(uid, location, gymId, equipmentId);
        if (!(await said())) return { state: 'later' };
        await refresh(m.id);
        return { state: (await dataOf(listingRef(gymId, m.id)))?.state || 'gone', machineId: m.id };
    }

    /**
     * "I used it", "It's here", "Not here", and what the label says it starts at.
     * @param {{locationId: string, said: 'used'|'here'|'gone'|'undo'|'added'|'unadd', machineId?: string, equipmentId?: string, lb?: number, on?: string}} ask -
     *   equipmentId: one of their own · machineId: a line on the gym's list · undo: takes back their "Not here" · added: just put in their own list at this gym · unadd: that was a mistake · on: the day of the workout
     */
    async function reportMachine(uid, { locationId, said, machineId = null, equipmentId = null, lb = null, on = null } = {}) {
        if (!SAID.includes(said)) throw new ShareError('invalid-argument', 'Missing answer');
        if (lb !== null && !(Number.isFinite(lb) && lb > 0 && lb <= 1000)) throw new ShareError('invalid-argument', 'That starting weight doesn\'t look right');
        const location = await myGym(uid, locationId);
        let gymId = await linkedGym(location);
        // Its gym was taken off, most often as a second copy: carry on at the one that's still listed there.
        if (!gymId && location.sharedGymId) gymId = (await shareGym(uid, { locationId })).gymId || null;
        if (!gymId) throw new ShareError('failed-precondition', 'This gym isn\'t shared');

        let id = machineId;
        if (said === 'undo' || said === 'unadd') {
            if (!isId(id)) throw new ShareError('invalid-argument', 'Missing machine');
            await (said === 'undo' ? takeBack : takeOff)(uid, gymId, id);
            return { state: (await dataOf(listingRef(gymId, id)))?.state || 'gone' };
        }
        if (said === 'added') return addNow(uid, location, gymId, equipmentId);
        if (equipmentId) {
            const eq = isId(equipmentId) && await dataOf(mine(uid, 'equipment').doc(equipmentId));
            const m = eq && await machineToShare(eq);
            if (!m) return { state: 'private' };
            // A plan fills in the machine from their usual gym. That doesn't put it in this one.
            if (said === 'used' && eq.locationIds?.length && !eq.locationIds.includes(locationId)) return { state: 'elsewhere' };
            id = m.id;
            const known = await reports().where('machineId', '==', id).where('gymId', '==', gymId).limit(1).get();
            if (known.empty) {
                // Nor does anything new go up from a gym with a home of theirs right there.
                if (said === 'gone' || await privateBy(uid, location) === 'home') return { state: 'private' };
                const { added } = await addMachines(uid, location, gymId, equipmentId);
                if (!added) return { state: 'later' };
            }
        } else if (!isId(id) || !(await listingRef(gymId, id).get()).exists) {
            throw new ShareError('not-found', 'That machine isn\'t on this gym\'s list');
        }
        if (said === 'gone' && uid !== ownerUid) {
            const today = (await reports().where('userId', '==', uid).where('on', '==', dayOf(now())).get()).docs.map(d => d.data());
            if (today.filter(r => r.gymId === gymId && r.said === 'gone' && r.machineId !== id).length >= GONE_A_DAY) return { state: 'enough' };
        }
        await answer(uid, gymId, id, said, { lb, from: location.id, on: said === 'used' ? on : null });
        await refresh(id);
        const line = await dataOf(listingRef(gymId, id));
        return { state: line ? line.state : 'gone' };
    }

    // ── Photos, and one machine listed twice ─────────────────────────

    /**
     * Put their own photo of a machine on the gym's list. Only one taken at this very gym
     * goes up: never one from a home or another gym, though it's the same machine.
     * @returns {Promise<{state: 'shared'|'waiting'|'private'|'taken'|'refused'|'later'|'unfit'}>}
     */
    async function sharePhoto(uid, { locationId, equipmentId } = {}) {
        const location = await myGym(uid, locationId);
        const gymId = await linkedGym(location);
        if (!gymId || !isId(equipmentId) || await privateBy(uid, location) === 'home') return { state: 'private' };
        const [eq, photo] = await Promise.all([dataOf(mine(uid, 'equipment').doc(equipmentId)), dataOf(mine(uid, 'machinePhotos').doc(equipmentId))]);
        if (!eq || !photo || photo.at !== locationId || !(eq.locationIds || []).includes(locationId)) return { state: 'private' };
        const m = await machineToShare(eq);
        if (!m || !(await dataOf(listingRef(gymId, m.id)))) return { state: 'private' };
        const name = [m.facts.maker, m.facts.name].filter(Boolean).join(' ');
        const state = await photos.put({ uid, gymId, machineId: m.id, equipmentId, name, photo }, (tx) => stillShared(tx, uid, locationId, gymId));
        return { state };
    }

    /** They took their photo off the machine, or took a new one somewhere else. */
    const unsharePhoto = async (uid, { equipmentId } = {}) => {
        if (!isId(equipmentId)) throw new ShareError('invalid-argument', 'Missing machine');
        return { state: 'private', removed: await photos.takeBack(uid, { equipmentId }) };
    };

    /** @param {{locationId: string, machineId?: string, equipmentId?: string, undo?: boolean}} ask */
    async function reportPhoto(uid, { locationId, machineId = null, equipmentId = null, undo = false } = {}) {
        // Seeing the list is enough: reporting works with their own sharing off too.
        const location = isId(locationId) && await dataOf(mine(uid, 'locations').doc(locationId));
        const gymId = location && await linkedGym(location);
        const eq = !machineId && isId(equipmentId) && await dataOf(mine(uid, 'equipment').doc(equipmentId));
        const id = eq ? (await machineToShare(eq))?.id : machineId;
        if (!gymId || !isId(id)) throw new ShareError('not-found', 'That photo isn\'t there any more');
        if (undo) return { state: await photos.putBack(gymId, id, uid) ? 'shown' : 'gone' };
        const state = await photos.report(uid, gymId, id);
        return { state };
    }

    /** "Listed twice": two machines everyone can already see are one. The owner looks. Nothing private goes along. */
    async function sameMachine(uid, { equipmentId, otherId } = {}) {
        if (!isId(equipmentId) || !isId(otherId)) throw new ShareError('invalid-argument', 'Missing machine');
        const listed = async (id) => {
            const eq = await dataOf(mine(uid, 'equipment').doc(id));
            const m = eq && await machineToShare(eq);
            const what = m && await factsOf(m.id);
            return what ? { id: m.id, name: [what.facts.maker, what.facts.name].join(' ') } : null;
        };
        const both = (await Promise.all([listed(equipmentId), listed(otherId)]));
        if (both.some(m => !m)) return { state: 'private' };
        if (both[0].id === both[1].id) return { state: 'one' };
        const [a, b] = both.sort((x, y) => x.id.localeCompare(y.id));
        const today = dayOf(now());
        const flagged = (await suggestions().where('userId', '==', uid).get()).docs.filter(d => d.data().kind === 'same' && d.data().on === today).length;
        if (uid !== ownerUid && flagged >= SAME_A_DAY) return { state: 'enough' };
        const ref = suggestions().doc(`same__${createHash('sha256').update(`${a.id}/${b.id}`).digest('hex').slice(0, 20)}`);
        if (!(await dataOf(ref))) await ref.set({ kind: 'same', userId: uid, a, b, on: today });
        return { state: 'noted' };
    }

    // ── What the owner settles ───────────────────────────────────────

    const machinesAt = async (gymId) => [...new Set((await reports().where('gymId', '==', gymId).get()).docs.map(d => d.data().machineId))];

    /** Every choice here can be taken back with its opposite, except emptyGym. */
    const OWNER = {
        approveGym: async ({ id }) => {
            const ref = suggestions().doc(`gym__${id}`);
            const s = await dataOf(ref);
            if (!s) throw new ShareError('not-found', 'That gym isn\'t waiting any more');
            // Read it again: they may have made it private, moved it or renamed it since.
            const location = await myGym(s.userId, s.locationId);
            if (location.name.trim() !== s.name) {
                await ref.set({ name: location.name.trim() }, { merge: true });
                throw new ShareError('failed-precondition', 'They renamed it. Look at the new name first.');
            }
            const { answer: found, gyms } = whichGym(location, await gymsNear(location));
            if (await privateBy(s.userId, location) === 'home') throw new ShareError('failed-precondition', 'There\'s a home right there, so this one stays private');
            const same = found === 'same' && !s.near ? gyms[0].id : null; // near: the owner saw it, and said it's a second gym
            const seen = gyms.map(g => g.id);
            if (!same && await wasTakenOff(await newGymId(s.userId, location, seen), location)) throw new ShareError('failed-precondition', 'That gym was taken off the shared lists before. It goes back under "Taken off".');
            if (same) await link(s.userId, s.locationId, same);
            const result = same
                ? { state: 'shared', gymId: same, ...(await addMachines(s.userId, location, same)) }
                : await publish(s.userId, location, seen, { looked: true });
            await ref.set({ status: 'approved', gymId: result.gymId }, { merge: true });
            return result;
        },
        declineGym: async ({ id }) => {
            const ref = suggestions().doc(`gym__${id}`);
            if (!(await dataOf(ref))) throw new ShareError('not-found', 'That gym isn\'t waiting any more');
            await ref.set({ status: 'declined' }, { merge: true });
            return { state: 'declined' };
        },
        removeGym: async ({ id }) => {
            const gym = await dataOf(gymRef(id));
            if (!gym) throw new ShareError('not-found', 'That gym isn\'t shared');
            await suggestions().doc(`removed__${id}`).set({
                kind: 'removed-gym', gym, on: dayOf(now()),
                machines: (await gymRef(id).collection('machines').get()).docs.map(d => ({ id: d.id, line: d.data() })),
            });
            await photos.dropGym(id);
            await db.recursiveDelete(gymRef(id));
            await suggestions().doc(`cleared__${id}`).delete();
            return { state: 'removed' };
        },
        restoreGym: async ({ id }) => {
            const ref = suggestions().doc(`removed__${id}`);
            const s = await dataOf(ref);
            if (!s) throw new ShareError('not-found', 'That gym wasn\'t removed');
            await gymRef(id).set(s.gym);
            // The lines as they were, for what people who left had added. Then today's answers on top.
            for (const m of s.machines || []) if (await factsOf(m.id)) await listingRef(id, m.id).set(m.line);
            for (const machineId of await machinesAt(id)) await refresh(machineId);
            await ref.delete();
            return { state: 'shared', gymId: id };
        },
        // For a list that went up by mistake. The gym stays, and so do people's own
        // machines: one comes back when somebody uses it there.
        emptyGym: async ({ id }) => {
            if (!(await dataOf(gymRef(id)))) throw new ShareError('not-found', 'That gym isn\'t shared');
            const lines = (await gymRef(id).collection('machines').get()).docs;
            const said = (await reports().where('gymId', '==', id).get()).docs;
            const disputes = (await suggestions().where('gymId', '==', id).get()).docs.filter(d => ['dispute', 'left'].includes(d.data().kind));
            const machineIds = new Set([...lines.map(d => d.id), ...said.map(d => d.data().machineId)]);
            // Answers first: stopped halfway, a second tap still finds the lines.
            // Others are still at this gym, though nothing they said is left to show it.
            if (said.some(d => ![undefined, ownerUid].includes(d.data().userId))) await suggestions().doc(`cleared__${id}`).set({ kind: 'cleared', gymId: id });
            for (const d of [...said, ...disputes, ...lines]) await d.ref.delete();
            await photos.dropGym(id);
            for (const machineId of machineIds) {
                await dropIfAlone(id, machineId); // one added this very moment
                await settleAfter(machineId);
            }
            return { state: 'empty', removed: lines.length };
        },
        // The last word on "is it there", until someone uses it again.
        settleListing: async ({ id, machineId, there }) => {
            if (!isId(machineId) || typeof there !== 'boolean') throw new ShareError('invalid-argument', 'Missing choice');
            if (!(await dataOf(gymRef(id)))) throw new ShareError('not-found', 'That gym isn\'t shared');
            await answer(ownerUid, id, machineId, there ? 'here' : 'gone', { final: true });
            await refresh(machineId);
            return { state: there ? 'listed' : 'gone' };
        },
        // checked: "yes, it's real" · hidden: nobody else sees it, at any gym
        settleMachine: async ({ id, checked = null, hidden = null }) => {
            const ref = suggestions().doc(`machine__${id}`);
            if (!(await dataOf(ref))) throw new ShareError('not-found', 'That isn\'t a new machine');
            await ref.set({
                status: 'settled',
                ...(typeof checked === 'boolean' ? { owner: checked } : {}),
                ...(typeof hidden === 'boolean' ? { hidden } : {}),
            }, { merge: true });
            await refresh(id);
            // refresh only sees gyms with an answer. This one goes everywhere, also where whoever added it has left.
            if (hidden) for (const g of (await db.collection('sharedGyms').get()).docs) await db.runTransaction(async (tx) => { tx.delete(listingRef(g.id, id)); photos.hide(tx, g.id, id); });
            return { state: 'settled' };
        },
    };

    Object.assign(OWNER, {
        photoBack: async ({ id, machineId }) => {
            if (!isId(machineId) || !(await photos.putBack(id, machineId))) throw new ShareError('not-found', 'That photo isn\'t there any more');
            return { state: 'shown' };
        },
        photoGone: async ({ id, machineId }) => {
            if (!isId(machineId)) throw new ShareError('invalid-argument', 'Missing choice');
            await photos.refuse(id, machineId);
            return { state: 'gone' };
        },
        // Whoever put this photo up is out, and every photo of theirs with them. "People" lets them back in.
        removePerson: async ({ id, machineId }) => {
            const uid = isId(machineId) ? await photos.whose(id, machineId) : null;
            if (!uid) throw new ShareError('not-found', 'That photo isn\'t there any more');
            if (uid === ownerUid) throw new ShareError('failed-precondition', 'That\'s your own photo');
            await shutOut(uid); // first, so nothing new comes in meanwhile
            await photos.refuseAll(uid);
            return { state: 'out' };
        },
        doneSame: async ({ id }) => {
            const ref = suggestions().doc(id);
            if ((await dataOf(ref))?.kind === 'same') await ref.delete();
            return { state: 'done' };
        },
    });

    /**
     * What people the owner picked may answer: only what waits right now, never their own, and the
     * Undo of an answer they gave in the last day (a photo has no Undo). Who answered is kept in approverAnswers/{key}.
     */
    const photoWaits = ({ id, machineId }) => ({
        key: `photo__${id}__${machineId}`, final: true,
        waits: async (uid) => { const p = await dataOf(db.collection('gymPhotos').doc(`${id}__${machineId}`)); return ['waiting', 'reported'].includes(p?.state) && p.userId !== uid; },
    });
    const gymWaits = ({ id }) => ({
        key: `gym__${id}`,
        waits: async (uid) => { const g = await dataOf(suggestions().doc(`gym__${id}`)); return g?.status === 'waiting' && !g.byPrivate && g.userId !== uid; },
    });
    const undoOnly = ({ id }) => ({ key: `gym__${id}` });
    const APPROVER = {
        photoBack: photoWaits, photoGone: photoWaits,
        approveGym: gymWaits, declineGym: gymWaits, removeGym: undoOnly, restoreGym: undoOnly,
        settleListing: ({ id, machineId }) => ({ key: `listing__${id}__${machineId}`, waits: async () => !!(await dataOf(suggestions().doc(`dispute__${id}__${machineId}`))) }),
    };

    async function decideShared(uid, { action, ...rest } = {}) {
        const helps = uid !== ownerUid && Object.hasOwn(APPROVER, action) && await isApprover(uid);
        if (uid !== ownerUid && !helps) throw new ShareError('permission-denied', 'Only the owner can do that');
        if (!Object.hasOwn(OWNER, action) || !isId(rest.id)) throw new ShareError('invalid-argument', 'Missing choice');
        if (!helps) return OWNER[action](rest);
        if (rest.machineId !== undefined && !isId(rest.machineId)) throw new ShareError('invalid-argument', 'Missing choice');
        const { key, waits, final } = APPROVER[action](rest);
        const answered = db.collection('approverAnswers').doc(key);
        const last = await dataOf(answered);
        const theirs = !final && last?.userId === uid && now() - new Date(last.at) < 24 * 60 * 60 * 1000;
        if (!(waits && await waits(uid)) && !theirs) throw new ShareError('failed-precondition', 'Somebody answered that already');
        const result = await OWNER[action](rest);
        await answered.set({ userId: uid, action, at: now().toISOString(), id: rest.id, ...(rest.machineId ? { machineId: rest.machineId } : {}) });
        return result;
    }

    /** Everything kept about what one person said, for "download my data". */
    async function myAnswers(uid) {
        const [said, asked] = await Promise.all([reports(), suggestions()].map(c => c.where('userId', '==', uid).get()));
        return { answers: said.docs.map(d => d.data()), gymsAsked: asked.docs.map(d => d.data()).filter(d => d.kind !== 'same'), saidTwice: asked.docs.map(d => d.data()).filter(d => d.kind === 'same') };
    }

    /** Everything about photos and doubles comes in through one door. */
    const PHOTO = { share: sharePhoto, unshare: unsharePhoto, report: reportPhoto, same: sameMachine };
    async function machinePhoto(uid, { action, ...rest } = {}) {
        if (!Object.hasOwn(PHOTO, action)) throw new ShareError('invalid-argument', 'Missing choice');
        return PHOTO[action](uid, rest);
    }

    return { shareGym, leaveGym, reportMachine, machinePhoto, decideShared, myAnswers, refresh };
}

module.exports = { makeSharedLibrary, isPublicGym, ShareError, MACHINES_A_DAY };

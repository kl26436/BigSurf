// The daily alert about what waits for the owner, and what the people the owner
// picked to help (access.js, approver) see of it. The app's list is
// js/core/data/needs-you.js: both ask for the same things.
//
//   appSettings/needsYou  { keys: [...] }  what was waiting at the last alert. No rule
//                         opens it to a phone.

const { needsLine, needsTotal } = require('./needs-line');

const last = (db) => db.collection('appSettings').doc('needsYou');

/** Everything waiting now, a key each. A photo that is reported after it waited is new again. */
async function waitingNow(db) {
    const from = (name) => db.collection(name);
    // select: a report carries its screenshots, and none are needed here.
    const [people, photos, gyms, machines, reports] = (await Promise.all([
        from('access').where('status', '==', 'waiting').select('quiet').get(),
        from('gymPhotos').where('state', 'in', ['reported', 'waiting']).select('state', 'userId').get(),
        from('catalogSuggestions').where('kind', '==', 'gym').where('status', '==', 'waiting').select('userId', 'byPrivate').get(),
        from('catalogSuggestions').where('kind', 'in', ['dispute', 'same']).select('kind').get(),
        from('errorLogs').where('kind', '==', 'problem-report').where('open', '==', true).select('kind').get(),
    ])).map((snap) => snap.docs);
    return [
        // Someone who asked had their own alert, unless there were too many that day.
        ...people.map((d) => ({ kind: 'people', key: `people:${d.id}`, told: d.data().quiet !== true })),
        ...photos.map((d) => ({ kind: 'photos', key: `photos:${d.id}:${d.data().state}`, shared: true, by: d.data().userId })),
        ...gyms.map((d) => ({ kind: 'gyms', key: `gyms:${d.id}`, shared: !d.data().byPrivate, by: d.data().userId })),
        ...machines.map((d) => ({ kind: 'machines', key: `machines:${d.id}`, shared: d.data().kind === 'dispute' })),
        ...reports.map((d) => ({ kind: 'reports', key: `reports:${d.id}` })),
    ];
}

/** Never their own photo or gym: somebody else looks at those. */
const forThem = (uid) => (w) => w.shared && w.by !== uid;

/** null when nothing came in since the last alert */
function messageFor(now, before) {
    if (!now.some((w) => !w.told && !before.has(w.key))) return null;
    const counts = {};
    for (const { kind } of now) counts[kind] = (counts[kind] || 0) + 1;
    const n = needsTotal(counts);
    return { title: n === 1 ? '1 thing needs you' : `${n} things need you`, body: needsLine(counts), tag: 'needs-you', data: { url: '/?open=needs' } };
}

/** @returns {Promise<{message: object|null, others: Array<{uid: string, message: object}>, waiting: string[]}>} message: the owner's, others: the approvers' */
async function whatsNew(db, approvers = []) {
    const now = await waitingNow(db);
    const before = new Set((await last(db).get()).data()?.keys || []);
    return {
        message: messageFor(now, before),
        others: approvers.map((uid) => ({ uid, message: messageFor(now.filter(forThem(uid)), before) })).filter((o) => o.message),
        waiting: now.map((w) => w.key),
    };
}

const PHOTOS_AT_ONCE = 25; // an answer can carry 10 MB

/** What waits, for someone the owner picked. Never whose it is, or that the owner keeps a gym private. */
async function forApprover(db, uid, { count = false } = {}) {
    const items = (await waitingNow(db)).filter(forThem(uid));
    const counts = Object.fromEntries(['photos', 'gyms', 'machines'].map((kind) => [kind, items.filter((w) => w.kind === kind).length]));
    if (count) return { counts };
    const read = async (kind, name) => {
        const ids = items.filter((w) => w.kind === kind).sort((a, b) => b.key.endsWith(':reported') - a.key.endsWith(':reported')).slice(0, kind === 'photos' ? PHOTOS_AT_ONCE : 100).map((w) => w.key.split(':')[1]);
        return (await Promise.all(ids.map((id) => db.collection(name).doc(id).get()))).filter((d) => d.exists).map((d) => ({ id: d.id, ...d.data() }));
    };
    const [photos, gyms, machines] = await Promise.all([read('photos', 'gymPhotos'), read('gyms', 'catalogSuggestions'), read('machines', 'catalogSuggestions')]);
    const gymIds = [...new Set(photos.map((p) => p.gymId))];
    const names = await Promise.all(gymIds.map(async (id) => [id, (await db.collection('sharedGyms').doc(id).get()).data()?.name || null]));
    return {
        counts,
        photos: photos.map(({ id, gymId, machineId, name = '', state, picture }) => ({ id, gymId, machineId, name, state, picture: { full: picture?.full || picture?.thumb || null } })),
        gyms: gyms.map(({ id, kind, name, town = null, near = null }) => ({ id, kind, name, town, near })),
        machines: machines.map(({ id, kind, gymId, machineId, gym, facts }) => ({ id, kind, gymId, machineId, gym, facts: { maker: facts?.maker || '', name: facts?.name || '' } })),
        gymNames: Object.fromEntries(names),
    };
}

const remember = (db, waiting) => last(db).set({ keys: waiting });

module.exports = { whatsNew, remember, forApprover };

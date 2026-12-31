// The daily alert about what waits for the owner. The app's list is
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
        from('gymPhotos').where('state', 'in', ['reported', 'waiting']).select('state').get(),
        from('catalogSuggestions').where('kind', '==', 'gym').where('status', '==', 'waiting').select('kind').get(),
        from('catalogSuggestions').where('kind', 'in', ['dispute', 'same']).select('kind').get(),
        from('errorLogs').where('kind', '==', 'problem-report').where('open', '==', true).select('kind').get(),
    ])).map((snap) => snap.docs);
    return [
        // Someone who asked had their own alert, unless there were too many that day.
        ...people.map((d) => ({ kind: 'people', key: `people:${d.id}`, told: d.data().quiet !== true })),
        ...photos.map((d) => ({ kind: 'photos', key: `photos:${d.id}:${d.data().state}` })),
        ...gyms.map((d) => ({ kind: 'gyms', key: `gyms:${d.id}` })),
        ...machines.map((d) => ({ kind: 'machines', key: `machines:${d.id}` })),
        ...reports.map((d) => ({ kind: 'reports', key: `reports:${d.id}` })),
    ];
}

/** @returns {Promise<{message: object|null, waiting: string[]}>} message: null when nothing came in since the last one */
async function whatsNew(db) {
    const now = await waitingNow(db);
    const before = new Set((await last(db).get()).data()?.keys || []);
    const waiting = now.map((w) => w.key);
    if (!now.some((w) => !w.told && !before.has(w.key))) return { message: null, waiting };
    const counts = {};
    for (const { kind } of now) counts[kind] = (counts[kind] || 0) + 1;
    const n = needsTotal(counts);
    return {
        message: { title: n === 1 ? '1 thing needs you' : `${n} things need you`, body: needsLine(counts), tag: 'needs-you', data: { url: '/?open=needs' } },
        waiting,
    };
}

const remember = (db, waiting) => last(db).set({ keys: waiting });

module.exports = { whatsNew, remember };

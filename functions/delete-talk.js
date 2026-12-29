// Delete one talk with the coach — functions/delete-talk.js
//
// Server-only (not mirrored): the coach's own records of it (coachTraces) can't
// be reached from the app. The conversation is users/{uid}/coachHistory/{id};
// its records carry the same threadId, except those from a workout or about a
// plan, which only have a time. The app sends when that day began and ended
// where the person is, for a day's conversation (talk_2027-01-06).

const OWN_ID = ['live', 'plan']; // index.js gives these a threadId of their own
const DAY_MS = 26 * 3600000;     // the longest day there is, and a little

/** @returns {Promise<number|null>} how many records went, null when the request makes no sense */
async function deleteTalk(db, uid, { id, from, to } = {}) {
    if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) return null;
    const [start, end] = [Date.parse(from), Date.parse(to)];
    const day = id.startsWith('talk_') && end > start && end - start <= DAY_MS;
    if (id.startsWith('talk_') && !day) return null;

    const snap = await db.collection('coachTraces').where('userId', '==', uid).select('threadId', 'mode', 'createdAt').get();
    const its = snap.docs.filter((d) => {
        const { threadId, mode, createdAt } = d.data();
        if (threadId === id) return true;
        const at = Date.parse(createdAt);
        return day && OWN_ID.includes(mode) && at >= start && at < end;
    });
    await Promise.all(its.map(d => d.ref.delete()));
    // Last, so a failure before this leaves it in the list to try again.
    await db.collection('users').doc(uid).collection('coachHistory').doc(id).delete();
    return its.length;
}

module.exports = { deleteTalk };

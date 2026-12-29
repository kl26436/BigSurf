// Old logs go away by themselves — functions/old-logs.js
//
// Server-only (not mirrored). index.js runs this once a day. Error logs and
// coach records say what someone trained, wrote and has injured, and nobody
// reads them after a few weeks. Problem reports have `sentAt` and no
// `timestamp`, so they never match here: those stay until Kevin clears them.

const KEEP_DAYS = 90;
const PAGE = 300;
/** Both write their time as an ISO string. */
const LOGS = [
    { name: 'errorLogs', field: 'timestamp' },
    { name: 'coachTraces', field: 'createdAt' },
];

/** @returns {Promise<object>} how many went, by collection */
async function clearOldLogs(db, now = new Date()) {
    const before = new Date(now.getTime() - KEEP_DAYS * 86400000).toISOString();
    const cleared = {};
    for (const { name, field } of LOGS) {
        cleared[name] = 0;
        for (;;) {
            const snap = await db.collection(name).where(field, '<', before).limit(PAGE).get();
            await Promise.all(snap.docs.map(d => d.ref.delete()));
            cleared[name] += snap.size;
            if (snap.size < PAGE) break;
        }
    }
    return cleared;
}

module.exports = { clearOldLogs, KEEP_DAYS };

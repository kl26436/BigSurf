// Is Google still backing up the database? — functions/backup-watch.js
//
// Server-only (not mirrored). index.js runs this once a day. The backups are
// Google's own (a daily schedule on the database), and Google sends nothing
// when they stop, so this asks for the list and complains when it is old.

// Google picks the time of day, so two backups can be well over 24 hours apart.
const MAX_AGE_HOURS = 48;

/** @returns {string|null} what is wrong, in words for a phone notification */
function backupProblem(backups, database, nowMs) {
    const times = (backups || [])
        .filter(b => b.database === database && b.state === 'READY')
        .map(b => Date.parse(b.snapshotTime))
        .filter(Number.isFinite);
    if (!times.length) return 'There is no backup of the app\'s data.';
    const hours = (nowMs - Math.max(...times)) / 3600000;
    if (hours <= MAX_AGE_HOURS) return null;
    return `The last backup of the app's data is ${Math.floor(hours / 24)} days old.`;
}

/**
 * @param {object} deps
 * @param {string} deps.project
 * @param {Function} deps.getToken  resolves to a Google access token
 * @param {Function} [deps.fetchFn]
 * @param {number} [deps.nowMs]
 * @returns {Promise<string|null>} the problem, or null when all is well
 */
async function checkBackups({ project, getToken, fetchFn = fetch, nowMs = Date.now() }) {
    // Not being able to look counts as a problem: silence must mean "fine".
    try {
        const res = await fetchFn(`https://firestore.googleapis.com/v1/projects/${project}/locations/-/backups`, {
            headers: { Authorization: `Bearer ${await getToken()}` },
        });
        if (!res.ok) return `The daily backup check was refused (${res.status}).`;
        const body = await res.json();
        return backupProblem(body.backups, `projects/${project}/databases/(default)`, nowMs);
    } catch (e) {
        return `The daily backup check failed: ${e.message}`;
    }
}

module.exports = { backupProblem, checkBackups, MAX_AGE_HOURS };

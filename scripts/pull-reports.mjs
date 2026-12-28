// Saves the problem reports people sent from the app to backups/problem-reports/:
// reports.md with the words and details, one .jpg per screenshot. Read-only.
//
// backups/ on purpose: git ignores it and hosting never uploads it, and these
// files hold other people's words and screens.
//
// Needs GOOGLE_APPLICATION_CREDENTIALS, like backup-user-data.mjs.
//
//     node scripts/pull-reports.mjs          every report
//     node scripts/pull-reports.mjs 7        the last 7 days

import admin from 'firebase-admin';
import { mkdirSync, writeFileSync } from 'node:fs';
import { filesFor } from './lib/report-files.mjs';
import { projectFromKey } from './lib/projects.mjs';

const OUT = 'backups/problem-reports';

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    console.error('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first (see backup-user-data.mjs).');
    process.exit(1);
}
const days = process.argv[2] === undefined ? null : Number(process.argv[2]);
if (days !== null && !(days > 0)) {
    console.error('Usage: node scripts/pull-reports.mjs [days]');
    process.exit(1);
}

admin.initializeApp({ projectId: projectFromKey() });
const snap = await admin.firestore().collection('errorLogs').where('kind', '==', 'problem-report').get();
const since = days ? new Date(Date.now() - days * 86400000).toISOString() : '';
const reports = snap.docs.map((d) => ({ ...d.data(), id: d.id })).filter((r) => String(r.sentAt) >= since);

mkdirSync(OUT, { recursive: true });
const files = filesFor(reports);
for (const f of files) writeFileSync(`${OUT}/${f.name}`, f.data);
console.log(`${reports.length} report${reports.length === 1 ? '' : 's'}, ${files.length - 1} screenshot${files.length === 2 ? '' : 's'}: ${OUT}/reports.md`);
process.exit(0);

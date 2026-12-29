#!/usr/bin/env node
// One-off, after the app that doesn't ask for a birthday is live: takes the
// saved birthday out of everyone's settings. The app does the same for whoever
// opens it; this is for the people who don't. Nothing shows a birthday any more,
// and there's no undo apart from the backups.
//
//   node scripts/clear-birthdays.mjs            counts them, changes nothing
//   node scripts/clear-birthdays.mjs --apply    clears them
//
// Needs the same key as backup-user-data.mjs ($env:GOOGLE_APPLICATION_CREDENTIALS).
// Prints counts only, never a birthday or who it belongs to.

import admin from 'firebase-admin';
import { projectFromKey } from './lib/projects.mjs';

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    console.error('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first.');
    process.exit(1);
}
const apply = process.argv.includes('--apply');
admin.initializeApp({ projectId: projectFromKey() });
const db = admin.firestore();

const people = await db.collection('users').listDocuments();
let found = 0;
for (const person of people) {
    const ref = person.collection('preferences').doc('settings');
    const settings = await ref.get();
    if (!settings.exists || settings.get('profileBirthday') === undefined) continue;
    found++;
    if (apply) await ref.update({ profileBirthday: admin.firestore.FieldValue.delete() });
}
console.log(`${apply ? 'Cleared' : 'Would clear'} ${found} birthday${found === 1 ? '' : 's'}, out of ${people.length} people.${apply || !found ? '' : ' Run it again with --apply to clear them.'}`);

#!/usr/bin/env node
// Adds the new built-in exercises to the LIVE library (the Firestore
// `exercises` collection signed-in people read), fills in missing labels, and
// marks the ones folded into another exercise so the app stops listing them.
// Never overwrites a field that has a value and never deletes.
//
//   node scripts/add-library-exercises.mjs           # dry run
//   node scripts/add-library-exercises.mjs --apply   # write
//   node scripts/add-library-exercises.mjs --remove-extras [--apply]   # take the less common ones out again
//        ... --remove-extras --only "Machine Squat, Hip Press"            # just these
//
// Needs the same key as backup-user-data.mjs ($env:GOOGLE_APPLICATION_CREDENTIALS).
import admin from 'firebase-admin';
import { readFileSync } from 'node:fs';
import { planLibraryAdditions, planExtrasRemoval, libraryId } from './lib/library-additions-plan.mjs';
import { projectFromKey } from './lib/projects.mjs';

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) { console.error('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first.'); process.exit(1); }
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
admin.initializeApp({ projectId: projectFromKey() });
const db = admin.firestore();
const live = (await db.collection('exercises').get()).docs.filter(d => d.id !== 'default').map(d => ({ id: d.id, ...d.data() }));
if (process.argv.includes('--remove-extras')) {
    const at = process.argv.indexOf('--only');
    const only = at < 0 ? null : (process.argv[at + 1] || '').split(',').map(n => n.trim()).filter(Boolean);
    const gone = planExtrasRemoval({ clientLib: read('data/exercises.json'), live, only });
    console.log(`Live now: ${live.length}. To take out: ${gone.length}.`);
    for (const e of gone) console.log(`  - ${e.name}`);
    if (!process.argv.includes('--apply')) { console.log('\nDry run, nothing written. Re-run with --apply to write.'); process.exit(0); }
    const out = db.batch();
    for (const e of gone) out.delete(db.collection('exercises').doc(e.id));
    await out.commit();
    console.log(`\nTook out ${gone.length}.`);
    process.exit(0);
}
const plan = planLibraryAdditions({ clientLib: read('data/exercises.json'), serverLib: read('functions/data/exercises.json'), live });
if (plan.refused) { console.error(`✘ ${plan.refused}`); process.exit(1); }

console.log(`Live now: ${live.length}. To add: ${plan.create.length}. To label: ${plan.label.length}. To retire: ${plan.retire.length}. Already fine: ${plan.same}.`);
for (const e of plan.create) console.log(`  + ${e.name}${e.extra ? '  (less common)' : ''}`);
for (const l of plan.label) console.log(`  ~ ${l.name}: ${Object.entries(l.patch).map(([k, v]) => `${k} ${JSON.stringify(v)}`).join(', ')}`);
for (const r of plan.retire) console.log(`  - ${r.name} (now ${r.into})`);
if (!process.argv.includes('--apply')) { console.log('\nDry run, nothing written. Re-run with --apply to write.'); process.exit(0); }

const batch = db.batch();
for (const e of plan.create) batch.set(db.collection('exercises').doc(libraryId(e.name)), { ...e, machine: e.machine || e.name, isDefault: true, addedAt: new Date().toISOString() });
for (const l of plan.label) batch.set(db.collection('exercises').doc(l.id), l.patch, { merge: true });
for (const r of plan.retire) batch.set(db.collection('exercises').doc(r.id), { retiredInto: r.into }, { merge: true });
await batch.commit();
console.log(`\nAdded ${plan.create.length}, labelled ${plan.label.length}, retired ${plan.retire.length}.`);

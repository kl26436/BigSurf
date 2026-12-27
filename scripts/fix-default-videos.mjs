#!/usr/bin/env node
// Replace the broken / wrong-exercise default form videos in the LIVE library —
// the Firestore `exercises` collection signed-in users actually read — plus one
// user's exerciseOverrides and saved workout rows. The bundled copies
// (data/exercises.json, functions/data/exercises.json) already have the new links.
//
//   node scripts/fix-default-videos.mjs <email|uid>           # dry run
//   node scripts/fix-default-videos.mjs <email|uid> --apply   # write
//
// Only touches a video whose exercise name AND current link are both listed in
// scripts/lib/default-video-fixes.json, so links the user picked stay put. Only
// `video` is written. Needs the same key as backup-user-data.mjs
// ($env:GOOGLE_APPLICATION_CREDENTIALS). Run that backup first.

import admin from 'firebase-admin';
import { readFileSync } from 'node:fs';
import { planVideoFixes } from './lib/video-fix-plan.mjs';

const PROJECT_ID = 'workout-tracker-b94b6';
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const who = args.find(a => !a.startsWith('--'));
if (!who) { console.error('usage: node scripts/fix-default-videos.mjs <email|uid> [--apply]'); process.exit(1); }
if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    console.error('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first.');
    process.exit(1);
}

const fixes = JSON.parse(readFileSync(new URL('./lib/default-video-fixes.json', import.meta.url), 'utf8'));

admin.initializeApp({ projectId: PROJECT_ID });
const db = admin.firestore();
const uid = who.includes('@') ? (await admin.auth().getUserByEmail(who)).uid : who;
const user = db.collection('users').doc(uid);

const docs = (snap) => snap.docs.filter(d => d.id !== 'default').map(d => ({ ...d.data(), id: d.id }));
const [defaults, overrides, templates] = await Promise.all([
    db.collection('exercises').get().then(docs),
    user.collection('exerciseOverrides').get().then(docs),
    user.collection('workoutTemplates').get().then(docs),
]);

const plan = planVideoFixes({ fixes, defaults, overrides, templates });

const show = (label, rows) => {
    console.log(`\n${label}: ${rows.length}`);
    for (const r of rows) console.log(`  ${r.name}: ${r.from} → ${r.to}${r.template ? ` · in "${r.template}" row ${r.idx}` : ''}`);
};
show('Library (exercises collection, every user sees this)', plan.defaults);
show(`Overrides (users/${uid}/exerciseOverrides)`, plan.overrides);
show(`Saved workout rows (users/${uid}/workoutTemplates)`, plan.templates);
console.log(`\nOld link under a name with no fix (not touched): ${plan.leftover.length}`);
for (const r of plan.leftover) console.log(`  ${r.name}: ${r.video}${r.template ? ` · in "${r.template}"` : ''}`);

if (!apply) { console.log('\nDry run — nothing written. Re-run with --apply to write.'); process.exit(0); }

for (const r of plan.defaults) await db.collection('exercises').doc(r.id).set({ video: r.to }, { merge: true });
for (const r of plan.overrides) await user.collection('exerciseOverrides').doc(r.id).set({ video: r.to }, { merge: true });
const byTemplate = new Map();
for (const r of plan.templates) {
    if (!byTemplate.has(r.templateId)) byTemplate.set(r.templateId, new Map());
    byTemplate.get(r.templateId).set(r.idx, r.to);
}
for (const [id, videos] of byTemplate) {
    const exercises = templates.find(t => t.id === id).exercises
        .map((row, idx) => (videos.has(idx) ? { ...row, video: videos.get(idx) } : row));
    await user.collection('workoutTemplates').doc(id).set({ exercises, lastUpdated: new Date().toISOString() }, { merge: true });
}
// The phone caches workouts; this stamp is what makes it re-read them (TP-6 j).
if (byTemplate.size) {
    await user.collection('meta').doc('sync').set({ serverWriteAt: new Date().toISOString(), serverWriteBy: 'fix-default-videos' }, { merge: true });
}
console.log(`\nWrote ${plan.defaults.length} library, ${plan.overrides.length} override, ${plan.templates.length} workout-row video(s).`);

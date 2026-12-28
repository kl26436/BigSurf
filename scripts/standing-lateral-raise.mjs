#!/usr/bin/env node
// "MaxPump Evolution — Standing Lateral Raise & Fly" is a machine, not an
// exercise. Everything logged under it moves to Standing Lateral Raise
// Machine, and so does every Lateral Raise Machine workout done on a machine
// you stand at. Each keeps the machine it was done on. No weight or set changes.
//
//   node scripts/standing-lateral-raise.mjs <email|uid>                       # preview
//   node scripts/standing-lateral-raise.mjs <email|uid> --apply               # write
//   node scripts/standing-lateral-raise.mjs <email|uid> --undo <file> [--apply]
//   node scripts/standing-lateral-raise.mjs --backup <backup.json>            # preview from a backup, no key
//
// Add the exercise to the live library first (add-library-exercises.mjs).
// --apply first saves what it is about to change to backups/ (gitignored),
// which is the file --undo reads. Close the app everywhere first, and use
// Rebuild PRs in Settings after, also after an undo.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { undoText, unpack } from './lib/merge-equipment-plan.mjs';
import { FROM, GENERIC, TO, planStandingRaise, planRenameUndo } from './lib/standing-raise-plan.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const undoFile = valueOf('--undo');
const backupFile = valueOf('--backup');
const who = args.find((a, i) => !a.startsWith('--') && !['--undo', '--backup'].includes(args[i - 1]));
const missingFile = (args.includes('--undo') && !undoFile) || (args.includes('--backup') && !backupFile);
if (missingFile || (!who && !backupFile) || (backupFile && (apply || undoFile))) {
    console.error('usage: node scripts/standing-lateral-raise.mjs <email|uid> [--apply]\n'
        + '       node scripts/standing-lateral-raise.mjs <email|uid> --undo <file> [--apply]\n'
        + '       node scripts/standing-lateral-raise.mjs --backup <backup.json>');
    process.exit(1);
}
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const COLS = ['workouts', 'workoutTemplates', 'equipment', 'programs', 'planChanges'];

let admin, db, user, uid, data;
const updateTimes = new Map();
if (backupFile) {
    data = readJson(backupFile).collections;
} else {
    if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIRESTORE_EMULATOR_HOST) {
        console.error('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first.');
        process.exit(1);
    }
    admin = (await import('firebase-admin')).default;
    admin.initializeApp({ projectId: 'workout-tracker-b94b6' });
    db = admin.firestore();
    uid = who.includes('@') ? (await admin.auth().getUserByEmail(who)).uid : who;
    user = db.collection('users').doc(uid);
    data = Object.fromEntries(await Promise.all(COLS.map(async (c) => {
        const snap = await user.collection(c).get();
        return [c, snap.docs.map((d) => { updateTimes.set(d.ref.path, d.updateTime); return { id: d.id, data: d.data() }; })];
    })));
}

let changes;
if (undoFile) {
    const saved = unpack(readJson(undoFile), admin.firestore.Timestamp);
    if (saved.uid !== uid || saved.script !== 'standing-lateral-raise') { console.error('That undo file belongs to another account or another script.'); process.exit(1); }
    const undo = planRenameUndo(saved.changes, data);
    changes = undo.changes;
    if (undo.changedSince.length) console.log(`Changed since that run: ${undo.changedSince.length}\n${undo.changedSince.map((l) => `  ${l}`).join('\n')}`);
} else {
    const plan = planStandingRaise(data);
    changes = plan.changes;
    console.log(`Workouts that move to ${TO}:`);
    for (const was of new Set(plan.moved.map((m) => m.was))) {
        console.log(`\n  Logged as ${was}`);
        const rows = plan.moved.filter((m) => m.was === was).sort((a, b) => String(a.date).localeCompare(String(b.date)));
        for (const m of rows) console.log(`    ${m.date}  ${m.sets} sets  ${m.machine || 'no machine'}${m.finished ? '' : '  (not finished)'}`);
    }
    const left = new Map();
    plan.stay.filter((m) => m.finished).forEach((m) => { const k = m.machine || 'no machine saved'; left.set(k, (left.get(k) || 0) + 1); });
    console.log(`\nFinished workouts that stay as ${GENERIC}:`);
    for (const [machine, n] of left) console.log(`    ${n}  ${machine}`);
}
const docs = (col) => new Set(changes.filter((c) => c.col === col).map((c) => c.id)).size;
console.log(`\nTotal: ${docs('workouts')} workouts, ${docs('workoutTemplates')} saved workouts, ${docs('equipment')} machines, ${docs('programs') + docs('planChanges')} plan records.`);
if (!changes.length) { console.log('Nothing to change.'); process.exit(0); }
if (!apply) { console.log(`Preview only, nothing written.${backupFile ? '' : ' Add --apply to write.'}`); process.exit(0); }

if (!undoFile && (await db.collection('exercises').where('name', '==', TO).limit(1).get()).empty) {
    console.error(`\n${TO} isn't in the live library yet, so nothing was changed. Run add-library-exercises.mjs first.`);
    process.exit(1);
}
const { FieldPath, FieldValue, Timestamp } = admin.firestore;
if (!undoFile) {
    mkdirSync('backups', { recursive: true });
    const made = new Date().toISOString();
    const file = `backups/standing-lateral-raise-undo-${made.replace(/[:.]/g, '-')}.json`;
    writeFileSync(file, undoText({ script: 'standing-lateral-raise', uid, made, from: FROM, changes }, Timestamp));
    console.log(`\nSaved what is about to change: ${file}`);
}
// One write per document, and never onto a version newer than the one read.
const byDoc = new Map();
changes.forEach((c) => { const k = `${c.col}/${c.id}`; byDoc.set(k, [...(byDoc.get(k) || []), c]); });
const writes = [...byDoc.values()].map((cs) => (b) => {
    const ref = user.collection(cs[0].col).doc(cs[0].id);
    b.update(ref, ...cs.flatMap((c) => [new FieldPath(...c.path), c.after === null ? FieldValue.delete() : c.after]), { lastUpdateTime: updateTimes.get(ref.path) });
});
writes.push((b) => b.set(user.collection('meta').doc('sync'), { serverWriteAt: new Date().toISOString(), serverWriteBy: 'standing-lateral-raise' }, { merge: true }));
try {
    for (let i = 0; i < writes.length; i += 200) {
        const batch = db.batch();
        writes.slice(i, i + 200).forEach((w) => w(batch));
        await batch.commit();
    }
} catch (e) {
    console.error(`\nStopped part way: ${e.message}\nIf the app was open, close it. ${undoFile ? 'Run the same undo again.' : 'Run the same command again to finish. To go back instead, undo the newest file first, then the one before it.'}`);
    process.exit(1);
}
console.log(`Done. ${undoFile ? 'Put back.' : ''} Reopen the app, then Settings, Rebuild PRs.`);
process.exit(0);

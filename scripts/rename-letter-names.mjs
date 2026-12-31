#!/usr/bin/env node
// "Upper A" and "Push B" become what the app calls those days now, such as
// "Chest, back and shoulders". Names only: the exercises, sets, weights and
// order of a plan aren't touched, and neither is anything already logged.
//
//   node scripts/rename-letter-names.mjs <email|uid>                       # preview
//   node scripts/rename-letter-names.mjs <email|uid> --apply               # write
//   node scripts/rename-letter-names.mjs <email|uid> --undo <file> [--apply]
//   node scripts/rename-letter-names.mjs --backup <backup.json>            # preview from a backup, no key
//
// --apply first saves what it is about to change to backups/ (gitignored),
// which is the file --undo reads. Close the app everywhere first.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { planLetterNames } from './lib/letter-names-plan.mjs';
import { planRenameUndo } from './lib/logged-names-plan.mjs';
import { projectFromKey } from './lib/projects.mjs';

const SCRIPT = 'rename-letter-names';
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const undoFile = valueOf('--undo');
const backupFile = valueOf('--backup');
const who = args.find((a, i) => !a.startsWith('--') && !['--undo', '--backup'].includes(args[i - 1]));
if ((args.includes('--undo') && !undoFile) || (args.includes('--backup') && !backupFile) || (!who && !backupFile) || (backupFile && (apply || undoFile))) {
    console.error(`usage: node scripts/${SCRIPT}.mjs <email|uid> [--undo <file>] [--apply]\n       node scripts/${SCRIPT}.mjs --backup <backup.json>`);
    process.exit(1);
}
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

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
    admin.initializeApp({ projectId: projectFromKey() });
    db = admin.firestore();
    uid = who.includes('@') ? (await admin.auth().getUserByEmail(who)).uid : who;
    user = db.collection('users').doc(uid);
    data = Object.fromEntries(await Promise.all(['workoutTemplates', 'preferences'].map(async (c) => {
        const snap = await user.collection(c).get();
        return [c, snap.docs.map((d) => { updateTimes.set(d.ref.path, d.updateTime); return { id: d.id, data: d.data() }; })];
    })));
}

let changes;
if (undoFile) {
    const saved = readJson(undoFile);
    if (saved.uid !== uid || saved.script !== SCRIPT) { console.error('That undo file belongs to another account or another script.'); process.exit(1); }
    const undo = planRenameUndo(saved.changes, data);
    changes = undo.changes;
    for (const c of changes.filter((x) => x.path[0] === 'name')) console.log(`  ${c.before}  goes back to  ${c.after}`);
    if (undo.changedSince.length) console.log(`Changed since that run:\n${undo.changedSince.map((l) => `  ${l}`).join('\n')}`);
} else {
    const plan = planLetterNames(data);
    changes = plan.changes;
    for (const [title, on] of [['The plan you’re on', true], ['Older plans', false]]) {
        const rows = plan.renamed.filter((r) => r.running === on);
        if (rows.length) console.log(`\n== ${title}\n${rows.map((r) => `  ${r.was}  becomes  ${r.now}`).join('\n')}`);
    }
}
console.log(`\nTotal: ${new Set(changes.map((c) => c.id)).size} saved workouts to rename.`);
if (!changes.length) { console.log('Nothing to change.'); process.exit(0); }
if (!apply) { console.log(`Preview only, nothing written.${backupFile ? '' : ' Add --apply to write.'}`); process.exit(0); }

if (!undoFile) {
    mkdirSync('backups', { recursive: true });
    const made = new Date().toISOString();
    const file = `backups/${SCRIPT}-undo-${made.replace(/[:.]/g, '-')}.json`;
    writeFileSync(file, JSON.stringify({ script: SCRIPT, uid, made, changes }, null, 1));
    console.log(`\nSaved what is about to change: ${file}`);
}
// All of it or none of it, and never onto a version newer than the one read.
const { FieldPath, FieldValue } = admin.firestore;
const batch = db.batch();
for (const id of new Set(changes.map((c) => c.id))) {
    const ref = user.collection('workoutTemplates').doc(id);
    batch.update(ref, ...changes.filter((c) => c.id === id).flatMap((c) => [new FieldPath(...c.path), c.after === null ? FieldValue.delete() : c.after]), { lastUpdateTime: updateTimes.get(ref.path) });
}
batch.set(user.collection('meta').doc('sync'), { serverWriteAt: new Date().toISOString(), serverWriteBy: SCRIPT }, { merge: true });
try {
    await batch.commit();
} catch (e) {
    console.error(`\nNothing was changed: ${e.message}\nIf the app was open, close it and run the same command again.`);
    process.exit(1);
}
console.log(`Done. ${undoFile ? 'Put back. ' : ''}Reopen the app.`);
process.exit(0);

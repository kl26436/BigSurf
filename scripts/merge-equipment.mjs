#!/usr/bin/env node
// One Barbell with a choice of bar, one Dumbbells, and one entry for each
// machine that was added twice. Logged and saved workouts move with them.
// No logged weight changes.
//
//   node scripts/merge-equipment.mjs <email|uid>                       # preview
//   node scripts/merge-equipment.mjs <email|uid> --apply               # write
//   node scripts/merge-equipment.mjs <email|uid> --undo <file> [--apply]
//   node scripts/merge-equipment.mjs --backup <backup.json>            # preview from a backup, no key
//   add --keep <equipment id> for each entry to leave alone
//
// The app must already know about bars (js/core/features/barbell.js), or an EZ
// bar's sets read as if they were on a 45. --apply first saves what it is
// about to change to backups/ (gitignored), which is the file --undo reads.
// Close the app everywhere first, and use Rebuild PRs in Settings after.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { fieldsOf, planMerge, planUndo, undoText, unpack } from './lib/merge-equipment-plan.mjs';
import { projectFromKey } from './lib/projects.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const TAKES = ['--undo', '--backup', '--keep'];
const valuesOf = (flag) => args.flatMap((a, i) => (a === flag && args[i + 1] ? [args[i + 1]] : []));
const [undoFile] = valuesOf('--undo');
const [backupFile] = valuesOf('--backup');
const who = args.find((a, i) => !a.startsWith('--') && !TAKES.includes(args[i - 1]));
if ((!who && !backupFile) || (backupFile && (apply || undoFile))) {
    console.error('usage: node scripts/merge-equipment.mjs <email|uid> [--keep <id>] [--undo <file>] [--apply]\n'
        + '       node scripts/merge-equipment.mjs --backup <backup.json>');
    process.exit(1);
}
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));
const COLS = ['equipment', 'workouts', 'workoutTemplates', 'customExercises'];

let admin, db, user, uid;
let data;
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
    data = Object.fromEntries(await Promise.all(COLS.map(async (c) => {
        const snap = await user.collection(c).get();
        return [c, snap.docs.map((d) => { updateTimes.set(d.ref.path, d.updateTime); return { id: d.id, data: d.data() }; })];
    })));
}

const list = (title, lines) => { if (lines.length) console.log(`\n${title}: ${lines.length}\n${lines.map((l) => `  ${l}`).join('\n')}`); };
let changes;
if (undoFile) {
    const saved = unpack(readJson(undoFile), admin.firestore.Timestamp);
    if (saved.uid !== uid) { console.error('That undo file belongs to another account.'); process.exit(1); }
    const undo = planUndo(saved.changes, data);
    changes = undo.changes;
    list('Entries to put back', changes.filter((c) => c.col === 'equipment').map((c) => c.after?.name || `remove ${c.before?.name}`));
    list('Changed since that run', undo.changedSince);
} else {
    const plan = planMerge(data, { keep: valuesOf('--keep') });
    changes = plan.changes;
    const rows = (g) => changes.filter((c) => c.col === 'workouts' && c.path[2] === 'equipmentId' && c.after === g.into).length;
    for (const g of plan.groups) {
        list(`${g.doc.name}, made from`, g.from.map((e) => `${e.data.name} (${e.data.baseWeight || 0} ${e.data.baseWeightUnit || 'lbs'})  ${e.id}`));
        if (g.doc.bars) console.log(`  Your own bars: ${g.doc.bars.map((b) => `${b.name} ${b.weight} ${b.unit}`).join(', ')}`);
        console.log(`  Logged exercises that move: ${rows(g)}`);
    }
    list('Left alone', plan.skipped.map((s) => `${s.name}: ${s.why}`));
}
const docs = (col) => new Set(changes.filter((c) => c.col === col).map((c) => c.id)).size;
console.log(`\nTotal: ${docs('equipment')} equipment entries, ${docs('workouts')} workouts, ${docs('workoutTemplates')} saved workouts, ${docs('customExercises')} custom exercises.`);
if (!changes.length) { console.log('Nothing to change.'); process.exit(0); }
if (!apply) { console.log(`Preview only, nothing written.${backupFile ? '' : ' Add --apply to write.'}`); process.exit(0); }

const { FieldPath, FieldValue, Timestamp } = admin.firestore;
mkdirSync('backups', { recursive: true });
if (!undoFile) {
    const file = `backups/merge-equipment-undo-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    writeFileSync(file, undoText({ uid, made: new Date().toISOString(), changes }, Timestamp));
    console.log(`\nSaved what is about to change: ${file}`);
}
// One write per document, and never onto a version newer than the one read.
const byDoc = new Map();
changes.forEach((c) => { const k = `${c.col}/${c.id}`; byDoc.set(k, [...(byDoc.get(k) || []), c]); });
const writes = [...byDoc.values()].map((cs) => (b) => {
    const ref = user.collection(cs[0].col).doc(cs[0].id);
    const lastUpdateTime = updateTimes.get(ref.path);
    if (!cs[0].path) {
        const { after } = cs[0];
        if (after === null) b.delete(ref, lastUpdateTime ? { lastUpdateTime } : {});
        else if (!lastUpdateTime) b.create(ref, after); // an entry undo brings back
        else {
            // set() can't check the version, so every field is updated instead.
            const now = data[cs[0].col].find((d) => d.id === cs[0].id).data;
            b.update(ref, ...fieldsOf(now, after).flatMap(([k, v]) => [new FieldPath(k), v === undefined ? FieldValue.delete() : v]), { lastUpdateTime });
        }
        return;
    }
    b.update(ref, ...cs.flatMap((c) => [new FieldPath(...c.path), c.after === null ? FieldValue.delete() : c.after]), { lastUpdateTime });
});
writes.push((b) => b.set(user.collection('meta').doc('sync'), { serverWriteAt: new Date().toISOString(), serverWriteBy: 'merge-equipment' }, { merge: true }));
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
console.log(`Done. ${undoFile ? 'Put back.' : 'Reopen the app, then Settings, Rebuild PRs.'}`);
process.exit(0);

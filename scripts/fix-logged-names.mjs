#!/usr/bin/env node
// Two lifts were logged under the wrong exercise, so their history is split:
//   - "MaxPump Evolution — Standing Lateral Raise & Fly" is a machine, not an
//     exercise. It moves to Standing Lateral Raise Machine, and so does every
//     Lateral Raise Machine workout done on a machine you stand at.
//   - Calf Raise Machine on a leg press moves to Leg Press Calf Raise.
// Each keeps the machine it was done on, except a calf raise saved with no
// machine, or with one from another gym: it takes the leg press used in that
// workout. Its plates stay, and the total uses that machine's empty weight.
// The preview marks those with "was".
//
//   node scripts/fix-logged-names.mjs <email|uid>                       # preview
//   node scripts/fix-logged-names.mjs <email|uid> --apply               # write
//   node scripts/fix-logged-names.mjs <email|uid> --undo <file> [--apply]
//   node scripts/fix-logged-names.mjs --backup <backup.json>            # preview from a backup, no key
//
// Both exercises have to be in the live library first (add-library-exercises.mjs).
// --apply first saves what it is about to change to backups/ (gitignored),
// which is the file --undo reads. Close the app everywhere first, and use
// Rebuild PRs in Settings after, also after an undo.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { undoText, unpack } from './lib/merge-equipment-plan.mjs';
import { PRESS_CALF, TO, planLoggedNames, planRenameUndo } from './lib/logged-names-plan.mjs';
import { projectFromKey } from './lib/projects.mjs';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const undoFile = valueOf('--undo');
const backupFile = valueOf('--backup');
const who = args.find((a, i) => !a.startsWith('--') && !['--undo', '--backup'].includes(args[i - 1]));
const missingFile = (args.includes('--undo') && !undoFile) || (args.includes('--backup') && !backupFile);
if (missingFile || (!who && !backupFile) || (backupFile && (apply || undoFile))) {
    console.error('usage: node scripts/fix-logged-names.mjs <email|uid> [--apply]\n'
        + '       node scripts/fix-logged-names.mjs <email|uid> --undo <file> [--apply]\n'
        + '       node scripts/fix-logged-names.mjs --backup <backup.json>');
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
    admin.initializeApp({ projectId: projectFromKey() });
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
    if (saved.uid !== uid || saved.script !== 'fix-logged-names') { console.error('That undo file belongs to another account or another script.'); process.exit(1); }
    const undo = planRenameUndo(saved.changes, data);
    changes = undo.changes;
    if (undo.changedSince.length) console.log(`Changed since that run: ${undo.changedSince.length}\n${undo.changedSince.map((l) => `  ${l}`).join('\n')}`);
} else {
    const plan = planLoggedNames(data);
    changes = plan.changes;
    const byDate = (a, b) => String(a.date).localeCompare(String(b.date));
    const count = (rows) => rows.reduce((m, r) => m.set(r.machine || 'no machine saved', (m.get(r.machine || 'no machine saved') || 0) + 1), new Map());
    for (const to of [TO, PRESS_CALF]) {
        const rows = plan.moved.filter((m) => m.to === to).sort(byDate);
        console.log(`\n== Moves to ${to}: ${rows.filter((m) => m.finished).length} finished, ${rows.filter((m) => !m.finished).length} not finished`);
        for (const was of new Set(rows.map((m) => m.was))) {
            console.log(`\n  Logged as ${was}`);
            for (const m of rows.filter((x) => x.was === was)) console.log(`    ${m.date}  ${m.sets} sets, top ${m.top} lb  ${m.machine || 'no machine saved'}${m.from ? `  (was ${m.from})` : ''}${m.finished ? '' : '  (not finished)'}`);
        }
    }
    console.log('\n== Finished workouts that keep their name');
    for (const was of new Set(plan.stay.map((m) => m.was))) {
        console.log(`\n  ${was}`);
        for (const [machine, n] of count(plan.stay.filter((m) => m.was === was && m.finished))) console.log(`    ${n}  ${machine}`);
    }
    console.log('\n== Saved workouts');
    for (const r of plan.saved) console.log(`    ${r.plan}: ${r.was} on ${r.machine || 'no machine'} ${r.to ? `becomes ${r.to}` : 'stays'}`);
}
const docs = (col) => new Set(changes.filter((c) => c.col === col).map((c) => c.id)).size;
console.log(`\nTotal: ${docs('workouts')} workouts, ${docs('workoutTemplates')} saved workouts, ${docs('equipment')} machines, ${docs('programs') + docs('planChanges')} plan records.`);
if (!changes.length) { console.log('Nothing to change.'); process.exit(0); }
if (!apply) { console.log(`Preview only, nothing written.${backupFile ? '' : ' Add --apply to write.'}`); process.exit(0); }

if (!undoFile) {
    const live = await db.collection('exercises').where('name', 'in', [TO, PRESS_CALF]).get();
    const missing = [TO, PRESS_CALF].filter((n) => !live.docs.some((d) => d.data().name === n));
    if (missing.length) {
        console.error(`\nNot in the live library yet: ${missing.join(', ')}. Nothing was changed. Run add-library-exercises.mjs first.`);
        process.exit(1);
    }
}
const { FieldPath, FieldValue, Timestamp } = admin.firestore;
if (!undoFile) {
    mkdirSync('backups', { recursive: true });
    const made = new Date().toISOString();
    const file = `backups/fix-logged-names-undo-${made.replace(/[:.]/g, '-')}.json`;
    writeFileSync(file, undoText({ script: 'fix-logged-names', uid, made, changes }, Timestamp));
    console.log(`\nSaved what is about to change: ${file}`);
}
// One write per document, and never onto a version newer than the one read.
const byDoc = new Map();
changes.forEach((c) => { const k = `${c.col}/${c.id}`; byDoc.set(k, [...(byDoc.get(k) || []), c]); });
const writes = [...byDoc.values()].map((cs) => (b) => {
    const ref = user.collection(cs[0].col).doc(cs[0].id);
    b.update(ref, ...cs.flatMap((c) => [new FieldPath(...c.path), c.after === null ? FieldValue.delete() : c.after]), { lastUpdateTime: updateTimes.get(ref.path) });
});
writes.push((b) => b.set(user.collection('meta').doc('sync'), { serverWriteAt: new Date().toISOString(), serverWriteBy: 'fix-logged-names' }, { merge: true }));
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

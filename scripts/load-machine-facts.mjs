#!/usr/bin/env node
// Fill in what is known about each machine: its starting weight (and where the
// number came from), the exercises it does, and how big its weight steps are.
// Sets already logged on a machine that gets a starting weight are rewritten
// the way they would be stored today (total, plates, starting weight), and
// that machine's records with them, so suggestions and records stay right.
//
//   node scripts/load-machine-facts.mjs <email|uid> <machines.json>            # preview
//   node scripts/load-machine-facts.mjs <email|uid> <machines.json> --apply    # write
//   node scripts/load-machine-facts.mjs <email|uid> --undo <file> [--apply]    # put back
//   node scripts/load-machine-facts.mjs --backup <backup.json> <machines.json> # preview from a backup, no key
//
// A starting weight typed into the app is never replaced, except by one marked
// "measured" in machines.json. Safe to run again: it finds only what is left.
// --apply first saves everything it is about to change to backups/ (gitignored),
// which is the file --undo reads. machines.json holds one person's machines, so
// keep it out of this repo. Needs the same key as backup-user-data.mjs
// ($env:GOOGLE_APPLICATION_CREDENTIALS). Close the app before --apply.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { planMachineFacts, planUndo } from './lib/machine-facts-plan.mjs';

const PROJECT_ID = 'workout-tracker-b94b6';
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
const undoFile = valueOf('--undo');
const backupFile = valueOf('--backup');
const plain = args.filter((a, i) => !a.startsWith('--') && !['--undo', '--backup'].includes(args[i - 1]));
const who = backupFile ? null : plain[0];
const factsFile = backupFile ? plain[0] : plain[1];
if ((!who && !backupFile) || (!factsFile && !undoFile) || (backupFile && (apply || undoFile))) {
    console.error('usage: node scripts/load-machine-facts.mjs <email|uid> <machines.json> [--apply]\n'
        + '       node scripts/load-machine-facts.mjs <email|uid> --undo <file> [--apply]\n'
        + '       node scripts/load-machine-facts.mjs --backup <backup.json> <machines.json>');
    process.exit(1);
}
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

// ── Read ────────────────────────────────────────────────────────────
let admin, db, user, uid;
const updateTimes = new Map(); // doc path → when it was last changed, so a write never lands on a newer version
let data;
if (backupFile) {
    data = readJson(backupFile).collections;
} else {
    if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIRESTORE_EMULATOR_HOST) {
        console.error('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first.');
        process.exit(1);
    }
    admin = (await import('firebase-admin')).default;
    admin.initializeApp({ projectId: PROJECT_ID });
    db = admin.firestore();
    uid = who.includes('@') ? (await admin.auth().getUserByEmail(who)).uid : who;
    user = db.collection('users').doc(uid);
    data = Object.fromEntries(await Promise.all(['equipment', 'workouts', 'customExercises', 'stats'].map(async (c) => {
        const snap = await user.collection(c).get();
        return [c, snap.docs.map((d) => { updateTimes.set(d.ref.path, d.updateTime); return { id: d.id, data: d.data() }; })];
    })));
    if (!data.equipment.length) { console.error(`No machines found for ${who}. Nothing to do.`); process.exit(1); }
}
const prs = (data.stats || []).find(s => s.id === 'personalRecords')?.data.exercisePRs || {};

// ── Plan ────────────────────────────────────────────────────────────
const plan = undoFile
    ? planUndo(readJson(undoFile), { ...data, prs })
    : planMachineFacts({
        facts: readJson(factsFile).machines, equipment: data.equipment, workouts: data.workouts, prs,
        libraryNames: [...readJson('data/exercises.json'), ...(data.customExercises || []).map(c => c.data)].map(e => e?.name).filter(Boolean),
    });

const rows = plan.workouts.flatMap(w => w.rows);
const setCount = (rs) => rs.reduce((n, r) => n + r.after.filter((s, i) => JSON.stringify(s) !== JSON.stringify(r.before[i])).length, 0);
const list = (title, lines) => { if (lines.length) console.log(`\n${title}: ${lines.length}\n${lines.map(l => `  ${l}`).join('\n')}`); };
const nameOf = new Map(data.equipment.map(e => [e.id, e.data.name]));
const best = (r) => (r ? `${r.weight} x ${r.reps}` : 'none');

list('Sessions tied to another machine behind the scenes, to tie to the one they show', plan.workouts.flatMap(w => w.rows.filter(r => r.equipmentId?.after).map(r => `${w.date} ${r.exercise}: ${r.machine}`)));
list(undoFile ? 'Starting weights to put back' : 'Starting weights to fill in', plan.equipment.filter(e => 'baseWeight' in e.set).map((e) => {
    const mine = rows.filter(r => r.machine === e.name);
    return `${e.name}: ${e.set.baseWeight ?? 0} lb${mine.length ? `, and ${setCount(mine)} logged sets to match` : ''}`;
}));
if (!undoFile) {
    list('Exercises to link', plan.equipment.filter(e => e.set.exerciseTypes).map(e => `${e.name}: ${e.set.exerciseTypes.slice((e.before.exerciseTypes || []).length).join(', ')}`));
    list('Weight steps', plan.equipment.filter(e => e.set.weightStep).map(e => `${e.name}: ${e.set.weightStep.value} ${e.set.weightStep.unit}`));
    console.log(`\nMachines that get their list of uses: ${plan.equipment.filter(e => e.set.uses).length}`);
}
list('Records to match (heaviest set, before and after)', plan.prs.map(p => `${p.exercise}, ${nameOf.get(p.key) || p.after.equipmentName || p.key}: ${best(p.before.maxWeight)} becomes ${best(p.after.maxWeight)}`));
const alone = new Map(); // one line per machine and reason
for (const l of plan.leftAlone || []) {
    const key = `${l.exercise} on ${l.machine}: ${l.why}`;
    alone.set(key, [...(alone.get(key) || []), l.date]);
}
list('Logged rows left as they are', [...alone].map(([what, dates]) => {
    const days = [...new Set(dates)].sort();
    return `${days.length > 4 ? `${days.length} days from ${days[0]} to ${days.at(-1)}` : days.join(', ')} ${what}`;
}));
list('Machines left as they are', (plan.notFilled || []).map(l => `${l.machine}: ${l.why}`));
list('Plate-loaded, starting weight still unknown', plan.toWeigh || []);
list('Changed since that run, so not put back', plan.changedSince || []);
console.log(`\nTotal: ${plan.equipment.length} machines, ${setCount(rows)} sets in ${plan.workouts.length} workouts, ${plan.prs.length} record entries.`);

if (!plan.equipment.length && !plan.workouts.length && !plan.prs.length) { console.log('Nothing to change.'); process.exit(0); }
if (!apply) { console.log(`Preview only, nothing written.${backupFile ? '' : ' Add --apply to write.'}`); process.exit(0); }

// ── Write ───────────────────────────────────────────────────────────
const { FieldPath, FieldValue } = admin.firestore;
if (!undoFile) {
    mkdirSync('backups', { recursive: true });
    const file = `backups/machine-facts-undo-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    writeFileSync(file, JSON.stringify({
        uid, made: new Date().toISOString(),
        equipment: plan.equipment.map(e => ({ id: e.id, name: e.name, before: e.before, after: e.set })),
        workouts: plan.workouts, prs: plan.prs,
    }, null, 1));
    console.log(`\nSaved what is about to change: ${file}`);
}
const unlessChanged = (ref) => ({ lastUpdateTime: updateTimes.get(ref.path) });
const writes = [
    ...plan.workouts.map(w => (b) => {
        const ref = user.collection('workouts').doc(w.id);
        b.update(ref, ...w.rows.flatMap(r => [
            new FieldPath('exercises', r.key, 'sets'), r.after,
            ...(r.equipmentId ? [new FieldPath('exercises', r.key, 'equipmentId'), r.equipmentId.after ?? FieldValue.delete()] : []),
        ]), unlessChanged(ref));
    }),
    ...(plan.prs.length ? [(b) => {
        const ref = user.collection('stats').doc('personalRecords');
        b.update(ref, ...plan.prs.flatMap(p => [new FieldPath('exercisePRs', p.exercise, p.key), p.after]), unlessChanged(ref));
    }] : []),
    ...plan.equipment.map(e => (b) => {
        const ref = user.collection('equipment').doc(e.id);
        b.update(ref, Object.fromEntries(Object.entries(e.set).map(([k, v]) => [k, v === null ? FieldValue.delete() : v])), unlessChanged(ref));
    }),
    // The app listens to this and re-reads.
    (b) => b.set(user.collection('meta').doc('sync'), { serverWriteAt: new Date().toISOString(), serverWriteBy: 'machine-facts' }, { merge: true }),
];
try {
    for (let i = 0; i < writes.length; i += 400) {
        const batch = db.batch();
        for (const w of writes.slice(i, i + 400)) w(batch);
        await batch.commit();
    }
} catch (e) {
    console.error(`\nStopped part way: ${e.message}\nIf the app was open, close it. Running the same command again picks up where this stopped.`);
    process.exit(1);
}
console.log(`Done. ${undoFile ? 'Put back.' : 'Close and reopen the app to see it.'}`);
process.exit(0);

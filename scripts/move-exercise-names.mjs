#!/usr/bin/env node
// Brings everyone's saved data along when an exercise is folded into another
// (NAME_MOVES in lib/exercise-name-moves.mjs): logged workouts, saved
// workouts, machine links and records. Machines keep their own names.
//
//   node scripts/move-exercise-names.mjs            # dry run: counts per account
//   node scripts/move-exercise-names.mjs --apply    # write
//
// --apply first saves the old value of every field it will change to
// ./backups/. A document that changed since it was read is skipped, so a
// workout in progress is safe; run it again for those. Needs the same key as
// backup-user-data.mjs ($env:GOOGLE_APPLICATION_CREDENTIALS).
import admin from 'firebase-admin';
import { writeFileSync, mkdirSync } from 'node:fs';
import { planNameMoves } from './lib/exercise-name-moves.mjs';
import { projectFromKey } from './lib/projects.mjs';

if (!process.env.GOOGLE_APPLICATION_CREDENTIALS) { console.error('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first.'); process.exit(1); }
const apply = process.argv.includes('--apply');
admin.initializeApp({ projectId: projectFromKey() });
const db = admin.firestore();
const COLLECTIONS = ['workouts', 'workoutTemplates', 'equipment', 'stats', 'exerciseOverrides', 'hiddenExercises'];

const todo = [];
for (const user of await db.collection('users').listDocuments()) {
    const read = {};
    const readAt = new Map();
    for (const c of COLLECTIONS) {
        read[c] = (await user.collection(c).get()).docs.map((d) => {
            readAt.set(`${c}/${d.id}`, d.updateTime);
            return { ...d.data(), id: d.id };
        });
    }
    const { writes, look } = planNameMoves(read);
    if (!writes.length && !look.length) continue;
    const count = COLLECTIONS.map(c => [c, writes.filter(w => w.collection === c).length]).filter(([, n]) => n).map(([c, n]) => `${c} ${n}`).join(', ');
    console.log(`\nAccount ${user.id.slice(0, 6)}…: ${count || 'nothing to write'}`);
    for (const l of look) console.log(`  look: ${l}`);
    for (const w of writes) todo.push({ ...w, user, path: `users/${user.id}/${w.collection}/${w.id}`, updateTime: readAt.get(`${w.collection}/${w.id}`) });
}
console.log(`\n${todo.length} documents to change.`);
if (!apply) { console.log('Dry run, nothing written. Re-run with --apply to write.'); process.exit(0); }
if (!todo.length) process.exit(0);

mkdirSync('backups', { recursive: true });
const file = `backups/exercise-name-moves-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
writeFileSync(file, JSON.stringify(todo.map(({ path, before }) => ({ path, before })), null, 2));
console.log(`Old values saved to ${file}`);
let done = 0;
let skipped = 0;
for (const w of todo) {
    try {
        await w.user.collection(w.collection).doc(w.id).update(w.patch, { lastUpdateTime: w.updateTime });
        done += 1;
    } catch (error) {
        if (error.code !== 9) throw error; // 9 = changed since we read it
        skipped += 1;
    }
}
console.log(`Changed ${done}.${skipped ? ` Skipped ${skipped} that changed meanwhile. Run it again.` : ''}`);

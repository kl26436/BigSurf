// Which old workouts lost effort ratings or bodyweight marks to an edit, and
// which bodyweight sets were logged too heavy. Reads backup files on this
// computer. Changes nothing, needs no key and no connection.
//
//     node scripts/find-changed-sets.mjs <newest backup.json> [older backup.json ...]
//
// Make the newest with scripts/backup-user-data.mjs. With older files it also
// says what they still have.

import { readFileSync } from 'node:fs';
import { lostSince, wasEdited, wrongBodyweight } from './lib/changed-sets.mjs';

const files = process.argv.slice(2);
if (!files.length) {
    console.error('Usage: node scripts/find-changed-sets.mjs <newest backup.json> [older backup.json ...]');
    process.exit(1);
}
const [now, ...older] = files.map((f) => new Map((JSON.parse(readFileSync(f, 'utf8')).collections?.workouts || []).map((d) => [d.id, d.data])));

let edited = 0;
let wrong = 0;
for (const [id, w] of [...now].sort((a, b) => String(a[1].date).localeCompare(String(b[1].date)))) {
    const heavy = wrongBodyweight(w);
    const lost = older.map((o) => (o.has(id) ? lostSince(w, o.get(id)) : [])).sort((a, b) => b.length - a.length)[0] || [];
    if (!wasEdited(w) && !heavy.length && !lost.length) continue;
    console.log(`\n${w.date}  ${w.workoutType || 'Workout'}`);
    if (wasEdited(w) || lost.length) {
        edited++;
        console.log(lost.length ? '  edited later; an older file still has:' : '  edited later; no older file given has more');
        lost.forEach((l) => console.log(`    ${l.name}, set ${l.set}: ${l.field} ${l.value}`));
    }
    heavy.forEach((s) => { wrong++; console.log(`  ${s.name}, set ${s.set}: ${s.weight} ${s.unit}, ${s.why}`); });
}
console.log(`\n${now.size} workouts read. ${edited} edited after they were finished, ${wrong} bodyweight sets too heavy. Nothing was changed.`);

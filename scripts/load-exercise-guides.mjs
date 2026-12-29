#!/usr/bin/env node
// Load the exercise animations, steps and common mistakes into Firebase.
//
//   node scripts/load-exercise-guides.mjs C:\path\to\big-surf             # dry run
//   node scripts/load-exercise-guides.mjs C:\path\to\big-surf --apply     # write
//   node scripts/load-exercise-guides.mjs --remove --apply                # turn it off
//
// The folder holds guides.json, clips/<slug>.mp4, stills/<slug>.webp (shown
// while a clip loads), stills-move/<slug>.webp (the small list picture) and
// muscles/<muscle>.webp (one figure per muscle, only read by app versions before
// 2026-12-28, so going back to one still works). It is
// licensed content: keep it OUTSIDE this repo, which is public. The script
// refuses a folder inside it.
//
// Files go to Storage under exercise-media/, named by their content, so a second
// run only uploads what changed. Text goes to exerciseGuides/<id>; the index is
// written last, so the app never sees a half-loaded set. --remove deletes the
// exerciseGuides docs (the app then looks as it did before) and leaves the files.
// Stops if it would take a guide away from an exercise that has one today:
// exercises people log under their own names are loaded by another copy of this
// script. --allow-fewer goes ahead anyway.
// Touches no user data. Needs the same key as backup-user-data.mjs.

import admin from 'firebase-admin';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { guidesLost, planGuideLoad } from './lib/guide-load-plan.mjs';
import { projectFromKey } from './lib/projects.mjs';

const PROJECT_ID = projectFromKey();
const BUCKET = `${PROJECT_ID}.firebasestorage.app`;
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const remove = args.includes('--remove');
const folder = args.find(a => !a.startsWith('--'));
const stop = (msg) => { console.error(`✘ ${msg}`); process.exit(1); };

if (!folder && !remove) stop('usage: node scripts/load-exercise-guides.mjs <folder> [--apply], or --remove [--apply]');
if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIRESTORE_EMULATOR_HOST) {
    stop('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first.');
}
if (folder) {
    const rel = relative(resolve(dirname(fileURLToPath(import.meta.url)), '..'), resolve(folder));
    if (!rel.startsWith('..') && !isAbsolute(rel)) stop('That folder is inside this repo, which is public. Move it out first.');
}

admin.initializeApp({ projectId: PROJECT_ID, storageBucket: BUCKET });
const db = admin.firestore();
const guidesCol = db.collection('exerciseGuides');

if (remove) {
    const refs = await guidesCol.listDocuments();
    console.log(`${refs.length} guide documents would be deleted.`);
    if (!apply) { console.log('Dry run: nothing deleted. Add --apply to delete.'); process.exit(0); }
    // The index goes first, so the app stops showing guides at once.
    await guidesCol.doc('_index').delete();
    for (const r of refs) await r.delete();
    console.log('✔ Removed. The files in Storage were left in place.');
    process.exit(0);
}

const guidesFile = join(folder, 'guides.json');
if (!existsSync(guidesFile)) stop(`No guides.json in ${folder}`);
const guides = JSON.parse(readFileSync(guidesFile, 'utf8'));

const KIND = { clip: ['clips', 'mp4', 'video/mp4'], still: ['stills', 'webp', 'image/webp'], thumb: ['stills-move', 'webp', 'image/webp'], muscle: ['muscles', 'webp', 'image/webp'] };
const uploads = new Map(); // storage path → { local, type, bytes }
const fileFor = (kind, slug) => {
    const [dir, ext, type] = KIND[kind];
    const local = join(folder, dir, `${slug}.${ext}`);
    if (!existsSync(local)) return null;
    const buf = readFileSync(local);
    const path = `exercise-media/${createHash('sha256').update(buf).digest('hex').slice(0, 20)}.${ext}`;
    uploads.set(path, { local, type, bytes: buf.length });
    return path;
};
const muscleDir = join(folder, 'muscles');
const muscles = !existsSync(muscleDir) ? [] : readdirSync(muscleDir).filter(f => f.endsWith('.webp'))
    .map(f => f.slice(0, -5)).map(m => [m, fileFor('muscle', m)]);

const lib = (await db.collection('exercises').get()).docs
    .filter(d => d.id !== 'default').map(d => d.data().name || d.data().machine).filter(Boolean);
const plan = planGuideLoad(guides, lib, fileFor);

const list = (label, a) => { if (a.length) console.log(`\n${label}: ${a.length}\n  ${a.join('\n  ')}`); };
const mb = [...uploads.values()].reduce((n, u) => n + u.bytes, 0) / 1e6;
console.log(`${plan.docs.length} guides, ${plan.docs.filter(d => d.clip).length} with an animation, ${plan.docs.filter(d => d.thumb).length} with a small picture, ${muscles.length} muscle pictures, ${uploads.size} files (${mb.toFixed(1)} MB)`);
list('Not in the live library yet, skipped', plan.notInLibrary);
list('In the live library with no guide', plan.noGuide);
list('Files missing from the folder', plan.missingFiles);
if (plan.missingFiles.length) stop('Fix the missing files first.');
if (!plan.docs.length) stop('Nothing to load.');
const lost = guidesLost((await guidesCol.doc('_index').get()).data(), plan.docs);
list('Have a guide today and would lose it', lost);
if (lost.length && !args.includes('--allow-fewer')) {
    stop('Nothing written. Use the copy with own-names.json (docs/plans-2026-12/exercise-animations/load-with-own-names/), or add --allow-fewer.');
}
if (!apply) { console.log('\nDry run: nothing written. Add --apply to write.'); process.exit(0); }

const bucket = admin.storage().bucket();
const urls = new Map();
let sent = 0;
for (const [path, u] of uploads) {
    const file = bucket.file(path);
    let token = null;
    if ((await file.exists())[0]) token = (await file.getMetadata())[0].metadata?.firebaseStorageDownloadTokens?.split(',')[0] || null;
    if (!token) {
        token = randomUUID();
        await bucket.upload(u.local, {
            destination: path,
            metadata: {
                contentType: u.type, cacheControl: 'public, max-age=31536000, immutable',
                metadata: { firebaseStorageDownloadTokens: token },
            },
        });
        sent += 1;
        if (sent % 25 === 0) console.log(`  ${sent} uploaded…`);
    }
    urls.set(path, `https://firebasestorage.googleapis.com/v0/b/${BUCKET}/o/${encodeURIComponent(path)}?alt=media&token=${token}`);
}
for (const d of plan.docs) await guidesCol.doc(d.id).set(d.data);
await guidesCol.doc('_index').set({
    updatedAt: new Date().toISOString(),
    muscles: Object.fromEntries(muscles.map(([m, path]) => [m, urls.get(path)])),
    guides: plan.docs.map(d => ({ id: d.id, name: d.name, still: urls.get(d.still) || null, thumb: urls.get(d.thumb) || null, clip: urls.get(d.clip) || null, names: d.names })),
});
console.log(`\n✔ ${plan.docs.length} guides written, ${sent} files uploaded, ${uploads.size - sent} already there.`);

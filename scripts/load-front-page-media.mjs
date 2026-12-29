#!/usr/bin/env node
// Put the front page's pictures and videos (welcome/index.html) into Firebase Storage.
//
//   node scripts/load-front-page-media.mjs <folder>            # what's there, what would go up
//   node scripts/load-front-page-media.mjs <folder> --apply    # upload what's missing
//   node scripts/load-front-page-media.mjs <folder> --stamp    # after changing a file: write its new name into the page
//
// They show MoveKit's animations, which are licensed, so the folder stays OUTSIDE this
// repo, which is public. The script refuses one inside it. Every file's name in Storage
// carries a piece of its content (swap.1a2b3c4d.mp4), so a new version never fights with
// a saved copy, and a page that's already live keeps the files it was made with.
// Touches no user data. --apply needs the same key as backup-user-data.mjs.

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PAGE = join(ROOT, 'welcome', 'index.html');
const PROJECT_ID = 'workout-tracker-b94b6';
const TYPES = { mp4: 'video/mp4', webp: 'image/webp', jpg: 'image/jpeg' };
const MEDIA = /front-page%2F([a-z0-9-]+)\.([0-9a-f]{8})\.(mp4|webp|jpg)/g;

/** Every file the page names: { file: 'swap.mp4', hash, stored: 'front-page/swap.1a2b3c4d.mp4', type }. */
export function mediaIn(html) {
    const seen = new Map();
    for (const [, name, hash, ext] of html.matchAll(MEDIA)) {
        seen.set(`${name}.${ext}`, { file: `${name}.${ext}`, hash, stored: `front-page/${name}.${hash}.${ext}`, type: TYPES[ext] });
    }
    return [...seen.values()];
}

/** The page with each file's name set to what's in it now. */
export const stamped = (html, hashOf) => html.replace(MEDIA, (_, name, _old, ext) => `front-page%2F${name}.${hashOf(`${name}.${ext}`)}.${ext}`);

export const hashOf = (buf) => createHash('sha256').update(buf).digest('hex').slice(0, 8);

async function main() {
    const stop = (msg) => { console.error(`✘ ${msg}`); process.exit(1); };
    const args = process.argv.slice(2);
    const folder = args.find((a) => !a.startsWith('--'));
    if (!folder) stop('usage: node scripts/load-front-page-media.mjs <folder> [--apply | --stamp]');
    const rel = relative(ROOT, resolve(folder));
    if (!rel.startsWith('..') && !isAbsolute(rel)) stop('That folder is inside this repo, which is public. Move it out first.');

    const html = readFileSync(PAGE, 'utf8');
    const files = mediaIn(html);
    const missing = files.filter((f) => !existsSync(join(folder, f.file)));
    if (missing.length) stop(`Not in ${folder}: ${missing.map((f) => f.file).join(', ')}`);
    const now = Object.fromEntries(files.map((f) => [f.file, hashOf(readFileSync(join(folder, f.file)))]));

    if (args.includes('--stamp')) {
        writeFileSync(PAGE, stamped(html, (file) => now[file]));
        console.log(`✔ The page names the ${files.length} files as they are now. Run this again with --apply to upload them.`);
        return;
    }
    const changed = files.filter((f) => now[f.file] !== f.hash);
    if (changed.length) stop(`Different from what the page expects: ${changed.map((f) => f.file).join(', ')}. If the new ones are right, run this with --stamp first.`);

    if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIREBASE_STORAGE_EMULATOR_HOST) stop('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first.');
    const { default: admin } = await import('firebase-admin');
    admin.initializeApp({ projectId: PROJECT_ID, storageBucket: `${PROJECT_ID}.firebasestorage.app` });
    const bucket = admin.storage().bucket();
    const todo = [];
    for (const f of files) if (!(await bucket.file(f.stored).exists())[0]) todo.push(f);
    console.log(`${files.length} files on the page, ${files.length - todo.length} already in Storage, ${todo.length} to upload.`);
    if (!args.includes('--apply')) { console.log('Nothing uploaded. Add --apply to upload.'); return; }
    for (const f of todo) {
        await bucket.upload(join(folder, f.file), {
            destination: f.stored,
            metadata: { contentType: f.type, cacheControl: 'public, max-age=31536000, immutable', metadata: { firebaseStorageDownloadTokens: 'front-page' } },
        });
        console.log(`  ${f.file}`);
    }
    console.log(`✔ ${todo.length} uploaded.`);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) await main();

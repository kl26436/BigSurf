#!/usr/bin/env node
// Fills the test copy with what it needs to look like the real app.
//
//   node scripts/fill-test-copy.mjs --test-key C:\path\to\test-key.json me@example.com            # preview
//   node scripts/fill-test-copy.mjs --test-key C:\path\to\test-key.json me@example.com --apply    # do it
//
// Reads live with the key in GOOGLE_APPLICATION_CREDENTIALS and only ever reads
// there. Copies the shared lists (exercises, ready-made workouts, equipment
// catalog, exercise guides with their clips and pictures), and the accounts named
// on the command line: nobody else's. An account keeps its id, so it signs in with
// Google as usual. Running it again puts those accounts back to today's live data.
// They can use the test copy at once; anyone else who finds it has to ask (More,
// Requests to join, once the admin's account is among them).
//
// Left out of an account: its Withings connection, its phones' notification
// addresses, the daily coach limits, and uploaded scan PDFs.

import admin from 'firebase-admin';
import { testProject, projectOfKey, ADMIN_UID, LIVE } from './lib/projects.mjs';
import { SHARED, GUIDE_FILES, accessFor, forTestCopy, keepsPath } from './lib/fill-rules.mjs';

const stop = (msg) => { console.error(`\n✘ ${msg}\n`); process.exit(1); };
const args = process.argv.slice(2);
const apply = args.includes('--apply');
const keyAt = args.indexOf('--test-key');
const testKey = keyAt >= 0 ? args[keyAt + 1] : null;
const emails = args.filter((a, i) => !a.startsWith('--') && !(keyAt >= 0 && i === keyAt + 1));
const liveKey = process.env.GOOGLE_APPLICATION_CREDENTIALS;

if (!testKey) stop('Say which key is the test copy\'s: --test-key C:\\path\\to\\test-key.json');
if (!liveKey) stop('Set GOOGLE_APPLICATION_CREDENTIALS to the live key first, as for a backup.');
if (emails.some((e) => !e.includes('@'))) stop(`"${emails.find((e) => !e.includes('@'))}" isn't an email address.`);
const TEST = testProject();
if (!TEST) stop('The test copy isn\'t connected yet. Run scripts/connect-test-copy.mjs first.');
if (projectOfKey(liveKey) !== LIVE) stop(`GOOGLE_APPLICATION_CREDENTIALS is the key of ${projectOfKey(liveKey)}. It has to be the live one here.`);
if (projectOfKey(testKey) !== TEST) stop(`--test-key is the key of ${projectOfKey(testKey)}, not of the test copy (${TEST}).`);

const open = (project, key, name) => admin.initializeApp({
    projectId: project, credential: admin.credential.cert(key), storageBucket: `${project}.firebasestorage.app`,
}, name);
const liveApp = open(LIVE, liveKey, 'live');
const testApp = open(TEST, testKey, 'test');
// Everything below that writes takes `to`, and `to` is only ever the test copy.
const from = { db: liveApp.firestore(), auth: liveApp.auth(), bucket: liveApp.storage().bucket() };
const to = { db: testApp.firestore(), auth: testApp.auth(), bucket: testApp.storage().bucket() };

const swap = (value) => forTestCopy(value, {
    from: from.bucket.name, to: to.bucket.name,
    ref: (v) => (v instanceof admin.firestore.DocumentReference ? to.db.doc(v.path) : null),
});

async function inParallel(items, n, fn) {
    const queue = [...items];
    await Promise.all(Array.from({ length: n }, async () => { while (queue.length) await fn(queue.shift()); }));
}

/** Every doc under a user, as [path, data]. */
async function readTree(userRef) {
    const out = [];
    const own = await userRef.get();
    if (own.exists) out.push([userRef.path, own.data()]);
    const walk = async (ref) => {
        await Promise.all((await ref.listCollections()).map(async (col) => {
            if (!keepsPath(col.path)) return;
            for (const d of (await col.get()).docs) if (keepsPath(d.ref.path)) out.push([d.ref.path, d.data()]);
            // listDocuments, not the docs just read: a doc can be missing and still have docs under it.
            await inParallel(await col.listDocuments(), 20, walk);
        }));
    };
    await walk(userRef);
    return out;
}

async function write(docs) {
    const writer = to.db.bulkWriter();
    for (const [path, data] of docs) writer.set(to.db.doc(path), swap(data));
    await writer.close();
}

console.log(`From LIVE (${LIVE}, only read) to the test copy (${TEST})\n`);

const shared = [];
for (const name of SHARED) {
    const snap = await from.db.collection(name).get();
    console.log(`  ${name}: ${snap.size}`);
    for (const d of snap.docs) shared.push([d.ref.path, d.data()]);
}
if (!shared.length) stop('Live came back empty. Nothing was changed.');

const [files] = await from.bucket.getFiles({ prefix: GUIDE_FILES });
const have = new Set((await to.bucket.getFiles({ prefix: GUIDE_FILES }))[0].map((f) => f.name));
const toSend = files.filter((f) => !have.has(f.name));
const mb = toSend.reduce((n, f) => n + Number(f.metadata.size || 0), 0) / 1e6;
console.log(`  clips and pictures: ${files.length}, ${toSend.length} still to copy (${mb.toFixed(0)} MB)`);

const people = [];
for (const email of emails) {
    const user = await from.auth.getUserByEmail(email).catch(() => stop(`No live account for ${email}.`));
    const docs = await readTree(from.db.doc(`users/${user.uid}`));
    people.push({ email, user, docs });
    console.log(`  ${email}: ${docs.length} documents`);
}
if (!emails.length) console.log('  no accounts (add an email address to copy one)');

if (!apply) {
    console.log('\nPreview: nothing written. Add --apply to do it.');
    process.exit(0);
}

await write(shared);
console.log('\n✔ Shared lists');

let sent = 0;
await inParallel(toSend, 8, async (f) => {
    const [body] = await f.download();
    const m = f.metadata;
    // Same download token, so the links only need the bucket's name changed.
    await to.bucket.file(f.name).save(body, {
        resumable: false,
        metadata: { contentType: m.contentType, cacheControl: m.cacheControl, metadata: m.metadata || {} },
    });
    sent += 1;
    if (sent % 50 === 0) console.log(`  ${sent} of ${toSend.length}`);
});
console.log(`✔ Clips and pictures (${sent} copied)`);

for (const { email, user, docs } of people) {
    // Signed in on the test copy before this ran? That made a different id for the same person.
    const there = await to.auth.getUserByEmail(email).catch(() => null);
    if (there && there.uid !== user.uid) await to.auth.deleteUser(there.uid);
    // Already there with the right id: leave the sign-in alone. (Deleting it would set off
    // the test copy's own clean-up function, which erases that account's data.)
    if (there?.uid !== user.uid) {
        const result = await to.auth.importUsers([{
            uid: user.uid, email: user.email, emailVerified: user.emailVerified, displayName: user.displayName, photoURL: user.photoURL,
            providerData: user.providerData.map(({ uid, providerId, email: e, displayName, photoURL }) => ({ uid, providerId, email: e, displayName, photoURL })),
        }]);
        if (result.failureCount) stop(`${email} couldn't be added to the test copy: ${result.errors[0].error.message}`);
    }
    await to.db.recursiveDelete(to.db.doc(`users/${user.uid}`));
    await write(docs);
    console.log(`✔ ${email}: ${docs.length} documents`);
}
if (people.length) {
    const hasSetting = (await to.db.doc('appSettings/access').get()).exists;
    const access = accessFor(people.map((p) => p.user), { admin: ADMIN_UID, hasSetting });
    await write(access);
    console.log(`✔ Those accounts are in${access.some(([path]) => path === 'appSettings/access') ? ', anyone else has to ask' : ''}`);
}
console.log(`\nDone. Open https://${TEST}.web.app and sign in with Google.`);
process.exit(0);

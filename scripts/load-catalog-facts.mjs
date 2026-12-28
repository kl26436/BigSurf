#!/usr/bin/env node
// Load what makers publish about their machines into the shared catalog
// (equipmentCatalog/{brand}): starting weight, exercises, videos and the page
// they came from, plus machines the catalog doesn't have yet.
//
//   node scripts/load-catalog-facts.mjs <catalog-facts.json>            # preview
//   node scripts/load-catalog-facts.mjs <catalog-facts.json> --apply    # write
//   node scripts/load-catalog-facts.mjs --undo <file> [--apply]         # take one run back out
//   node scripts/load-catalog-facts.mjs --static <catalog-facts.json>   # preview against the catalog in the code, no key
//
// Every account reads this catalog. The script only adds: it fills in what is
// blank and adds missing machines, and never replaces, renames or removes
// anything, except exercises that were only a guess from the machine's name
// (basis "name") when the file now says something else. Safe to run again after
// the file changes. --apply first saves what it is about to change to backups/
// (gitignored), which --undo reads. Undo covers the catalog, not machines people
// have already added from it.
// All or nothing: if someone changed the catalog in between, nothing is written.
// Needs the same key as backup-user-data.mjs ($env:GOOGLE_APPLICATION_CREDENTIALS).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { planCatalogFacts, planCatalogUndo } from './lib/catalog-facts-plan.mjs';

const PROJECT_ID = 'workout-tracker-b94b6';
const MAX_DOC_BYTES = 900_000; // Firestore stops at 1 MiB

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const fromCode = args.includes('--static');
const undoFile = args.includes('--undo') ? args[args.indexOf('--undo') + 1] : null;
const factsFile = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--undo');
if ((!factsFile && !undoFile) || (fromCode && (apply || undoFile))) {
    console.error('usage: node scripts/load-catalog-facts.mjs <catalog-facts.json> [--apply]\n'
        + '       node scripts/load-catalog-facts.mjs --undo <file> [--apply]\n'
        + '       node scripts/load-catalog-facts.mjs --static <catalog-facts.json>');
    process.exit(1);
}
const readJson = (f) => JSON.parse(readFileSync(f, 'utf8'));

// ── Read ────────────────────────────────────────────────────────────
let db;
let brands;
const updateTimes = new Map(); // brand → when it was last changed, so a write never lands on a newer version
if (fromCode) {
    const { EQUIPMENT_CATALOG } = await import('../js/core/data/equipment-catalog.js');
    const { augmentStaticCatalog } = await import('../js/core/data/equipment-catalog-helpers.js');
    brands = augmentStaticCatalog(EQUIPMENT_CATALOG).map(b => ({ id: b.slug, data: b }));
} else {
    if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIRESTORE_EMULATOR_HOST) {
        console.error('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first.');
        process.exit(1);
    }
    const admin = (await import('firebase-admin')).default;
    admin.initializeApp({ projectId: PROJECT_ID });
    db = admin.firestore();
    const snap = await db.collection('equipmentCatalog').get();
    brands = snap.docs.map((d) => { updateTimes.set(d.id, d.updateTime); return { id: d.id, data: d.data() }; });
    if (!brands.length && !undoFile) {
        console.error('The live catalog is empty. Run scripts/seed-equipment-catalog.mjs first.');
        process.exit(1);
    }
}

// ── Plan ────────────────────────────────────────────────────────────
const plan = undoFile ? planCatalogUndo(readJson(undoFile), brands) : planCatalogFacts({ facts: readJson(factsFile).machines, brands });
// The file says which machines the catalog already had. One that is missing means the live copy is not what we think.
const had = new Set((undoFile ? [] : readJson(factsFile).machines).filter(f => f.inCatalog).map(f => f.ref));
const missing = (plan.added || []).filter(ref => had.has(ref));
const list = (title, lines) => { if (lines?.length) console.log(`\n${title}: ${lines.length}\n${lines.map(l => `  ${l}`).join('\n')}`); };

if (undoFile) {
    list('Brands to put back', plan.brands.map(b => (b.remove ? `${b.id}: removed, it only held machines from that run` : b.id)));
    list('Changed since that run, so left alone', plan.changedSince);
} else {
    const nameOf = new Map(plan.brands.map(b => [b.id, b.after.name]));
    if (plan.added.length) {
        console.log(`\nMachines to add: ${plan.added.length}`);
        for (const [id, name] of nameOf) {
            const mine = plan.added.filter(ref => ref.startsWith(`${id}/`)).map(ref => ref.slice(id.length + 1));
            if (mine.length) console.log(`  ${name}, ${mine.length}: ${mine.join(', ')}`);
        }
    }
    const has = (k) => plan.filled.filter(f => f.set[k]);
    list('Starting weights to fill in on machines already there', has('startingWeight').map(f => `${f.ref}: ${f.set.startingWeight.lb} lb`));
    const names = (uses) => uses.map(u => u.exercise).join(', ');
    list('Guessed exercises to replace', plan.filled.filter(f => f.was).map(f => `${f.ref}: ${names(f.was.uses)} becomes ${names(f.set.uses)}`));
    console.log(`\nMachines already there that get exercises: ${has('uses').length}, videos: ${has('videos').length}`);
    list('STOP. Expected in the live catalog but not there, so adding them could make doubles', missing);
    list('Skipped', plan.skipped.map(s => `${s.ref}: ${s.why}`));
    console.log(`\nTotal: ${plan.added.length} machines added, ${plan.filled.length} filled in, across ${plan.brands.length} brands.`);
}
if (missing.length && apply) { console.error('Nothing written.'); process.exit(1); }
const tooBig = plan.brands.filter(b => !b.remove && Buffer.byteLength(JSON.stringify(b.after)) > MAX_DOC_BYTES).map(b => b.id);
if (tooBig.length) { console.error(`\nToo big to save in one document: ${tooBig.join(', ')}. Nothing written.`); process.exit(1); }
if (!plan.brands.length) { console.log('Nothing to change.'); process.exit(0); }
if (!apply) { console.log(`Preview only, nothing written.${fromCode ? '' : ' Add --apply to write.'}`); process.exit(0); }

// ── Write ───────────────────────────────────────────────────────────
const now = new Date().toISOString();
if (!undoFile) {
    mkdirSync('backups', { recursive: true });
    const file = `backups/catalog-facts-undo-${now.replace(/[:.]/g, '-')}.json`;
    writeFileSync(file, JSON.stringify({ made: now, ...plan.undo }, null, 1));
    console.log(`\nSaved what is about to be added: ${file}`);
}
const batch = db.batch();
for (const b of plan.brands) {
    const ref = db.collection('equipmentCatalog').doc(b.id);
    const unlessChanged = { lastUpdateTime: updateTimes.get(b.id) };
    if (b.remove) batch.delete(ref, unlessChanged);
    else if (b.isNew) batch.create(ref, { ...b.after, updatedAt: now });
    else batch.update(ref, { lines: b.after.lines, machineCount: b.after.machineCount, updatedAt: now }, unlessChanged);
}
try {
    await batch.commit();
} catch (e) {
    console.error(`\nNothing was written: ${e.message}\nIf the catalog changed while this ran, run it again.`);
    process.exit(1);
}
console.log(`Done. ${undoFile ? 'Taken back out.' : 'Reload the app to see it.'}`);
process.exit(0);

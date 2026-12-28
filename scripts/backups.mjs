// Google takes a backup of the whole database every day. This script shows
// that it does, and brings things back from one. See README-backup.md.
//
//   node scripts/backups.mjs status              is a backup taken every day?
//   node scripts/backups.mjs copy                newest backup → a separate copy, "restore-check"
//   node scripts/backups.mjs copy 2026-12-30     the backup from that day (UTC) instead
//   node scripts/backups.mjs check               compare the copy with the live data (only reads)
//   node scripts/backups.mjs restore <who>       preview of putting one person's records back
//   node scripts/backups.mjs remove              delete the copy
//
// <who> is an email, a person's id, "everyone", or "shared" (the built-in lists).
//   --only workouts,stats   just those kinds of records
//   --overwrite             also put changed records back to how they were
//   --to <email or id>      into another account (theirs was deleted and made again)
//   --apply                 really write (saves an undo file first)
//   restore --undo <file> --apply     take a restore back
//
// Only `restore … --apply` can change live data, and it never deletes records.
// status, copy and remove use the Firebase CLI you deploy with. check and
// restore need GOOGLE_APPLICATION_CREDENTIALS, like backup-user-data.mjs.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import admin from 'firebase-admin';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import {
    SHARED_COLLECTIONS, countByKind, lostInCopy, moveTo, pack, planRestore, readCollection, readPerson, unpack, writeAll,
} from './lib/person-restore.mjs';

const PROJECT = 'workout-tracker-b94b6';
const COPY = 'restore-check'; // the only database this script creates or deletes
const HOUR = 3600000;

const [command, ...rest] = process.argv.slice(2);
const FLAGS = { '--apply': false, '--overwrite': false, '--only': true, '--to': true, '--undo': true };
const opts = {};
const words = [];
for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) { words.push(rest[i]); continue; }
    if (!(rest[i] in FLAGS)) stop(`Unknown option ${rest[i]}. Nothing was done.`);
    const takesValue = FLAGS[rest[i]];
    if (takesValue && (!rest[i + 1] || rest[i + 1].startsWith('--'))) stop(`${rest[i]} needs a value after it. Nothing was done.`);
    opts[rest[i].slice(2)] = takesValue ? rest[++i] : true;
}

function stop(message) {
    console.error(message);
    process.exit(1);
}

/** Run a Firebase CLI command and return its answer. Arguments are fixed words or checked names. */
function firebase(...args) {
    if (args.some((a) => !/^[\w:./-]+$/.test(a))) stop('Unexpected characters in a command. Nothing was done.');
    let out;
    try {
        out = execFileSync('firebase', [...args, '--project', PROJECT, '--json'], {
            shell: process.platform === 'win32', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1e8,
        });
    } catch (e) {
        let why = '';
        try { why = JSON.parse(e.stdout).error; } catch { why = e.stderr || e.message; }
        throw new Error(typeof why === 'string' ? why : JSON.stringify(why));
    }
    return JSON.parse(out.slice(out.indexOf('{'))).result;
}

const when = (iso) => new Date(iso).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });

function liveBackups() {
    const all = firebase('firestore:backups:list').backups || [];
    return all
        .filter((b) => b.database.endsWith('/databases/(default)'))
        .sort((a, b) => Date.parse(b.snapshotTime) - Date.parse(a.snapshotTime));
}

function status() {
    const schedules = firebase('firestore:backups:schedules:list');
    const list = Array.isArray(schedules) ? schedules : schedules?.backupSchedules || [];
    const daily = list.find((s) => s.dailyRecurrence);
    const days = daily ? Math.round(parseInt(daily.retention, 10) / 86400) : 0;
    const info = firebase('firestore:databases:get');
    const undo = info.pointInTimeRecoveryEnablement === 'POINT_IN_TIME_RECOVERY_ENABLED';
    const guard = info.deleteProtectionState === 'DELETE_PROTECTION_ENABLED';
    const backups = liveBackups();
    const ready = backups.filter((b) => b.state === 'READY');
    const age = ready.length ? (Date.now() - Date.parse(ready[0].snapshotTime)) / HOUR : null;

    console.log(`Daily backup:         ${daily ? `on, each kept ${days} days` : 'OFF'}`);
    console.log(`Undo, last 7 days:    ${undo ? 'on' : 'OFF'}`);
    console.log(`Delete protection:    ${guard ? 'on' : 'OFF'}`);
    console.log(`Database location:    ${info.locationId}`);
    console.log(`Backups ready:        ${ready.length}${backups.length > ready.length ? ` (${backups.length - ready.length} not ready)` : ''}`);
    if (ready.length) console.log(`Newest:               ${when(ready[0].snapshotTime)}, ${Math.round(age)} hours ago`);
    for (const b of ready.slice(1, 7)) console.log(`                      ${when(b.snapshotTime)}`);

    if (!daily || !undo || !guard) return console.log('\nNOT FINISHED: something above is OFF.');
    if (age !== null && age <= 48) return console.log('\nGOOD: backups are being taken.');
    // Older backups can be from a weekly schedule, so the daily one gets its two days first.
    if (Date.now() - Date.parse(daily.createTime) <= 48 * HOUR) {
        return console.log('\nSET UP. The first daily backup comes within about a day. Run this again tomorrow.');
    }
    console.log(ready.length ? '\nPROBLEM: no new backup for two days.' : '\nPROBLEM: on for two days and still no backup.');
}

function databaseNames() {
    const r = firebase('firestore:databases:list');
    return (Array.isArray(r) ? r : r.databases || []).map((d) => d.name.split('/').pop());
}

function copy(day) {
    if (day && !/^\d{4}-\d\d-\d\d$/.test(day)) stop('Write the day like 2026-12-30.');
    if (databaseNames().includes(COPY)) stop('There is already a copy. Run "remove" first, then "copy" again.');
    const backup = liveBackups().find((b) => b.state === 'READY' && (!day || b.snapshotTime.startsWith(day)));
    if (!backup) stop(day ? `No backup from ${day}. "status" lists the newest ones.` : 'No backup yet. Run "status".');
    firebase('firestore:databases:restore', '--database', COPY, '--backup', backup.name);
    mkdirSync('backups', { recursive: true });
    writeFileSync(`backups/${COPY}.json`, JSON.stringify({ taken: backup.snapshotTime, backup: backup.name }, null, 2));
    console.log(`Copying the backup from ${when(backup.snapshotTime)} into "${COPY}".`);
    console.log('The live data is not touched. It can take a while: run "check" in about 10 minutes.');
}

function remove() {
    if (!databaseNames().includes(COPY)) return console.log('There is no copy to remove.');
    firebase('firestore:databases:delete', COPY, '--force');
    console.log(`Removed "${COPY}". The live data and the backups are untouched.`);
}

function databases() {
    if (!process.env.GOOGLE_APPLICATION_CREDENTIALS && !process.env.FIRESTORE_EMULATOR_HOST) {
        stop('Set GOOGLE_APPLICATION_CREDENTIALS to a service-account key path first (see README-backup.md).');
    }
    const app = admin.initializeApp({ projectId: PROJECT });
    return { live: getFirestore(app), copy: getFirestore(app, COPY) };
}

const peopleIn = async (db) => (await db.collection('users').listDocuments()).map((r) => r.id);

async function check() {
    const { live, copy: saved } = databases();
    let note;
    try { note = JSON.parse(readFileSync(`backups/${COPY}.json`, 'utf8')); } catch { stop('Run "copy" first.'); }
    const taken = Date.parse(note.taken);
    const inCopy = await peopleIn(saved);
    if (!inCopy.length) stop('The copy has nobody in it. If it is still being made, try again in 10 minutes.');
    const people = [...new Set([...inCopy, ...await peopleIn(live)])];

    console.log(`Backup from ${when(note.taken)}, compared with the live data now. Only reading.\n`);
    const lost = [];
    let records = 0;
    const row = (name, was, now) => {
        const p = planRestore(was, now);
        const gone = lostInCopy(was, now, taken);
        lost.push(...gone);
        records += was.size;
        console.log(`${name}: ${was.size} records in the backup (${countByKind(was.keys()) || 'none'})`);
        console.log(`   since then: ${p.newer.length} new, ${p.changed.length} changed, ${p.missing.length} removed${gone.length ? `, ${gone.length} MISSING FROM THE BACKUP` : ''}`);
    };
    for (const [i, uid] of people.entries()) row(`Person ${i + 1} (${uid.slice(0, 6)})`, await readPerson(saved, uid), await readPerson(live, uid));
    for (const name of SHARED_COLLECTIONS) row(`Shared ${name}`, await readCollection(saved.collection(name)), await readCollection(live.collection(name)));

    if (lost.length) {
        console.log(`\nPROBLEM: ${lost.length} records are older than the backup but not in it, like ${lost[0]}`);
        process.exitCode = 1;
    } else console.log(`\nGOOD: the backup can be read back. ${inCopy.length} ${inCopy.length === 1 ? 'person' : 'people'}, ${records} records, nothing missing.`);
}

async function uidFor(who) {
    if (!who.includes('@')) return who;
    try {
        return (await admin.auth().getUserByEmail(who)).uid;
    } catch (e) {
        if (e.code === 'auth/user-not-found') stop('No account has that email now. If it was deleted, use the id that "check" shows the start of, with --to and their new email.');
        throw e;
    }
}

async function hasAccount(uid) {
    try { await admin.auth().getUser(uid); return true; } catch (e) {
        if (e.code === 'auth/user-not-found') return false;
        throw e;
    }
}

async function restore(who) {
    const { live, copy: saved } = databases();
    if (opts.undo) return undo(live);
    if (!who) stop('Say who: an email, a person\'s id, "everyone" or "shared".');
    if (opts.to && (who === 'everyone' || who === 'shared')) stop('--to works for one person.');
    const only = opts.only ? opts.only.split(',').map((s) => s.trim()).filter(Boolean) : null;

    const jobs = [];
    if (who === 'shared') {
        for (const name of SHARED_COLLECTIONS) jobs.push({ name, was: await readCollection(saved.collection(name)), now: await readCollection(live.collection(name)) });
    } else {
        let ids = who === 'everyone' ? await peopleIn(saved) : [await uidFor(who)];
        if (who !== 'everyone' && !who.includes('@')) {
            const matches = (await peopleIn(saved)).filter((id) => id.startsWith(who));
            if (matches.length !== 1) stop(`${matches.length} people in the copy have an id that starts with ${who}.`);
            ids = matches;
        }
        for (const uid of ids) {
            const target = opts.to ? await uidFor(opts.to) : uid;
            // Someone who deleted their account must not come back from a backup.
            if (!await hasAccount(target)) {
                if (who !== 'everyone') stop('That person has no account now, so nothing was put back. Ask them to sign up again, then add --to and their email.');
                console.log(`${uid.slice(0, 6)}: no account any more, left out.`);
                continue;
            }
            const was = await readPerson(saved, uid);
            if (!was.size) { console.log(`${uid.slice(0, 6)}: nothing in the copy.`); continue; }
            jobs.push({ name: uid.slice(0, 6), was: moveTo(was, uid, target), now: await readPerson(live, target) });
        }
    }

    const writes = [];
    for (const { name, was, now } of jobs) {
        const p = planRestore(was, now, { only, overwrite: !!opts.overwrite });
        writes.push(...p.writes);
        console.log(`\n${name}`);
        console.log(`   same as now:      ${p.same}`);
        console.log(`   gone, put back:   ${p.missing.length}${p.missing.length ? ` (${countByKind(p.missing)})` : ''}`);
        console.log(`   changed, ${opts.overwrite ? 'put back:' : 'left:    '} ${p.changed.length}${p.changed.length ? ` (${countByKind(p.changed)})` : ''}`);
        console.log(`   newer, left:      ${p.newer.length}${p.newer.length ? ` (${countByKind(p.newer)})` : ''}`);
        if (p.skipped.length) console.log(`   never put back:   ${p.skipped.length} (${countByKind(p.skipped)}: left as they are now)`);
        for (const w of p.writes.slice(0, 15)) console.log(`      ${w.before ? 'change' : 'add'}  ${w.path.split('/').slice(-2).join('/')}  ${[w.data.date, w.data.workoutType || w.data.name].filter(Boolean).join(' ')}`);
        if (p.writes.length > 15) console.log(`      and ${p.writes.length - 15} more`);
    }
    console.log(`\nTotal to write: ${writes.length}`);
    if (!opts.apply) return console.log('PREVIEW: nothing was written.');
    if (!writes.length) return console.log('Nothing to do.');

    // Saved before the first write, so a run that stops half way can be undone too.
    const file = `backups/restore-undo-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    mkdirSync('backups', { recursive: true });
    writeFileSync(file, JSON.stringify({ project: PROJECT, records: writes.map((w) => ({ path: w.path, before: w.before && pack(w.before) })) }));
    console.log(`Undo file: ${file}`);
    await writeAll(live, writes);
    await tellPhones(live, writes);
    console.log(`DONE: ${writes.length} records put back. In the app: close it fully, open it, Settings, Rebuild PRs.`);
}

/** The app keeps its own copy; this note makes it read the restored records. */
async function tellPhones(live, records) {
    const people = new Set(records.filter((r) => r.path.startsWith('users/')).map((r) => r.path.split('/')[1]));
    for (const uid of people) await live.doc(`users/${uid}/meta/sync`).set({ serverWriteAt: new Date().toISOString(), serverWriteBy: 'restore' }, { merge: true });
}

async function undo(live) {
    const saved = JSON.parse(readFileSync(opts.undo, 'utf8'));
    if (saved.project !== PROJECT || !Array.isArray(saved.records)) stop('That is not an undo file from this script.');
    const added = saved.records.filter((r) => !r.before).length;
    console.log(`Takes a restore back: ${added} added records removed, ${saved.records.length - added} set to how they were.`);
    if (!opts.apply) return console.log('PREVIEW: nothing was written.');
    await writeAll(live, saved.records.map((r) => ({ path: r.path, data: r.before && unpack(r.before, Timestamp) })));
    await tellPhones(live, saved.records);
    console.log('DONE.');
}

const commands = { status, copy: () => copy(words[0]), check, restore: () => restore(words[0]), remove };
if (!Object.hasOwn(commands, command ?? '')) stop('Use: node scripts/backups.mjs status | copy | check | restore <who> | remove');
if (words.length > (command === 'copy' || command === 'restore' ? 1 : 0)) stop(`Too many words: ${words.join(' ')}. Nothing was done.`);
try {
    await commands[command]();
} catch (e) {
    // NOT_FOUND on the copy: it isn't there, or Google is still filling it.
    stop(e.code === 5 ? 'There is no copy to read yet. Run "copy", or wait 10 minutes and try again.' : `STOPPED: ${e.message}`);
}
process.exit(process.exitCode || 0);

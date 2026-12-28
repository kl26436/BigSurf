// Backups: what goes back from a copy (scripts/lib/person-restore.mjs) and the
// daily check that Google still takes them (functions/backup-watch.js).

import { describe, it, expect } from 'vitest';
import { Timestamp } from 'firebase-admin/firestore';
import { countByKind, lostInCopy, moveTo, pack, planRestore, unpack } from '../../scripts/lib/person-restore.mjs';
import { backupProblem, checkBackups } from '../../functions/backup-watch.js';

const at = (ms) => Timestamp.fromMillis(ms);
const doc = (data, ms = 1000) => ({ data, createTime: at(ms) });
const docs = (o) => new Map(Object.entries(o).map(([k, v]) => [k, v.createTime ? v : doc(v)]));

describe('what goes back', () => {
    const copy = docs({
        'users/a/workouts/same': { n: 1, when: at(5) },
        'users/a/workouts/gone': { n: 2 },
        'users/a/stats/records': { best: 100 },
        'users/a/integrations/withings': { token: 'old' },
        'users/a/meta/sync': { serverWriteAt: 'old' },
    });
    const live = docs({
        'users/a/workouts/same': { n: 1, when: at(5) },
        'users/a/workouts/tonight': { n: 9 },
        'users/a/stats/records': { best: 120 },
        'users/a/integrations/withings': { token: 'new' },
    });

    it('puts back what is gone and leaves changed and newer records alone', () => {
        const p = planRestore(copy, live);
        expect(p.writes).toEqual([{ path: 'users/a/workouts/gone', data: { n: 2 }, before: null }]);
        expect(p.changed).toEqual(['users/a/stats/records']);
        expect(p.newer).toEqual(['users/a/workouts/tonight']);
        expect(p.same).toBe(1);
    });

    it('overwrite puts changed records back too, and remembers how they were', () => {
        const p = planRestore(copy, live, { overwrite: true });
        expect(p.writes.find(w => w.path === 'users/a/stats/records').before).toEqual({ best: 120 });
        expect(p.writes).toHaveLength(2);
    });

    it('never puts back sign-ins, phone addresses or the sync note', () => {
        const p = planRestore(copy, docs({}), { overwrite: true });
        expect(p.writes.map(w => w.path)).not.toContain('users/a/integrations/withings');
        expect(p.skipped).toEqual(['users/a/integrations/withings', 'users/a/meta/sync']);
    });

    it('keeps to the kinds asked for', () => {
        expect(planRestore(copy, docs({}), { only: ['stats'] }).writes.map(w => w.path)).toEqual(['users/a/stats/records']);
        expect(countByKind(copy.keys())).toBe('integrations 1, meta 1, stats 1, workouts 2');
    });

    it('moves records to a new account, ids inside them too', () => {
        const moved = moveTo(docs({ 'users/a/workoutTemplates/t': { createdBy: 'a', list: ['a', { by: 'a' }], when: at(5) } }), 'a', 'b');
        expect([...moved.keys()]).toEqual(['users/b/workoutTemplates/t']);
        expect(moved.get('users/b/workoutTemplates/t').data).toEqual({ createdBy: 'b', list: ['b', { by: 'b' }], when: at(5) });
    });

    it('notices a record that should have been in the backup', () => {
        const now = docs({ 'users/a/workouts/old': doc({}, 1000), 'users/a/workouts/new': doc({}, 9000) });
        expect(lostInCopy(docs({}), now, 5000)).toEqual(['users/a/workouts/old']);
    });
});

describe('files keep Firestore times', () => {
    it('round trip, through real JSON', () => {
        const data = { t: new Timestamp(7, 123), list: [{ t: at(5) }], n: 1.5, none: null, bad: NaN };
        expect(unpack(JSON.parse(JSON.stringify(pack(data))), Timestamp)).toEqual(data);
    });

    it('reads times the way the older backup files wrote them', () => {
        const old = JSON.parse(JSON.stringify({ connectedAt: new Timestamp(7, 9) }));
        expect(unpack(old, Timestamp).connectedAt).toEqual(new Timestamp(7, 9));
    });

    it('refuses a value it cannot keep', () => {
        expect(() => pack({ x: Buffer.from('a') })).toThrow(/cannot keep/);
    });
});

describe('the daily check', () => {
    const DB = 'projects/p/databases/(default)';
    const now = Date.parse('2026-12-30T15:00:00Z');
    const b = (snapshotTime, state = 'READY', database = DB) => ({ snapshotTime, state, database });

    it('is quiet while backups are recent', () => {
        expect(backupProblem([b('2026-12-20T03:00:00Z'), b('2026-12-29T03:00:00Z')], DB, now)).toBeNull();
    });

    it('speaks up when they are old, missing, unfinished or of another database', () => {
        expect(backupProblem([b('2026-12-27T03:00:00Z')], DB, now)).toBe('The last backup of the app\'s data is 3 days old.');
        expect(backupProblem([], DB, now)).toMatch(/no backup/);
        expect(backupProblem([b('2026-12-30T03:00:00Z', 'CREATING')], DB, now)).toMatch(/no backup/);
        expect(backupProblem([b('2026-12-30T03:00:00Z', 'READY', 'projects/p/databases/restore-check')], DB, now)).toMatch(/no backup/);
    });

    it('speaks up when it cannot look', async () => {
        const base = { project: 'p', getToken: async () => 't', nowMs: now };
        expect(await checkBackups({ ...base, fetchFn: async () => ({ ok: false, status: 403 }) })).toMatch(/refused \(403\)/);
        expect(await checkBackups({ ...base, getToken: async () => { throw new Error('no token'); } })).toMatch(/no token/);
        const good = { ok: true, json: async () => ({ backups: [b('2026-12-30T03:00:00Z')] }) };
        expect(await checkBackups({ ...base, fetchFn: async () => good })).toBeNull();
    });
});

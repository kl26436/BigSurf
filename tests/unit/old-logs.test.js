import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { clearOldLogs, KEEP_DAYS } from '../../functions/old-logs.js';

const NOW = new Date('2027-01-31T09:00:00.000Z');
const ago = (days) => new Date(NOW - days * 86400000).toISOString();

describe('old logs', () => {
    it('go after 90 days; newer ones, problem reports and everything else stay', async () => {
        const db = fakeAdminDb({
            'errorLogs/old': { timestamp: ago(KEEP_DAYS + 1) },
            'errorLogs/new': { timestamp: ago(KEEP_DAYS - 1) },
            'errorLogs/report': { kind: 'problem-report', sentAt: ago(300) },
            'coachTraces/old': { createdAt: ago(200) },
            'coachTraces/new': { createdAt: ago(1) },
            'users/u1/workouts/w1': { timestamp: ago(900), createdAt: ago(900) },
        });
        expect(await clearOldLogs(db, NOW)).toEqual({ errorLogs: 1, coachTraces: 1 });
        expect([...db._docs.keys()].sort()).toEqual(['coachTraces/new', 'errorLogs/new', 'errorLogs/report', 'users/u1/workouts/w1']);
    });
    it('gets through more than one page', async () => {
        const db = fakeAdminDb(Object.fromEntries(Array.from({ length: 650 }, (_, i) => [`errorLogs/e${i}`, { timestamp: ago(100) }])));
        expect((await clearOldLogs(db, NOW)).errorLogs).toBe(650);
    });
});

describe('the server logs', () => {
    const src = readFileSync('functions/index.js', 'utf8');
    it('what someone scanned or wrote stays out of the server logs', () => {
        for (const line of src.split('\n').filter(l => /console\./.test(l))) {
            expect(line).not.toMatch(/rawText(?!\.length)|, body\)|errBody\.slice|totalBodyFat\}/);
        }
    });
});

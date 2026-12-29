// Deleting one talk with the coach takes the coach's own records of it along,
// and nobody else's.
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { deleteTalk } from '../../functions/delete-talk.js';

const trace = (userId, threadId, mode, createdAt) => ({ userId, threadId, mode, createdAt });
const seed = () => fakeAdminDb({
    'users/u1/coachHistory/talk_2027-01-04': {}, 'users/u1/coachHistory/talk_2027-01-05': {}, 'users/u1/coachHistory/old': {}, 'users/u2/coachHistory/talk_2027-01-04': {},
    'coachTraces/chat': trace('u1', 'talk_2027-01-04', 'chat', '2027-01-04T15:00:00.000Z'),
    'coachTraces/live': trace('u1', 'live_1', 'live', '2027-01-05T04:00:00.000Z'), // 11 PM in New York
    'coachTraces/plan': trace('u1', 'plan_1', 'plan', '2027-01-05T06:00:00.000Z'), // the next day
    'coachTraces/old': trace('u1', 'old', 'chat', '2027-01-04T16:00:00.000Z'),
    'coachTraces/theirs': trace('u2', 'talk_2027-01-04', 'chat', '2027-01-04T15:00:00.000Z'),
});
const day = { from: '2027-01-04T05:00:00.000Z', to: '2027-01-05T05:00:00.000Z' };
const left = async (db, path) => (await db.collection(path).get()).docs.map(d => d.id).sort();

describe('deleting a talk', () => {
    it('takes that day’s, and only this person’s', async () => {
        const db = seed();
        expect(await deleteTalk(db, 'u1', { id: 'talk_2027-01-04', ...day })).toBe(2);
        expect(await left(db, 'coachTraces')).toEqual(['old', 'plan', 'theirs']);
        expect(await left(db, 'users/u1/coachHistory')).toEqual(['old', 'talk_2027-01-05']);
        expect(await left(db, 'users/u2/coachHistory')).toEqual(['talk_2027-01-04']);
    });
    it('an older one goes by its own id', async () => {
        const db = seed();
        expect(await deleteTalk(db, 'u1', { id: 'old', ...day })).toBe(1);
        expect(await left(db, 'coachTraces')).toEqual(['chat', 'live', 'plan', 'theirs']);
    });
    it('a wrong request deletes nothing', async () => {
        const db = seed();
        for (const bad of [undefined, {}, { id: '../u2' }, { id: 'a/b' }, { id: 'talk_2027-01-04' }, { id: 'talk_2027-01-04', from: day.from, to: '2028-01-01' }]) expect(await deleteTalk(db, 'u1', bad)).toBe(null);
        expect(await left(db, 'coachTraces')).toHaveLength(5);
    });
});

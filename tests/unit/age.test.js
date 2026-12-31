// Which age group someone is in: the server's rules.
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { groupOf, groupNow, saveAge } from '../../functions/age.js';

const NOW = new Date('2026-12-31T12:00:00Z');
const born = (year, month) => ({ year, month });
const person = (seed = {}) => {
    const db = fakeAdminDb(seed);
    return { db, ref: db.collection('users').doc('u1'), save: (said, now = NOW) => saveAge(db.collection('users').doc('u1'), said, now) };
};
const saved = async ({ ref }) => (await ref.collection('agreements').doc('age').get()).data();

describe('the group', () => {
    it('a birthday counts once its month is over', () => {
        expect(groupOf(born(2010, 12), NOW)).toEqual({ group: 'under' });
        expect(groupOf(born(2010, 11), NOW)).toEqual({ group: 'teen', turns18: '2028-11' });
        expect(groupOf(born(2008, 12), NOW)).toEqual({ group: 'teen', turns18: '2026-12' });
        expect(groupOf(born(2008, 11), NOW)).toEqual({ group: 'adult' });
    });
    it('nonsense is no answer', () => {
        for (const b of [born(2027, 5), born(1800, 1), born(2000, 13), born('2000', 1), born(2000)]) expect(groupOf(b, NOW)).toBe(null);
    });
    it('a teen is an adult the month after', () => {
        const teen = { group: 'teen', turns18: '2027-03' };
        expect(groupNow(teen, new Date('2027-03-31T12:00:00Z'))).toBe('teen');
        expect(groupNow(teen, new Date('2027-04-01T12:00:00Z'))).toBe('adult');
    });
});

describe('saving it', () => {
    it('keeps nothing but the group for an adult, and the month they turn 18 for a teen', async () => {
        const a = person(); await a.save(born(1990, 4));
        expect(await saved(a)).toEqual({ kind: 'age', group: 'adult', at: NOW });
        const t = person(); await t.save(born(2009, 4));
        expect(await saved(t)).toEqual({ kind: 'age', group: 'teen', turns18: '2027-04', at: NOW });
    });
    it('a teen can’t make themselves 18', async () => {
        const t = person(); await t.save(born(2009, 4));
        expect((await t.save(born(1990, 4))).group).toBe('teen');
        expect((await t.save({ apple: 'adult' })).group).toBe('teen');
        expect(await t.save({}, new Date('2027-05-02T12:00:00Z'))).toEqual({ group: 'adult' });
        expect(await saved(t)).not.toHaveProperty('turns18');
    });
    it('Apple’s lower answer counts, and typing another year doesn’t get around it', async () => {
        const p = person();
        expect(await p.save({ ...born(1990, 4), apple: 'teen' })).toEqual({ group: 'teen' });
        expect((await p.save(born(1990, 4))).group).toBe('teen');
        expect((await p.save({ apple: 'adult' })).group).toBe('adult');
        expect((await p.save({ apple: 'teen' })).group).toBe('teen');
    });
    it('under 16 and new: nothing is saved, the account can go', async () => {
        const p = person();
        expect(await p.save(born(2012, 1))).toEqual({ group: 'under', erase: true });
        expect(await saved(p)).toBeUndefined();
    });
    it('under 16 with workouts or an earlier yes is never erased by itself, and can’t change it', async () => {
        for (const seed of [{ 'users/u1/workouts/w': {} }, { 'users/u1/agreements/t': { kind: 'terms', yes: true, version: 'terms-2026-12-31' } }]) {
            const p = person(seed);
            expect(await p.save(born(2012, 1))).toEqual({ group: 'under' });
            expect((await p.save(born(1990, 1))).group).toBe('under');
        }
    });
    it('nonsense saves nothing', async () => {
        const p = person();
        expect(await p.save({ year: 2000 })).toBe(null);
        expect(await p.save({ apple: 'grown' })).toBe(null);
        expect(await p.save({})).toBe(null);
        expect(p.db.writes).toEqual([]);
    });
});

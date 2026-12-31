// Nothing about a person goes to Anthropic before they said yes.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { lastAnswer, saidYesToCoach } from '../../functions/coach-yes.js';
import { reportCardDoc } from '../../functions/report-card-request.js';

const adult = { kind: 'age', group: 'adult' };
const answers = (list, age = adult) => fakeAdminDb(Object.fromEntries([...list.map((a, i) => [`users/u1/agreements/a${i}`, a]), ...(age ? [['users/u1/agreements/age', age]] : [])])).collection('users').doc('u1');
const coach = (yes, at) => ({ kind: 'coach', yes, version: 'draft', at });

describe('did they say yes to the coach', () => {
    it('no answer is a no', async () => {
        expect(await saidYesToCoach(answers([]))).toBe(false);
    });
    it('the newest answer counts, whatever order they come in', async () => {
        expect(await saidYesToCoach(answers([coach(true, '2027-01-02'), coach(false, '2027-01-01')]))).toBe(true);
        expect(await saidYesToCoach(answers([coach(true, '2027-01-01'), coach(false, '2027-01-02')]))).toBe(false);
    });
    it('reads the server’s own kind of time', async () => {
        const at = (ms) => ({ toMillis: () => ms });
        const userRef = { collection: () => ({ where: () => ({ get: async () => ({ docs: [coach(false, at(5)), coach(true, at(9))].map(d => ({ data: () => d })) }) }) }) };
        expect((await lastAnswer(userRef, 'coach')).yes).toBe(true);
    });
    it('agreeing to the terms is not a yes to the coach', async () => {
        expect(await saidYesToCoach(answers([{ ...coach(true, '2027-01-02'), kind: 'terms' }]))).toBe(false);
    });
    it('under 18 it’s a no, whatever they said', async () => {
        const yes = coach(true, '2027-01-02');
        expect(await saidYesToCoach(answers([yes], { kind: 'age', group: 'teen', turns18: '2999-01' }))).toBe(false);
        expect(await saidYesToCoach(answers([yes], { kind: 'age', group: 'teen' }))).toBe(false);
        expect(await saidYesToCoach(answers([yes], { kind: 'age', group: 'under' }))).toBe(false);
        expect(await saidYesToCoach(answers([yes], { kind: 'age', group: 'teen', turns18: '2020-01' }))).toBe(true);
    });
    it('no age saved: only someone who agreed to "I’m 18 or older" is let through', async () => {
        const yes = coach(true, '2027-01-02');
        const terms = (version) => ({ kind: 'terms', yes: true, version, at: '2027-01-01' });
        expect(await saidYesToCoach(answers([yes], null))).toBe(false);
        expect(await saidYesToCoach(answers([yes, terms('terms-2026-12-31')], null))).toBe(true);
        expect(await saidYesToCoach(answers([yes, terms('teen-terms-2027-02-01')], null))).toBe(false);
    });
    it('only a real yes counts, and an answer that can’t be read is a no', async () => {
        expect(await saidYesToCoach(answers([coach('yes', '2027-01-02')]))).toBe(false);
        const broken = { id: 'u1', collection: () => { throw new Error('down'); } };
        expect(await saidYesToCoach(broken)).toBe(false);
    });
});

describe('every way to Anthropic asks first', () => {
    const src = readFileSync('functions/index.js', 'utf8');
    // One piece per function: from its declaration to the next one.
    const pieces = src.split(/\n(?=exports\.\w+ = |async function |function )/);
    const asks = /await (?:requireCoachYes|saidYesToCoach)\(/;

    it('each function that calls it, asks before the call', () => {
        const calling = pieces.filter(p => /api\.anthropic\.com/.test(p));
        expect(calling.length).toBeGreaterThanOrEqual(7);
        for (const p of calling) {
            const name = /(?:exports\.|function )(\w+)/.exec(p)[1];
            // These two only run inside coachChatStream, after it asked.
            if (['anthropicStreamRound', 'noticeLasting'].includes(name)) continue;
            expect(p.search(asks), name).toBeGreaterThan(-1);
            expect(p.search(asks), name).toBeLessThan(p.indexOf('api.anthropic.com'));
        }
        const stream = pieces.find(p => p.startsWith('exports.coachChatStream'));
        expect(stream.search(asks)).toBeGreaterThan(-1);
        for (const used of ['noticeLasting(', 'anthropicStreamRound(', 'enforceAiDailyLimit(']) expect(stream.search(asks), used).toBeLessThan(stream.indexOf(used));
        for (const inner of ['anthropicStreamRound', 'noticeLasting']) {
            expect(pieces.filter(p => p.includes(`${inner}(`) && !p.startsWith(`async function ${inner}`)).map(p => /(?:exports\.|function )(\w+)/.exec(p)[1])).toEqual(['coachChatStream']);
        }
    });
    it('a report card without a yes still has its numbers', () => {
        const doc = reportCardDoc({ options: [], headline: 'Three workouts' }, '', { model: null, usage: null });
        expect(doc.card.headline).toBe('Three workouts');
    });
});

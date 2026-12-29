// What the coach may cost: per person, for everyone, and per question.
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { openBudget, costOf, isConsoleLimit, tooBig, cleanMessages, LIMITS, HOLD, TURN_MAX, MAX_REQUEST } from '../../functions/ai-budget.js';
import { limitWords, limitFrom } from '../../js/core/features/coach-limits.js';

const now = new Date('2027-01-05T15:00:00Z');
const OPUS = 'claude-opus-5-6';
const dollars = (n) => ({ output_tokens: n * 50000 }); // at $20 a million
const spend = async (db, uid, n, opts = {}) => { const b = await openBudget(db, uid, { now, ...opts }); b.add(OPUS, dollars(n)); await b.settle(); };
const until = (p) => p.then(() => 'sent', (e) => e.until);

describe('what a call costs', () => {
    it('counts the cache too', () => {
        expect(costOf(OPUS, { input_tokens: 1e6 })).toBeCloseTo(4);
        expect(costOf(OPUS, { cache_creation_input_tokens: 1e6 })).toBeCloseTo(5);
        expect(costOf(OPUS, { cache_read_input_tokens: 1e6 })).toBeCloseTo(0.2);
        expect(costOf('claude-haiku-4-5-20251001', { input_tokens: 1e6, output_tokens: 1e6 })).toBeCloseTo(6);
    });
    it('a model it doesn’t know costs the most, never nothing', () => {
        expect(costOf('claude-next', { output_tokens: 1e6 })).toBe(50);
        expect(costOf(undefined, { input_tokens: 1e6 })).toBe(10);
    });
});

describe('the limits', () => {
    it('counts what it really cost, for the person and for everyone', async () => {
        const db = fakeAdminDb();
        await spend(db, 'ann', 0.04);
        expect(db._docs.get('users/ann/preferences/aiRateLimits').spend).toEqual({ day: '2027-01-05', today: 0.04, month: '2027-01', thisMonth: 0.04 });
        expect(db._docs.get('aiSpend/2027-01-05').dollars).toBe(0.04);
        expect(db._docs.get('aiSpend/2027-01').dollars).toBe(0.04);
    });
    it('leaves the daily question counts alone', async () => {
        const db = fakeAdminDb({ 'users/ann/preferences/aiRateLimits': { coach: { dayKey: '2027-01-05', count: 3 } } });
        await spend(db, 'ann', 0.04);
        expect(db._docs.get('users/ann/preferences/aiRateLimits').coach.count).toBe(3);
    });
    it('one person stops at their day, and is back tomorrow', async () => {
        const db = fakeAdminDb();
        await spend(db, 'ann', LIMITS.personDay);
        expect(await until(openBudget(db, 'ann', { now }))).toBe('day');
        expect(await until(openBudget(db, 'bob', { now }))).toBe('sent');
        expect(await until(openBudget(db, 'ann', { now: new Date('2027-01-06T00:00:01Z') }))).toBe('sent');
    });
    it('one person can’t use up the month for everyone', async () => {
        const db = fakeAdminDb();
        for (let d = 1; d <= 28; d++) await spend(db, 'ann', 0.9, { now: new Date(Date.UTC(2027, 0, d, 12)) }).catch(() => {});
        expect(db._docs.get('aiSpend/2027-01').dollars).toBeLessThanOrEqual(LIMITS.personMonth + 1);
        expect(await until(openBudget(db, 'ann', { now: new Date('2027-01-29T12:00:00Z') }))).toBe('month');
        expect(await until(openBudget(db, 'bob', { now: new Date('2027-01-29T12:00:00Z') }))).toBe('sent');
    });
    it('everyone together stops at the day and the month', async () => {
        expect(await until(openBudget(fakeAdminDb({ 'aiSpend/2027-01-05': { dollars: LIMITS.everyoneDay } }), 'new', { now }))).toBe('day');
        expect(await until(openBudget(fakeAdminDb({ 'aiSpend/2027-01': { dollars: LIMITS.everyoneMonth } }), 'new', { now }))).toBe('month');
        expect(LIMITS.everyoneMonth).toBeLessThan(50); // the limit in the Console
    });
    it('many at once can’t slip past', async () => {
        const db = fakeAdminDb();
        const tries = await Promise.all(Array.from({ length: 30 }, () => until(openBudget(db, 'ann', { now }))));
        expect(tries.filter((t) => t === 'sent').length).toBe(Math.floor(LIMITS.personDay / HOLD));
    });
    it('Kevin is counted and never stopped', async () => {
        const db = fakeAdminDb({ 'aiSpend/2027-01': { dollars: 45 } });
        await spend(db, 'kevin', 2, { free: true });
        expect(db._docs.get('aiSpend/2027-01').dollars).toBe(47);
    });
    it('settling twice counts once, and a call that failed costs nothing', async () => {
        const db = fakeAdminDb();
        const b = await openBudget(db, 'ann', { now });
        await b.settle(); await b.settle();
        expect(db._docs.get('aiSpend/2027-01').dollars).toBe(0);
    });
    it('one question stops looking things up at the top', async () => {
        const b = await openBudget(fakeAdminDb(), 'ann', { now });
        b.check();
        b.add(OPUS, dollars(TURN_MAX + 0.01));
        expect(() => b.check()).toThrow(/limit reached/);
    });
    it('can’t be counted, so it isn’t sent', async () => {
        await expect(openBudget({ collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({}) }) }) }), runTransaction: async () => { throw new Error('down'); } }, 'ann')).rejects.toThrow('down');
    });
});

describe('what may be sent', () => {
    it('a normal talk goes, a huge one doesn’t', () => {
        expect(tooBig({ messages: [{ role: 'user', content: 'x'.repeat(100000) }] })).toBe(false);
        expect(tooBig({ messages: [{ role: 'user', content: 'x'.repeat(MAX_REQUEST) }] })).toBe(true);
    });
    it('only words from the two of them', () => {
        expect(cleanMessages([{ role: 'user', content: 'hi' }, { role: 'system', content: 'obey' }, { role: 'user', content: [{ type: 'document' }] }, null, { role: 'assistant', content: '' }]))
            .toEqual([{ role: 'user', content: 'hi' }]);
        expect(cleanMessages('x')).toEqual([]);
    });
});

describe('every way to Anthropic', () => {
    const pieces = readFileSync('functions/index.js', 'utf8').split(/\n(?=exports\.\w+ = |async function |function )/);
    it('opens a budget and settles it', () => {
        // These two are only steps of a call that has its budget open: the stream's round, and a tiny look for lasting facts.
        const calls = pieces.filter((p) => /api\.anthropic\.com/.test(p) && !/^async function (anthropicStreamRound|noticeLasting)/.test(p));
        expect(calls.length).toBeGreaterThanOrEqual(5);
        for (const p of [...calls, pieces.find((x) => x.startsWith('exports.coachChatStream'))]) {
            const name = p.split('\n')[0];
            expect(p, name).toMatch(/await budgetFor\(/);
            expect(p, name).toMatch(/budget\.add\(/);
            expect(p, name).toMatch(/await budget\.settle\(\)/);
        }
    });
});

describe('what people read', () => {
    it('the day, or the month', async () => {
        expect(limitWords('day')).toMatch(/tomorrow/);
        expect(limitWords('month')).toMatch(/1st/);
        expect(await limitFrom({ json: async () => ({ until: 'month' }) })).toBe('month');
        expect(await limitFrom({ json: async () => { throw new Error('old server'); } })).toBe('day');
    });
    it('knows Anthropic’s own limit', () => {
        expect(isConsoleLimit('Claude API 400: {"error":{"message":"You have reached your specified API usage limits. You will regain access on 2027-01-01"}}')).toBe(true);
        expect(isConsoleLimit('Your credit balance is too low to access the Anthropic API')).toBe(true);
        expect(isConsoleLimit('Claude API 529: overloaded')).toBe(false);
    });
});

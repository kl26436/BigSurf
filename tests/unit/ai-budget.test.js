// What the coach may cost: per person, for everyone, and per question.
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { openBudget, holdFor, costOf, isConsoleLimit, tooBig, cleanMessages, lowAlert, LIMITS, HOLD, TURN_MAX, MAX_REQUEST } from '../../functions/ai-budget.js';
import { limitWords, limitFrom, STRANGERS_MONTH } from '../../js/core/features/coach-limits.js';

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
    it('long answers at once are counted while they run, not only when they end', async () => {
        const db = fakeAdminDb();
        const open = [];
        for (let i = 0; i < 6; i++) open.push(await openBudget(db, 'ann', { now }));
        let went = 0;
        for (let round = 0; round < 5; round++) {
            for (const b of open) await b.check().then(() => { b.add(OPUS, dollars(0.2)); went += 0.2; }, () => {});
        }
        expect(went).toBeLessThan(LIMITS.personDay + 1); // 6 dollars when only the end counts
        for (const b of open) await b.settle();
        expect(db._docs.get('aiSpend/2027-01-05').dollars).toBeCloseTo(went);
    });
    it('sets more aside for a long talk, by what it costs to read', async () => {
        const say = (n) => [{ role: 'user', content: 'x'.repeat(n) }];
        expect(await holdFor(OPUS, say(20000), () => { throw new Error('not counted'); })).toBe(HOLD);
        expect(await holdFor(OPUS, say(100000), async () => 25000)).toBeCloseTo(HOLD + 0.125);
        // Can't be counted: the most it could be.
        expect(await holdFor(OPUS, say(300000), async () => null)).toBeGreaterThan(LIMITS.personDay);
        const db = fakeAdminDb();
        const tries = await Promise.all(Array.from({ length: 10 }, () => until(openBudget(db, 'ann', { now, hold: 0.6 }))));
        expect(tries.filter((t) => t === 'sent').length).toBe(1);
    });
    it('a big report sets aside what it costs, or isn’t sent', async () => {
        const db = fakeAdminDb();
        const b = await openBudget(db, 'ann', { now });
        await b.reserve(0.6);
        expect(db._docs.get('aiSpend/2027-01-05').dollars).toBeCloseTo(0.6);
        const second = await openBudget(db, 'ann', { now });
        await expect(second.reserve(0.6)).rejects.toThrow(/limit reached/);
        await b.settle(); await second.settle();
        expect(db._docs.get('aiSpend/2027-01-05').dollars).toBeCloseTo(0);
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
        await b.check();
        b.add(OPUS, dollars(TURN_MAX + 0.01));
        await expect(b.check()).rejects.toThrow(/limit reached/);
    });
    it('can’t be counted, so it isn’t sent', async () => {
        await expect(openBudget({ collection: () => ({ doc: () => ({ collection: () => ({ doc: () => ({}) }) }) }), runTransaction: async () => { throw new Error('down'); } }, 'ann')).rejects.toThrow('down');
    });
});

describe('friends and strangers', () => {
    const stranger = { stranger: true };
    it('strangers stop at their part, and friends and Kevin don’t notice', async () => {
        for (const [key, limit, until1] of [['2027-01-05', LIMITS.strangersDay, 'day'], ['2027-01', LIMITS.strangersMonth, 'month']]) {
            const db = fakeAdminDb({ [`aiSpend/${key}`]: { dollars: limit, strangers: limit } });
            expect(await until(openBudget(db, 'new', { now, ...stranger }))).toBe(until1);
            expect(await until(openBudget(db, 'friend', { now }))).toBe('sent');
            expect(await until(openBudget(db, 'kevin', { now, free: true }))).toBe('sent');
        }
    });
    it('what friends use isn’t counted as strangers’, and a friend’s call keeps the strangers’ count', async () => {
        const db = fakeAdminDb();
        await spend(db, 'new', 0.2, stranger);
        await spend(db, 'friend', 0.5);
        expect(db._docs.get('aiSpend/2027-01')).toEqual({ dollars: 0.7, strangers: 0.2 });
        expect(db._docs.get('aiSpend/2027-01-05')).toEqual({ dollars: 0.7, strangers: 0.2 });
    });
    it('one stranger gets a small amount', async () => {
        const db = fakeAdminDb();
        await spend(db, 'new', LIMITS.strangerDay, stranger);
        expect(await until(openBudget(db, 'new', { now, ...stranger }))).toBe('day');
        expect(await until(openBudget(db, 'other', { now, ...stranger }))).toBe('sent');
        const later = fakeAdminDb({ 'users/new/preferences/aiRateLimits': { spend: { day: '2027-01-04', today: 0, month: '2027-01', thisMonth: LIMITS.strangerMonth } } });
        expect(await until(openBudget(later, 'new', { now, ...stranger }))).toBe('month');
        expect(await until(openBudget(later, 'new', { now }))).toBe('sent'); // Kevin made them a friend
    });
    it('even with every machine looked up, friends and Kevin have half the month', () => {
        const LOOKUPS = 10; // dollarsAMonth in machine-lookup.js
        expect(readFileSync('functions/machine-lookup.js', 'utf8')).toContain(`dollarsAMonth: ${LOOKUPS} `);
        expect(LIMITS.everyoneMonth - LIMITS.strangersMonth - LOOKUPS).toBeGreaterThanOrEqual(LIMITS.everyoneMonth / 2);
        expect(LIMITS.everyoneDay - LIMITS.strangersDay).toBe(5);
    });
    it('Kevin hears about it once a month, before they run out', async () => {
        const db = fakeAdminDb({ 'aiSpend/2027-01': { dollars: 7, strangers: 7 } });
        const alerts = () => db.writes.filter((w) => w.path.startsWith('aiAlerts/')).length;
        await spend(db, 'friend', 0.5);
        await spend(db, 'a', 0.1, stranger);
        expect(alerts()).toBe(0);
        for (const who of ['b', 'c', 'd', 'e']) await spend(db, who, 0.4, stranger);
        expect(alerts()).toBe(1);
        expect(db._docs.get('aiSpend/2027-01').strangers).toBeLessThan(LIMITS.strangersMonth);
        await spend(db, 'friend', 0.05);
        await spend(db, 'f', 0.1, stranger);
        expect(alerts()).toBe(1);
        expect(lowAlert()).toMatchObject({ body: expect.stringContaining('$8 of $10'), data: { url: '/?open=requests' } });
    });
    it('the app shows the same amount the server holds to', () => { expect(STRANGERS_MONTH).toBe(LIMITS.strangersMonth); });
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
        expect(limitWords('off')).toMatch(/off right now/);
        expect(await limitFrom({ json: async () => ({ until: 'off' }) })).toBe('off');
        expect(await limitFrom({ json: async () => ({ until: 'month' }) })).toBe('month');
        expect(await limitFrom({ json: async () => { throw new Error('old server'); } })).toBe('day');
    });
    it('knows Anthropic’s own limit', () => {
        expect(isConsoleLimit('Claude API 400: {"error":{"message":"You have reached your specified API usage limits. You will regain access on 2027-01-01"}}')).toBe(true);
        expect(isConsoleLimit('Your credit balance is too low to access the Anthropic API')).toBe(true);
        expect(isConsoleLimit('Claude API 529: overloaded')).toBe(false);
    });
});

// Background lookups - functions/machine-lookup.js, with a pretend AI service.
import { describe, it, expect, vi } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { lookUpWaiting, check, needsSecondLook, siteOf, LIMITS, HAIKU, SONNET } from '../../functions/machine-lookup.js';

const PAGE = 'https://www.hoistfitness.com/products/power-squat';
const M = { maker: 'Hoist', name: 'Power Squat' };
const TEXT = 'Power Squat CF-3359. Starting weight: 67 lb. Watch https://youtu.be/abcdef12345';
const yes = (over = {}) => ({ exists: 'yes', page: PAGE, nameOnPage: 'Power Squat', startingWeight: { value: 67, unit: 'lb', per: 'not stated', quote: 'Starting weight: 67 lb', page: PAGE }, video: null, why: 'x', ...over });
const reply = (answer, { opened = PAGE, text = TEXT, usage = { input_tokens: 50000, output_tokens: 1000 }, stop = 'end_turn' } = {}) => ({
    stop_reason: stop, usage,
    content: [...(opened ? [{ type: 'web_fetch_tool_result', content: { type: 'web_fetch_result', url: opened, content: { source: { type: 'text', data: text } } } }] : []),
        { type: 'text', text: answer ? `<answer>${JSON.stringify(answer)}</answer>` : 'Hmm.' }],
});
/** haiku, sonnet: replies in order, the last one repeating. A number is an error status. */
function service(script) {
    const asked = [];
    const fetchFn = vi.fn(async (_, { body }) => {
        const b = JSON.parse(body);
        const kind = b.model === HAIKU.id ? 'haiku' : 'sonnet';
        const list = script[kind];
        const r = list[Math.min(asked.filter(a => a === kind).length, list.length - 1)];
        asked.push(kind);
        if (r instanceof Error) throw r;
        if (typeof r === 'number') return { ok: false, status: r, text: async () => 'no' };
        return { ok: true, json: async () => r };
    });
    return { asked, fetchFn };
}
function queue(n = 1, { facts = M, by = () => 'ann', extra = {} } = {}) {
    const docs = { ...extra };
    for (let i = 0; i < n; i++) {
        docs[`catalogSuggestions/machine__m${i}`] = { kind: 'machine', machineId: `m${i}`, facts, lookup: 'waiting', on: '2027-01-05' };
        docs[`gymReports/g__m${i}__${by(i)}`] = { userId: by(i), machineId: `m${i}`, gymId: 'g', addedOn: '2027-01-05' };
    }
    return fakeAdminDb(docs);
}
const NOW = () => new Date('2027-01-05T15:00:00Z');
const run = (db, s, more = {}) => lookUpWaiting({ db, apiKey: 'k', fetchFn: s.fetchFn, refresh: vi.fn(async () => {}), now: NOW, ownerUid: 'owner', ...more });
const at = (db, id = 'm0') => db._docs.get(`catalogSuggestions/machine__${id}`);
const spent = (db) => db._docs.get('machineLookups/spent-2027-01')?.dollars ?? 0;

describe('what counts as proof', () => {
    const opened = [{ url: PAGE, text: TEXT }];
    it('the maker’s own page, really opened, with the name on it', () => {
        expect(check(M, yes(), opened)).toMatchObject({ confirmed: true, weight: { lb: 67, perArmStated: false } });
    });
    it.each([
        ['a page it never opened', yes(), []],
        ['a dealer’s page', yes({ page: 'https://dealer.example/power-squat' }), [{ url: 'https://dealer.example/power-squat', text: TEXT }]],
        ['a look-alike address', yes({ page: 'https://hoistfitness.com.evil.example/x' }), [{ url: 'https://hoistfitness.com.evil.example/x', text: TEXT }]],
        ['a name that isn’t on the page', yes({ nameOnPage: 'Power Squat Pro' }), opened],
        ['a different machine', yes({ nameOnPage: 'Watch' }), opened],
        ['"unsure"', yes({ exists: 'unsure' }), opened],
    ])('not %s', (_, answer, pages) => {
        expect(check(M, answer, pages)).toMatchObject({ confirmed: false, page: null, weight: null, video: null });
    });
    it('a starting weight only when the page says it, both arms together, and a video only when it’s on the page', () => {
        const w = (over) => yes({ startingWeight: { ...yes().startingWeight, ...over } });
        expect(check(M, w({ value: 70 }), opened)).toMatchObject({ confirmed: true, weight: null, weightInDoubt: true });
        expect(check(M, w({ value: 7, unit: 'kg', per: 'arm', quote: 'Carico a vuoto 7+7 Kg' }), [{ url: PAGE, text: 'Power Squat Carico a vuoto 7+7 Kg' }]).weight.lb).toBe(30.9);
        expect(check(M, yes({ video: 'https://www.youtube.com/watch?v=abcdef12345' }), opened).video).toMatch('abcdef12345');
        expect(check(M, yes({ video: 'https://www.youtube.com/watch?v=zzzzzz99999' }), opened).video).toBe(null);
    });
    it('knows makers by the names people type, and only those', () => {
        expect(siteOf('Hammer Strength')).toBe('lifefitness.com');
        expect(siteOf('Newtech Wellness')).toBe('newtechworldwide.com');
        expect(siteOf('Hoistly')).toBe(null);
    });
});

describe('which model', () => {
    it('Haiku alone when it’s sure, including when the page gives no weight', async () => {
        for (const a of [yes(), yes({ startingWeight: null }), { exists: 'no', page: null, nameOnPage: null, startingWeight: null, video: null, why: '' }]) {
            const s = service({ haiku: [reply(a)], sonnet: [reply(yes())] });
            await run(queue(), s);
            expect(s.asked).toEqual(['haiku']);
        }
    });
    it('Sonnet when Haiku is unsure, can’t show the page, or saw a weight it can’t show', async () => {
        for (const first of [reply(yes({ exists: 'unsure' })), reply(yes(), { opened: null }), reply(yes({ startingWeight: { ...yes().startingWeight, quote: 'about 67' } }))]) {
            const s = service({ haiku: [first], sonnet: [reply(yes())] });
            const db = queue();
            await run(db, s);
            expect(s.asked).toEqual(['haiku', 'sonnet']);
            expect(at(db)).toMatchObject({ lookup: 'found', makerPage: PAGE, published: { lb: 67 } });
        }
        expect(needsSecondLook({ failed: 'x' })).toBeTruthy();
    });
    it('Sonnet’s doubt never takes away what Haiku proved', async () => {
        const db = queue();
        await run(db, service({ haiku: [reply(yes({ startingWeight: { ...yes().startingWeight, value: 1 } }))], sonnet: [reply(yes({ exists: 'no' }))] }));
        expect(at(db)).toMatchObject({ lookup: 'found', makerPage: PAGE, published: null });
    });
});

describe('carrying on', () => {
    it('continues a paused answer, asks once for a missing one, and reads Panatta’s Italian page', async () => {
        const paused = service({ haiku: [reply(null, { stop: 'pause_turn' }), reply(null), reply(yes())], sonnet: [500] });
        const db = queue();
        await run(db, paused);
        expect(paused.asked).toHaveLength(3);
        expect(at(db).lookup).toBe('found');

        const en = 'https://www.panattasport.com/en/free/super-power-row/';
        const it = en.replace('/en/', '/it/');
        const said = { exists: 'yes', page: en, nameOnPage: 'Super Power Row', startingWeight: null, video: null, why: '' };
        const s = service({ haiku: [reply(said, { opened: en, text: 'Super Power Row' }), reply({ ...said, startingWeight: { value: 7, unit: 'kg', per: 'arm', quote: 'Carico a vuoto 7+7 Kg', page: it } }, { opened: it, text: 'Carico a vuoto 7+7 Kg' })], sonnet: [500] });
        const db2 = queue(1, { facts: { maker: 'Panatta', name: 'Super Power Row' } });
        await run(db2, s);
        expect(at(db2)).toMatchObject({ lookup: 'found', makerPage: en, published: { lb: 30.9, url: it } });
        expect(s.asked).toEqual(['haiku', 'haiku']);
    });
    it('finding nothing only leaves the mark on', async () => {
        const refresh = vi.fn();
        const db = queue();
        await run(db, service({ haiku: [reply(yes({ exists: 'no' }))], sonnet: [500] }), { refresh });
        expect(at(db)).toMatchObject({ lookup: 'not-found' });
        expect(at(db).hidden).toBeUndefined();
        expect(refresh).not.toHaveBeenCalled();
    });
    it('never asks about a maker whose site isn’t known, or a hidden machine', async () => {
        const db = queue(1, { facts: { maker: 'Norwell', name: 'Row' } });
        db._docs.set('catalogSuggestions/machine__h', { machineId: 'h', facts: M, hidden: true, lookup: 'waiting', on: '2027-01-01' });
        const s = service({ haiku: [500], sonnet: [500] });
        await run(db, s);
        expect(s.fetchFn).not.toHaveBeenCalled();
        expect(at(db).lookup).toBe('unknown-maker');
    });
});

describe('spending', () => {
    const none = () => service({ haiku: [reply(yes({ exists: 'no' }))], sonnet: [500] });
    it('five a person, twenty a day, and the owner only has the daily limit', async () => {
        const db = queue(12, { by: (i) => (i < 8 ? 'ann' : 'bob') });
        expect(await run(db, none())).toEqual({ done: 9, left: 3 });
        expect(await run(db, none())).toEqual({ done: 0, left: 3 });
        expect(await run(queue(30, { by: () => 'owner' }), none())).toEqual({ done: LIMITS.perDay, left: 10 });
    });
    it('stops before the month’s limit, and waits instead of giving up', async () => {
        const db = queue(1, { extra: { 'machineLookups/spent-2027-01': { dollars: LIMITS.dollarsAMonth - 0.1 } } });
        const s = none();
        await run(db, s);
        expect(s.fetchFn).not.toHaveBeenCalled();
        expect(at(db)).toMatchObject({ lookup: 'waiting', lookupTries: 0 });
        expect(spent(db)).toBeCloseTo(9.9);
    });
    it('counts toward what everyone\'s AI may cost, and waits when that is full', async () => {
        const { openBudget, LIMITS: AI } = await import('../../functions/ai-budget.js');
        const limits = { ...AI, personDay: Infinity, personMonth: Infinity };
        const budgetFor = (db) => () => openBudget(db, 'owner', { limits, now: NOW() });
        const db = queue(1);
        await run(db, service({ haiku: [reply(yes())] }), { budget: budgetFor(db) });
        expect(at(db).lookup).toBe('found');
        expect(db._docs.get('aiSpend/2027-01').dollars).toBeCloseTo(spent(db), 5);

        const full = queue(1, { extra: { 'aiSpend/2027-01': { dollars: AI.everyoneMonth } } });
        const s = service({ haiku: [reply(yes())] });
        await run(full, s, { budget: budgetFor(full) });
        expect(s.fetchFn).not.toHaveBeenCalled();
        expect(at(full)).toMatchObject({ lookup: 'waiting', lookupTries: 0 });
        expect(spent(full)).toBe(0);
    });
    it('counts what each lookup really cost', async () => {
        const db = queue();
        await run(db, none());
        expect(spent(db)).toBeCloseTo(0.0055);
    });
    it('a lost connection counts as spent, and gives up after two tries', async () => {
        const db = queue();
        const s = service({ haiku: [new Error('fetch failed')], sonnet: [new Error('fetch failed')] });
        await run(db, s);
        expect(at(db).lookup).toBe('waiting');
        expect(spent(db)).toBeCloseTo(HAIKU.keep + SONNET.keep);
        await run(db, s);
        expect(at(db).lookup).toBe('failed');
    });
    it('a run cut off part way still counts, so it can’t spend again and again', async () => {
        const db = queue();
        const cut = { fetchFn: vi.fn(() => new Promise(() => {})) };
        for (let i = 0; i < 3; i++) await Promise.race([run(db, cut), new Promise(r => setTimeout(r, 30))]);
        expect(cut.fetchFn).toHaveBeenCalledTimes(2);
        expect(spent(db)).toBeCloseTo(HAIKU.keep * 2);
        expect(at(db).lookup).toBe('failed');
    });
    it('a wrong key or a busy service stops the run and costs no try', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const db = queue(3);
        const s = service({ haiku: [401], sonnet: [401] });
        await run(db, s);
        expect(s.fetchFn).toHaveBeenCalledTimes(1);
        expect(at(db)).toMatchObject({ lookup: 'waiting', lookupTries: 0 });
        expect(spent(db)).toBeCloseTo(0);
        err.mockRestore();
    });
});

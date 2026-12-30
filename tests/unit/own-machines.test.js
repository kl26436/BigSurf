// The owner's machines that aren't in the machine list - functions/own-machines.js, with a pretend AI and video site.
import { describe, it, expect, vi } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { lookUpOwn, fits, cleanLink, PER_DAY } from '../../functions/own-machines.js';
import { LIMITS, HAIKU } from '../../functions/machine-lookup.js';

const NOW = () => new Date('2027-01-05T15:00:00Z');
const GOOD = 'https://www.youtube.com/watch?v=o_0WrejFbAw';
const BAD = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
const machine = (over = {}) => ({ name: 'Matrix Ultra Series — Converging Chest Press', brand: 'Matrix', line: 'Ultra Series', function: 'Converging Chest Press',
    equipmentType: 'Selectorized', baseWeight: 0, exerciseTypes: ['Seated Chest Press'], exerciseVideos: {}, createdAt: '2027-01-05T14:59:00Z', lookup: { state: 'waiting', on: '2027-01-05' }, ...over });
const PATH = (id = 'e1') => `users/owner/equipment/${id}`;
const own = (db, id) => db._docs.get(PATH(id));
const note = (db, id = 'e1') => db._docs.get(`machineLookups/own__${id}`);
const dbWith = (n = 1, extra = {}, over = {}) => fakeAdminDb({ ...Object.fromEntries(Array.from({ length: n }, (_, i) => [PATH(`e${i + 1}`), machine(over)])), ...extra });

const says = (videos) => ({ stop_reason: 'end_turn', usage: { input_tokens: 20000, output_tokens: 300, server_tool_use: { web_search_requests: 1 } }, content: [{ type: 'text', text: videos ? `<answer>${JSON.stringify({ videos })}</answer>` : 'Hmm.' }] });
const TITLES = { [GOOD]: { title: 'ULTRA G7-S13 Converging Chest Press - Movements Learning Center', author_name: 'Matrix Fitness' }, [BAD]: { title: 'Chest day', author_name: 'Somebody' } };
/** ai: an answer, a status, an Error, or what to answer to each question. site: what each link answers. */
const web = (ai, site = TITLES) => vi.fn(async (url, opts) => {
    if (String(url).startsWith('https://api.anthropic.com')) {
        const a = typeof ai === 'function' ? ai(JSON.parse(opts.body).messages[0].content) : ai;
        if (a instanceof Error) throw a;
        return typeof a === 'number' ? { ok: false, status: a, text: async () => 'no' } : { ok: true, status: 200, json: async () => a };
    }
    const about = site[decodeURIComponent(String(url).split('url=')[1])];
    return typeof about === 'number' || !about ? { ok: false, status: about || 404 } : { ok: true, status: 200, json: async () => about };
});
const run = (db, fetchFn, more = {}) => lookUpOwn({ db, apiKey: 'k', ownerUid: 'owner', fetchFn, now: NOW, ...more });

describe('is it this machine?', () => {
    const LF = { maker: 'Life Fitness', line: 'Insignia Series', name: 'Abdominal Crunch' };
    const v = (title, author_name = 'Life FitnessTraining') => ({ title, author_name });
    it.each([
        [LF, v('Insignia Series Abdominal Crunch')],
        [{ ...LF, name: 'Lat Pulldown' }, v('Insignia Series Pulldown')],
        [{ ...LF, name: 'Pectoral Fly/Rear Delt' }, v('Insignia Series Pectoral Fly/Rear Deltoid')],
        [{ maker: 'Hammer Strength', line: 'Plate-Loaded', name: 'Iso-Lateral Row' }, v('Iso-Lateral Row | Hammer Strength Plate Loaded', 'Life Fitness / Hammer Strength')],
        [{ maker: 'Precor', line: null, name: 'Leg Extension' }, v('How to use the Precor Leg Extension', 'Rapid Fitness')],
    ])('yes: %o', (m, about) => { expect(fits(m, about)).toBe(true); });
    it.each([
        ['another line', LF, v('Signature Series Abdominal Crunch')],
        ['another version', { ...LF, name: 'Abdominal' }, v('Insignia Series Abdominal Advanced')],
        ['another movement', { ...LF, name: 'Leg Curl' }, v('Insignia Series Seated Leg Curl')],
        ['another maker', LF, v('Insignia Series Abdominal Crunch', 'Some Gym')],
        ['a short word inside a longer one', { maker: 'Matrix', line: null, name: 'Ab' }, v('Matrix Cable Row', 'Matrix')],
        ['no maker', { maker: '', line: null, name: 'Row' }, v('Row')],
    ])('no: %s', (_, m, about) => { expect(fits(m, about)).toBe(false); });
    it('keeps only plain YouTube and Vimeo links', () => {
        expect(cleanLink('https://youtu.be/o_0WrejFbAw?si=x')).toBe(GOOD);
        expect(cleanLink('https://m.youtube.com/watch?pp=1&v=o_0WrejFbAw')).toBe(GOOD);
        expect(cleanLink('https://player.vimeo.com/video/708844701')).toBe('https://vimeo.com/708844701');
        for (const bad of ['https://youtube.com.evil.example/watch?v=o_0WrejFbAw', 'javascript:alert(1)', 'https://www.youtube.com/@LifeFitness', null]) expect(cleanLink(bad)).toBe(null);
    });
});

describe('looking one up', () => {
    it('saves the first video the site itself says is this machine', async () => {
        const db = dbWith();
        expect(await run(db, web(says([BAD, GOOD])))).toEqual({ done: 1, left: 0 });
        expect(own(db, 'e1').exerciseVideos).toEqual({ 'Seated Chest Press': GOOD });
        expect(own(db, 'e1').lookup).toMatchObject({ state: 'done', video: true, weight: null, askedWeight: false });
        expect(db._docs.get('machineLookups/spent-2027-01').dollars).toBeCloseTo(0.01215);
    });
    it('puts it on the machine itself when no exercise is linked yet', async () => {
        const db = dbWith(1, {}, { exerciseTypes: [] });
        await run(db, web(says([GOOD])));
        expect(own(db, 'e1').video).toBe(GOOD);
    });
    it('a starting weight the maker’s page states is kept beside the machine, never put on it', async () => {
        const PAGE = 'https://www.lifefitness.com/en-us/catalog/iso-pulldown';
        const text = 'Iso Pulldown. Starting weight: 2 lb per arm.';
        const facts = { stop_reason: 'end_turn', usage: { input_tokens: 20000, output_tokens: 300 }, content: [
            { type: 'web_fetch_tool_result', content: { type: 'web_fetch_result', url: PAGE, content: { title: 'Iso Pulldown', source: { type: 'text', data: text } } } },
            { type: 'text', text: `<answer>${JSON.stringify({ exists: 'yes', page: PAGE, nameOnPage: 'Iso Pulldown', startingWeight: { value: 2, unit: 'lb', per: 'arm', quote: '2 lb per arm', page: PAGE }, video: null, why: 'x' })}</answer>` }] };
        const db = dbWith(1, {}, { brand: 'Hammer Strength', line: null, function: 'Iso Pulldown', equipmentType: 'Plate-Loaded' });
        await run(db, web((q) => (q.startsWith('Find a video') ? says([]) : facts)));
        expect(own(db, 'e1')).toMatchObject({ baseWeight: 0, lookup: { state: 'done', page: PAGE, weight: { lb: 4 }, askedWeight: true, video: false } });
    });
    it('says it found nothing when nothing fits or it can’t play in the app, and doesn’t ask again', async () => {
        for (const [ai, site] of [[says([BAD]), TITLES], [says([GOOD]), { [GOOD]: 403 }], [says([]), TITLES]]) {
            const db = dbWith();
            const f = web(ai, site);
            await run(db, f);
            const asked = f.mock.calls.length;
            await run(db, f);
            expect(f.mock.calls.length).toBe(asked);
            expect(own(db, 'e1')).toMatchObject({ exerciseVideos: {}, lookup: { state: 'done', video: false } });
        }
    });
    it('what the person does while it searches wins', async () => {
        const during = async (change) => {
            const db = dbWith();
            const f = web(says([GOOD]));
            await run(db, async (...a) => { change(db); return f(...a); });
            return own(db, 'e1');
        };
        const mine = 'https://vimeo.com/1234567';
        expect(await during((db) => { own(db, 'e1').video = mine; })).toMatchObject({ video: mine, exerciseVideos: {}, lookup: { state: 'done', video: false } });
        const picked = { catalogRef: 'a/b/c', lookup: { state: 'list', on: 'x' } };
        const after = await during((db) => Object.assign(own(db, 'e1'), picked));
        expect(after).toMatchObject({ ...picked, exerciseVideos: {} });
        expect(await during((db) => db._docs.delete(PATH()))).toBeUndefined();
    });
    it('asks nothing about machines that aren’t waiting', async () => {
        const f = web(says([GOOD]));
        expect(await run(dbWith(2, {}, { lookup: { state: 'list' } }), f)).toEqual({ done: 0, left: 0 });
        expect(f).not.toHaveBeenCalled();
    });
    it('tries twice at most, and a lost connection counts as spent', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const db = dbWith();
        await run(db, web(new Error('fetch failed')));
        expect(own(db, 'e1').lookup.state).toBe('waiting');
        await run(db, web(says(null)));
        expect(own(db, 'e1').lookup.state).toBe('failed');
        expect(note(db).tries).toBe(2);
        expect(db._docs.get('machineLookups/spent-2027-01').dollars).toBeGreaterThanOrEqual(HAIKU.keep);
        err.mockRestore();
    });
    it('a wrong key or an empty budget stops the run and costs no try', async () => {
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const log = vi.spyOn(console, 'log').mockImplementation(() => {});
        for (const brand of ['Matrix', 'Hammer Strength']) {
            const db = dbWith(3, {}, { brand });
            const f = web(401);
            expect(await run(db, f)).toEqual({ done: 0, left: 3 });
            expect(f).toHaveBeenCalledTimes(1);
            expect(note(db)).toMatchObject({ tries: 0, ownOn: null });
            expect(own(db, 'e1').lookup.state).toBe('waiting');
        }
        const g = web(says([GOOD]));
        await run(dbWith(1, { 'machineLookups/spent-2027-01': { dollars: LIMITS.dollarsAMonth - 0.1 } }), g);
        await run(dbWith(), g, { budget: async () => { throw new Error('AI limit reached'); } });
        expect(g).not.toHaveBeenCalled();
        err.mockRestore(); log.mockRestore();
    });
    it(`stops at ${PER_DAY} a day, and doesn’t use up the other lookups’ day`, async () => {
        const db = dbWith(PER_DAY + 5);
        expect(await run(db, web(says([GOOD])))).toEqual({ done: PER_DAY, left: 5 });
        expect(await run(db, web(says([GOOD])))).toEqual({ done: 0, left: 5 });
        expect([...db._docs.values()].filter(x => x.on === '2027-01-05')).toEqual([]);
    });
});

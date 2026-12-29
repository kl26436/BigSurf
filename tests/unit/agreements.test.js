// What someone agreed to, as the phone knows it: the newest answer counts, and
// not knowing is never a yes.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map(), cached: false, write: null, AppState: { currentUser: null } }));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const mock = (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store);
    return {
        ...mock,
        getDocs: async (q) => ({ ...(await mock.getDocs(q)), metadata: { fromCache: h.cached } }),
        setDoc: async (...a) => { if (h.write instanceof Error) throw h.write; await mock.setDoc(...a); return h.write || 'synced'; },
    };
});
const a = await import('../../js/core/data/agreements.js');
const { isTryOut, legalIsOn, termsVersion } = await import('../../js/core/features/legal.js');

let n = 0;
const saved = () => [...h.store.values()];
const had = (kind, yes, at, version = 'draft') => h.store.set(`users/${h.AppState.currentUser.uid}/agreements/old${++n}`, { kind, yes, version, at });
beforeEach(() => { h.store.clear(); h.cached = false; h.write = null; h.AppState.currentUser = { uid: `u${++n}` }; });

describe('the coach', () => {
    it('isn’t known before it’s read, and never asked is a no', async () => {
        expect(a.coachAnswer()).toBeUndefined();
        expect(await a.coachSaidYes()).toBe(false);
        expect(a.coachAnswer()).toBe(null);
    });
    it('goes by the newest answer', async () => {
        had('coach', true, '2027-01-01'); had('coach', false, '2027-01-02');
        expect(await a.coachSaidYes()).toBe(false);
        expect(a.coachAnswer()).toBe(false);
    });
    it('an empty list without signal isn’t "never asked"', async () => {
        h.cached = true;
        expect(await a.coachSaidYes()).toBe(false);
        expect(a.coachAnswer()).toBeUndefined();
        h.cached = false; had('coach', true, '2027-01-01');
        expect(await a.coachSaidYes()).toBe(true);
    });
    it('on is saved with its version and time, and nothing else', async () => {
        await a.answerCoach(true);
        expect(saved()).toEqual([{ kind: 'coach', yes: true, version: expect.stringMatching(/^coach-\d{4}-\d\d-\d\d$/), at: expect.any(String) }]);
        expect(a.coachAnswer()).toBe(true);
    });
    it('on doesn’t count until the server has it', async () => {
        h.write = 'queued';
        await expect(a.answerCoach(true)).rejects.toMatchObject({ said: expect.stringContaining('connection') });
        expect(a.coachAnswer()).not.toBe(true);
    });
    it('a refused save isn’t a yes', async () => {
        h.write = new Error('permission-denied');
        await expect(a.answerCoach(true)).rejects.toThrow();
        expect(await a.coachSaidYes()).toBe(false);
    });
    it('off counts at once, also without signal', () => {
        had('coach', true, '2027-01-01');
        h.write = 'queued';
        a.answerCoach(false);
        expect(a.coachAnswer()).toBe(false);
    });
    it('a check waits for a yes that’s on its way', async () => {
        a.answerCoach(true);
        expect(await a.coachSaidYes()).toBe(true);
    });
    it('another person on the same phone starts from nothing', async () => {
        await a.answerCoach(true);
        h.AppState.currentUser = { uid: 'someone-else' };
        expect(a.coachAnswer()).toBeUndefined();
    });
});

describe('the terms', () => {
    it('are agreed to per version', async () => {
        had('terms', true, '2027-01-01', 'terms-2027-01-01');
        await a.loadAgreements();
        expect(a.termsAnswer('terms-2027-01-01').at).toBe('2027-01-01');
        expect(a.termsAnswer('terms-2027-03-01')).toBe(null);
    });
    it('aren’t a yes to the coach', async () => {
        await a.agreeToTerms();
        expect(saved()[0]).toMatchObject({ kind: 'terms', yes: true, version: termsVersion() });
        expect(await a.coachSaidYes()).toBe(false);
    });
    it('stay off the live site until there’s a start date', () => {
        const live = { protocol: 'https:', hostname: 'bigsurf.fit' };
        expect(legalIsOn(live, null)).toBe(false);
        expect(legalIsOn(live, '2027-02-01')).toBe(true);
        expect(legalIsOn({ protocol: 'https:', hostname: 'bigsurf-dev.web.app' }, null)).toBe(true);
        expect(isTryOut({ protocol: 'https:', hostname: 'bigsurf-dev.web.app.evil.com' })).toBe(false);
        expect(termsVersion(null)).toBe('draft');
        expect(termsVersion('2027-02-01')).toBe('terms-2027-02-01');
    });
});

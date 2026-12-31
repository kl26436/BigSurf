// @vitest-environment jsdom
// Agreeing to the terms: once per version, never in the way of a workout.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map(), cached: false, AppState: { currentUser: null, currentWorkout: null } }));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const mock = (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store);
    return { ...mock, getDocs: async (q) => ({ ...(await mock.getDocs(q)), metadata: { fromCache: h.cached } }), functions: {}, httpsCallable: () => async () => ({ data: h.setAge }) };
});
const { askForTerms, openDontAgree } = await import('../../js/core/ui/agree-ui.js');
const { OWNER, termsVersion } = await import('../../js/core/features/legal.js');

const page = () => document.getElementById('agree-overlay');
const tap = (label) => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label);
let n = 0;
const isA = (group, more) => h.store.set(`users/${h.AppState.currentUser.uid}/agreements/age`, { kind: 'age', group, ...more });
const answers = () => [...h.store.values()].filter(a => a.kind !== 'age');
beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
    h.store.clear(); h.cached = false; h.AppState.currentWorkout = null; delete window.inProgressWorkout;
    h.AppState.currentUser = { uid: `u${++n}` };
    isA('adult');
});

describe('the terms', () => {
    it('one line and one tap, saved with version and time, and not asked again', async () => {
        const done = askForTerms();
        await vi.waitFor(() => expect(page()).toBeTruthy());
        const foot = page().querySelector('.agree-foot p').textContent;
        expect(foot).toBe('I’m 18 or older, and I agree to the terms, including the release of claims, and to the privacy policy.');
        expect(tap('I agree').getAttribute('onclick')).toBe('agreeToTheTerms()');
        window.agreeToTheTerms();
        await done;
        await vi.waitFor(() => expect(answers()).toEqual([{ kind: 'terms', yes: true, version: termsVersion(), at: expect.any(String) }]));
        await askForTerms();
        expect(page()).toBe(null);
    });
    it('the release names who it covers, and its own negligence', async () => {
        askForTerms();
        await vi.waitFor(() => expect(page()).toBeTruthy());
        const release = page().querySelector('.agree-release').textContent;
        expect(release).toContain(`any claim against ${OWNER} for injury, death or loss`);
        expect(release).toContain(`caused by the negligence of ${OWNER}`);
        expect(page().textContent).not.toMatch(/[[\]]/);
    });
    it('16 and 17 agree without a release, and are asked again at 18', async () => {
        isA('teen', { turns18: '2999-01' });
        const done = askForTerms();
        await vi.waitFor(() => expect(page()).toBeTruthy());
        expect(page().querySelector('.agree-release')).toBe(null);
        expect(page().querySelector('.agree-foot p').textContent).toBe('I agree to the terms and the privacy policy.');
        window.agreeToTheTerms();
        await done;
        await vi.waitFor(() => expect(answers()[0]).toMatchObject({ kind: 'terms', version: `teen-${termsVersion()}` }));
        isA('adult');
        h.AppState.currentUser = { uid: h.AppState.currentUser.uid };
        const { loadAgreements, ageAnswer, saveAge } = await import('../../js/core/data/agreements.js');
        h.setAge = { group: 'adult', turns18: null, erased: false };
        await saveAge(); await loadAgreements();
        expect(ageAnswer().group).toBe('adult');
        askForTerms();
        await vi.waitFor(() => expect(page()?.textContent).toContain('You’re 18 now'));
        expect(page().querySelector('.agree-release')).toBeTruthy();
    });
    it('waits until the age is known', async () => {
        h.store.clear();
        await askForTerms();
        expect(page()).toBe(null);
    });
    it('waits while a workout is going', async () => {
        window.inProgressWorkout = {};
        await askForTerms();
        h.AppState.currentWorkout = {}; delete window.inProgressWorkout;
        await askForTerms();
        expect(page()).toBe(null);
    });
    it('doesn’t ask when it can’t tell whether they agreed', async () => {
        h.cached = true;
        await askForTerms();
        expect(page()).toBe(null);
    });
    it('someone who doesn’t agree can take their data, sign out or delete the account', () => {
        openDontAgree();
        for (const label of ['Export my data', 'Sign out', 'Delete account']) expect(tap(label), label).toBeTruthy();
    });
});

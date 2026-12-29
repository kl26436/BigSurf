// @vitest-environment jsdom
// Agreeing to the terms: once per version, never in the way of a workout.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map(), cached: false, AppState: { currentUser: null, currentWorkout: null } }));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const mock = (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store);
    return { ...mock, getDocs: async (q) => ({ ...(await mock.getDocs(q)), metadata: { fromCache: h.cached } }) };
});
const { askForTerms, openDontAgree } = await import('../../js/core/ui/agree-ui.js');
const { OWNER, termsVersion } = await import('../../js/core/features/legal.js');

const page = () => document.getElementById('agree-overlay');
const tap = (label) => [...document.querySelectorAll('button')].find(b => b.textContent.trim() === label);
let n = 0;
beforeEach(() => {
    document.body.innerHTML = '';
    h.store.clear(); h.cached = false; h.AppState.currentWorkout = null; delete window.inProgressWorkout;
    h.AppState.currentUser = { uid: `u${++n}` };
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
        await vi.waitFor(() => expect([...h.store.values()]).toEqual([{ kind: 'terms', yes: true, version: termsVersion(), at: expect.any(String) }]));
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

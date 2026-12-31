// @vitest-environment jsdom
// Asking for a month and a year, once, and what follows from the answer.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map(), cached: false, calls: [], answer: null, AppState: { currentUser: null, currentWorkout: null } }));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const mock = (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store);
    return {
        ...mock, functions: {},
        getDocs: async (q) => ({ ...(await mock.getDocs(q)), metadata: { fromCache: h.cached } }),
        httpsCallable: (_f, name) => async (said) => { h.calls.push([name, said]); if (!h.answer) throw new Error('down'); return { data: { turns18: null, erased: false, ...h.answer } }; },
    };
});
const { askAge } = await import('../../js/core/ui/age-ui.js');
const { coachAnswer, coachIsForMe, coachOpens } = await import('../../js/core/data/agreements.js');

const page = () => document.getElementById('age-overlay');
const press = (what) => page().querySelector(`[data-do="${what}"]`).click();
const had = (id, a) => h.store.set(`users/${h.AppState.currentUser.uid}/agreements/${id}`, a);
async function pick(month, year) {
    await vi.waitFor(() => expect(page()).toBeTruthy());
    page().querySelector('#age-month').value = String(month);
    page().querySelector('#age-year').value = String(year);
    press('save');
}
let n = 0;
beforeEach(() => {
    document.body.innerHTML = ''; localStorage.clear(); h.store.clear();
    Object.assign(h, { cached: false, calls: [], answer: null });
    h.AppState.currentWorkout = null; delete window.phoneApp; window.signOutUser = vi.fn();
    h.AppState.currentUser = { uid: `u${++n}` };
});

describe('asking for a birthday', () => {
    it('an adult goes on, and isn’t asked again', async () => {
        h.answer = { group: 'adult' };
        const done = askAge();
        await pick(4, 1990);
        expect(await done).toBe(true);
        expect(h.calls).toEqual([['setAge', { month: 4, year: 1990 }]]);
        expect(await askAge()).toBe(true);
        expect(page()).toBe(null);
    });
    it('at 16 the app goes on without the coach', async () => {
        h.answer = { group: 'teen', turns18: '2028-03' };
        const done = askAge();
        await pick(3, 2010);
        expect(await done).toBe(true);
        expect(coachIsForMe()).toBe(false);
        expect(coachAnswer()).toBe(false);
        expect(coachOpens()).toBe('April 2028');
    });
    it('under 16 stops, and another account on this phone can’t pick another year', async () => {
        h.answer = { group: 'under', erased: true };
        const done = askAge();
        await pick(1, new Date().getFullYear() - 12);
        expect(await done).toBe(false);
        expect(page().textContent).toContain('16 and older');
        press('close');
        expect(window.signOutUser).toHaveBeenCalled();

        h.AppState.currentUser = { uid: 'second-try' };
        expect(await askAge()).toBe(false);
        expect(page().querySelector('#age-year')).toBe(null);
        expect(h.calls.at(-1)).toEqual(['setAge', { apple: 'under' }]);
    });
    it('someone who was here before isn’t stopped by that', async () => {
        localStorage.setItem('bigsurf-too-young', String(Date.now() + 1e9));
        had('t', { kind: 'terms', yes: true, version: 'terms-2026-12-31', at: '2026-12-31' });
        askAge();
        await vi.waitFor(() => expect(page()?.querySelector('#age-year')).toBeTruthy());
    });
    it('when it can’t be saved they can still train, and it asks next time', async () => {
        const done = askAge();
        await pick(4, 1990);
        await vi.waitFor(() => expect(page().querySelector('[data-do="later"]').hidden).toBe(false));
        press('later');
        expect(await done).toBe(true);
    });
    it('never during a workout, or when it isn’t known whether they answered', async () => {
        h.AppState.currentWorkout = {};
        expect(await askAge()).toBe(true);
        h.AppState.currentWorkout = null; h.cached = true;
        expect(await askAge()).toBe(true);
        expect(page()).toBe(null);
    });
});

describe('what Apple knows', () => {
    const apple = (said) => { window.phoneApp = { age: vi.fn(async () => said) }; };
    it('an adult by Apple isn’t asked anything', async () => {
        apple('adult'); h.answer = { group: 'adult' };
        expect(await askAge()).toBe(true);
        expect(h.calls).toEqual([['setAge', { apple: 'adult' }]]);
        expect(page()).toBe(null);
        await askAge();
        expect(window.phoneApp.age).toHaveBeenCalledTimes(1);
    });
    it('16 or 17 by Apple goes along with the month they give', async () => {
        apple('teen'); h.answer = { group: 'teen', turns18: '2028-03' };
        const done = askAge();
        await pick(3, 2010);
        await done;
        expect(h.calls).toEqual([['setAge', { month: 3, year: 2010, apple: 'teen' }]]);
    });
    it('nothing from Apple: the question', async () => {
        apple('unknown');
        askAge();
        await vi.waitFor(() => expect(page()?.querySelector('#age-year')).toBeTruthy());
    });
});

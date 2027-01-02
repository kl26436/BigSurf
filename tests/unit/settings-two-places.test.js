// @vitest-environment jsdom
// Big Surf open in two places: a small setting saved in one must not take back
// what was saved in the other since. Days the coach moved live in the settings.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const mock = createFirestoreMock(store);
    return { ...mock, setDoc: vi.fn(mock.setDoc), deleteField: () => 'TAKEN OUT' };
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { setDoc } = await import('../../js/core/data/firebase-config.js');
const AT = 'users/u1/preferences/settings';
const movedDays = { at: '2026-12-30T21:25:00.000Z', shape: 'a|rest', from: '2026-12-30', until: '2027-01-01', days: { '2027-01-01': 'rest' }, gone: {} };

/** One open copy of the app, with a memory of its own. */
async function openApp() {
    vi.resetModules();
    const { AppState } = await import('../../js/core/utils/app-state.js');
    const settings = await import('../../js/core/ui/settings-ui.js');
    AppState.currentUser = { uid: 'u1' };
    await settings.loadUserSettings();
    return { AppState, ...settings };
}
const saved = () => vi.advanceTimersByTimeAsync(600);

beforeEach(() => { vi.useFakeTimers(); store.clear(); setDoc.mockClear(); });

describe('settings saved from two places', () => {
    it('days moved on the phone stay when a page that was already open saves something else', async () => {
        store.set(AT, { weightUnit: 'lbs', hasCompletedOnboarding: true });
        const computer = await openApp();
        const phone = await openApp();
        phone.updateSetting('movedDays', movedDays);
        await saved();
        computer.updateSetting('machineSort', 'maker');
        await saved();
        expect(store.get(AT)).toMatchObject({ movedDays, machineSort: 'maker', weightUnit: 'lbs' });
    });

    it('a new set of moved days replaces the old one whole', async () => {
        store.set(AT, { movedDays });
        const app = await openApp();
        app.updateSetting('movedDays', { ...movedDays, days: { '2027-01-03': 'rest' } });
        await saved();
        expect(store.get(AT).movedDays.days).toEqual({ '2027-01-03': 'rest' });
        app.updateSetting('movedDays', null);
        await saved();
        expect(store.get(AT).movedDays).toBeNull();
    });

    it('the first save of a new person still holds every default', async () => {
        const app = await openApp();
        app.updateSetting('weeklyGoal', 3);
        await saved();
        expect(store.get(AT)).toMatchObject({ weeklyGoal: 3, weightUnit: 'lbs', weeklyCoachReview: true });
    });

    it('what changes while a save is on its way is saved too', async () => {
        store.set(AT, { weeklyGoal: 5 });
        const app = await openApp();
        let arrive;
        setDoc.mockImplementationOnce(() => new Promise((r) => { arrive = r; }));
        app.updateSetting('weeklyGoal', 3);
        await saved();
        app.updateSetting('movedDays', movedDays);
        arrive();
        await saved();
        expect(store.get(AT).movedDays).toEqual(movedDays);
    });

    it('a save that failed goes along with the next one', async () => {
        store.set(AT, { weeklyGoal: 5 });
        const app = await openApp();
        vi.spyOn(console, 'error').mockImplementation(() => {});
        setDoc.mockImplementationOnce(async () => { throw new Error('no'); });
        app.updateSetting('movedDays', movedDays);
        await saved();
        app.updateSetting('weeklyGoal', 3);
        await saved();
        expect(store.get(AT)).toMatchObject({ movedDays, weeklyGoal: 3 });
    });

    it('a birthday from before is still taken out', async () => {
        store.set(AT, { weeklyGoal: 5, profileBirthday: '1990-01-01' });
        await openApp();
        await saved();
        expect(store.get(AT).weeklyGoal).toBe(5);
        expect(store.get(AT).profileBirthday).toBe('TAKEN OUT');
    });
});

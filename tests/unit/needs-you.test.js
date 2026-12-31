// @vitest-environment jsdom
// "Needs you": what waits for the owner, the number on More, and the 6 PM alert.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { toCommonJs } from '../../scripts/mirror-transform.mjs';
import { whatsNew, remember } from '../../functions/needs-you.js';

const { store, control } = vi.hoisted(() => ({ store: new Map(), control: {} }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return { ...createFirestoreMock(store, control), functions: {}, httpsCallable: () => async () => ({ data: {} }) };
});
const { AppState } = await import('../../js/core/utils/app-state.js');
const { Config } = await import('../../js/core/utils/config.js');
const { openNeedsYou } = await import('../../js/core/ui/needs-you-ui.js');
const { refreshNeeds, lastNeeds } = await import('../../js/core/ui/needs-count.js');
const { loadNeeds } = await import('../../js/core/data/needs-you.js');
const { buildReport } = await import('../../js/core/features/problem-reports.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');

const WAITING = {
    'access/ann': { status: 'waiting', name: 'Ann Lee', email: 'ann@example.test', askedAt: '2027-01-05T10:00:00Z' },
    'access/bob': { status: 'in', name: 'Bob' },
    'gymPhotos/S__m': { gymId: 'S', machineId: 'm', name: 'Oakline Row', state: 'waiting' },
    'gymPhotos/S__n': { gymId: 'S', machineId: 'n', state: 'shown' },
    'sharedGyms/S': { name: 'Iron Hall' },
    'catalogSuggestions/gym__q': { kind: 'gym', status: 'waiting', name: 'Fourth Street' },
    'catalogSuggestions/gym__p': { kind: 'gym', status: 'public', name: 'Mill Club' },
    'catalogSuggestions/machine__x': { kind: 'machine', status: 'new' },
    'catalogSuggestions/same__1': { kind: 'same', a: { name: 'Row A' }, b: { name: 'Row B' } },
    'errorLogs/r1': { kind: 'problem-report', open: true, userName: 'Sam <b>', text: '<img src=x onerror=alert(1)>', sentAt: '2027-01-05T09:00:00Z', screen: 'machines' },
    'errorLogs/r2': { kind: 'problem-report', text: 'From before', sentAt: '2026-12-29T09:00:00Z' },
    'errorLogs/e1': { message: 'an error', timestamp: '2027-01-05T09:00:00Z' },
};
const text = () => [...document.querySelectorAll('.sheet:not(.sheet--closing)')].map((s) => s.textContent.replace(/\s+/g, ' ')).join(' | ');
const press = (label) => [...document.querySelectorAll('.sheet:not(.sheet--closing) button')].find((b) => b.getAttribute('aria-label')?.startsWith(label)).click();
const badge = () => document.querySelector('[data-tab="more"] .needs-count')?.textContent;

beforeEach(async () => {
    closeAllSheets();
    store.clear();
    for (const [k, v] of Object.entries(WAITING)) store.set(k, structuredClone(v));
    control.serverOffline = false;
    document.body.innerHTML = '<nav><button data-tab="more"><span>More</span></button></nav>';
    AppState.currentUser = { uid: Config.ADMIN_UID };
});

describe('the list', () => {
    it('has everything that waits, people first, and nothing a person typed runs', async () => {
        await openNeedsYou();
        expect(text()).toMatch(/Ann Lee.*asked.*Oakline Row, Iron Hall.*Row A and Row B.*Fourth Street.*Report from Sam/);
        expect(text()).not.toMatch(/Bob|Mill Club|From before|an error/);
        expect(document.querySelectorAll('.sheet img, .sheet script')).toHaveLength(0);
    });
    it('is for the owner only', async () => {
        AppState.currentUser = { uid: 'ann' };
        await openNeedsYou();
        await refreshNeeds();
        expect([text(), badge(), lastNeeds()]).toEqual(['', undefined, null]);
    });
    it('Approve lets someone in, and Undo has them waiting again', async () => {
        await openNeedsYou();
        press('Approve: Ann');
        await vi.waitFor(() => expect(text()).toContain('They’re in'));
        expect(store.get('access/ann').status).toBe('in');
        press('Undo: Ann');
        await vi.waitFor(() => expect(store.get('access/ann').status).toBe('waiting'));
        await vi.waitFor(() => press('Deny: Ann'));
        await vi.waitFor(() => expect(store.get('access/ann').status).toBe('no'));
    });
    it('Open shows the whole report; Done keeps it but takes it off', async () => {
        await openNeedsYou();
        press('Open:');
        expect(text()).toMatch(/Report.*Details/);
        expect(text()).not.toContain('Delete report');
        press('Done: “');
        await vi.waitFor(() => expect(store.get('errorLogs/r1').open).toBe(false));
        expect((await loadNeeds()).reports).toEqual([]);
    });
});

describe('the number on More', () => {
    it('is what the list shows, goes down with each answer, and goes away at none', async () => {
        await refreshNeeds();
        expect(badge()).toBe('5');
        expect(Object.values(await loadNeeds()).filter(Array.isArray).flat()).toHaveLength(5);
        await openNeedsYou();
        press('Deny: Ann');
        await vi.waitFor(() => expect(badge()).toBe('4'));
        store.clear();
        await refreshNeeds();
        expect(badge()).toBeUndefined();
    });
    it('stays as it was with no signal', async () => {
        await refreshNeeds();
        control.serverOffline = true;
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        await refreshNeeds();
        expect(badge()).toBe('5');
    });
    it("a report counts until Done, the owner's own never do", () => {
        expect(buildReport({ text: 'mine' })).not.toHaveProperty('open');
        AppState.currentUser = { uid: 'ann' };
        expect(buildReport({ text: 'x' }).open).toBe(true);
    });
});

describe('the 6 PM alert', () => {
    const run = async (db) => { const r = await whatsNew(db); await remember(db, r.waiting); return r.message; };
    it('is one alert for everything, and says nothing again until something new comes in', async () => {
        const db = fakeAdminDb(WAITING);
        expect(await run(db)).toEqual({ title: '5 things need you', body: '1 person, 1 photo, 1 gym, 1 machine question, 1 report', tag: 'needs-you', data: { url: '/?open=needs' } });
        expect(await run(db)).toBeNull();
        await db.doc('gymPhotos/S__m').set({ state: 'reported' }, { merge: true });
        expect((await run(db)).title).toBe('5 things need you');
        expect(await run(db)).toBeNull();
    });
    it('someone asking to join had an alert already, unless there were too many that day', async () => {
        const db = fakeAdminDb({ 'access/ann': { status: 'waiting' } });
        expect(await run(db)).toBeNull();
        await db.doc('access/cat').set({ status: 'waiting', quiet: true });
        expect(await run(db)).toMatchObject({ title: '2 things need you', body: '2 people' });
    });
    it('nothing waiting, no alert', async () => {
        expect(await run(fakeAdminDb())).toBeNull();
    });
    it('uses the same words as the app', () => {
        const client = 'js/core/features/needs-line.js';
        expect(fs.readFileSync('functions/needs-line.js', 'utf8')).toBe(toCommonJs(fs.readFileSync(client, 'utf8'), client));
    });
});

// @vitest-environment jsdom
// "Needs you": what waits for the owner, the number on More, and the 6 PM alert.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { toCommonJs } from '../../scripts/mirror-transform.mjs';
import { whatsNew, remember, forApprover } from '../../functions/needs-you.js';
import { makeSharedLibrary } from '../../functions/shared-library.js';
import { isApprover, allApprovers, shutOut } from '../../functions/access.js';

const { store, control } = vi.hoisted(() => ({ store: new Map(), control: {} }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return { ...createFirestoreMock(store, control), functions: {}, httpsCallable: (_, name) => async (ask) => ({ data: control.server ? await control.server(name, ask) : {} }) };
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
    control.server = null;
    AppState.approver = false;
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

describe('someone Kevin picked to help', () => {
    const PICTURE = { full: 'data:image/jpeg;base64,AAAA', thumb: 'data:image/jpeg;base64,BBBB' };
    const LISTS = {
        'access/sam': { status: 'in', approver: true, name: 'Sam', email: 'sam@example.test' },
        'access/ann': { status: 'waiting', email: 'ann@example.test' },
        'sharedGyms/S': { name: 'Iron Hall' },
        'sharedGyms/S/machines/m': { state: 'listed' },
        'gymPhotos/S__m': { userId: 'ann', equipmentId: 'e', gymId: 'S', machineId: 'm', name: 'Oakline Row', state: 'waiting', picture: PICTURE },
        'gymPhotos/S__own': { userId: 'sam', gymId: 'S', machineId: 'own', state: 'waiting', picture: PICTURE },
        'catalogSuggestions/gym__q': { kind: 'gym', status: 'waiting', userId: 'ann', locationId: 'l', name: 'Fourth Street', town: 'Salem' },
        'catalogSuggestions/gym__k': { kind: 'gym', status: 'waiting', userId: 'owner', locationId: 'l', name: 'By my place', byPrivate: true },
        'catalogSuggestions/dispute__S__d': { kind: 'dispute', gymId: 'S', gym: 'Iron Hall', machineId: 'd', facts: { maker: 'Acme', name: 'Press' } },
        'catalogSuggestions/same__1': { kind: 'same', userId: 'ann', a: { name: 'A' }, b: { name: 'B' } },
        'errorLogs/r1': { kind: 'problem-report', open: true, userEmail: 'ann@example.test', text: 'secret words' },
    };
    const setup = () => {
        const db = fakeAdminDb(LISTS);
        const clock = { day: '2027-01-05' };
        const lib = makeSharedLibrary({ db, ownerUid: 'owner', isApprover: (uid) => isApprover(db, uid), now: () => new Date(`${clock.day}T15:00:00Z`) });
        return { db, clock, decide: (action, more, uid = 'sam') => lib.decideShared(uid, { action, ...more }) };
    };

    it('gets photos, gyms and disagreements, and nothing about whose they are, or of their own', async () => {
        const { db } = setup();
        const got = await forApprover(db, 'sam');
        expect(got.counts).toEqual({ photos: 1, gyms: 1, machines: 1 });
        expect([got.photos[0].id, got.gyms[0].name, got.machines[0].machineId, got.gymNames]).toEqual(['S__m', 'Fourth Street', 'd', { S: 'Iron Hall' }]);
        expect(JSON.stringify(got)).not.toMatch(/ann|userId|locationId|equipmentId|By my place|secret/);
        expect(await forApprover(db, 'sam', { count: true })).toEqual({ counts: got.counts });
    });
    it('answers only what waits now, never their own, and nothing else the owner can do', async () => {
        const { db, decide } = setup();
        await expect(decide('photoBack', { id: 'S', machineId: 'm' }, 'bob')).rejects.toThrow('Only the owner');
        await expect(decide('photoBack', { id: 'S', machineId: 'own' })).rejects.toThrow('already');
        await decide('photoBack', { id: 'S', machineId: 'm' });
        expect(db._docs.get('sharedGyms/S/photos/m')).toEqual({ thumb: PICTURE.thumb });
        expect(db._docs.get('approverAnswers/photo__S__m')).toEqual({ userId: 'sam', action: 'photoBack', at: '2027-01-05T15:00:00.000Z', id: 'S', machineId: 'm' });
        await expect(decide('photoGone', { id: 'S', machineId: 'm' })).rejects.toThrow('already');
        for (const action of ['removePerson', 'emptyGym', 'settleMachine', 'doneSame']) await expect(decide(action, { id: 'S', machineId: 'm' })).rejects.toThrow('Only the owner');
        await expect(decide('removeGym', { id: 'S' })).rejects.toThrow('already'); // a gym they never answered
        await expect(decide('approveGym', { id: 'k' })).rejects.toThrow('already'); // by a gym the owner keeps private
        await expect(decide('settleListing', { id: 'S', machineId: 'm', there: false })).rejects.toThrow('already'); // nobody disagrees about it
        expect(db._docs.has('sharedGyms/S')).toBe(true);
    });
    it('can take an answer back within a day, and nobody else can', async () => {
        const { db, clock, decide } = setup();
        await decide('declineGym', { id: 'q' });
        expect(db._docs.get('catalogSuggestions/gym__q').status).toBe('declined');
        await db.doc('access/bob').set({ status: 'in', approver: true });
        await expect(decide('declineGym', { id: 'q' }, 'bob')).rejects.toThrow('already');
        await decide('declineGym', { id: 'q' });
        clock.day = '2027-01-06';
        await expect(decide('declineGym', { id: 'q' })).rejects.toThrow('already');
    });
    it('stops the moment they’re out, and doesn’t come back with them', async () => {
        const { db, decide } = setup();
        expect(await allApprovers(db)).toEqual(['sam']);
        await shutOut(db, { getUser: async () => ({}) }, 'sam');
        await db.doc('access/sam').set({ status: 'in' }, { merge: true });
        expect([await isApprover(db, 'sam'), await allApprovers(db)]).toEqual([false, []]);
        await expect(decide('photoBack', { id: 'S', machineId: 'm' })).rejects.toThrow('Only the owner');
    });
    it('their 6 PM alert counts only their part', async () => {
        const { db } = setup();
        const first = await whatsNew(db, ['sam']);
        expect(first.others).toEqual([{ uid: 'sam', message: expect.objectContaining({ title: '3 things need you', body: '1 photo, 1 gym, 1 machine question' }) }]);
        await remember(db, first.waiting);
        await db.doc('errorLogs/r2').set({ kind: 'problem-report', open: true });
        const next = await whatsNew(db, ['sam']);
        expect([!!next.message, next.others]).toEqual([true, []]);
    });
    it('sees their list with no way to remove people and no doors, and it goes when Kevin takes it back', async () => {
        const { db } = setup();
        const { nowApprover } = await import('../../js/core/ui/needs-count.js');
        control.server = (name, ask) => { expect(name).toBe('approverNeeds'); return forApprover(db, 'sam', ask); };
        AppState.currentUser = { uid: 'sam' };
        nowApprover(true);
        await vi.waitFor(() => expect(badge()).toBe('3'));
        await openNeedsYou();
        expect(text()).toMatch(/Oakline Row, Iron Hall.*Delete photo.*Acme Press.*Fourth Street/);
        expect(text()).not.toMatch(/Remove this person|Look things up|People,|All reports/);
        nowApprover(false);
        expect([badge(), lastNeeds()]).toEqual([undefined, null]);
    });
    it('an alert opens the list before the app has heard they’re an approver', async () => {
        const { db } = setup();
        control.server = (_, ask) => forApprover(db, 'sam', ask);
        store.set('access/sam', { status: 'in', approver: true });
        AppState.currentUser = { uid: 'sam' };
        await openNeedsYou();
        expect(text()).toContain('Fourth Street');
    });
});

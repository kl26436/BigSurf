// @vitest-environment jsdom
// Asking to join: the server's side, the screen for someone new, and Kevin's list.
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { isIn, askToJoin, alertFor, setAskFirst, clearTurnedDown, ASKS_A_DAY, ALERTS_A_DAY } from '../../functions/access.js';
import { okSubscription, okRestId, okDelay } from '../../functions/rest-alert-check.js';

const ON = { 'appSettings/access': { askFirst: true } };
const now = new Date('2027-01-05T15:00:00Z');
const ann = { uid: 'ann', name: 'Ann Lee', email: 'ann@example.test' };

describe('the server', () => {
    it('lets everyone in until asking is on', async () => {
        expect(await isIn(fakeAdminDb(), 'ann', 'kevin')).toBe(true);
        expect(await isIn(fakeAdminDb(ON), 'ann', 'kevin')).toBe(false);
        expect(await isIn(fakeAdminDb(ON), 'kevin', 'kevin')).toBe(true);
        for (const [status, yes] of [['in', true], ['waiting', false], ['no', false]]) expect(await isIn(fakeAdminDb({ ...ON, 'access/ann': { status } }), 'ann', 'kevin')).toBe(yes);
        expect(await isIn(fakeAdminDb({ 'access/ann': { status: 'no' } }), 'ann', 'kevin')).toBe(false);
        expect(await isIn({ collection: () => { throw new Error('down'); } }, 'ann', 'kevin')).toBe(false);
    });
    it('asking twice sends one alert', async () => {
        const db = fakeAdminDb(ON);
        const first = await askToJoin(db, ann, now);
        expect(first).toEqual({ status: 'waiting', alert: { name: 'Ann Lee', email: 'ann@example.test', last: false } });
        expect(await askToJoin(db, ann, now)).toEqual({ status: 'waiting', alert: null });
        expect(alertFor(first.alert)).toMatchObject({ title: 'Ann Lee wants to join', body: 'ann@example.test', data: { url: '/?open=requests' } });
    });
    it('a flood can’t fill the phone or the list', async () => {
        const db = fakeAdminDb(ON);
        const all = [];
        for (let i = 0; i < ASKS_A_DAY + 5; i++) all.push(await askToJoin(db, { ...ann, uid: `u${i}` }, now));
        expect(all.filter((a) => a.alert).length).toBe(ALERTS_A_DAY);
        expect(all[ALERTS_A_DAY - 1].alert.last).toBe(true);
        expect(all.at(-1)).toEqual({ status: 'full', alert: null });
        expect((await askToJoin(db, ann, new Date('2027-01-06T00:00:00Z'))).status).toBe('waiting');
    });
    it('someone told no can’t ask again', async () => {
        expect(await askToJoin(fakeAdminDb({ ...ON, 'access/ann': { status: 'no' } }), ann, now)).toEqual({ status: 'no', alert: null });
    });
    const people = (...uids) => ({ listUsers: async (n, page) => (page ? { users: uids.slice(1).map((uid) => ({ uid })) } : { users: uids.slice(0, 1).map((uid) => ({ uid })), pageToken: uids.length > 1 ? 'more' : undefined }) });
    it('turning it on lets in everyone who’s here, before the door closes', async () => {
        const db = fakeAdminDb({ 'access/bad': { status: 'no' }, 'access/old': { status: 'waiting' } });
        expect(await setAskFirst(db, people('a', 'b', 'bad', 'old'), true, now)).toEqual({ askFirst: true, kept: 3 });
        expect(db.writes.at(-1).path).toBe('appSettings/access');
        for (const [uid, yes] of [['a', true], ['b', true], ['old', true], ['bad', false], ['stranger', false]]) expect(await isIn(db, uid, 'kevin'), uid).toBe(yes);
    });
    it('turning it on twice doesn’t let in who’s waiting', async () => {
        const db = fakeAdminDb({ ...ON, 'access/ann': { status: 'waiting' } });
        await setAskFirst(db, people('ann'), true, now);
        expect(await isIn(db, 'ann', 'kevin')).toBe(false);
    });
    it('if the list of accounts can’t be read, the door stays as it was', async () => {
        const db = fakeAdminDb();
        await expect(setAskFirst(db, { listUsers: async () => { throw new Error('down'); } }, true)).rejects.toThrow();
        expect(await isIn(db, 'ann', 'kevin')).toBe(true);
    });
    it('a no goes after 30 days with the sign-in, but never someone who was in', async () => {
        const db = fakeAdminDb({
            'access/old': { status: 'no', answeredAt: '2026-12-01T00:00:00Z' }, 'access/new': { status: 'no', answeredAt: '2026-12-20T00:00:00Z' },
            'access/was': { status: 'no', answeredAt: '2026-10-01T00:00:00Z', letInAt: '2026-09-01T00:00:00Z' }, 'access/w': { status: 'waiting', askedAt: '2026-01-01T00:00:00Z' },
        });
        const deleteUser = vi.fn(async () => {});
        expect(await clearTurnedDown(db, { deleteUser }, now)).toBe(1);
        expect(deleteUser.mock.calls).toEqual([['old']]);
        expect([...db._docs.keys()].sort()).toEqual(['access/new', 'access/w', 'access/was']);
    });
    it('every function someone can call checks it', () => {
        const pieces = readFileSync('functions/index.js', 'utf8').split(/\n(?=exports\.\w+ = )/).filter((p) => /onCall\(|onRequest\(/.test(p));
        expect(pieces.length).toBeGreaterThan(20);
        const open = pieces.filter((p) => !/await (requireIn\(context\)|isIn\(db, userId, ADMIN_UID\))/.test(p)).map((p) => /exports\.(\w+)/.exec(p)[1]);
        // Asking, leaving, and Kevin's own switch.
        expect(open.sort()).toEqual(['askToJoin', 'deleteAccount', 'setAskFirst']);
    });
});

describe('a rest alert', () => {
    it('goes only to a push service, soon, and under your own name', () => {
        expect(okSubscription({ endpoint: 'https://web.push.apple.com/abc' })).toBe(true);
        expect(okSubscription({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc' })).toBe(true);
        for (const endpoint of ['http://fcm.googleapis.com/x', 'https://evilfcm.googleapis.com.example.test/', 'https://169.254.169.254/', 'https://notfcm.googleapis.com.', undefined]) expect(okSubscription({ endpoint }), endpoint).toBe(false);
        expect(okRestId('rest_ann_1700000000000', 'ann')).toBe(true);
        expect(okRestId('rest_bob_1700000000000', 'ann')).toBe(false);
        expect([okDelay(90), okDelay(0), okDelay(1e9), okDelay('90')]).toEqual([true, false, false, false]);
    });
});

const access = { readAccess: vi.fn(), askToJoin: vi.fn(), watchAnswer: vi.fn(async () => () => {}), answerPerson: vi.fn(async () => {}), loadPeople: vi.fn(), setAskFirst: vi.fn(async () => {}) };
vi.mock('../../js/core/data/access.js', () => access);
vi.mock('../../js/core/ui/confirm-sheet.js', () => ({ confirmSheet: vi.fn(async () => true) }));
const { AppState } = await import('../../js/core/utils/app-state.js');
const { showAskToJoin, sendJoinRequest } = await import('../../js/core/ui/ask-to-join.js');
const { accessListHTML, openAccessList, answerJoin } = await import('../../js/core/ui/access-list-ui.js');

describe('the screens', () => {
    beforeEach(() => { document.body.innerHTML = ''; vi.clearAllMocks(); AppState.currentUser = { uid: 'ann', email: 'ann@example.test' }; });
    it('someone new asks, waits, and gets in without doing anything', async () => {
        const open = vi.fn();
        access.askToJoin.mockResolvedValue('waiting');
        showAskToJoin('ask', { open });
        expect(document.body.textContent).toContain('ann@example.test');
        await sendJoinRequest(document.querySelector('.btn-primary'));
        expect(document.getElementById('join-title').textContent).toBe('You’re on the list');
        access.watchAnswer.mock.calls[0][1]('in');
        expect(open).toHaveBeenCalled();
    });
    it('a name can’t put code on Kevin’s screen', () => {
        const html = accessListHTML({ askFirst: true, people: [{ uid: 'x', status: 'waiting', name: '<img src=x onerror=alert(1)>', email: '"><script>', askedAt: now.toISOString() }] });
        document.body.innerHTML = html;
        expect(document.querySelectorAll('img, script').length).toBe(0);
    });
    it('Approve moves someone from waiting to in', async () => {
        access.loadPeople.mockResolvedValue({ askFirst: true, people: [{ uid: 'bob', status: 'waiting', name: 'Bob', email: 'b@example.test', askedAt: now.toISOString() }] });
        await openAccessList();
        expect(document.body.textContent).toContain('Waiting (1)');
        await answerJoin('bob', 'in');
        expect(access.answerPerson).toHaveBeenCalledWith('bob', 'in');
        expect(document.body.textContent).toContain('In (1)');
        expect(document.querySelector('a[href^="mailto:"]').getAttribute('href')).toContain('b%40example.test');
    });
});

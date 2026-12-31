// @vitest-environment jsdom
// Asking to join: the server's side, the screen for someone new, and Kevin's list.
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import { isIn, isFriend, coachOnForStrangers, catchUpPeople, askToJoin, alertFor, setAskFirst, shutOut, clearTurnedDown, ASKS_A_DAY, ALERTS_A_DAY } from '../../functions/access.js';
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
        expect(alertFor(first.alert)).toMatchObject({ title: 'Ann Lee wants to join', body: 'ann@example.test', data: { url: '/?open=needs' } });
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
    it('a friend is someone Kevin let in; being here already isn’t enough', async () => {
        const db = fakeAdminDb({ 'access/a': { status: 'in' }, 'access/b': { status: 'in', friend: false }, 'access/c': { status: 'no', friend: true }, 'access/d': { status: 'waiting' } });
        for (const [uid, yes] of [['a', true], ['b', false], ['c', false], ['d', false], ['nobody', false]]) expect(await isFriend(db, uid), uid).toBe(yes);
        expect(await isFriend({ collection: () => { throw new Error('down'); } }, 'a')).toBe(false);
        await setAskFirst(db, people('a', 'new'), true, now);
        expect([await isIn(db, 'new', 'kevin'), await isFriend(db, 'new'), await isFriend(db, 'a')]).toEqual([true, false, true]);
    });
    it('opening the list puts on everyone who signed up, as strangers, and changes nobody’s answer', async () => {
        const db = fakeAdminDb({ 'access/a': { status: 'in' }, 'access/bad': { status: 'no' }, 'access/f': { status: 'in', friend: true } });
        const auth = { listUsers: async () => ({ users: ['a', 'bad', 'f', 'new'].map((uid) => ({ uid, displayName: uid, email: `${uid}@example.test`, metadata: { creationTime: 'Mon, 04 Jan 2027 10:00:00 GMT' } })) }) };
        expect(await catchUpPeople(db, auth, now)).toBe(1);
        expect(db._docs.get('access/new')).toMatchObject({ status: 'in', friend: false, name: 'new', email: 'new@example.test', joinedAt: '2027-01-04T10:00:00.000Z' });
        expect([db._docs.get('access/a'), db._docs.get('access/bad'), db._docs.get('access/f')]).toEqual([{ status: 'in' }, { status: 'no' }, { status: 'in', friend: true }]);
        expect(await catchUpPeople(db, auth, now)).toBe(0);
    });
    it('while people have to ask, opening the list lets nobody in', async () => {
        const db = fakeAdminDb({ ...ON, 'access/w': { status: 'waiting' } });
        expect(await catchUpPeople(db, people('w', 'new'), now)).toBe(0);
        expect(db.writes).toEqual([]);
    });
    it('the coach is on for strangers until Kevin turns it off', async () => {
        expect(await coachOnForStrangers(fakeAdminDb())).toBe(true);
        expect(await coachOnForStrangers(fakeAdminDb({ 'appSettings/coach': { strangers: false } }))).toBe(false);
    });
    it('budgetFor asks who it is, so nobody’s coach skips the strangers’ part', () => {
        const src = readFileSync('functions/index.js', 'utf8');
        const body = src.slice(src.indexOf('async function budgetFor'), src.indexOf('const asRefusal'));
        expect(body).toMatch(/!free && !await isFriend\(db, userId\)/);
        expect(body).toMatch(/stranger && !await coachOnForStrangers\(db\)\) throw new OverBudget\('off'\)/);
        expect(src.match(/openBudget\(/g).length).toBe(2); // here, and the machines looked up as Kevin
    });
    it('if the list of accounts can’t be read, the door stays as it was', async () => {
        const db = fakeAdminDb();
        await expect(setAskFirst(db, { listUsers: async () => { throw new Error('down'); } }, true)).rejects.toThrow();
        expect(await isIn(db, 'ann', 'kevin')).toBe(true);
    });
    it('someone who never had to ask can be shut out, and let back in', async () => {
        const auth = { getUser: async (uid) => ({ uid, displayName: 'Ann Lee', email: 'ann@example.test' }), deleteUser: async () => { throw new Error('kept'); } };
        const db = fakeAdminDb();
        await shutOut(db, auth, 'ann', now);
        expect(db._docs.get('access/ann')).toEqual({ status: 'no', approver: false, name: 'Ann Lee', email: 'ann@example.test', letInAt: now.toISOString(), answeredAt: now.toISOString(), friend: false });
        expect(await isIn(db, 'ann', 'kevin')).toBe(false);
        // Their workouts are theirs: the account stays.
        expect(await clearTurnedDown(db, auth, new Date('2027-06-01T00:00:00Z'))).toBe(0);
    });
    it('shutting out someone on the list keeps what it says about them', async () => {
        const db = fakeAdminDb({ 'access/ann': { status: 'in', name: 'Annie', email: 'a@example.test', letInAt: '2026-12-01T00:00:00Z' } });
        await shutOut(db, { getUser: async () => { throw Object.assign(new Error('gone'), { code: 'auth/user-not-found' }); } }, 'ann', now);
        expect(db._docs.get('access/ann')).toMatchObject({ status: 'no', name: 'Annie', email: 'a@example.test', letInAt: '2026-12-01T00:00:00Z' });
        expect(db._docs.get('access/ann')).not.toHaveProperty('friend', true);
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
        expect(open.sort()).toEqual(['askToJoin', 'catchUpPeople', 'deleteAccount', 'setAskFirst']);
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

const access = { readAccess: vi.fn(), askToJoin: vi.fn(), watchAnswer: vi.fn(async () => () => {}), answerPerson: vi.fn(async () => {}), loadPeople: vi.fn(), setAskFirst: vi.fn(async () => {}), setFriend: vi.fn(async () => {}), setApprover: vi.fn(async () => {}), setStrangersCoach: vi.fn(async () => {}) };
vi.mock('../../js/core/data/access.js', () => access);
vi.mock('../../js/core/ui/confirm-sheet.js', () => ({ confirmSheet: vi.fn(async () => true) }));
const { AppState } = await import('../../js/core/utils/app-state.js');
const { closeSheet } = await import('../../js/core/ui/sheet.js');
const { showAskToJoin, sendJoinRequest, watchForRemoval } = await import('../../js/core/ui/ask-to-join.js');
const { accessListHTML, openAccessList, answerJoin, markApprover, markFriend, toggleStrangersCoach } = await import('../../js/core/ui/access-list-ui.js');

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
    it('someone taken out while the app is open sees it at once', async () => {
        const stop = vi.fn();
        access.watchAnswer.mockResolvedValueOnce(stop);
        expect(await watchForRemoval('ann', { open: vi.fn() })).toBe(stop);
        const [uid, answer] = access.watchAnswer.mock.calls[0];
        expect(uid).toBe('ann');
        answer('in');
        expect(document.getElementById('join-overlay')).toBeNull();
        AppState.currentUser = { uid: 'bob' }; // someone else signed in meanwhile
        answer('no');
        expect(document.getElementById('join-overlay')).toBeNull();
        AppState.currentUser = { uid: 'ann', email: 'ann@example.test' };
        answer('no');
        expect(document.getElementById('join-title').textContent).toBe('You can’t join right now');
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
        expect(document.body.textContent).toContain('People (1), 1 friend');
        expect(document.querySelector('a[href^="mailto:"]').getAttribute('href')).toContain('b%40example.test');
    });
    it('everyone is in one list, newest first, and it says when it couldn’t look for new people', () => {
        const people = [{ uid: 'a', status: 'in', name: 'Ann', letInAt: '2027-01-01T00:00:00Z' }, { uid: 'b', status: 'in', friend: false, name: 'Bob', wasHere: true, letInAt: '2027-01-09T00:00:00Z', joinedAt: '2026-12-30T00:00:00Z' }, { uid: 'c', status: 'in', friend: false, name: 'Cy', joinedAt: '2027-01-03T00:00:00Z' }];
        document.body.innerHTML = accessListHTML({ askFirst: false, missing: true, people });
        expect([...document.querySelectorAll('.access-person .srow-name')].map((n) => n.textContent)).toEqual(['Cy', 'Ann', 'Bob']);
        expect([...document.querySelectorAll('.chip[onclick^="markFriend"]')].map((c) => c.getAttribute('aria-pressed'))).toEqual(['false', 'true', 'false']);
        expect(document.body.textContent).toContain('Couldn’t look for new people');
    });
    it('Kevin makes someone a friend, and turns the coach off for strangers', async () => {
        closeSheet('access-list'); // the test before left it open
        access.loadPeople.mockResolvedValue({ askFirst: false, strangersCoach: true, strangersSpent: 3.2, people: [{ uid: 'bob', status: 'in', friend: false, name: 'Bob' }] });
        await openAccessList();
        expect(document.body.textContent).toContain('People (1), 0 friends');
        expect(document.body.textContent).toContain('$3.20 of $10');
        await markFriend('bob', true);
        expect(access.setFriend).toHaveBeenCalledWith('bob', true);
        expect(document.body.textContent).toContain('People (1), 1 friend');
        await toggleStrangersCoach();
        expect(access.setStrangersCoach).toHaveBeenCalledWith(false);
        expect(document.getElementById('strangers-coach-toggle').getAttribute('aria-pressed')).toBe('false');
    });
    it('Kevin makes someone an approver after one question, and takes it back with none', async () => {
        const { confirmSheet } = await import('../../js/core/ui/confirm-sheet.js');
        closeSheet('access-list');
        access.loadPeople.mockResolvedValue({ askFirst: false, people: [{ uid: 'bob', status: 'in', name: 'Bob Ray' }] });
        await openAccessList();
        confirmSheet.mockResolvedValueOnce(false);
        await markApprover('bob', true);
        expect(access.setApprover).not.toHaveBeenCalled();
        await markApprover('bob', true);
        expect(confirmSheet).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'Make Bob an approver?' }));
        expect(document.body.textContent).toContain('1 friend, 1 approver');
        confirmSheet.mockClear();
        await markApprover('bob', false);
        expect(access.setApprover.mock.calls).toEqual([['bob', true], ['bob', false]]);
        expect(confirmSheet).not.toHaveBeenCalled();
        expect(document.body.textContent).not.toContain('1 approver');
    });
    it('removing someone asks first, so no Undo pops up after; turning someone down doesn’t ask, so it has one', async () => {
        const people = () => [{ uid: 'bob', status: 'in', name: 'Bob' }, { uid: 'cy', status: 'waiting', name: 'Cy' }];
        access.loadPeople.mockResolvedValue({ askFirst: true, people: people() });
        closeSheet('access-list');
        await openAccessList();
        document.querySelector('.app-toast')?.remove();
        await answerJoin('bob', 'no');
        expect(access.answerPerson).toHaveBeenLastCalledWith('bob', 'no');
        expect(document.querySelector('.app-toast')).toBeNull();
        await answerJoin('cy', 'no');
        expect(document.querySelector('.app-toast__undo')).toBeTruthy();
    });
});

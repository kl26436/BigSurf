// The rule that keeps an old copy of the app from wiping a plan that runs in
// order. The text check always runs. The real check needs the Firestore
// emulator (never the live project):
//   firebase emulators:start --only firestore --project demo-bigsurf
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8080 npx vitest run tests/unit/firestore-rules.test.js
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const rules = readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8');
const host = process.env.FIRESTORE_EMULATOR_HOST;

describe('firestore.rules', () => {
    it('people read and write only their own data, and a write can’t lose an order', () => {
        expect(rules).toMatch(/match \/users\/\{userId\}\/\{document=\*\*\} \{\s*allow read: if isOwner\(userId\);\s*allow write: if isOwner\(userId\) && !serverOnly\(document\) && !isAgreement\(document\) && !losesOrder\(document\);\s*\}/);
        expect(rules).toMatch(/document == path\('preferences\/weekPlan'\)/);
        expect(rules).toMatch(/document == path\('preferences\/aiRateLimits'\)/);
    });
    it('the app never names the AI count in a write: only the server keeps it', () => {
        const files = readdirSync('js', { recursive: true }).filter((f) => f.endsWith('.js'));
        expect(files.length).toBeGreaterThan(100);
        expect(files.filter((f) => /['"`/]aiRateLimits['"`]/.test(readFileSync(join('js', f), 'utf8')))).toEqual([]);
    });
});

describe.runIf(host)('firestore.rules in the emulator', () => {
    const project = 'demo-bigsurf-rules';
    const docs = `http://${host}/v1/projects/${project}/databases/(default)/documents`;
    const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const as = (uid) => ({ Authorization: `Bearer ${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: uid, user_id: uid, iat: 1, exp: 4102444800, aud: project, iss: `https://securetoken.google.com/${project}` })}.` });
    const admin = { Authorization: 'Bearer owner' };
    const value = (v) => (v === null ? { nullValue: null } : Array.isArray(v) ? { arrayValue: { values: v.map(value) } }
        : typeof v === 'boolean' ? { booleanValue: v } : typeof v === 'object' ? { mapValue: { fields: fieldsOf(v) } } : { stringValue: String(v) });
    const fieldsOf = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, value(v)]));
    const PLAN = 'users/ann/preferences/weekPlan';
    const set = async (path, data, who, only = null) => (await fetch(`${docs}/${path}${only ? `?${only.map(f => `updateMask.fieldPaths=${f}`).join('&')}` : ''}`, { method: 'PATCH', headers: { ...who, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: fieldsOf(data) }) })).status;
    const del = async (path, who) => (await fetch(`${docs}/${path}`, { method: 'DELETE', headers: who })).status;
    const get = async (path, who) => (await fetch(`${docs}/${path}`, { headers: who })).status;
    const ORDER = { mode: 'order', order: ['push', 'rest'], restedOn: null };
    const OLD_WEEK = { days: { mon: 'push' }, restDays: ['sun'], updatedAt: 'x' };

    beforeAll(async () => {
        const r = await fetch(`http://${host}/emulator/v1/projects/${project}:securityRules`, { method: 'PUT', body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }) });
        expect(r.status).toBe(200);
    });
    beforeEach(async () => { await del(PLAN, admin); });

    it('where notifications go, and the Withings keys, are the server’s to write', async () => {
        for (const p of ['push_subscriptions/current', 'device_tokens/current', 'integrations/withings']) {
            await set(`users/ann/${p}`, { a: 'x' }, admin);
            expect(await set(`users/ann/${p}`, { a: 'y' }, as('ann'))).toBe(403);
            expect(await del(`users/ann/${p}`, as('ann'))).toBe(403);
            expect(await get(`users/ann/${p}`, as('ann'))).toBe(200);
            expect(await get(`users/ann/${p}`, as('bob'))).toBe(403);
        }
    });
    it('an error log is your own, under your own name', async () => {
        let n = 0;
        const log = (extra) => set(`errorLogs/log${++n}_${Date.now()}`, { userId: 'ann', message: 'x', ...extra }, as('ann'));
        expect(await log({})).toBe(200);
        expect(await log({ userEmail: null })).toBe(200);
        expect(await log({ userEmail: 'someone@example.com' })).toBe(403);
        expect(await log({ userId: 'bob' })).toBe(403);
        expect(await log({ id: 'x' })).toBe(403);
    });
    it('an old copy of the app can’t overwrite or delete an order', async () => {
        await set(PLAN, ORDER, admin);
        expect(await set(PLAN, OLD_WEEK, as('ann'))).toBe(403);
        expect(await del(PLAN, as('ann'))).toBe(403);
        expect(await get(PLAN, as('ann'))).toBe(200);
    });
    it('the app can change an order, rest, and choose fixed days', async () => {
        await set(PLAN, ORDER, admin);
        expect(await set(PLAN, { ...ORDER, order: ['pull'] }, as('ann'))).toBe(200);
        expect(await set(PLAN, { restedOn: '2027-01-06' }, as('ann'), ['restedOn'])).toBe(200);
        expect(await set(PLAN, { ...OLD_WEEK, mode: 'week' }, as('ann'))).toBe(200);
        // From there, both old and new copies carry on as before.
        expect(await set(PLAN, OLD_WEEK, as('ann'))).toBe(200);
        expect(await del(PLAN, as('ann'))).toBe(200);
    });
    it('an agreement is added once, with the server’s time, and never changed', async () => {
        const name = (id) => `projects/${project}/databases/(default)/documents/users/ann/agreements/${id}`;
        const add = async (id, who, { kind = 'coach', time = 'REQUEST_TIME', extra = {} } = {}) => (await fetch(`${docs}:commit`, {
            method: 'POST', headers: { ...who, 'Content-Type': 'application/json' },
            body: JSON.stringify({ writes: [{
                update: { name: name(id), fields: { ...fieldsOf({ kind, version: 'draft', ...extra }), yes: { booleanValue: true }, ...(time === 'REQUEST_TIME' ? {} : { at: { timestampValue: time } }) } },
                ...(time === 'REQUEST_TIME' ? { updateTransforms: [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }] } : {}),
            }] }),
        })).status;
        const A = 'users/ann/agreements/a1';
        await del(A, admin);
        expect(await add('a1', as('ann'), { time: '2020-01-01T00:00:00Z' })).toBe(403); // a time they made up
        expect(await add('a1', as('ann'), { kind: 'other' })).toBe(403);
        expect(await add('a1', as('ann'), { extra: { more: 'x' } })).toBe(403);
        expect(await add('a1', as('bob'))).toBe(403);
        expect(await add('a1', as('ann'))).toBe(200);
        expect(await add('a1', as('ann'))).toBe(403); // the same one again
        expect(await set(A, { version: 'other' }, as('ann'), ['version'])).toBe(403);
        expect(await del(A, as('ann'))).toBe(403);
        expect(await get(A, as('ann'))).toBe(200);
        expect(await get(A, as('bob'))).toBe(403);
    });
    it('only the server writes how much AI a person used today; they can see it', async () => {
        const COUNT = 'users/ann/preferences/aiRateLimits';
        const used = { coach: { dayKey: '2027-01-06', count: '10' } };
        await del(COUNT, admin);
        expect(await set(COUNT, used, as('ann'))).toBe(403); // not even the first one
        expect(await set(COUNT, used, admin)).toBe(200);
        for (const who of [as('ann'), as('bob'), {}]) {
            expect(await set(COUNT, {}, who)).toBe(403);
            expect(await set(COUNT, { coach: { count: '0' } }, who, ['coach'])).toBe(403);
            expect(await del(COUNT, who)).toBe(403);
        }
        expect(await get(COUNT, as('ann'))).toBe(200);
        expect(await get(COUNT, as('bob'))).toBe(403);
        // The records beside it are still theirs.
        for (const p of ['settings', 'favorites', 'coachMemory']) {
            expect(await set(`users/ann/preferences/${p}`, { a: 'b' }, as('ann'))).toBe(200);
            expect(await del(`users/ann/preferences/${p}`, as('ann'))).toBe(200);
        }
        expect(await del(COUNT, admin)).toBe(200); // deleting the account goes through the server
    });
    it('everything else is as it was: a first plan, a weekday plan, other records, other people', async () => {
        expect(await set(PLAN, OLD_WEEK, as('ann'))).toBe(200);
        expect(await set(PLAN, ORDER, as('ann'))).toBe(200);
        expect(await set('users/ann/workouts/w1', { mode: 'order' }, as('ann'))).toBe(200);
        expect(await set('users/ann/workouts/w1', { date: 'x' }, as('ann'))).toBe(200);
        expect(await del('users/ann/workouts/w1', as('ann'))).toBe(200);
        expect(await set('users/ann/preferences/settings', { unit: 'kg' }, as('ann'))).toBe(200);
        for (const who of [as('bob'), {}]) {
            expect(await get(PLAN, who)).toBe(403);
            expect(await set(PLAN, ORDER, who)).toBe(403);
            expect(await del(PLAN, who)).toBe(403);
        }
    });

    describe('asking to join', () => {
        const KEVIN = 'YpB4kgun28TD3eSBAR8QYfkK4a13';
        const OWN = 'users/ann/workouts/w1';
        const ask = (on) => fetch(`${docs}/appSettings/access`, { method: 'PATCH', headers: { ...admin, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { askFirst: { booleanValue: on } } }) });
        const setBool = async (path, key, on, headers, mask = []) => (await fetch(`${docs}/${path}${mask.length ? `?${mask.map((m) => `updateMask.fieldPaths=${m}`).join('&')}` : ''}`, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { [key]: { booleanValue: on } } }) })).status;
        const person = (status) => set('access/ann', { status, name: 'Ann', email: 'ann@example.test', askedAt: 'x' }, admin);
        const mayUse = async () => [await set(OWN, { a: '1' }, as('ann')), await get(OWN, as('ann')), await get('exercises/x', as('ann')), await set(`errorLogs/${Math.random()}`, { userId: 'ann' }, as('ann'))];
        beforeEach(async () => { await del('access/ann', admin); await del('appSettings/access', admin); await set('exercises/x', { a: '1' }, admin); await set(OWN, { a: '1' }, admin); });

        it('with no setting, and with asking off, everyone is in as before', async () => {
            expect(await mayUse()).toEqual([200, 200, 200, 200]);
            await ask(false);
            expect(await mayUse()).toEqual([200, 200, 200, 200]);
            await person('waiting');
            expect(await mayUse()).toEqual([200, 200, 200, 200]);
        });
        it('with asking on, only someone who was let in', async () => {
            await ask(true);
            expect(await mayUse()).toEqual([403, 403, 403, 403]);
            await person('waiting');
            expect(await mayUse()).toEqual([403, 403, 403, 403]);
            await person('in');
            expect(await mayUse()).toEqual([200, 200, 200, 200]);
            expect(await get(OWN, as('bob'))).toBe(403);
        });
        it('a no holds, also with asking off', async () => {
            await person('no');
            expect(await mayUse()).toEqual([403, 403, 403, 403]);
        });
        it('Kevin is never locked out', async () => {
            await ask(true);
            expect(await set(`users/${KEVIN}/workouts/w`, { a: '1' }, as(KEVIN))).toBe(200);
            expect(await get('exercises/x', as(KEVIN))).toBe(200);
        });
        it('nobody lets themselves in, asks in someone’s name, or opens the door', async () => {
            await ask(true);
            expect(await set('access/ann', { status: 'in' }, as('ann'))).toBe(403);
            await person('waiting');
            expect(await set('access/ann', { status: 'in' }, as('ann'), ['status'])).toBe(403);
            expect(await del('access/ann', as('ann'))).toBe(403);
            expect(await set('appSettings/access', { askFirst: 'x' }, as('ann'))).toBe(403);
        });
        it('they see their own request, and only Kevin sees the list and answers', async () => {
            await person('waiting');
            expect(await get('access/ann', as('ann'))).toBe(200);
            expect(await get('access/ann', as('bob'))).toBe(403);
            expect(await get('access', as('ann'))).toBe(403);
            expect(await get('access', as(KEVIN))).toBe(200);
            expect(await set('access/ann', { status: 'in', answeredAt: 'x', letInAt: 'x' }, as(KEVIN), ['status', 'answeredAt', 'letInAt'])).toBe(200);
            expect(await set('access/ann', { status: 'admin' }, as(KEVIN), ['status'])).toBe(403);
            expect(await set('access/ann', { email: 'x' }, as(KEVIN), ['email'])).toBe(403);
        });
        it('only Kevin marks friends and turns the coach off for strangers', async () => {
            await person('in');
            expect(await setBool('access/ann', 'friend', true, as('ann'), ['friend'])).toBe(403);
            expect(await setBool('access/ann', 'friend', true, as(KEVIN), ['friend'])).toBe(200);
            expect(await set('access/ann', { friend: 'x' }, as(KEVIN), ['friend'])).toBe(403);
            expect(await setBool('access/ann', 'approver', true, as('ann'), ['approver'])).toBe(403);
            expect(await setBool('access/ann', 'approver', true, as(KEVIN), ['approver'])).toBe(200);
            expect(await set('access/ann', { approver: 'x' }, as(KEVIN), ['approver'])).toBe(403);
            // Being one opens nothing here: their list comes from the server.
            for (const p of ['gymPhotos/g1__m1', 'catalogSuggestions/gym__9', 'approverAnswers/x', 'access/bob', 'errorLogs/x']) expect(await get(p, as('ann'))).toBe(403);
            expect(await setBool('access/bob', 'approver', true, as('ann'), ['approver'])).toBe(403);
            expect(await setBool('appSettings/coach', 'strangers', false, as('ann'))).toBe(403);
            expect(await setBool('appSettings/coach', 'strangers', false, as(KEVIN))).toBe(200);
            expect(await set('appSettings/coach', { strangers: 'x' }, as(KEVIN))).toBe(403);
            expect(await get('appSettings/coach', as('ann'))).toBe(403);
            expect(await set('aiAlerts/2027-01', { at: 'x' }, as('ann'))).toBe(403);
        });
        it('nobody but Kevin reads what the coach cost, and an error log is in your own name', async () => {
            expect(await get('aiSpend/2027-01-01', as('ann'))).toBe(403);
            await set('aiSpend/2027-01-01', { dollars: '1' }, admin);
            expect(await get('aiSpend/2027-01-01', as(KEVIN))).toBe(200);
            expect(await set('aiSpend/2027-01-01', { dollars: '0' }, as(KEVIN))).toBe(403);
            expect(await set('errorLogs/e1', { userId: 'bob' }, as('ann'))).toBe(403);
        });
    });

    it('shared lists: everyone signed in reads, nobody writes, and who said what stays with the owner', async () => {
        const OWNER_UID = rules.match(/request\.auth\.uid == '(\w+)'/)[1];
        const open = ['sharedGyms/g1', 'sharedGyms/g1/machines/m1', 'sharedGyms/g1/photos/m1', 'sharedGyms/g1/photosFull/m1'];
        const closed = ['gymReports/g1__m1__ann', 'catalogSuggestions/gym__1', 'catalogSuggestions/machine__m1', 'machineLookups/spent-2027-01', 'gymPhotos/g1__m1'];
        for (const p of open) await set(p, { name: 'x' }, admin);
        await set(closed[0], { userId: 'ann' }, admin);
        await set(closed[1], { userId: 'ann', name: 'x' }, admin);
        await set(closed[2], { name: 'x' }, admin);
        await set(closed[3], { dollars: '1' }, admin);
        await set(closed[4], { userId: 'ann' }, admin);
        for (const p of [...open, ...closed]) {
            for (const who of [as('ann'), as('bob'), as(OWNER_UID), {}]) {
                expect(await set(p, { name: 'y' }, who)).toBe(403);
                expect(await del(p, who)).toBe(403);
            }
            expect(await get(p, as(OWNER_UID))).toBe(200);
            expect(await get(p, {})).toBe(403);
        }
        for (const p of open) expect(await get(p, as('bob'))).toBe(200);
        // Someone who hasn't been let in sees none of it.
        await set('access/bob', { status: 'no' }, admin);
        for (const p of open) expect(await get(p, as('bob'))).toBe(403);
        await del('access/bob', admin);
        for (const p of closed) expect(await get(p, as('bob'))).toBe(403);
        expect(await get(closed[0], as('ann'))).toBe(403);
        expect(await get(closed[1], as('ann'))).toBe(200);
        expect(await get(closed[2], as('ann'))).toBe(403);
    });

    it('only the owner marks a report done, and changes nothing else in it', async () => {
        const owner = as(rules.match(/request\.auth\.uid == '(\w+)'/)[1]);
        const REPORT = { kind: 'problem-report', userId: 'ann', text: 'x' };
        await set('errorLogs/rep', { ...REPORT, open: true }, admin);
        await set('errorLogs/err', { userId: 'ann', text: 'x' }, admin);
        expect(await set('errorLogs/rep', { ...REPORT, open: false }, as('ann'))).toBe(403);
        expect(await set('errorLogs/rep', { ...REPORT, open: false, text: 'y' }, owner)).toBe(403);
        expect(await set('errorLogs/err', { userId: 'ann', text: 'x', open: false }, owner)).toBe(403);
        expect(await set('errorLogs/rep', { ...REPORT, open: false }, owner)).toBe(200);
        await set('appSettings/needsYou', { keys: 'x' }, admin);
        expect(await get('appSettings/needsYou', as('ann'))).toBe(403);
    });
});

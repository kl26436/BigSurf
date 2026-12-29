// The test copy: a second Firebase project, so a try-out can't reach real data
// (Dec 2026: dev and live shared one database and one set of functions).

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { LIVE_CONFIG, firebaseConfigFor, isTestAddress, markTestCopy, testCopy } from '../../js/core/data/firebase-projects.js';
import { whyNotDeploy, onlyFor, sameBuild } from '../../scripts/lib/deploy-rules.mjs';
import { connectedRc, testCopyFile } from '../../scripts/lib/connect-files.mjs';
import { forTestCopy, keepsPath, SHARED } from '../../scripts/lib/fill-rules.mjs';
import { LIVE, projectFromKey } from '../../scripts/lib/projects.mjs';

const TEST = 'bigsurf-test';
const config = { apiKey: 'k', authDomain: `${TEST}.firebaseapp.com`, projectId: TEST, storageBucket: `${TEST}.firebasestorage.app`, messagingSenderId: '1', appId: '1:1:web:1' };
const COPY = { site: TEST, vapidPublicKey: 'PUB', config };
const at = (url) => new URL(url);

describe('which project a page uses', () => {
    it.each([
        'https://bigsurf-test.web.app/', 'https://bigsurf-test.firebaseapp.com/',
        'https://bigsurf-test--try-abc123.web.app/', 'http://localhost:5000/', 'http://192.168.1.20:8080/',
    ])('%s is the test copy', (url) => {
        expect(firebaseConfigFor(at(url), COPY).projectId).toBe(TEST);
    });

    it.each([
        'https://bigsurf.fit/', 'https://www.bigsurf.fit/', 'https://workout-tracker-b94b6.web.app/',
        'capacitor://localhost/', 'https://localhost/', // the phone app
        'https://bigsurf-tester.web.app/', 'https://bigsurf-test.web.app.evil.com/', 'https://bigsurf-dev.web.app/',
    ])('%s is live', (url) => {
        expect(firebaseConfigFor(at(url), COPY)).toEqual({ ...LIVE_CONFIG, authDomain: expect.any(String) });
        expect(testCopy(at(url), COPY)).toBe(null);
    });

    it('is live everywhere until a test copy is connected', () => {
        expect(isTestAddress(at('http://localhost:5000/'), null)).toBe(false);
        expect(firebaseConfigFor(at('https://bigsurf-test.web.app/'), null)).toBe(LIVE_CONFIG);
        expect(firebaseConfigFor(undefined, COPY)).toBe(LIVE_CONFIG); // no page at all (tests, node)
    });

    it('says so on the page, and leaves live alone', () => {
        const meta = { setAttribute(k, v) { this[k] = v; } };
        const doc = { title: 'Big Surf Fit', documentElement: { dataset: {} }, querySelector: () => meta };
        markTestCopy(doc, null);
        expect(doc).toMatchObject({ title: 'Big Surf Fit', documentElement: { dataset: {} } });
        markTestCopy(doc, COPY);
        expect(doc.title).toBe('TEST Big Surf Fit');
        expect(doc.documentElement.dataset.copy).toBe('test');
        expect(meta.content).toBe('Surf TEST');
    });
});

describe('what may be deployed', () => {
    const ask = (d) => whyNotDeploy({ live: LIVE, test: TEST, ...d });

    it('changes nothing until a test copy is connected', () => {
        for (const target of ['prod', 'dev', 'functions']) expect(ask({ project: LIVE, target, test: null })).toBe(null);
    });
    it('lets everything but the live site settings go to the test copy', () => {
        for (const target of ['dev', 'functions', 'firestore', 'storage']) expect(ask({ project: TEST, target })).toBe(null);
        expect(ask({ project: TEST, target: 'prod' })).toMatch(/hosting:dev/);
    });
    it('stops live unless deploy-live.mjs sent it, for this very commit', () => {
        for (const target of ['prod', 'functions', 'firestore', 'storage']) {
            expect(ask({ project: LIVE, target })).toMatch(/deploy-live\.mjs/);
            expect(ask({ project: LIVE, target, goAhead: 'old', head: 'new' })).toMatch(/LIVE/);
            expect(ask({ project: LIVE, target, goAhead: 'abc', head: 'abc' })).toBe(null);
        }
    });
    it('never puts the dev site on live, and refuses a project it does not know', () => {
        expect(ask({ project: LIVE, target: 'dev', goAhead: 'abc', head: 'abc' })).toMatch(/test copy/);
        expect(ask({ project: 'other', target: 'functions' })).toMatch(/Unknown project/);
        expect(ask({ project: '', target: 'functions' })).toMatch(/Unknown project/);
    });
    it('only passes known parts to the shell', () => {
        expect(['hosting', 'functions', 'functions:coachChatStream', 'firestore:rules', 'storage'].map(onlyFor))
            .toEqual(['hosting:prod', 'functions', 'functions:coachChatStream', 'firestore:rules', 'storage']);
        for (const p of ['hosting:dev', 'all', '', 'functions:a b', 'storage & del']) expect(onlyFor(p)).toBe(null);
    });
    it('knows a build by its commit, and not one with uncommitted edits', () => {
        const head = 'a1b2c3d4e5f6';
        expect(sameBuild('a1b2c3d', head)).toBe(true);
        for (const b of ['a1b2c3d+', 'ffffff1', '', null, 'a1']) expect(sameBuild(b, head)).toBe(false);
    });
    it('is asked before every kind of deploy', () => {
        const f = JSON.parse(fs.readFileSync('firebase.json', 'utf8'));
        for (const h of f.hosting) expect(h.predeploy[0]).toBe(`node scripts/deploy-guard.mjs ${h.target}`);
        for (const part of ['firestore', 'storage', 'functions']) expect(f[part].predeploy[0]).toBe(`node scripts/deploy-guard.mjs ${part}`);
    });
});

describe('connecting', () => {
    it('makes the test copy the default and keeps live by name', () => {
        const rc = connectedRc({ projects: { default: LIVE }, targets: { [LIVE]: { hosting: { prod: [LIVE], dev: ['bigsurf-dev'] } } } }, TEST, LIVE);
        expect(rc.projects).toEqual({ default: TEST, test: TEST, live: LIVE });
        expect(rc.targets[TEST]).toEqual({ hosting: { dev: [TEST] } }); // no prod target there
        expect(rc.targets[LIVE].hosting.prod).toEqual([LIVE]);
        expect(connectedRc(rc, TEST, LIVE)).toEqual(rc);
    });
    it('writes a config the app can read', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'copy-'));
        const file = path.join(dir, 'c.mjs');
        fs.writeFileSync(file, testCopyFile({ site: TEST, config: { ...config, measurementId: 'G-1' }, vapidPublicKey: 'PUB' }));
        const out = spawnSync(process.execPath, ['-e', 'import(require("url").pathToFileURL(process.argv[1])).then(m=>console.log(JSON.stringify(m.TEST_COPY)))', file], { encoding: 'utf8' });
        expect(JSON.parse(out.stdout)).toEqual(COPY);
    });
});

describe('filling it', () => {
    it('leaves sign-ins, phones and spend counters behind', () => {
        for (const p of ['integrations', 'integrations/withings', 'push_subscriptions/current', 'device_tokens/current', 'preferences/aiRateLimits']) {
            expect(keepsPath(`users/u1/${p}`)).toBe(false);
        }
        for (const p of ['workouts', 'workouts/w1', 'preferences', 'preferences/settings', 'programs/p/integrations/x']) {
            expect(keepsPath(`users/u1/${p}`)).toBe(true);
        }
        expect(SHARED).not.toContain('users');
        expect(SHARED).not.toContain('errorLogs');
    });
    it('points storage links at the test bucket and leaves dates alone', () => {
        class Stamp {}
        const when = new Stamp();
        const link = { path: 'exercises/x' };
        expect(forTestCopy({ a: ['https://h/v0/b/live.app/o/x'], when, n: 1, z: null, link }, { from: 'live.app', to: 'test.app', ref: (v) => (v === link ? 'REF' : null) }))
            .toEqual({ a: ['https://h/v0/b/test.app/o/x'], when, n: 1, z: null, link: 'REF' });
    });
    it('a data script works on the project its key is for', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-'));
        const key = path.join(dir, 'k.json');
        fs.writeFileSync(key, JSON.stringify({ project_id: TEST }));
        expect(projectFromKey(key)).toBe(TEST);
        expect(projectFromKey(undefined)).toBe(LIVE);
        expect(projectFromKey(path.join(dir, 'missing.json'))).toBe(LIVE);
    });
});

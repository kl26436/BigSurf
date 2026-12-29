// The test copy: a second Firebase project, so a try-out can't reach real data
// (Dec 2026: dev and live shared one database and one set of functions).

import { describe, it, expect } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'child_process';
import { LIVE_CONFIG, coachStreamUrl, firebaseConfigFor, isTestAddress, markTestCopy, signsInBySameTab, signsInHere, testCopy } from '../../js/core/data/firebase-projects.js';
import { whyNotDeploy, onlyFor, sameBuild } from '../../scripts/lib/deploy-rules.mjs';
import { connectedRc, testCopyFile, whyNotConnect } from '../../scripts/lib/connect-files.mjs';
import { accessFor, forTestCopy, keepsPath, SHARED } from '../../scripts/lib/fill-rules.mjs';
import { ADMIN_UID, LIVE, projectFromKey, readTestCopy } from '../../scripts/lib/projects.mjs';
import { signInAnswer } from '../../scripts/lib/sign-in-answer.mjs';
import { Config } from '../../js/core/utils/config.js';

const TEST = 'bigsurf-test';
const config = { apiKey: 'k', authDomain: `${TEST}.firebaseapp.com`, projectId: TEST, storageBucket: `${TEST}.firebasestorage.app`, messagingSenderId: '1', appId: '1:1:web:1' };
const COPY = { site: TEST, domain: 'dev.bigsurf.fit', vapidPublicKey: 'PUB', config };
const at = (url) => new URL(url);

describe('which project a page uses', () => {
    it.each([
        'https://bigsurf-test.web.app/', 'https://bigsurf-test.firebaseapp.com/',
        'https://bigsurf-test--try-abc123.web.app/', 'http://localhost:5000/', 'http://192.168.1.20:8080/',
        'https://dev.bigsurf.fit/',
        // Not on live's list, so never live data: the old dev site, someone else's copy, a new address nobody told the app about.
        'https://bigsurf-dev.web.app/', 'https://bigsurf-tester.web.app/', 'https://kl26436.github.io/BigSurf/',
        'https://bigsurf.fit.evil.com/', 'https://new.bigsurf.fit/', 'https://notbigsurf.fit/',
    ])('%s is the test copy', (url) => {
        expect(firebaseConfigFor(at(url), COPY).projectId).toBe(TEST);
    });

    it.each([
        'https://bigsurf.fit/', 'https://www.bigsurf.fit/', 'https://workout-tracker-b94b6.web.app/',
        'capacitor://localhost/', 'https://localhost/', // the phone app
        'https://workout-tracker-b94b6.firebaseapp.com/', 'https://workout-tracker-b94b6--try-abc.web.app/',
    ])('%s is live', (url) => {
        expect(firebaseConfigFor(at(url), COPY)).toEqual({ ...LIVE_CONFIG, authDomain: expect.any(String) });
        expect(testCopy(at(url), COPY)).toBe(null);
    });

    it('is live everywhere until a test copy is connected', () => {
        expect(isTestAddress(at('http://localhost:5000/'), null)).toBe(false);
        expect(firebaseConfigFor(at('https://bigsurf-test.web.app/'), null)).toBe(LIVE_CONFIG);
        expect(firebaseConfigFor(at('https://dev.bigsurf.fit/'), null)).toBe(LIVE_CONFIG);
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

describe('the coach\'s own server', () => {
    // Dec 29, 2026: the test site sent every question to live's address, which refused it.
    const copy = { ...COPY, config: { ...config, messagingSenderId: '515342912779' } };
    it('is the test project\'s on the test site, a preview link and a local run', () => {
        for (const url of ['https://bigsurf-test.web.app/', 'https://dev.bigsurf.fit/', 'https://bigsurf-test--try-abc123.web.app/', 'http://localhost:5000/']) {
            expect(coachStreamUrl(at(url), copy)).toBe('https://coachchatstream-515342912779.us-central1.run.app');
        }
    });
    it('is the one live always had everywhere else', () => {
        for (const url of ['https://bigsurf.fit/', 'https://workout-tracker-b94b6.web.app/', 'capacitor://localhost/', 'https://localhost/']) {
            expect(coachStreamUrl(at(url), copy)).toBe('https://coachchatstream-z6lvqykira-uc.a.run.app');
        }
        expect(coachStreamUrl(at('http://localhost:5000/'), null)).toBe('https://coachchatstream-z6lvqykira-uc.a.run.app');
        expect(Config.COACH_STREAM_URL).toBe('https://coachchatstream-z6lvqykira-uc.a.run.app');
    });
    it('and no other file names a server or project of ours', () => {
        const files = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'js', 'data', 'functions', 'styles', 'service-worker.js', 'index.html', 'manifest.json'], { encoding: 'utf8' }).stdout.split('\n')
            .filter((f) => /\.(js|mjs|css|html|json)$/.test(f) && fs.existsSync(f));
        expect(files.length).toBeGreaterThan(200);
        const ours = /workout-tracker-b94b6|111958991290|z6lvqykira|[\w-]\.run\.app|[\w-]\.cloudfunctions\.net|bigsurfdev|515342912779/;
        const found = files.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n').filter((l) => ours.test(l)).map((l) => `${f}: ${l.trim().slice(0, 120)}`));
        // The two files that decide, and a job that asks where it runs before it does anything.
        expect(found.filter((l) => !/^js\/core\/data\/(firebase-projects|test-copy)\.js: /.test(l) && !l.includes('process.env.GCLOUD_PROJECT !=='))).toEqual([]);
    });
});

describe('signing in on the test site', () => {
    const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
    const browser = (icon = false) => ({ navigator: { userAgent: iPhone }, matchMedia: () => ({ matches: icon }) });
    const site = at('https://bigsurf-test.web.app/');

    it('stays on its own address in a tab, in the test project', () => {
        expect(firebaseConfigFor(site, COPY, browser())).toEqual({ ...config, authDomain: 'bigsurf-test.web.app' });
        expect(signsInBySameTab(site, browser(), COPY)).toBe(true);
        const dev = at('https://dev.bigsurf.fit/');
        expect(firebaseConfigFor(dev, COPY, browser())).toEqual({ ...config, authDomain: 'dev.bigsurf.fit' });
        expect(signsInBySameTab(dev, browser(), COPY)).toBe(true);
        expect(firebaseConfigFor(dev, COPY, browser(true))).toBe(config); // from its icon, the old way
    });
    it('goes the old way from its icon, and from an address Google was not told about', () => {
        expect(firebaseConfigFor(site, COPY, browser(true))).toBe(config);
        for (const url of ['https://bigsurf-test--try-abc123.web.app/', 'http://localhost:5000/']) {
            expect(firebaseConfigFor(at(url), COPY, browser())).toBe(config);
            expect(signsInHere(at(url), browser(), COPY)).toBe(false);
        }
    });
    it('reads from Google\'s answer whether an address may be used', () => {
        expect(signInAnswer(302, 'https://accounts.google.com/v3/signin/identifier?redirect_uri=x')).toBe('ok');
        expect(signInAnswer(302, 'https://accounts.google.com/signin/oauth/error?authError=abc')).toBe('refused');
        expect(signInAnswer(200, null)).toBe('unclear');
        expect(signInAnswer(302, 'https://proxy.example/signin/identifier')).toBe('unclear');
    });
});

describe('two names one dash apart', () => {
    // bigsurf-dev is the old dev site, on live data. The test project came out as bigsurfdev.
    it('connects to bigsurfdev, never to bigsurf-dev or live', () => {
        for (const id of ['bigsurfdev', 'bigsurfdev-1a2b3', 'bigsurf-test']) expect(whyNotConnect(id, LIVE)).toBe(null);
        expect(whyNotConnect('bigsurf-dev', LIVE)).toMatch(/old dev site/);
        expect(whyNotConnect(LIVE, LIVE)).toMatch(/live project/);
        for (const id of ['', '<project-id>', 'BigSurfDev', 'a b & del']) expect(whyNotConnect(id, LIVE)).toMatch(/Usage/);
    });
    it('are never both the test copy\'s own', () => {
        const copy = { ...COPY, site: 'bigsurfdev' };
        for (const url of ['https://bigsurfdev.web.app/', 'https://bigsurfdev--x-1.web.app/']) expect(isTestAddress(at(url), copy)).toBe(true);
        for (const url of ['https://bigsurf-dev.web.app/', 'https://bigsurf-dev--x-1.web.app/', 'https://bigsurfdev-1a2b3.web.app/']) expect(signsInHere(at(url), {}, copy)).toBe(false);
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
        fs.writeFileSync(file, testCopyFile({ site: TEST, domain: 'dev.bigsurf.fit', config: { ...config, measurementId: 'G-1' }, vapidPublicKey: 'PUB' }));
        const out = spawnSync(process.execPath, ['-e', 'import(require("url").pathToFileURL(process.argv[1])).then(m=>console.log(JSON.stringify(m.TEST_COPY)))', file], { encoding: 'utf8' });
        expect(JSON.parse(out.stdout)).toEqual(COPY);
        expect(await readTestCopy(file)).toEqual(COPY); // how a script reads it
        expect(testCopyFile({ site: TEST, config, vapidPublicKey: 'PUB' })).not.toMatch(/^ {4}domain:/m);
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
    it('knows the same admin as the app', () => {
        expect(ADMIN_UID).toBe(Config.ADMIN_UID);
    });
    it('lets the copied accounts in and has everyone else ask, once the admin is there to answer', () => {
        const people = [{ uid: 'admin', email: 'a@x.com', displayName: 'A' }, { uid: 'u2', email: 'b@x.com' }];
        const now = new Date('2026-12-29T17:00:00Z');
        const docs = Object.fromEntries(accessFor(people, { admin: 'admin', hasSetting: false, now }));
        expect(docs['access/admin']).toEqual({ status: 'in', name: 'A', email: 'a@x.com', letInAt: now.toISOString() });
        expect(docs['access/u2']).toMatchObject({ status: 'in', name: '' });
        expect(docs['appSettings/access']).toEqual({ askFirst: true });
        // A switch already set there stays; with nobody to answer, the door stays open.
        expect(Object.fromEntries(accessFor(people, { admin: 'admin', hasSetting: true, now }))).not.toHaveProperty('appSettings/access');
        expect(Object.fromEntries(accessFor([people[1]], { admin: 'admin', hasSetting: false, now }))).not.toHaveProperty('appSettings/access');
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

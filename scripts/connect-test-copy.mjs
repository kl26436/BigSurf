#!/usr/bin/env node
// Points this repo at the test copy: a second Firebase project.
//
//   node scripts/connect-test-copy.mjs <project-id> [its own address, like dev.example.com]
//
// Asks the Firebase CLI for the project's web config, makes it a notification key
// pair of its own, and writes three files to commit, none of them secret:
// .firebaserc (plain deploys go to the test copy from then on),
// js/core/data/test-copy.js and functions/.env.<id>. The private key goes
// straight to the test project's Secret Manager. Changes nothing in the live project. Safe to run again.

import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { LIVE, ROOT, readTestCopy } from './lib/projects.mjs';
import { connectedRc, testCopyFile, whyNotConnect } from './lib/connect-files.mjs';

const stop = (msg) => { console.error(`\n✘ ${msg}\n`); process.exit(1); };
const id = process.argv[2] || '';
const why = whyNotConnect(id, LIVE);
if (why) stop(why);

// --project on every call, so none of this can land in the live project.
const firebase = (args, input) => execSync(`firebase ${args} --project ${id} --non-interactive`, {
    cwd: ROOT, encoding: 'utf8', input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
});
const run = (what, fn) => {
    try { return fn(); } catch (e) {
        return stop(`${what} didn't work:\n${`${e.stdout || ''}${e.stderr || ''}`.trim() || e.message}`);
    }
};

const answer = run('Reading the web app\'s settings', () => JSON.parse(firebase('apps:sdkconfig WEB --json')));
const config = answer.result?.sdkConfig;
if (config?.projectId !== id || !config.apiKey) stop(`Firebase answered for "${config?.projectId}", not ${id}. Does the project have one web app?`);
if (!config.storageBucket) stop('The project has no Storage yet. Turn it on in the console, then run this again.');

const copyFile = join(ROOT, 'js/core/data/test-copy.js');
const envFile = join(ROOT, `functions/.env.${id}`);
const before = existsSync(envFile) ? readFileSync(envFile, 'utf8').match(/^TEST_COPY_PUSH_KEY=(\S+)/m)?.[1] : null;
let publicKey = before;
if (!publicKey) {
    const webpush = run('Loading web-push (run npm ci in functions first)', () => createRequire(join(ROOT, 'functions/package.json'))('web-push'));
    const pair = webpush.generateVAPIDKeys();
    run('Saving the notification key', () => firebase('functions:secrets:set VAPID_PRIVATE_KEY --data-file -', pair.privateKey));
    // Withings stays off here, but a deploy needs the two names to exist.
    for (const name of ['WITHINGS_CLIENT_ID', 'WITHINGS_CLIENT_SECRET']) {
        run(`Saving ${name}`, () => firebase(`functions:secrets:set ${name} --data-file -`, 'off'));
    }
    publicKey = pair.publicKey;
}

// Its own address stays when this is run again without one.
const now = await readTestCopy();
const domain = process.argv[3] || (now?.site === id ? now.domain : null);
if (domain && !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) stop(`"${domain}" isn't an address like dev.example.com.`);
const rcFile = join(ROOT, '.firebaserc');
writeFileSync(copyFile, testCopyFile({ site: id, domain, config, vapidPublicKey: publicKey }));
writeFileSync(envFile, `# The test copy's public notification key. Not a secret.\nTEST_COPY_PUSH_KEY=${publicKey}\n`);
writeFileSync(rcFile, `${JSON.stringify(connectedRc(JSON.parse(readFileSync(rcFile, 'utf8')), id, LIVE), null, 2)}\n`);
console.log(`\n✔ Connected to ${id}. Commit .firebaserc, js/core/data/test-copy.js and functions/.env.${id}.`);
console.log('  Then: node scripts/check-sign-in.mjs, before the first deploy.');
console.log(`  firebase deploy now goes to ${id}. Live only through: node scripts/deploy-live.mjs\n`);

#!/usr/bin/env node
// Can people sign in with Google on the test copy's own address? Changes nothing.
//
//   node scripts/check-sign-in.mjs
//
// Run it after connect-test-copy.mjs and before the first deploy: an address Google
// wasn't told about can't sign anyone in from a browser tab (redirect_uri_mismatch).

import { readTestCopy } from './lib/projects.mjs';
import { signInAnswer } from './lib/sign-in-answer.mjs';

const stop = (msg) => { console.error(`\n✘ ${msg}\n`); process.exit(1); };
const TEST_COPY = await readTestCopy();
if (!TEST_COPY) stop('The test copy isn\'t connected yet. Run scripts/connect-test-copy.mjs first.');

const { site, config } = TEST_COPY;
const back = `https://${site}.web.app/__/auth/handler`;
const res = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:createAuthUri?key=${config.apiKey}`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providerId: 'google.com', continueUri: back }),
}).catch((e) => stop(`Couldn't reach Firebase: ${e.message}`));
const { authUri, error } = await res.json();
if (!authUri) stop(`${config.projectId} doesn't offer Google sign-in: ${error?.message || res.status}. Turn Google on under Authentication, Sign-in method.`);

const client = new URL(authUri).searchParams.get('client_id');
const google = await fetch(authUri, { redirect: 'manual' }).catch((e) => stop(`Couldn't reach Google: ${e.message}`));
const answer = signInAnswer(google.status, google.headers.get('location'));
if (answer === 'refused') {
    stop(`Google refuses ${back}\n  Google Cloud console, project ${config.projectId}, Clients, the web client starting ${client.slice(0, 20)},\n  Authorized redirect URIs: add that address, keep the others, Save. It can take a few minutes.`);
}
if (answer === 'unclear') stop(`Google's answer wasn't clear (${google.status}). Open this in a browser: "Sign in" is good, "Access blocked" is not.\n  ${authUri}`);
console.log(`\n✔ Google sign-in works on https://${site}.web.app (project ${config.projectId}).\n`);

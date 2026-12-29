#!/usr/bin/env node
// Can people sign in with Google on the test copy's own addresses? Changes nothing.
//
//   node scripts/check-sign-in.mjs
//
// Run it before a new address is used: one that Google or Firebase wasn't told
// about can't sign anyone in from a browser tab (redirect_uri_mismatch).

import { readTestCopy } from './lib/projects.mjs';
import { signInAnswer } from './lib/sign-in-answer.mjs';

const stop = (msg) => { console.error(`\n✘ ${msg}\n`); process.exit(1); };
const TEST_COPY = await readTestCopy();
if (!TEST_COPY) stop('The test copy isn\'t connected yet. Run scripts/connect-test-copy.mjs first.');

const { site, domain, config } = TEST_COPY;
const ask = (path, options) => fetch(`https://identitytoolkit.googleapis.com/v1/${path}?key=${config.apiKey}`, options)
    .then((r) => r.json()).catch((e) => stop(`Couldn't reach Firebase: ${e.message}`));
const { authorizedDomains = [] } = await ask('projects');

/** What's in the way on this address, or null. */
async function problemOn(host) {
    if (!authorizedDomains.includes(host)) {
        return `Firebase doesn't know it. Firebase console, project ${config.projectId}, Authentication, Settings, Authorized domains: add ${host}`;
    }
    const back = `https://${host}/__/auth/handler`;
    const { authUri, error } = await ask('accounts:createAuthUri', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ providerId: 'google.com', continueUri: back }),
    });
    if (!authUri) return `${config.projectId} doesn't offer Google sign-in (${error?.message}). Turn Google on under Authentication, Sign-in method.`;

    const google = await fetch(authUri, { redirect: 'manual' }).catch((e) => stop(`Couldn't reach Google: ${e.message}`));
    const answer = signInAnswer(google.status, google.headers.get('location'));
    if (answer === 'ok') return null;
    if (answer === 'unclear') return `Google's answer wasn't clear (${google.status}). Open this in a browser: "Sign in" is good, "Access blocked" is not.\n  ${authUri}`;
    const client = new URL(authUri).searchParams.get('client_id');
    return `Google refuses it. Google Cloud console, project ${config.projectId}, Clients, the web client starting ${client.slice(0, 20)},\n`
        + `  Authorized redirect URIs: add ${back}\n  Keep the others, Save. It can take a few minutes.`;
}

let bad = false;
for (const host of [`${site}.web.app`, domain].filter(Boolean)) {
    const problem = await problemOn(host);
    bad ||= Boolean(problem);
    console.log(problem ? `\n✘ https://${host}\n  ${problem}` : `\n✔ https://${host}: Google sign-in works (project ${config.projectId})`);
}
console.log('');
process.exit(bad ? 1 : 0);

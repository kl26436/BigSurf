#!/usr/bin/env node
// The only way to change the live app once the test copy is connected.
//
//   node scripts/deploy-live.mjs hosting                  # says what would go live
//   node scripts/deploy-live.mjs hosting --go a1b2c3d     # does it
//   node scripts/deploy-live.mjs firestore:rules hosting functions   # in that order
//
// Parts: hosting, functions, functions:<name>, firestore:rules, firestore:indexes, storage.
// It refuses uncommitted edits, a commit that isn't on GitHub, and a commit the
// test copy isn't running. --untested skips that last check, for an emergency.

import { execSync, spawnSync } from 'node:child_process';
import { LIVE, LIVE_URL, ROOT, testProject } from './lib/projects.mjs';
import { onlyFor, sameBuild } from './lib/deploy-rules.mjs';

const stop = (msg) => { console.error(`\n✘ ${msg}\n`); process.exit(1); };
const git = (args) => execSync(`git ${args}`, { cwd: ROOT, encoding: 'utf8' }).trim();
const tryGit = (args) => { try { return git(`${args}`); } catch { return ''; } };
const buildAt = async (url) => {
    try {
        const res = await fetch(`${url}/version.json?check`, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
        return (await res.json()).build || null;
    } catch { return null; }
};

const args = process.argv.slice(2);
const goAt = args.indexOf('--go');
const go = goAt >= 0 ? args[goAt + 1] || '' : null;
const untested = args.includes('--untested');
const parts = args.filter((a, i) => !a.startsWith('--') && !(goAt >= 0 && i === goAt + 1));
const odd = args.filter((a) => a.startsWith('--') && !['--go', '--untested'].includes(a));

if (odd.length) stop(`Don't know ${odd.join(', ')}.`);
if (!parts.length) stop('Say what: node scripts/deploy-live.mjs hosting (or functions, firestore:rules, firestore:indexes, storage)');
const bad = parts.filter((p) => !onlyFor(p));
if (bad.length) stop(`Can't deploy "${bad.join('", "')}". Use hosting, functions, functions:<name>, firestore:rules, firestore:indexes or storage.`);

const head = git('rev-parse HEAD');
const short = head.slice(0, 7);
if (git('status --porcelain --untracked-files=no')) stop('There are uncommitted edits. Commit them first, so what goes live is a commit you can go back to.');
if (!tryGit(`branch -r --contains ${head}`)) stop(`${short} isn't on GitHub yet. Push it first.`);

const test = testProject();
const [liveBuild, testBuild] = await Promise.all([buildAt(LIVE_URL), test ? buildAt(`https://${test}.web.app`) : null]);
if (test && !untested && !sameBuild(testBuild, head)) {
    stop(`The test copy runs ${testBuild || 'an unknown version'}, not ${short}. Put this commit there and check it first:\n  firebase deploy --only hosting:dev\n  (--untested skips this, for an emergency)`);
}

const liveCommit = (liveBuild || '').replace('+', '');
const known = liveCommit && tryGit(`rev-parse --verify --quiet ${liveCommit}`);
const changes = known ? tryGit(`log --oneline ${liveCommit}..${short}`).split('\n').filter(Boolean) : null;
const backwards = known && tryGit(`merge-base ${liveCommit} ${short}`) !== known;
console.log(`\nLIVE app (${LIVE})`);
console.log(`  Goes live:   ${parts.join(', then ')}`);
console.log(`  Commit:      ${short} ${git('log -1 --format=%s')}`);
console.log(`  Live now:    ${liveBuild || 'could not read it'}`);
if (changes) console.log(`  New commits: ${changes.length}${changes.slice(0, 15).map((c) => `\n    ${c}`).join('')}${changes.length > 15 ? '\n    …' : ''}`);
if (backwards) console.log('  ⚠ This commit does not include everything that is live now.');

if (go === null) {
    console.log(`\nNothing was deployed. To do it:\n  node scripts/deploy-live.mjs ${parts.join(' ')}${untested ? ' --untested' : ''} --go ${short}\n`);
    process.exit(0);
}
if (go.length < 7 || !head.startsWith(go)) stop(`--go ${go || '(nothing)'} isn't this commit (${short}). Run it without --go and read what it says.`);

for (const part of parts) {
    // One string, because on Windows firebase is a .cmd file and needs the shell.
    // onlyFor lets through letters, digits and colons only.
    const r = spawnSync(`firebase deploy --only ${onlyFor(part)} --project ${LIVE}`, {
        cwd: ROOT, stdio: 'inherit', shell: true, env: { ...process.env, BIGSURF_LIVE_COMMIT: head },
    });
    if (r.status !== 0) stop(`${part} didn't finish, so nothing after it was tried.`);
}
console.log(`\n✔ Live: ${parts.join(', ')} at ${short}\n`);

// Writes version.json: which build this is. firebase.json runs it before every
// hosting deploy, so nobody has to remember to bump anything. The app compares
// the copy it started with against the server's (js/core/utils/app-update.js).
// Not committed (.gitignore): locally there is no file, and the check is off.
import { execSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const git = (args) => {
    try { return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' }).trim(); } catch { return ''; }
};

const commit = git('rev-parse --short HEAD') || 'unknown';
const edited = git('status --porcelain --untracked-files=no') ? '+' : '';
const builtAt = new Date().toISOString();
const version = { build: `${commit}${edited}`, builtAt };
writeFileSync(new URL('../version.json', import.meta.url), JSON.stringify(version) + '\n');
console.log(`version.json: ${version.build} ${builtAt}`);

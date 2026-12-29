// Writes version.json: which build this is. firebase.json runs it before every
// hosting deploy, so nobody has to remember to bump anything. The app compares
// the copy it started with against the server's (js/core/utils/app-update.js).
//
// Also writes app-files.json: every file of this build, so the service worker
// can put the whole version on the phone and open it with no signal.
// Neither is committed (.gitignore): locally there is no file, and the check is off.
import { execSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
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

const CDN = 'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/webfonts';
const under = (dir, wanted) => readdirSync(join(root, dir), { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && wanted.test(f.name))
    .map((f) => '/' + relative(root, join(f.parentPath, f.name)).split('\\').join('/'));

/** Every file the app needs to open and run without a connection. */
export function appFiles() {
    const js = under('js', /\.js$/);
    const cdn = new Set([`${CDN}/fa-solid-900.woff2`, `${CDN}/fa-regular-400.woff2`, `${CDN}/fa-brands-400.woff2`]);
    for (const f of [...js, '/index.html']) {
        for (const [url] of readFileSync(join(root, f), 'utf8').matchAll(/https:\/\/(?:www\.gstatic\.com\/firebasejs|cdnjs\.cloudflare\.com)\/[^'"`\s)]+\.(?:js|css)/g)) cdn.add(url);
    }
    return ['/index.html', '/manifest.json', '/data/exercises.json', ...js, ...under('styles', /\.css$/), ...under('assets/fonts', /\.woff2$/), ...under('assets/leaflet', /\.(js|css)$/), ...cdn];
}
const files = appFiles();
writeFileSync(new URL('../app-files.json', import.meta.url), JSON.stringify({ builtAt, files }) + '\n');
console.log(`app-files.json: ${files.length} files`);
console.log(`version.json: ${version.build} ${builtAt}`);

// Puts the web app into www/, the way the iPhone app carries it: the same files as
// bigsurf.fit, with nothing loaded from another server. An app that fetches its own
// code from the web can't open without signal, and Apple doesn't allow it.
//
//   node build-web.mjs          on live data
//   node build-web.mjs --test   on the test copy
import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const www = join(here, 'www');
const lib = (p) => join(here, 'node_modules', p);
const test = process.argv.includes('--test');

rmSync(www, { recursive: true, force: true });
mkdirSync(join(www, 'lib/fontawesome'), { recursive: true });
for (const part of ['index.html', 'js', 'styles', 'assets', 'data']) cpSync(join(root, part), join(www, part), { recursive: true });

// The libraries index.html and the modules take from a CDN, same versions.
const FIREBASE = 'https://www.gstatic.com/firebasejs/10.7.1/';
const LOCAL = {
    [FIREBASE]: '/lib/firebase/',
    'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/': 'lib/fontawesome/',
};
cpSync(lib('@fortawesome/fontawesome-free/css/all.min.css'), join(www, 'lib/fontawesome/css/all.min.css'));
cpSync(lib('@fortawesome/fontawesome-free/webfonts'), join(www, 'lib/fontawesome/webfonts'), { recursive: true });

const files = (dir) => readdirSync(join(www, dir), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => join(f.parentPath, f.name));
const firebaseParts = new Set(['firebase-app.js']);
const toLocal = (file) => {
    const before = readFileSync(file, 'utf8');
    let text = before;
    for (const [, part] of before.matchAll(/firebasejs\/10\.7\.1\/([\w-]+\.js)/g)) firebaseParts.add(part);
    for (const [from, to] of Object.entries(LOCAL)) text = text.replaceAll(from, to);
    if (text !== before) writeFileSync(file, text);
};
[join(www, 'index.html'), ...files('js').filter((f) => f.endsWith('.js'))].forEach(toLocal);
mkdirSync(join(www, 'lib/firebase'));
for (const part of firebaseParts) {
    const text = readFileSync(lib(`firebase/${part}`), 'utf8').replace(/^\/\/# sourceMappingURL=.*$/m, '');
    writeFileSync(join(www, 'lib/firebase', part), text.replaceAll(FIREBASE, '/lib/firebase/'));
}

// window.phoneApp, before anything else runs.
await build({ entryPoints: [join(here, 'src/phone.js')], outfile: join(www, 'phone.js'), bundle: true, minify: true, format: 'iife', target: 'safari16', logLevel: 'warning', external: ['firebase/*'] });
const page = join(www, 'index.html');
writeFileSync(page, readFileSync(page, 'utf8').replace('<head>', '<head>\n        <script src="phone.js"></script>'));

cpSync(join(here, 'src/rest-chime.wav'), join(www, 'rest-chime.wav')); // phone.js: restAlert

// The build number shown in Settings, as on the web.
const git = (args) => { try { return execSync(`git ${args}`, { cwd: root, encoding: 'utf8' }).trim(); } catch { return ''; } };
writeFileSync(join(www, 'version.json'), `${JSON.stringify({ build: `${git('rev-parse --short HEAD') || 'unknown'} iPhone`, builtAt: new Date().toISOString() })}\n`);

// Which data: the page's own address says it (js/core/data/firebase-projects.js).
const configFile = join(here, 'capacitor.config.json');
const config = JSON.parse(readFileSync(configFile, 'utf8'));
delete config.server;
if (test) config.server = { hostname: 'dev.bigsurf.fit' };
writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`);

// Code still coming from another server would break the two promises above.
const outside = [page, ...files('js')].filter((f) => /\.(js|html)$/.test(f))
    .filter((f) => /(?:from\s*|import\(\s*|<script[^>]+src=|rel="stylesheet"[^>]+href=)['"]https?:/.test(readFileSync(f, 'utf8')));
if (outside.length || !existsSync(join(www, 'lib/firebase/firebase-auth.js'))) {
    console.error(`Still loads code from the web:\n${outside.join('\n')}`);
    process.exit(1);
}
console.log(`www/ is ready, on ${test ? 'the TEST COPY' : 'LIVE data'}`);

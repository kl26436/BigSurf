// Turns docs/legal/*.md into the pages at /terms, /privacy, /health-data and /support.
//
//   node scripts/build-legal-pages.mjs                 the real pages, once the text is final
//   node scripts/build-legal-pages.mjs --start 2027-01-15   on the day they go live: saves that date, then the real pages
//   node scripts/build-legal-pages.mjs --draft <dir>   the same pages somewhere else, to look at
//
// The owner, the start date, the address and the support email come from
// js/core/features/legal.js. The real pages are refused while anything in the
// text is still open: a [bracket], or no start date. An address and a phone number
// go in once legal.js has them.

import { mkdirSync, readFileSync, writeFileSync } from 'fs';
import { join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const LEGAL = join(ROOT, 'js/core/features/legal.js');
// Node reads the app's .js files as CommonJS here, so its text goes in as a module.
const { ADDRESS, IPHONE_APP, OWNER, PAGES, PHONE, START_DATE, SUPPORT_EMAIL } = await import(`data:text/javascript,${encodeURIComponent(readFileSync(LEGAL, 'utf8'))}`);
const NAMES = { privacy: 'Privacy policy', terms: 'Terms', 'health-data': 'Health data', support: 'Support' };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const longDate = (d) => new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });

/** The text with the blanks filled in from legal.js. */
export function fillIn(md, { owner = OWNER, start = START_DATE, address = ADDRESS, email = SUPPORT_EMAIL, phone = PHONE, iphone = IPHONE_APP } = {}) {
    let out = md.replace(/\\([[\]])/g, '$1');
    // "In the iPhone app, Apple may tell us your age group": not true before there is one.
    if (!iphone) out = out.split(/\n\s*\n/).filter(block => !block.includes('[needs app change 13]')).join('\n\n');
    if (start) out = out.replaceAll('[START DATE]', longDate(start));
    if (address) out = out.replaceAll('[ADDRESS]', address);
    return out
        .replace(/the creator of big surf/gi, (m) => (m === m.toUpperCase() ? owner.toUpperCase() : m[0] === 'T' ? owner[0].toUpperCase() + owner.slice(1) : owner))
        .replace(/^support@bigsurf\.fit\s*$/m, phone ? `support@bigsurf.fit, ${phone}` : 'support@bigsurf.fit') // the contact line
        .replaceAll('support@bigsurf.fit', email);
}

/** What's still open: every [bracket] that isn't a link. */
export const openBlanks = (text) => [...text.matchAll(/\[[^\]]+\](?!\()/g)].map(m => m[0]);

function inline(text) {
    return esc(text)
        .replace(/\[([^\]]+)\]\((https:[^)\s]+)\)/g, (_, label, url) => `<a href="${url.replace(/^https:\/\/bigsurf\.fit(?=\/)/, '')}">${label}</a>`)
        .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
        .replace(/(?<![\w/])([\w.]+@[\w.]+\.\w+)/g, '<a href="mailto:$1">$1</a>');
}

const cells = (row) => row.trim().replace(/^\||\|$/g, '').split('|').map(c => inline(c.trim()));

/** Only what these documents use: headings, paragraphs, bullets, tables, bold and links. */
export function toHTML(md) {
    return md.trim().split(/\n\s*\n/).map((block) => {
        const lines = block.split('\n');
        const heading = block.match(/^(#{1,3}) (.+)$/);
        if (heading) return `<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`;
        if (lines.every(l => l.startsWith('- '))) return `<ul>${lines.map(l => `<li>${inline(l.slice(2))}</li>`).join('')}</ul>`;
        if (lines[0].startsWith('|')) {
            const [head, , ...rows] = lines;
            const names = cells(head);
            return `<table><thead><tr>${names.map(n => `<th scope="col">${n}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cells(r).map((c, i) => (i ? `<td data-name="${names[i]}">${c}</td>` : `<th scope="row">${c}</th>`)).join('')}</tr>`).join('')}</tbody></table>`;
        }
        return `<p>${inline(lines.join(' '))}</p>`;
    }).join('\n');
}

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:var(--bg-app);color:var(--text-main);font-family:var(--font-family,'Barlow',system-ui,sans-serif);font-size:1.0625rem;line-height:1.6;-webkit-text-size-adjust:100%}
.wrap{max-width:44rem;margin:0 auto;padding:max(1rem,env(safe-area-inset-top)) 1.25rem 4rem}
.top{display:flex;align-items:center;gap:.6rem;min-height:3rem;color:var(--text-strong);text-decoration:none;font-weight:600}
.top img{width:2rem;height:2rem}
h1{font-size:1.9rem;line-height:1.2;margin:1.5rem 0 .5rem;color:var(--text-strong)}
h2{font-size:1.3rem;line-height:1.3;margin:2.2rem 0 .5rem;color:var(--text-strong)}
p{margin:0 0 1rem}ul{margin:0 0 1rem;padding-left:1.25rem}li{margin:0 0 .5rem}
a{color:var(--primary);text-underline-offset:.15em}
strong{color:var(--text-strong)}
table{width:100%;border-collapse:collapse;margin:0 0 1.25rem}
thead{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
tr,tbody th,td{display:block;text-align:left}
tbody tr{padding:.75rem 0;border-top:1px solid var(--border-subtle)}
tbody th{color:var(--text-strong);font-weight:600}
td::before{content:attr(data-name) ': ';color:var(--text-muted)}
.also{display:flex;flex-wrap:wrap;gap:.25rem 1.25rem;margin-top:3rem;border-top:1px solid var(--border-subtle);padding-top:1rem}
.also a{padding:.6rem 0}`;

export function page(slug, md) {
    const title = md.match(/^# (.+)$/m)[1];
    const others = Object.values(PAGES).map(p => p.slice(1)).filter(s => s !== slug);
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#050F1C">
<title>${esc(title)}${/Big Surf/.test(title) ? '' : ' | Big Surf'}</title>
<link rel="icon" type="image/png" sizes="32x32" href="/assets/brand/favicon-32.png">
<link rel="stylesheet" href="/styles/fonts.css">
<link rel="stylesheet" href="/styles/tokens.generated.css">
<link rel="stylesheet" href="/styles/tokens.css">
<style>${CSS}
</style>
</head>
<body>
<div class="wrap">
<a class="top" href="/"><img src="/assets/brand/apple-touch-icon-180.png" alt="">Back to Big Surf</a>
<main>
${toHTML(md)}
</main>
<nav class="also" aria-label="More pages">${others.map(s => `<a href="/${s}">${NAMES[s]}</a>`).join('')}</nav>
</div>
</body>
</html>
`;
}

export const sourceOf = (slug) => readFileSync(join(ROOT, 'docs/legal', `${slug}.md`), 'utf8');

function main() {
    const at = process.argv.indexOf('--draft');
    const out = at > 0 ? process.argv[at + 1] : ROOT;
    if (!out || (at > 0 && resolve(out) === resolve(ROOT))) throw new Error('--draft needs a folder outside the app');
    const day = process.argv.includes('--start') ? process.argv[process.argv.indexOf('--start') + 1] : null;
    if (day !== null && !(/^20\d\d-\d\d-\d\d$/.test(day || '') && !Number.isNaN(Date.parse(day)))) throw new Error('--start needs a date, like 2027-01-15');
    const start = day || START_DATE;
    const texts = Object.values(PAGES).map(p => p.slice(1)).map(slug => [slug, fillIn(sourceOf(slug), { start })]);
    const open = texts.flatMap(([slug, text]) => openBlanks(text).map(b => `${slug}: ${b}`));
    if (at < 0 && (open.length || !start)) {
        console.error(`Not ready, nothing written.${start ? '' : '\n  legal.js has no START_DATE'}\n  ${open.join('\n  ')}`);
        process.exitCode = 1;
        return;
    }
    if (at < 0 && day) {
        const src = readFileSync(LEGAL, 'utf8');
        const next = src.replace(/^export const START_DATE = .*;$/m, `export const START_DATE = '${day}';`);
        if (!next.includes(`START_DATE = '${day}'`)) throw new Error('legal.js has no START_DATE line');
        writeFileSync(LEGAL, next);
        console.log(`Start date: ${longDate(day)}. Everyone is asked to agree to the terms from this version on.`);
    }
    for (const [slug, text] of texts) {
        mkdirSync(join(out, slug), { recursive: true });
        writeFileSync(join(out, slug, 'index.html'), page(slug, text));
    }
    console.log(`Wrote ${texts.length} pages to ${out}${open.length ? `, ${open.length} blanks still open` : ''}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

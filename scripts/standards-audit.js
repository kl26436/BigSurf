#!/usr/bin/env node
/**
 * Standards audit — CLAUDE.md "One way to do each thing", counted.
 *
 * The other audits guard tokens, overlays and rows. This one guards the
 * choices that drifted most between screens: what the AI is called, how an
 * empty list looks, "Just today", search boxes, styles nobody uses, and
 * documents that name files that are gone. Budgets only go down. Rides
 * `audit:design:strict`.
 *
 *   node scripts/standards-audit.js           # counts + every hit
 *   node scripts/standards-audit.js --strict  # exit 1 when over budget
 */

const fs = require('fs');
const path = require('path');
const { stringLiterals, visibleFromLiteral, walk } = require('./jargon-audit.js');
const { htmlVisibleLines } = require('./copy-lint.js');

const ROOT = path.resolve(__dirname, '..');

const BUDGETS = {
    // The AI is "your coach", never "your trainer". A Functional Trainer is a machine.
    trainerInUi: 0,
    // "Just today" / "From now on" are the two answers; no third wording.
    justTodayVariants: 0,
    // A button that throws something away and isn't red (.btn-danger, or `danger: true` in a sheet).
    quietDangers: 0,
    // Buttons whose look is their own, with no shared class (.btn, .srow, .row-card, .chip…).
    // Home's Cancel was one, which is how it lost the warning red. Down only.
    buttonsOfTheirOwn: 112,
    // A search box says what it searches and ends in "…".
    searchPlaceholders: 0,
    // Empty-list looks outside empty-states.css. Target: .empty-state(-compact).
    emptyClassesOutside: 16,
    // Files that draw a body part as a generic icon instead of its picture.
    categoryIconFiles: 3,
    // CSS classes that no JS or HTML names (Leaflet adds its own).
    cssClassesNobodyUses: 0,
    // Weights read "lb", never "lbs" (unitLabel in ui-helpers.js).
    lbsInUi: 0,
    // A thing you train on is a "machine". "Equipment" is for kinds of it ("Equipment type"). Down only.
    equipmentInUi: 1,
    // Words from the code: what it means for the person goes there instead.
    codeWordsInUi: 0,
    // Files with .row-card rows that never put rows in one box (.group): every row its own pill.
    rowsWithoutABox: 0,
    // var(--name) with no such token: the browser drops the whole line without a word.
    tokensThatDontExist: 0,
    // <dialog>s in index.html. New ones are sheets (openSheet). Down only.
    oldPopups: 6,
    // Files and links CLAUDE.md and the components README name that don't exist.
    docsNameMissingFiles: 0,
};

const rel = (root, f) => path.relative(root, f).replace(/\\/g, '/');
const read = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const noComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

/** What's wrong with one piece of visible text: the names of the budgets it breaks. */
function textHits(text) {
    const out = [];
    if (/\btrainers?\b/i.test(text.replace(/(functional|basic|cable) trainers?/gi, ''))) out.push('trainerInUi');
    if (/\b(only today|just this time|this time only|only this time|from here on|from today on)\b/i.test(text)) out.push('justTodayVariants');
    if (/\blbs\b/i.test(text)) out.push('lbsInUi');
    if (/\bequipment\b/i.test(text.replace(/\b(equipment type|no equipment)\b/gi, ''))) out.push('equipmentInUi');
    if (/\b(PWA|service worker|JSON|propose-only|push subscription|localStorage|Firestore)\b/i.test(text)) out.push('codeWordsInUi');
    return out;
}

/** Tokens a stylesheet or template asks for, with no fallback, that `defined` doesn't have. */
const missingTokens = (src, defined) => [...new Set([...noComments(src).matchAll(/var\(\s*(--[\w-]+)\s*\)/g)].map((m) => m[1]))]
    .filter((t) => !defined.has(t));

/** Rows as cards, and no box around them anywhere in the file. */
const rowsWithoutABox = (src) => /class="[^"]*(?<![\w-])row-card(?![\w-])(?![^"]*row-card--flat)/.test(src) && !/class="(?:[^"]* )?group[ "]/.test(src);

/** Search boxes in this markup whose placeholder doesn't end in "…". */
const badSearchPlaceholders = (src) => [...src.matchAll(/placeholder="((?:Search|Find)\b[^"]*)"/g)]
    .map((m) => m[1]).filter((t) => !t.endsWith('…'));

const SHARED_BUTTON = /^(btn|chip|srow|row-card|js-row|sheet__|muscle-pick|ex-tile|page-header__|field-|sec-head|toggle|segmented|stepper|library-tab)/;

/** Class lists of <button>s that use none of the shared pieces. */
const ownButtons = (src) => [...src.matchAll(/<button\b[^>]*?class="([^"]*)"/g)]
    .map((m) => m[1].replace(/\$\{[^}]*\}/g, ' ').trim().split(/\s+/))
    .filter((list) => list[0] && !list.some((c) => SHARED_BUTTON.test(c))).map((list) => list[0]);

const THROWS_AWAY = /^(cancel workout|delete|discard|remove|disconnect)\b/i;

/**
 * Buttons, sheet actions and confirms whose words throw something away but
 * that aren't marked as danger. Red is for the words; a small trash icon on a
 * row stays quiet.
 */
function quietDangers(src) {
    const out = [];
    for (const [html] of src.matchAll(/<button\b[\s\S]*?<\/button>/g)) {
        const words = html.replace(/<(?:"[^"]*"|'[^']*'|[^>"'])*>/g, ' ').replace(/\s+/g, ' ').trim();
        if (THROWS_AWAY.test(words) && !/danger/.test(html)) out.push(words);
    }
    for (const m of src.matchAll(/\{\s*label:\s*(['"`])(.*?)\1[^}]*\}/g)) {
        if (THROWS_AWAY.test(m[2]) && !/danger:/.test(m[0])) out.push(m[2]);
    }
    for (const m of src.matchAll(/confirmLabel:\s*(['"`])(.*?)\1[\s\S]{0,200}/g)) {
        if (THROWS_AWAY.test(m[2]) && !/destructive: true/.test(m[0])) out.push(m[2]);
    }
    return out;
}

/** Class names a stylesheet defines or mentions in a selector. */
function classesIn(css) {
    const out = new Set();
    for (const m of noComments(css).matchAll(/([^{}]+)\{/g)) {
        if (m[1].trim().startsWith('@')) continue;
        for (const c of m[1].matchAll(/\.([a-zA-Z][\w-]*)/g)) out.add(c[1]);
    }
    return [...out];
}

/** A test for "does the app name this class?", counting names built as `prefix-${x}`. */
function usedIn(source) {
    const words = new Set(source.match(/[\w-]+/g));
    const prefixes = [...new Set([...source.matchAll(/([a-zA-Z][\w-]*-)\$\{/g)].map((m) => m[1]))];
    return (c) => words.has(c) || prefixes.some((p) => c.startsWith(p));
}

/** Paths a document names: links, and `dir/file.ext` in backticks. */
function pathsNamed(md) {
    const links = [...md.matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)/g)].map((m) => ({ path: m[1], link: true }));
    const code = [...md.matchAll(/`((?:js|styles|scripts|docs|functions|tests)\/[\w./-]+\.\w+)`/g)].map((m) => ({ path: m[1], link: false }));
    return [...links, ...code];
}

function audit(root = ROOT) {
    const hits = Object.fromEntries(Object.keys(BUDGETS).map((k) => [k, []]));
    const jsFiles = walk(path.join(root, 'js')).filter((f) => f.endsWith('.js'));
    const cssFiles = fs.readdirSync(path.join(root, 'styles'), { recursive: true })
        .map((f) => path.join(root, 'styles', f)).filter((f) => f.endsWith('.css') && !path.basename(f).startsWith('tokens'));
    const indexHtml = read(path.join(root, 'index.html'));

    // Names, data and text written for the coach aren't copy.
    const NOT_COPY = /equipment-catalog|debug-utilities|coach-context|coach-live-context|coach-guards|gym-profile|starter-workouts|exercise-pool/;
    const scan = (file, line, text) => {
        for (const seg of text.split('\n').map((s) => s.trim()).filter(Boolean)) {
            for (const k of textHits(seg)) hits[k].push(`${file}:${line}  ${seg.slice(0, 80)}`);
        }
    };
    const own = new Map();
    const defined = new Set();
    for (const f of [...jsFiles, ...fs.readdirSync(path.join(root, 'styles'), { recursive: true }).filter((n) => n.endsWith('.css')).map((n) => path.join(root, 'styles', n))]) {
        for (const m of read(f).matchAll(/(--[\w-]+)['"]?\s*[:,]/g)) defined.add(m[1]);
    }
    let source = indexHtml;
    for (const f of jsFiles) {
        const r = rel(root, f);
        const src = read(f);
        source += `\n${src}`;
        for (const t of badSearchPlaceholders(src)) hits.searchPlaceholders.push(`${r}  ${t}`);
        for (const c of ownButtons(src)) own.set(c, r);
        for (const t of quietDangers(src)) hits.quietDangers.push(`${r}  ${t}`);
        for (const t of missingTokens(src, defined)) hits.tokensThatDontExist.push(`${t}  (${r})`);
        if (rowsWithoutABox(src)) hits.rowsWithoutABox.push(r);
        if (r !== 'js/core/utils/config.js' && /\b(getCategoryIcon|CATEGORY_ICONS)\b/.test(src)) hits.categoryIconFiles.push(r);
        if (NOT_COPY.test(r)) continue;
        const lines = src.split('\n');
        for (const lit of stringLiterals(src)) {
            if (/copy-ok|querySelector|logError|console\.|debugLog\(|new Error\(/.test(lines[lit.line - 1] || '')) continue;
            const visible = visibleFromLiteral(lit);
            // One word with no spaces and a dot or slash in it is a file name or an address.
            if (visible && !/^\S*[./]\S*$/.test(visible.replace(/\s*\u2063\s*/g, ''))) scan(r, lit.line, visible);
        }
    }
    htmlVisibleLines(indexHtml).forEach((visible, i) => scan('index.html', i + 1, visible));
    for (const t of quietDangers(indexHtml)) hits.quietDangers.push(`index.html  ${t}`);
    for (const t of badSearchPlaceholders(indexHtml)) hits.searchPlaceholders.push(`index.html  ${t}`);

    for (const [c, r] of own) hits.buttonsOfTheirOwn.push(`.${c}  (${r})`);

    for (const m of indexHtml.matchAll(/<dialog\b[^>]*id="([^"]+)"/g)) hits.oldPopups.push(`#${m[1]}`);

    const used = usedIn(source);
    for (const f of cssFiles) {
        const r = rel(root, f);
        for (const t of missingTokens(read(f), defined)) hits.tokensThatDontExist.push(`${t}  (${r})`);
        for (const c of classesIn(read(f))) {
            if (!used(c) && !c.startsWith('leaflet-')) hits.cssClassesNobodyUses.push(`.${c}  (${r})`);
            // .is-empty is a state on something else, not a look of its own.
            if (r !== 'styles/components/empty-states.css' && c !== 'is-empty' && /(^|[-_])empty(-state)?$/.test(c)) {
                hits.emptyClassesOutside.push(`.${c}  (${r})`);
            }
        }
    }

    for (const doc of ['CLAUDE.md', 'styles/components/README.md']) {
        const file = path.join(root, doc);
        if (!fs.existsSync(file)) continue;
        for (const { path: p, link } of pathsNamed(read(file))) {
            if (!fs.existsSync(path.resolve(link ? path.dirname(file) : root, p))) hits.docsNameMissingFiles.push(`${doc} → ${p}`);
        }
    }

    const counts = Object.fromEntries(Object.entries(hits).map(([k, v]) => [k, v.length]));
    return { counts, hits };
}

module.exports = { BUDGETS, audit, textHits, badSearchPlaceholders, quietDangers, ownButtons, missingTokens, rowsWithoutABox, classesIn, usedIn, pathsNamed };

if (require.main === module) {
    const { counts, hits } = audit();
    let over = false;
    console.log('\n  ── Big Surf standards audit ─────────────────────────────');
    for (const [k, budget] of Object.entries(BUDGETS)) {
        if (counts[k] > budget) over = true;
        console.log(`  ${k.padEnd(28)} ${String(counts[k]).padStart(4)}  / budget ${String(budget).padStart(4)}  ${counts[k] > budget ? ' OVER' : '  ok'}`);
    }
    for (const [k, list] of Object.entries(hits)) {
        if (!list.length) continue;
        console.log(`\n  ${k}:`);
        list.forEach((h) => console.log(`    ${h}`));
    }
    console.log('');
    if (process.argv.includes('--strict') && over) process.exit(1);
}

#!/usr/bin/env node
// Every app file with the first line of its own header comment, so the list
// can't go out of date the way a written one does.
//
//   npm run files              all of js/ and styles/
//   npm run files -- plan      only paths or descriptions with "plan" in them

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** What a file says about itself: the first sentence of its header, without its own name. */
export function describe(src, file) {
    const head = src.replace(/^#!.*\n/, '').replace(/\r\n/g, '\n').trimStart()
        .match(/^(?:\/\*[\s\S]*?\*\/|(?:\/\/.*\n?)+)/)?.[0] || '';
    const name = path.basename(file);
    const lines = head.split('\n')
        .map((l) => l.replace(/^\s*(?:\/\*+|\*+\/|\/\/|\*(?!\*))|\*+\/\s*$/g, '').trim())
        .map((l) => l.replace(/^[=─═\-*\s]+|[=─═*\s]+$/g, ''));
    const at = lines.findIndex((l) => l && l !== name && l !== file);
    if (at < 0) return '';
    const end = lines.findIndex((l, i) => i > at && !l);
    const text = lines.slice(at, end < 0 ? undefined : end).join(' ').split(` — ${file.replace(/^js\//, '')}`)[0].split(` - ${file.replace(/^js\//, '')}`)[0];
    const sentence = text.match(/^.*?[.?!](?=\s|$)/)?.[0] || text;
    return sentence.length > 150 ? `${sentence.slice(0, 147).trimEnd()}…` : sentence;
}

function walk(dir) {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
        const full = `${dir}/${e.name}`;
        return e.isDirectory() ? walk(full) : /\.(js|css)$/.test(e.name) ? [full] : [];
    });
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
    process.chdir(path.resolve(path.dirname(process.argv[1]), '..'));
    const want = process.argv.slice(2).join(' ').toLowerCase();
    let dir = '';
    for (const file of ['js', 'styles'].flatMap(walk).sort((a, b) => path.dirname(a).localeCompare(path.dirname(b)) || a.localeCompare(b))) {
        const line = `  ${path.basename(file).padEnd(34)} ${describe(fs.readFileSync(file, 'utf8'), file)}`;
        if (want && !`${file} ${line}`.toLowerCase().includes(want)) continue;
        if (path.dirname(file) !== dir) console.log(`\n${dir = path.dirname(file)}/`);
        console.log(line.trimEnd());
    }
}

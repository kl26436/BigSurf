// Small things from the December reviews that only show on screen.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const read = (f) => readFileSync(f, 'utf8');

describe('the picture a shared link shows', () => {
    it('is the size it says, and the shape messaging apps show whole', () => {
        const html = read('index.html');
        const [, file] = html.match(/og:image" content="https:\/\/bigsurf\.fit\/([^"]+)"/);
        const png = readFileSync(file);
        const size = [png.readUInt32BE(16), png.readUInt32BE(20)];
        expect(size).toEqual([1200, 630]);
        expect(html).toContain(`og:image:width" content="${size[0]}"`);
        expect(html).toContain(`og:image:height" content="${size[1]}"`);
        expect(html).toContain(`twitter:image" content="https://bigsurf.fit/${file}"`);
    });
});

describe('with the keyboard up', () => {
    it('no page keeps space for the bottom bar behind it', () => {
        expect(read('styles/utilities.css')).toMatch(/\.kb-open \.content-section\.pinned-header \{\s*padding-bottom: var\(--kb-inset, 0px\);/);
    });
});

describe('the name', () => {
    it('is Big Surf Fit wherever someone reads it', () => {
        for (const f of ['index.html', 'service-worker.js', 'js/core/ui/settings-ui.js', 'js/core/utils/app-update.js', 'js/core/ui/problem-report-ui.js']) {
            const plain = read(f).split('\n').filter((l) => /Big Surf(?! (Fit|<b>Fit))/.test(l) && !/^\s*(\/\/|\*|\/\*|<!--)/.test(l));
            expect(plain, f).toEqual([]);
        }
    });
});

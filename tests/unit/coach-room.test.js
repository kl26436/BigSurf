// @vitest-environment jsdom
// The room under a page while the coach is open. It has to be in the block that
// holds the page's title: a sticky title is pushed off the top by the end of its
// own block, and then it sits under the phone's clock (Dec 2026, on Body weight).
// Padding doesn't count for that, so there it's a strip: [padded, with a strip].
import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const css = readFileSync('styles/pages/coach-panel.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const [, padded] = css.match(/([^{}]+)\{\s*padding-bottom: calc\(66vh/);
const [, strip] = css.match(/([^{}]+)::after \{[^}]*height: calc\(66vh/) || [, 'none'];
const roomIn = (html) => { document.body.className = 'coach-open'; document.body.innerHTML = html; return [padded, strip].map(s => [...document.querySelectorAll(s)].map(e => e.id).join()); };

describe('the room under a page while the coach is open', () => {
    it('is in the block with the title', () => {
        expect(roomIn('<div id="page" class="content-section"><div id="inside"><div class="page-header"></div><p></p></div></div>')).toEqual(['', 'inside']);
        expect(roomIn('<div id="page" class="content-section pinned-header"><div class="page-header"></div><div id="list"></div></div>')).toEqual(['page', '']);
    });
    it('is on the page itself when it has no title, and never on a hidden one', () => {
        expect(roomIn('<div id="page" class="content-section"><div id="inside"><p></p></div></div>')).toEqual(['page', '']);
        expect(roomIn('<div id="page" class="content-section hidden"><div id="inside"><div class="page-header"></div></div></div>')).toEqual(['', '']);
    });
});

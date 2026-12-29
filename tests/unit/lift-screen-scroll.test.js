// The workout page ends at its own bar (Kevin's recording, Dec 29): the page kept
// room for the bottom nav, which a workout hides, so the bar rode up over an empty
// strip at the end, and the header slid up before it stuck. jsdom has no layout,
// so this holds the rules in place; the sizes were measured in a browser.

import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

const css = (file) => readFileSync(`styles/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (file, selector) => {
    const text = css(file);
    const at = text.indexOf(`${selector} {`);
    expect(at, `${selector} in ${file}`).toBeGreaterThan(-1);
    return text.slice(at, text.indexOf('}', at)).replace(/\s+/g, ' ');
};

describe('the workout page while you scroll', () => {
    const page = () => rule('pages/app-shell.css', '.app-container:has(#active-workout:not(.hidden))');

    it('keeps no room for the hidden bottom nav, only for the keyboard', () => {
        expect(page()).toContain('padding-bottom: var(--kb-inset, 0px);');
    });

    it('has the top padding inside the sticky header, so the header never moves', () => {
        expect(page()).toContain('padding-top: 0;');
        expect(rule('components/page-header.css', '.page-header--workout'))
            .toContain('padding-top: calc(var(--pad-page) + var(--space-8) + var(--safe-top));');
    });

    it('fills the screen on a short exercise, so the bar is at the bottom', () => {
        const section = rule('pages/active-workout-v2.css', '#active-workout:not(.hidden)');
        expect(section).toContain('min-height: 100dvh;');
        expect(section).toContain('flex-direction: column;');
        expect(rule('pages/active-workout-v2.css', '.aw-body')).toContain('flex: 1 0 auto;');
        expect(css('pages/active-workout-v2.css')).toContain('min-height: calc(100vh + var(--safe-top));');
    });
});

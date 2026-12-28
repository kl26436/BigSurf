// Run sheet step 4: contrast and size on the screens used between sets.
//   - the tick on a done (green) set button was white: 2.3:1. Navy is 8.5:1.
//   - small gray text on the equipment and gym pages used --text-very-muted,
//     3.2–3.9:1 on their backgrounds. --text-muted is 6:1 or better.
//   - effort buttons were 34 × 32 px; a gloved thumb needs 44.
// Reads the real CSS and the brand kit's generated tokens.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const css = (f) => fs.readFileSync(path.resolve(__dirname, '../../styles', f), 'utf8');
const tokens = css('tokens.generated.css');

/** The hex a token resolves to, following var() chains in the generated file. */
function hexOf(name) {
    const m = tokens.match(new RegExp(`${name}:\\s*([^;]+);`));
    if (!m) throw new Error(`no ${name}`);
    const v = m[1].trim();
    const ref = v.match(/^var\((--[\w-]+)\)$/);
    return ref ? hexOf(ref[1]) : v;
}
const lum = (hex) => {
    const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
        .map(v => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const ratio = (a, b) => {
    const [x, y] = [lum(hexOf(a)), lum(hexOf(b))];
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
/** The declarations of one rule, by exact selector. */
function rule(file, selector) {
    const src = css(file);
    const at = src.indexOf(`${selector} {`);
    if (at < 0) throw new Error(`${selector} not in ${file}`);
    return src.slice(at, src.indexOf('}', at));
}

describe('contrast between sets', () => {
    it('the tick on a done set button is navy, and readable on the green', () => {
        expect(rule('pages/active-workout-v2.css', '.aw-set-row__check.done')).toMatch(/color:\s*var\(--text-on-accent\)/);
        expect(ratio('--text-on-accent', '--success')).toBeGreaterThanOrEqual(4.5);
    });

    it('small gray text on the equipment and gym pages is 4.5:1 or better', () => {
        for (const bg of ['--bg-app', '--bg-card', '--bg-card-hi']) {
            expect(ratio('--text-muted', bg), bg).toBeGreaterThanOrEqual(4.5);
        }
        expect(ratio('--text-very-muted', '--bg-card')).toBeLessThan(4.5); // why it went
        const files = ['pages/equipment-library.css', 'pages/locations.css', 'components/gym-card.css', 'components/library-tabs.css'];
        for (const f of files) {
            // Each rule using the dim gray, minus the chevron icon (3:1 is enough for an icon).
            const uses = [...css(f).matchAll(/([^{}]+)\{[^}]*--text-very-muted[^}]*\}/g)].map(m => m[1].trim())
                .filter(sel => sel !== '.gym-card__chev');
            expect(uses, f).toEqual([]);
        }
    });
});

describe('effort buttons', () => {
    it('are at least 44 px each way', () => {
        const r = rule('pages/active-workout-v2.css', '.aw-rpe-chip');
        expect(r).toMatch(/min-width:\s*var\(--tap\)/);
        expect(r).toMatch(/min-height:\s*var\(--tap\)/);
        expect(hexOf('--tap')).toBe('44px'); // the kit's tap minimum, through its var() chain
    });
});

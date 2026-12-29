import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { PAGES, START_DATE } from '../../js/core/features/legal.js';
import { fillIn, openBlanks, page, sourceOf, toHTML } from '../../scripts/build-legal-pages.mjs';

const slugs = Object.values(PAGES).map(p => p.slice(1));
const file = (slug) => `${slug}/index.html`;

describe('terms, privacy, health data and support pages', () => {
    it.each(slugs)('%s: out only with a start date, and then the same as the text', (slug) => {
        if (!START_DATE) { expect(existsSync(file(slug))).toBe(false); return; }
        const text = fillIn(sourceOf(slug));
        expect(openBlanks(text)).toEqual([]);
        expect(readFileSync(file(slug), 'utf8')).toBe(page(slug, text));
    });

    it('finds what is still open, and leaves links alone', () => {
        expect(openBlanks('From [START DATE], see [our page](https://bigsurf.fit/terms). [needs app change 1]')).toEqual(['[START DATE]', '[needs app change 1]']);
    });

    it('puts the owner, date and address in, in capitals where the text is', () => {
        const said = fillIn('The creator of Big Surf, \\[ADDRESS\\]. By the creator of Big Surf. CLAIMS AGAINST THE CREATOR OF BIG SURF. \\[START DATE\\]', { owner: 'Example LLC', start: '2027-02-01', address: 'PO Box 1' });
        expect(said).toBe('Example LLC, PO Box 1. By Example LLC. CLAIMS AGAINST EXAMPLE LLC. February 1, 2027');
    });

    it('leaves the iPhone paragraph out until there is an iPhone app, and the phone number out until there is one', () => {
        const md = 'One.\n\nIn the iPhone app. **\\[needs app change 13\\]**\n\nEmail support@bigsurf.fit.\n\nsupport@bigsurf.fit';
        expect(fillIn(md)).toBe('One.\n\nEmail support@bigsurf.fit.\n\nsupport@bigsurf.fit');
        const later = fillIn(md, { iphone: true, phone: '555-0100' });
        expect(later).toContain('[needs app change 13]');
        expect(later.endsWith('Email support@bigsurf.fit.\n\nsupport@bigsurf.fit, 555-0100')).toBe(true);
    });

    it('makes html, with nothing from the text read as html', () => {
        expect(toHTML('## A <b>\n\n- **Yes.** a@b.co\n- [x](https://bigsurf.fit/terms)')).toBe('<h2>A &lt;b&gt;</h2>\n<ul><li><strong>Yes.</strong> <a href="mailto:a@b.co">a@b.co</a></li><li><a href="/terms">x</a></li></ul>');
        expect(toHTML('| What | Why |\n| --- | --- |\n| Sets | To log |')).toContain('<tr><th scope="row">Sets</th><td data-name="Why">To log</td></tr>');
    });
});

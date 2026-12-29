import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { PAGES } from '../../js/core/features/legal.js';

const sw = readFileSync('service-worker.js', 'utf8');

describe('the legal pages open as pages, not as the app', () => {
    it('the service worker lets every address through, before the app shell', () => {
        const list = JSON.parse(sw.match(/const PLAIN_PAGES = (\[.*?\]);/)[1].replace(/'/g, '"'));
        expect(list).toEqual(expect.arrayContaining(Object.values(PAGES)));
        expect(sw.indexOf('PLAIN_PAGES.includes')).toBeLessThan(sw.indexOf("request.mode === 'navigate'"));
    });
});

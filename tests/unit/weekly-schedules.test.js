// A schedule with no time zone runs on Los Angeles time, not UTC, so the
// Monday review meant for 9 AM in New York came at 5 PM (Dec 2026).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const src = readFileSync('functions/index.js', 'utf8');

describe('messages that go out on a day of the week', () => {
    it('say which time zone they mean', () => {
        const weekly = src.match(/\.schedule\('every (?:mon|tues|wednes|thurs|fri|satur|sun)day [^']+'\)[^\n]*/g);
        expect(weekly).toHaveLength(2);
        for (const line of weekly) expect(line).toContain(".timeZone('America/Chicago')");
        expect(src).toContain(".schedule('every monday 08:00')");
    });

    it('carry the app\'s full name', () => {
        expect(src).not.toMatch(/title:[^\n]*'Big Surf'/);
    });
});

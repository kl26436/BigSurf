// scripts/standards-audit.js: the parts that read text, and the repo itself.

import { describe, it, expect } from 'vitest';
import standards from '../../scripts/standards-audit.js';
import { describe as describeFile } from '../../scripts/list-files.mjs';

const { audit, BUDGETS, textHits, badSearchPlaceholders, quietDangers, ownButtons, missingTokens, rowsWithoutABox, usedIn, classesIn, pathsNamed } = standards;

describe('standards audit', () => {
    it('the repo is within every budget', () => {
        const { counts } = audit();
        for (const [k, budget] of Object.entries(BUDGETS)) expect(counts[k], k).toBeLessThanOrEqual(budget);
    });

    it('trainer is the coach, unless it is a machine', () => {
        expect(textHits('Talk to your trainer')).toEqual(['trainerInUi']);
        expect(textHits('Functional Trainer')).toEqual([]);
        expect(textHits('Only today')).toEqual(['justTodayVariants']);
        expect(textHits('Just today')).toEqual([]);
    });

    it('pounds are lb, machines are machines, and no words from the code', () => {
        expect(textHits('Up 5 lbs')).toEqual(['lbsInUi']);
        expect(textHits('Up 5 lb')).toEqual([]);
        expect(textHits('Add equipment')).toEqual(['equipmentInUi']);
        expect(textHits('Equipment type')).toEqual([]);
        expect(textHits('Service worker: active')).toEqual(['codeWordsInUi']);
    });

    it('a token that does not exist, unless there is a fallback', () => {
        expect(missingTokens('a { padding: var(--space-14); margin: var(--space-16); top: var(--gone, 0) }', new Set(['--space-16']))).toEqual(['--space-14']);
    });

    it('rows as separate pills', () => {
        expect(rowsWithoutABox('<div class="row-card">a</div>')).toBe(true);
        expect(rowsWithoutABox('<div class="group"><div class="row-card">a</div></div>')).toBe(false);
        expect(rowsWithoutABox('<div class="row-card row-card--flat"><i class="row-card__icon"></i></div>')).toBe(false);
    });

    it('a button that throws something away is red, wherever it is', () => {
        expect(quietDangers('<button class="home-cancel" onclick="x()">Cancel workout</button>')).toEqual(['Cancel workout']);
        expect(quietDangers('<button class="btn btn-danger"><i class="fas fa-trash"></i> Delete gym</button>')).toEqual([]);
        expect(quietDangers('<button class="btn" onclick="a(() => b)">Close</button>')).toEqual([]);
        expect(quietDangers("actions: [{ label: 'Disconnect', onClick: 'x()' }]")).toEqual(['Disconnect']);
        expect(quietDangers("actions: [{ label: 'Disconnect', onClick: 'x()', danger: true }]")).toEqual([]);
        expect(quietDangers("confirmSheet({ title: 'x', confirmLabel: 'Delete goal', cancelLabel: 'Keep goal' })")).toEqual(['Delete goal']);
    });

    it('finds buttons with no shared class', () => {
        expect(ownButtons('<button type="button" class="home-cancel">a</button><button class="btn mine">b</button>')).toEqual(['home-cancel']);
    });

    it('search boxes end in …', () => {
        expect(badSearchPlaceholders('<input placeholder="Search machines"><input placeholder="Search exercises…">')).toEqual(['Search machines']);
    });

    it('a class built from a prefix counts as used', () => {
        const used = usedIn('`<i class="tag--${kind}"></i>` "row"');
        expect(classesIn('/* .gone */ .row, .tag--red { } @media x { .old-one:hover { } }').filter((c) => !used(c))).toEqual(['old-one']);
    });

    it('reads links and file names out of a document', () => {
        expect(pathsNamed('[a](js/a.js) [b](https://x.y) `docs/c.md` `foo()`').map((p) => p.path)).toEqual(['js/a.js', 'docs/c.md']);
    });
});

describe('npm run files', () => {
    it('says what a file says about itself', () => {
        expect(describeFile('// What to do today. More here.\nimport x;', 'js/core/features/a.js')).toBe('What to do today.');
        expect(describeFile('export const a = 1;', 'js/a.js')).toBe('');
    });
});

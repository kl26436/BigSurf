// @vitest-environment jsdom
// 10/28 bug log: every ?debug&snap snapshot with the More menu open reported
// "1 control defect — Back covered at its centre". The sheet makes the page
// behind it inert, so that Back is covered on purpose; the HUD skips it.

import { describe, it, expect } from 'vitest';
import { isMeasurableControl } from '../../js/core/utils/shell-hud.js';

describe('shell HUD — which back/close controls are measured', () => {
    it('measures a page Back; skips one behind an open sheet (inert page)', () => {
        document.body.innerHTML = `
            <div id="app"><button class="page-header__back" aria-label="Back"></button></div>
            <div class="sheet"><button class="sheet__close" aria-label="Close"></button></div>`;
        const back = document.querySelector('.page-header__back');
        const close = document.querySelector('.sheet__close');
        expect(isMeasurableControl(back)).toBe(true);
        document.getElementById('app').setAttribute('inert', '');
        expect(isMeasurableControl(back)).toBe(false);
        expect(isMeasurableControl(close)).toBe(true);
    });

    it('skips the HUD itself and non-clickable matches', () => {
        document.body.innerHTML = `
            <div class="shell-hud"><button class="hud-back">x</button></div>
            <div class="feedback-banner">text</div>`;
        expect(isMeasurableControl(document.querySelector('.hud-back'))).toBe(false);
        expect(isMeasurableControl(document.querySelector('.feedback-banner'))).toBe(false);
    });
});

// @vitest-environment jsdom
// Sheets and the iPhone's keyboard. From the gym, Dec 29: "Add a machine" opened with
// its title and search under the clock, because the page had been pushed up as well.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { fieldOverhang, keepFieldInSight, keyboardRoom, overhang, updateKeyboardRoom } from '../../js/core/ui/keyboard-room.js';
import { closeAllSheets, openSheet } from '../../js/core/ui/sheet.js';

const PAGE = 874; // iPhone 17 Pro; 487 of it is above the keyboard
const root = document.documentElement;

describe('the room the keyboard takes', () => {
    it('is the same height however far the page was pushed up', () => {
        expect(keyboardRoom(PAGE, { height: 487, offsetTop: 0 })).toEqual({ inset: 387, height: 387, open: true });
        expect(keyboardRoom(PAGE, { height: 487, offsetTop: 150 })).toEqual({ inset: 237, height: 387, open: true });
        // Pushed all the way: the keyboard is still up.
        expect(keyboardRoom(PAGE, { height: 487, offsetTop: 387 })).toEqual({ inset: 0, height: 387, open: true });
    });

    it('is nothing without a keyboard, also with the few pixels an iPhone sometimes leaves over', () => {
        expect(keyboardRoom(PAGE, { height: PAGE, offsetTop: 0 })).toEqual({ inset: 0, height: 0, open: false });
        expect(keyboardRoom(PAGE, { height: PAGE - 24, offsetTop: 24 }).open).toBe(false);
    });
});

describe('a sheet with a search', () => {
    beforeEach(() => {
        vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
        window.innerHeight = PAGE;
        window.visualViewport = { height: 487, offsetTop: 150 };
    });
    afterEach(() => { closeAllSheets(); document.body.className = ''; delete window.visualViewport; vi.restoreAllMocks(); });

    it('is in place before its search is focused, and asks the page not to move', () => {
        const focus = vi.spyOn(HTMLElement.prototype, 'focus');
        const { el, search } = openSheet({ id: 's', title: 'Add a machine', search: {} });
        expect(el.classList.contains('sheet--typing')).toBe(true);
        expect(focus).toHaveBeenCalledWith({ preventScroll: true });
        expect(document.activeElement).toBe(search);
        expect(openSheet({ id: 'later', search: { autofocus: false } }).el.classList.contains('sheet--typing')).toBe(false);
    });

    it('puts a page the iPhone pushed up back down, but not a page that scrolls by itself', () => {
        openSheet({ id: 's', title: 'Add a machine', search: {} });
        updateKeyboardRoom();
        expect(window.scrollTo).not.toHaveBeenCalled(); // not held still yet
        document.body.classList.add('page-locked');
        updateKeyboardRoom();
        expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
        expect(root.style.getPropertyValue('--kb-height')).toBe('387px');
        expect(root.classList.contains('kb-open')).toBe(true);
    });

    it('gives up the keyboard\'s whole height, wherever the page is', () => {
        for (const file of ['components/sheet.css', 'components/modals.css', 'pages/coach-panel.css']) {
            const css = readFileSync(`styles/${file}`, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
            expect(css).toContain('--kb-height');
            expect(css).not.toMatch(/height:[^;]*--kb-inset/);
        }
    });
});

describe('the field being typed in', () => {
    const box = (el, top, bottom) => { el.getBoundingClientRect = () => ({ top, bottom }); };
    beforeEach(() => {
        vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
        window.innerHeight = PAGE;
        window.visualViewport = { height: 487, offsetTop: 0 };
    });
    afterEach(() => { document.body.innerHTML = ''; document.body.className = ''; delete window.visualViewport; vi.restoreAllMocks(); });

    it('is measured against what shows, and a tall one keeps its top', () => {
        const band = { top: 100, bottom: 400 };
        expect(overhang({ top: 200, bottom: 240 }, band)).toBe(0);
        expect(overhang({ top: 380, bottom: 420 }, band)).toBe(36);
        expect(overhang({ top: 60, bottom: 100 }, band)).toBe(-56);
        expect(overhang({ top: 110, bottom: 500 }, band)).toBe(-6);
    });

    it('comes out from behind a sheet\'s buttons, not only the keyboard', () => {
        document.body.innerHTML = '<div class="sheet"><div id="body" style="overflow-y:auto"><textarea></textarea></div></div>';
        const body = document.getElementById('body');
        const note = document.querySelector('textarea');
        Object.defineProperties(body, { scrollHeight: { value: 600 }, clientHeight: { value: 220 } });
        box(body, 200, 420); // its buttons are from 420 to 487
        box(note, 410, 470);
        expect(fieldOverhang(note)).toBe(66);
        keepFieldInSight(note);
        expect(body.scrollTop).toBe(0); // nobody is typing in it
        note.focus();
        keepFieldInSight();
        expect(body.scrollTop).toBe(66);
    });

    it('doesn\'t take a pinned title up under the clock, on a page or in a window', () => {
        window.visualViewport.offsetTop = 292;
        const typing = (html) => { window.scrollTo.mockClear(); document.body.innerHTML = html; document.querySelector('input').focus(); updateKeyboardRoom(); return window.scrollTo.mock.calls.length; };
        expect(typing('<section class="content-section pinned-header"><input></section>')).toBe(1);
        expect(typing('<section class="full-page-section"><input></section>')).toBe(1);
        expect(typing('<div id="active-workout"><input></div>')).toBe(0); // this page scrolls by itself
        document.body.classList.add('page-locked');
        expect(typing('<dialog open class="modal"><input></dialog>')).toBe(1);
    });
});

describe('Add a gym', () => {
    it('keeps the footer while the gym\'s name is typed in it, and gives its room to the search', async () => {
        vi.doMock('../../js/core/ui/gym-map.js', () => ({ gymMap: () => ({ show() {}, remove() {} }) }));
        vi.doMock('../../js/core/data/firebase-config.js', () => ({ functions: {}, httpsCallable: () => async () => ({ data: {} }) }));
        vi.doMock('../../js/core/features/location-service.js', () => ({ geoErrorText: () => '', getCurrentPosition: async () => null, getLastGeoError: () => null }));
        vi.doMock('../../js/core/ui/ui-helpers.js', () => ({ escapeHtml: String, showNotification() {} }));
        const { openPlacePicker } = await import('../../js/core/ui/gym-place.js');
        const { el } = openPlacePicker({ id: 'g', title: 'Add a gym', footer: () => '<input id="n">' }) || { el: document.getElementById('g') };
        const kept = () => el.classList.contains('sheet--keep-footer');
        el.querySelector('#n').focus();
        expect(kept()).toBe(true);
        el.querySelector('input[type=search]').focus();
        expect(kept()).toBe(false);
        closeAllSheets();
    });
});

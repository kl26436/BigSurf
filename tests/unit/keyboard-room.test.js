// @vitest-environment jsdom
// Sheets and the iPhone's keyboard. From the gym, Dec 29: "Add a machine" opened with
// its title and search under the clock, because the page had been pushed up as well.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { keyboardRoom, updateKeyboardRoom } from '../../js/core/ui/keyboard-room.js';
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

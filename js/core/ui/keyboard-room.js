// Keyboard room — core/ui/keyboard-room.js
//
// How much of the screen the keyboard takes, as two CSS lengths, and `kb-open` on
// the page while it's up:
//   --kb-inset   from the bottom of the page's layout to the top of the keyboard:
//                where a sheet's bottom edge goes
//   --kb-height  the keyboard itself: what a sheet's height has to give up
// They differ when the iPhone has pushed the page up to show a field. A sheet
// that gave up only the inset kept too much height then, and its title and search
// went up under the clock (Dec 29).

const SETTLE_MS = [100, 350, 700, 1200];
/** What stays clear of the keyboard without the iPhone's help. The sections cover the screen, so nothing behind them loses its place. */
const MAKES_ROOM = '.sheet, .modal, section.content-section.pinned-header, section.full-page-section';

/** Pure. @param {number} pageHeight @param {{height: number, offsetTop: number}} seen - the part still showing */
export function keyboardRoom(pageHeight, seen) {
    const height = Math.max(0, Math.round(pageHeight - seen.height));
    const inset = Math.max(0, Math.round(pageHeight - seen.height - Math.max(0, seen.offsetTop)));
    return { inset, height, open: height > 40 };
}

/** Measure again now. */
export function updateKeyboardRoom() {
    const seen = window.visualViewport;
    if (!seen) return;
    const root = document.documentElement;
    const { inset, height, open } = keyboardRoom(window.innerHeight, seen);
    root.style.setProperty('--kb-inset', `${inset}px`);
    root.style.setProperty('--kb-height', `${height}px`);
    root.classList.toggle('kb-open', open);
    // A sheet moves above the keyboard by itself, and a page with a pinned header
    // gives up the room in its scrolling part. So when the iPhone has pushed the
    // page up as well, it goes back down, or the title ends up under the clock.
    const holder = document.activeElement?.closest?.(MAKES_ROOM);
    if (open && seen.offsetTop > 0 && holder
        && (holder.matches('section') || document.body.classList.contains('page-locked'))) window.scrollTo(0, 0);
}

const PAD = 16;
/** Pure. How far a field sticks out of the part that shows: more than 0 below it, less than 0 above it. */
export function overhang(field, band) {
    if (field.top < band.top || field.bottom - field.top > band.bottom - band.top - PAD) return Math.min(0, Math.round(field.top - band.top - PAD));
    return Math.max(0, Math.round(field.bottom - band.bottom + PAD));
}

const scrolls = (el) => /(auto|scroll)/.test(getComputedStyle(el).overflowY);
/** What shows is the screen above the keyboard, less what a scrolling part cuts off: a sheet's buttons sit below that. */
export function fieldOverhang(field) {
    const seen = window.visualViewport;
    const band = { top: seen.offsetTop, bottom: seen.offsetTop + seen.height };
    for (let el = field.parentElement; el && el !== document.body; el = el.parentElement) {
        if (!scrolls(el)) continue;
        const box = el.getBoundingClientRect();
        band.top = Math.max(band.top, box.top);
        band.bottom = Math.min(band.bottom, box.bottom);
    }
    return overhang(field.getBoundingClientRect(), band);
}

/**
 * Scroll the field being typed in back into the part that shows. By hand, because
 * the iPhone's scrollIntoView does nothing inside a <dialog>.
 */
export function keepFieldInSight(field = document.activeElement) {
    if (!window.visualViewport || !field?.isConnected || field !== document.activeElement
        || !field.matches('input, textarea')) return;
    const by = fieldOverhang(field);
    if (!by) return;
    let el = field.parentElement;
    while (el && el !== document.body && !(scrolls(el) && el.scrollHeight > el.clientHeight + 1)) el = el.parentElement;
    const scroller = el && el !== document.body ? el : document.scrollingElement;
    scroller.scrollTop += by;
}

let settling = [];
/** The iPhone doesn't report every step of the keyboard, so look again until it has stopped moving. */
export function settleKeyboardRoom() {
    settling.forEach(clearTimeout);
    settling = SETTLE_MS.map(ms => setTimeout(() => {
        updateKeyboardRoom();
        if (document.documentElement.classList.contains('kb-open')) keepFieldInSight();
    }, ms));
}

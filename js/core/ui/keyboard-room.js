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
    // An open sheet moves above the keyboard by itself and the page behind it is
    // held still, so a page the iPhone pushed up as well goes back down.
    if (open && seen.offsetTop > 0 && document.body.classList.contains('page-locked')
        && document.activeElement?.closest?.('.sheet')) window.scrollTo(0, 0);
}

let settling = [];
/** The iPhone doesn't report every step of the keyboard, so look again until it has stopped moving. */
export function settleKeyboardRoom() {
    settling.forEach(clearTimeout);
    settling = SETTLE_MS.map(ms => setTimeout(updateKeyboardRoom, ms));
}

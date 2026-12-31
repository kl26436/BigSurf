// The number on the More tab: how much waits for the owner, or for an approver. Counted when the app
// opens, when it comes back to the front, and after every answer. For everyone
// else this does nothing.

import { AppState } from '../utils/app-state.js';
import { needsTotal } from '../features/needs-line.js';
import { canApprove, countNeeds } from '../data/needs-you.js';

const AGAIN_MS = 5 * 60 * 1000;
let _needs = null;
let _at = 0;
let _watching = false;

/** The last count, or null before there is one. */
export const lastNeeds = () => (canApprove() ? _needs : null);

function paintTab() {
    const tab = document.querySelector('[data-tab="more"]');
    if (!tab) return;
    const n = needsTotal(lastNeeds());
    let mark = tab.querySelector('.needs-count');
    if (!n) {
        mark?.remove();
        tab.removeAttribute('aria-label');
        return;
    }
    if (!mark) {
        mark = document.createElement('b');
        mark.className = 'needs-count needs-count--tab';
        tab.append(mark);
    }
    mark.textContent = n > 99 ? '99+' : String(n);
    tab.setAttribute('aria-label', `More, ${n} waiting for you`);
}

/** Never throws: with no signal the last number stays. */
export async function refreshNeeds() {
    if (!canApprove()) return;
    try {
        _needs = await countNeeds();
        _at = Date.now();
    } catch (e) {
        console.warn('⚠️ Couldn\'t count what needs you:', e?.message);
    }
    paintTab();
}

/** Kevin picked them, or took it back, maybe while the app is open. */
export function nowApprover(yes) {
    const was = AppState.approver === true;
    AppState.approver = yes;
    if (yes !== was) {
        _needs = null;
        paintTab();
    }
    if (!yes) return;
    if (!_watching) watchNeeds();
    else if (!was) refreshNeeds();
}

/** Once, after sign-in. */
export function watchNeeds() {
    if (_watching || !canApprove()) return;
    _watching = true;
    refreshNeeds();
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden && Date.now() - _at > AGAIN_MS) refreshNeeds();
    });
}

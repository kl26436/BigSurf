// Getting a new version onto a phone or tab that was left open.
//
// An open page keeps the code it started with, and a home-screen app can stay
// open for days, so a deploy didn't reach it until someone reloaded by hand
// (Dec 2026). Coming back to the app now asks the server which build is live.
// On Home with nothing going on it reloads itself; anywhere else it offers a
// Reload button, so a workout or a half-typed edit is never interrupted.

import { AppState } from './app-state.js';
import { onlyOnThisPage } from '../data/workout-copies.js';

const CHECK_EVERY_MS = 60 * 1000;            // coming back twice in a minute asks once
const WHILE_OPEN_MS = 15 * 60 * 1000;        // a desktop tab that never leaves the screen
const TRIED_KEY = 'bigsurf-update-tried';

let running = null;   // the version.json this page started with
let lastCheck = 0;

async function readVersion(url) {
    try {
        const res = await fetch(url, { cache: 'no-store' });
        if (!res.ok) return null;
        const v = await res.json(); // no file → the app's own index.html → throws
        return v?.builtAt ? v : null;
    } catch {
        return null; // offline, or a local copy with no version.json
    }
}

/** "a1b2c3d · Dec 27, 7:05 PM" for Settings; '' when unknown. */
export function buildLabel() {
    if (!running) return '';
    const when = new Date(running.builtAt).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    return `${running.build} · ${when}`;
}

/** Nothing on screen or in progress that a reload could lose. */
export function safeToReload() {
    if (AppState.currentWorkout || window.inProgressWorkout) return false;
    if (onlyOnThisPage(AppState.currentUser?.uid)) return false;
    if (document.querySelector('dialog[open], .sheet.visible')) return false;
    if (document.activeElement?.matches?.('input, textarea, select')) return false;
    const home = document.getElementById('dashboard');
    return !!home && !home.classList.contains('hidden');
}

/**
 * @param {{returning?: boolean, reload?: () => void}} [opts] - returning: the
 *   person just came back, so a reload won't happen under their eyes
 * @returns {Promise<'current'|'unknown'|'skipped'|'reloaded'|'offered'>}
 */
export async function checkForUpdate({ returning = false, reload = () => window.location.reload() } = {}) {
    const now = Date.now();
    if (!running) return 'unknown';
    if (now - lastCheck < CHECK_EVERY_MS) return 'skipped';
    lastCheck = now;
    const live = await readVersion('/version.json?check');
    if (!live) return 'unknown';
    if (live.builtAt === running.builtAt) return 'current';

    // Once per build: if a reload didn't bring it, don't loop — offer instead.
    let tried = null;
    try { tried = sessionStorage.getItem(TRIED_KEY); } catch { /* storage blocked */ }
    if (returning && tried !== live.builtAt && safeToReload()) {
        try {
            sessionStorage.setItem(TRIED_KEY, live.builtAt);
            reload();
            return 'reloaded';
        } catch { /* can't remember the try, so don't risk a loop */ }
    }
    const { showNotification } = await import('../ui/ui-helpers.js');
    showNotification('A new version of Big Surf Fit is ready', 'info', undefined, { label: 'Reload', onClick: reload });
    return 'offered';
}

export async function watchForUpdates() {
    running = await readVersion('/version.json');
    if (!running) return;
    const back = () => { if (document.visibilityState === 'visible') checkForUpdate({ returning: true }); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('pageshow', (e) => { if (e.persisted) back(); });
    setInterval(() => { if (document.visibilityState === 'visible') checkForUpdate(); }, WHILE_OPEN_MS);
}

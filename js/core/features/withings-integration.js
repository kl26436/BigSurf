// Withings Integration — OAuth + Weight Sync
// Connects to Withings API via Cloud Functions for body weight data

import { phoneApp, WEBSITE } from '../utils/phone-app.js';
import { collection, db, doc, functions, getDocs, httpsCallable, query, where, writeBatch } from '../data/firebase-config.js';
import { testCopy } from '../data/firebase-projects.js';
import { AppState } from '../utils/app-state.js';
import { showNotification } from '../ui/ui-helpers.js';

// Withings OAuth client ID (public — safe to include client-side)
const WITHINGS_CLIENT_ID = '332086edb8febf30285cb268783ae86686a2253dd2c2883f685963b607c21756';

// What we sent along when leaving for Withings. Kept on this phone, and only an answer
// that brings it back counts.
const ASKED_KEY = 'withings_state';

// ===================================================================
// OAUTH FLOW
// ===================================================================

/**
 * Start the Withings OAuth flow.
 * Builds auth URL client-side and redirects the user to Withings.
 */
export async function connectWithings() {
    if (!AppState.currentUser) {
        showNotification('Sign in to continue', 'warning');
        return;
    }

    if (testCopy()) {
        showNotification('Withings is off on the test copy', 'info');
        return;
    }

    // Use current origin as callback URL (must match Withings dashboard)
    // The iPhone app comes back through the website, whose first script sends it on (index.html).
    const callbackUrl = phoneApp() ? WEBSITE : window.location.origin;
    const state = `${phoneApp() ? 'phone' : 'web'}.${crypto.randomUUID()}`;

    const params = new URLSearchParams({
        response_type: 'code',
        client_id: WITHINGS_CLIENT_ID,
        redirect_uri: callbackUrl,
        scope: 'user.metrics',
        state: state,
    });

    const page = `https://account.withings.com/oauth2_user/authorize2?${params.toString()}`;
    if (!phoneApp()) {
        localStorage.setItem(ASKED_KEY, state);
        window.location.href = page;
        return;
    }
    try {
        const back = await phoneApp().signInPage(page);
        if (!back) return; // closed the page
        const answer = new URL(back).searchParams;
        if (answer.get('state') !== state || !answer.get('code')) throw new Error('Not the answer to this question');
        await exchangeWithingsCode(answer.get('code'), callbackUrl);
    } catch (error) {
        console.error('❌ Withings sign-in failed:', error);
        showNotification("Couldn't connect Withings", 'error');
    }
}

/**
 * Handle the OAuth callback — called on app load if URL has Withings params.
 * Withings redirects back with ?code=XXX&state=XXX
 */
export async function handleWithingsCallback() {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');

    // Only process if we have a code and it looks like a Withings callback
    if (!code || !state) return false;

    // Clean the URL immediately so it doesn't re-trigger on refresh
    const origin = url.origin;
    url.searchParams.delete('code');
    url.searchParams.delete('state');
    window.history.replaceState({}, '', url.pathname + url.search);

    const asked = localStorage.getItem(ASKED_KEY);
    localStorage.removeItem(ASKED_KEY);
    if (state !== asked) {
        showNotification('Withings wasn’t connected. Try again from Settings', 'warning', 5000);
        return false;
    }

    // Store callback data — will be processed after auth is ready
    sessionStorage.setItem('withings_pending_code', code);
    sessionStorage.setItem('withings_pending_origin', origin);
    return true;
}

/**
 * Process a pending Withings callback after auth is ready.
 * Called from app initialization after user is authenticated.
 */
export async function processPendingWithingsCallback() {
    const code = sessionStorage.getItem('withings_pending_code');
    const origin = sessionStorage.getItem('withings_pending_origin');
    if (!code) return false;

    sessionStorage.removeItem('withings_pending_code');
    sessionStorage.removeItem('withings_pending_origin');

    return await exchangeWithingsCode(code, origin);
}

/**
 * Exchange the authorization code for tokens via Cloud Function.
 */
async function exchangeWithingsCode(code, callbackUrl) {
    try {
        const cbUrl = callbackUrl || window.location.origin;
        console.log('🔗 Exchanging Withings code, callback:', cbUrl);
        showNotification('Completing Withings setup…', 'info', 3000);

        const exchangeToken = httpsCallable(functions, 'withingsExchangeToken');
        const result = await exchangeToken({
            code,
            callbackUrl: cbUrl,
        });

        if (result.data?.success) {
            showNotification('Withings connected · syncing weight data…', 'success', 2000);
            // Auto-sync after connecting
            await syncWithingsWeight();
            return true;
        } else {
            showNotification("Couldn't finish Withings setup", 'error');
            return false;
        }
    } catch (error) {
        console.error('❌ Withings token exchange error:', error);
        showNotification("Couldn't connect Withings", 'error');
        return false;
    }
}

// ===================================================================
// SYNC
// ===================================================================

/**
 * Sync weight data from Withings.
 * @param {number} [days=30] - Number of days to sync
 * @param {Object} [options] - { silent: true } to suppress notifications (for auto-sync)
 */
export async function syncWithingsWeight(days = 30, options = {}) {
    if (!AppState.currentUser) return;

    const silent = options.silent || false;

    try {
        if (!silent) showNotification('Syncing from Withings…', 'info', 2000);

        const sync = httpsCallable(functions, 'withingsSyncWeight');
        const result = await sync({ days });

        if (result.data?.success) {
            // PF-2 — new weigh-ins landed server-side: drop the cached history
            // and let the dashboard repaint its body card.
            if ((result.data.synced || 0) > 0) {
                try {
                    const { clearBodyWeightCache } = await import('./body-measurements.js');
                    clearBodyWeightCache();
                    window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'measurements' } }));
                } catch { /* the next read refetches anyway */ }
            }
            // Reload in-memory settings — the Cloud Function may have written
            // profileHeightCm into preferences/settings (meastype 4) and the
            // UI reads from AppState.settings, not Firestore live.
            try {
                const { loadUserSettings } = await import('../ui/settings-ui.js');
                await loadUserSettings();
            } catch (e) {
                console.warn('Could not refresh settings after Withings sync:', e);
            }

            if (!silent) {
                const count = result.data.synced || 0;
                showNotification(
                    count > 0 ? `Synced ${count} weight entries from Withings` : 'Already up to date',
                    'success',
                    2000
                );
            }
        }
    } catch (error) {
        console.error('❌ Withings sync error:', error);
        if (!silent) {
            const msg = error.message?.includes('not connected')
                ? 'Withings not connected — tap Connect to set up'
                : 'Withings sync failed';
            showNotification(msg, 'error');
        }
    }
}

// ===================================================================
// STATUS & DISCONNECT
// ===================================================================

/**
 * Check if Withings is connected for the current user.
 * @returns {{connected: boolean, lastSync: string|null, expired: boolean}}
 */
export async function getWithingsStatus() {
    if (!AppState.currentUser) return { connected: false };

    try {
        const status = httpsCallable(functions, 'withingsStatus');
        const result = await status();
        return result.data || { connected: false };
    } catch (error) {
        console.error('❌ Withings status check error:', error);
        return { connected: false };
    }
}

/** Every weigh-in Withings brought in: the ids. */
export async function withingsWeighIns() {
    const snap = await getDocs(query(collection(db, 'users', AppState.currentUser.uid, 'measurements'), where('source', '==', 'withings')));
    return snap.docs.map(d => d.id);
}

/** A batch holds 500. */
export async function deleteWithingsWeighIns(ids) {
    for (let i = 0; i < ids.length; i += 400) {
        const batch = writeBatch(db);
        for (const id of ids.slice(i, i + 400)) batch.delete(doc(db, 'users', AppState.currentUser.uid, 'measurements', id));
        await batch.commit();
    }
    const { clearBodyWeightCache } = await import('./body-measurements.js');
    clearBodyWeightCache();
    window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'measurements' } }));
}

/**
 * Disconnect Withings integration.
 * @returns {Promise<boolean>} did it work
 */
export async function disconnectWithings() {
    if (!AppState.currentUser) return false;

    try {
        const disconnect = httpsCallable(functions, 'withingsDisconnect');
        await disconnect();
        showNotification('Withings disconnected', 'success', 1500);
        return true;
    } catch (error) {
        console.error('❌ Withings disconnect error:', error);
        showNotification("Couldn't disconnect", 'error');
        return false;
    }
}

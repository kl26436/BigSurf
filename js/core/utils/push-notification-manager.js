/**
 * Push Notification Manager
 * Handles push notifications for iOS background/lock screen notifications
 *
 * Uses Web Push API directly (more reliable on iOS Safari than FCM)
 */

import { functions, auth, httpsCallable } from '../data/firebase-config.js';
import { testCopy } from '../data/firebase-projects.js';
import { debugLog } from './config.js';
import { AppState } from './app-state.js';
import { phoneApp } from './phone-app.js';

// Push subscription for this device
let pushSubscription = null;

// Service worker registration
let swRegistration = null;

/**
 * VAPID public key for Web Push. The test copy has its own pair, so it can't send to live phones.
 * Generated using web-push library
 */
const VAPID_PUBLIC_KEY = 'BLUjGlf4QsWEQw2wGe9pYNt0O2LbM0Uux0NgrwhuEecBLJcjWPVbZEho0klQzRbQT06g7g9U3ICNQtDjyGO5UGk';
const PUSH_KEY = testCopy()?.vapidPublicKey || VAPID_PUBLIC_KEY;

/**
 * Convert VAPID key from base64 to Uint8Array (required for Web Push API)
 */
function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');

    const rawData = window.atob(base64);
    const outputArray = new Uint8Array(rawData.length);

    for (let i = 0; i < rawData.length; ++i) {
        outputArray[i] = rawData.charCodeAt(i);
    }
    return outputArray;
}

/** Was this subscription made with `keyBytes`? Unknown counts as no. */
export function subscriptionUsesKey(sub, keyBytes) {
    const k = sub?.options?.applicationServerKey;
    if (!k) return false;
    const have = new Uint8Array(k);
    return have.length === keyBytes.length && have.every((b, i) => b === keyBytes[i]);
}

/**
 * This device's subscription on the current key; replaces an older one. A
 * subscription is locked to the key it was made with, and push services reject
 * messages signed with any other, so one made before a key change never works
 * again.
 */
export async function ensureSubscription(pushManager, keyBytes) {
    const existing = await pushManager.getSubscription();
    if (existing && subscriptionUsesKey(existing, keyBytes)) return { subscription: existing, isNew: false };
    if (existing) await existing.unsubscribe();
    const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes });
    return { subscription, isNew: true };
}

/**
 * Initialize push notifications using Web Push API
 * Should be called after user signs in and grants notification permission
 */
/**
 * @param {{ask?: boolean}} [o] - ask for permission. Never at launch: a new user was
 *   asked before seeing the app. The rest timer asks, when there's a reason to say yes.
 */
export async function initializeFCM({ ask = true } = {}) {
    if (phoneApp()) return connectPhone(ask);
    debugLog('🔔 Initializing push notifications...');

    // Check if Push API is supported
    if (!('PushManager' in window)) {
        console.warn('⚠️ Push notifications not supported in this browser');
        return false;
    }

    try {
        // Use the main service worker (don't register a separate one)
        if ('serviceWorker' in navigator) {
            try {
                // Wait for the existing service worker to be ready
                swRegistration = await navigator.serviceWorker.ready;
                debugLog('✅ Service Worker is ready for push notifications');
            } catch (swError) {
                console.error('❌ Service Worker not available:', swError);
                return false;
            }
        } else {
            console.warn('⚠️ Service Workers not supported');
            return false;
        }

        // Check/request notification permission
        if (Notification.permission === 'denied') {
            console.warn('⚠️ Notification permission denied');
            return false;
        }

        if (Notification.permission !== 'granted') {
            if (!ask) return false;
            debugLog('📋 Requesting notification permission...');
            const permission = await Notification.requestPermission();
            if (permission !== 'granted') {
                console.warn('⚠️ Notification permission not granted');
                return false;
            }
            debugLog('✅ Notification permission granted');
        }

        // Subscribe to push notifications using Web Push API
        try {
            debugLog('📝 Subscribing to push notifications...');

            // Keep the existing subscription only if it was made with the
            // current key; otherwise replace it (see ensureSubscription).
            const { subscription, isNew } = await ensureSubscription(
                swRegistration.pushManager, urlBase64ToUint8Array(PUSH_KEY));
            pushSubscription = subscription;
            debugLog(isNew ? '✅ New push subscription created' : '✅ Existing push subscription found');

            // Convert subscription to JSON for sending to server
            const subscriptionJson = pushSubscription.toJSON();
            debugLog('✅ Push subscription endpoint:', subscriptionJson.endpoint?.substring(0, 50) + '...');

            // PF-1 — save only a subscription the server doesn't have yet: the
            // callable's cold start used to run on every launch for nothing.
            // The endpoint it last saved rides on preferences/settings. A new
            // subscription is always saved, even if its endpoint looks the same.
            if (subscriptionJson.endpoint && (isNew || AppState.settings?.pushEndpoint !== subscriptionJson.endpoint)) {
                if (await saveSubscriptionToServer(subscriptionJson)) {
                    const { updateSetting } = await import('../ui/settings-ui.js');
                    updateSetting('pushEndpoint', subscriptionJson.endpoint);
                }
            } else {
                debugLog('✅ Push subscription unchanged — not re-saved');
            }

            return true;
        } catch (subscribeError) {
            console.error('❌ Failed to subscribe to push:', subscribeError);

            // Log more details for debugging
            if (subscribeError.name === 'NotAllowedError') {
                console.error('   User denied permission or notification is blocked');
            } else if (subscribeError.name === 'AbortError') {
                console.error('   Subscription was aborted');
            }

            return false;
        }
    } catch (error) {
        console.error('❌ Error initializing push notifications:', error);
        return false;
    }
}

// The iPhone app: rest alerts come from the phone itself, so they need no signal. What
// the server sends (weekly review, report card) goes to this phone's token.
const TOKEN_KEY = 'bigsurf-phone-token';
let _followsToken = false;

async function connectPhone(ask) {
    const phone = phoneApp();
    let allowed = await phone.checkAlerts();
    if (allowed === 'prompt' && ask) allowed = await phone.askForAlerts();
    if (allowed !== 'granted') return false;
    if (!_followsToken) {
        _followsToken = true;
        phone.onNewToken((token) => savePhoneToken(token));
    }
    // Not waited for: without signal there's no token yet, and rest alerts work anyway.
    phone.messageToken().then(savePhoneToken).catch((e) => console.warn('⚠️ No address for messages yet:', e));
    return true;
}

async function savePhoneToken(token) {
    const uid = auth.currentUser?.uid;
    if (!uid || !token) return;
    const mine = `${uid}:${token}`;
    try {
        if (localStorage.getItem(TOKEN_KEY) === mine) return;
        await httpsCallable(functions, 'saveDeviceToken')({ token, platform: 'ios' });
        localStorage.setItem(TOKEN_KEY, mine);
    } catch (e) {
        console.error('❌ Saving this phone for messages failed:', e);
    }
}

/**
 * Save push subscription to server for scheduled notifications
 */
async function saveSubscriptionToServer(subscription) {
    if (!auth.currentUser) return false;

    try {
        const saveSubscription = httpsCallable(functions, 'savePushSubscription');
        await saveSubscription({ subscription });
        debugLog('✅ Push subscription saved to server');
        return true;
    } catch (error) {
        console.error('❌ Error saving push subscription:', error);
        return false;
    }
}

/**
 * Schedule a rest timer notification via Cloud Function
 * This will send a push notification even when app is backgrounded/locked
 *
 * @param {number} delaySeconds - Seconds until notification should be sent
 * @param {string} exerciseName - Name of the exercise for the notification
 * @param {string} [lateBody] - a second alert when the rest runs long (iPhone app only: the server sends once a minute)
 * @returns {string|null} - Notification ID for cancellation, or null if failed
 */
export async function scheduleRestNotification(delaySeconds, exerciseName, lateBody = '') {
    const endsAt = Date.now() + delaySeconds * 1000;
    const mine = ++_restTurn;
    _cancelled = false;
    return inTurn(async () => {
        if (mine !== _restTurn) return null; // skipped, or the next set was ticked, before its turn
        if (phoneApp()) {
            const wait = (endsAt - Date.now()) / 1000;
            if (wait <= 0 || phoneApp().alerts() !== 'granted') return null;
            await phoneApp().restAlert(wait, `Time for ${exerciseName}`, AppState.settings?.restTimerSound !== false, lateBody); // replaces the one before it
            return 'rest';
        }
        // Lazy-recover: if the in-memory pushSubscription went missing (PWA reload
        // before initializeFCM completed, SW update, etc.) try to pull it from the
        // SW registration before giving up. This closes a class of "no lock-screen
        // notification" bugs where the app-side state is stale but the underlying
        // browser subscription is still valid.
        if (!pushSubscription && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
            try {
                const reg = swRegistration || await navigator.serviceWorker.ready;
                swRegistration = reg;
                const existing = await reg.pushManager.getSubscription();
                // One made with an older key can't receive anything; initializeFCM
                // replaces it, so don't schedule against it here.
                if (existing && subscriptionUsesKey(existing, urlBase64ToUint8Array(PUSH_KEY))) {
                    pushSubscription = existing;
                    debugLog('🔄 Recovered push subscription from SW');
                }
            } catch {
                // Fall through to the normal guard below.
            }
        }

        if (!pushSubscription || !auth.currentUser) {
            console.warn('⚠️ Cannot schedule notification: Push not initialized or user not signed in');
            console.warn('  pushSubscription:', pushSubscription ? 'present' : 'missing');
            console.warn('  auth.currentUser:', auth.currentUser ? 'present' : 'missing');
            return null;
        }

        await cancelScheduled();
        const left = Math.ceil((endsAt - Date.now()) / 1000);
        if (left <= 0 || mine !== _restTurn) return null;

        const notificationId = `rest_${auth.currentUser.uid}_${Date.now()}`;
        try {
            debugLog('📅 Scheduling notification for', left, 'seconds -', exerciseName);
            // Before the call: with no answer it may still have been scheduled.
            saveScheduled([...scheduledIds(), notificationId]);
            const result = await httpsCallable(functions, 'scheduleRestNotification')({
                subscription: pushSubscription.toJSON(), // the full object, for Web Push
                delaySeconds: left,
                exerciseName: exerciseName,
                notificationId: notificationId,
            });
            debugLog('✅ Notification scheduled:', result.data);
            return result.data.success ? notificationId : null;
        } catch (error) {
            console.error('❌ Error scheduling notification:', error);
            return null;
        }
    });
}

// The rest alert waits on the server, so scheduling and cancelling take turns:
// a cancel that overtook its own schedule cancelled nothing, and the phone
// buzzed for a workout that was over (Dec 2026). The ids are kept on the phone
// so a rest from before a reload can still be cancelled.
const SCHEDULED_KEY = 'bigsurf_rest_alerts';
let _restTurn = 0;
let _cancelled = false; // the last thing asked for was a cancel, not a new rest
let _turns = Promise.resolve();
function inTurn(job) {
    const done = _turns.then(job);
    _turns = done.catch(() => {});
    return done;
}

let _scheduled = null;
function scheduledIds() {
    if (!_scheduled) {
        try { _scheduled = JSON.parse(localStorage.getItem(SCHEDULED_KEY)) || []; } catch { _scheduled = []; }
        if (!Array.isArray(_scheduled)) _scheduled = [];
    }
    return _scheduled;
}
function saveScheduled(ids) {
    _scheduled = ids.slice(-5);
    try { localStorage.setItem(SCHEDULED_KEY, JSON.stringify(_scheduled)); } catch { /* storage blocked: kept in memory */ }
}

/** Cancel what this person has scheduled. One that can't be reached stays listed for the next try. */
async function cancelScheduled() {
    if (phoneApp()) return phoneApp().cancelRestAlert();
    const uid = auth.currentUser?.uid;
    if (!uid) return;
    for (const id of scheduledIds().filter(i => String(i).startsWith(`rest_${uid}_`))) {
        try {
            await httpsCallable(functions, 'cancelRestNotification')({ notificationId: id });
            saveScheduled(scheduledIds().filter(i => i !== id));
        } catch (error) {
            console.error('❌ Error cancelling notification:', error);
        }
    }
}

/**
 * Cancel the rest alert, also one still on its way to the server. Called when
 * the rest is skipped and whenever a workout ends.
 */
export function cancelRestNotification() {
    const mine = ++_restTurn;
    _cancelled = true;
    return inTurn(() => (mine === _restTurn ? cancelScheduled() : undefined)); // else a newer rest cancels it
}

// Cancelled with no signal: try again as soon as there is some.
if (typeof window !== 'undefined') {
    window.addEventListener?.('online', () => { if (_cancelled) cancelRestNotification(); });
}

/** Signing out: this device gets no more messages for them. Signing in makes a new subscription. */
export async function unsubscribeThisDevice() {
    if (phoneApp()) {
        try { localStorage.removeItem(TOKEN_KEY); } catch { /* storage blocked: nothing was kept */ }
        return phoneApp().dropToken();
    }
    // getRegistration, not ready: with no service worker, ready never answers.
    const reg = swRegistration || await navigator.serviceWorker?.getRegistration?.();
    const existing = await reg?.pushManager?.getSubscription();
    if (existing) await existing.unsubscribe();
    pushSubscription = null;
}

/**
 * Check if push notifications are available and initialized
 */
export function isFCMAvailable() {
    return phoneApp() ? phoneApp().alerts() === 'granted' : !!pushSubscription;
}

/**
 * Get the current push subscription
 */
export function getPushSubscription() {
    return pushSubscription;
}

/**
 * Send an immediate test notification
 * Useful for testing the setup
 */
export async function sendTestNotification() {
    if (!pushSubscription || !auth.currentUser) {
        console.warn('⚠️ Cannot send test: Push not initialized');
        return false;
    }

    try {
        const sendImmediate = httpsCallable(functions, 'sendImmediateNotification');
        await sendImmediate({
            subscription: pushSubscription.toJSON(),
            title: 'Test notification',
            body: 'Push notifications are working!',
        });
        return true;
    } catch (error) {
        console.error('❌ Error sending test notification:', error);
        return false;
    }
}

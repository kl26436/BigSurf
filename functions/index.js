/**
 * Firebase Cloud Functions for Big Surf Workout Tracker
 * Handles scheduled push notifications for rest timers on iOS
 * Includes reverse geocoding for location city/state display
 * Includes Withings API integration for body weight sync
 *
 * Uses Web Push API directly (more reliable on iOS Safari than FCM)
 */

// v1 API is preserved under the /v1 subpath from firebase-functions v5+.
// All the exports below use v1 (functions.https.onCall, functions.pubsub,
// functions.runWith) so we import the v1 namespace explicitly rather than
// rewriting every handler to v2.
const functions = require('firebase-functions/v1');
// v2 is used ONLY for coachChatStream — v1 callables buffer the whole response
// and cannot stream. Mixing v1/v2 in one codebase is supported as long as
// function names differ.
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const webpush = require('web-push');
const { isKeyPair, describePushError } = require('./push-key');
const https = require('https');
const { makeToolExecutors, deriveTemplateUsage } = require('./coach-tools');
const { routeCoachTurn, buildTraceDoc } = require('./coach-routing');
const { plainStream } = require('./coach-words');
const { mightBeLasting, buildMemoryRequest, readMemoryReply, nextFacts } = require('./coach-memory');
const {
    TRAINING_SCIENCE_PROMPT, NO_ACTIONS_NOTE, memoryBlockFor, buildModeRequest, coachSettings, ONE_SHOT_MODEL, requestHeaders,
} = require('./coach-prompts');
const { withPromptCaching, runCoachToolLoop } = require('./coach-loop');
const { buildWeeklyReviewRequest } = require('./weekly-review');
const { buildReportCardRequest, reportCardDoc } = require('./report-card-request');
const { deleteUserAccount, deleteUserData } = require('./account-deletion');
const { checkBackups } = require('./backup-watch');
const { clearOldLogs } = require('./old-logs');
const { openBudget, OverBudget, isConsoleLimit, tooBig, cleanMessages, countTokens, MAX_PDF_TOKENS } = require('./ai-budget');
const { okSubscription, okRestId, okDelay } = require('./rest-alert-check');
const { isIn, askToJoin, alertFor, setAskFirst, clearTurnedDown } = require('./access');
const { saidYesToCoach } = require('./coach-yes');
const { deleteTalk } = require('./delete-talk');
const { rollPlanForUser, loadPlanData } = require('./plan-roll');
const { planTalk, asItIs, TALK_ROUNDS } = require('./plan-talk');
const { ownPlanTalk, asOffered } = require('./own-plan-talk');
const { weeklyPlanUpkeep } = require('./plan-freshen');

// ── Model routing ────────────────────────────────────────────────────
// Coach chat + template building + DEXA extraction use the flagship model
// (quality is the product). High-volume/digest paths (weekly review) use the
// cheaper model. Centralized so switching is a one-line change.
const VISION_MODEL = 'claude-haiku-4-5-20251001'; // machine photo ID: cheap + vision-capable

// Withings API secrets (stored via: firebase functions:secrets:set)
const withingsClientId = defineSecret('WITHINGS_CLIENT_ID');
const withingsClientSecret = defineSecret('WITHINGS_CLIENT_SECRET');

// AI Coach secret (stored via: firebase functions:secrets:set ANTHROPIC_API_KEY)
const anthropicApiKey = defineSecret('ANTHROPIC_API_KEY');

admin.initializeApp();

const db = admin.firestore();

// ── AI spend protection ──────────────────────────────────────────────
// Every function that calls the Anthropic API must pass through this
// limiter. Per-user daily caps live in a single doc per user, so a
// client retry loop or an abusive account can't run up the API bill.
// The admin UID is exempt so day-to-day testing isn't throttled — this
// replaces the old pattern of commenting limits out "for testing".
const ADMIN_UID = 'YpB4kgun28TD3eSBAR8QYfkK4a13';

async function enforceAiDailyLimit(userId, kind, maxPerDay) {
    if (userId === ADMIN_UID) return;
    const ref = db.collection('users').doc(userId)
        .collection('preferences').doc('aiRateLimits');
    const dayKey = new Date().toISOString().slice(0, 10);
    await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const data = snap.exists ? snap.data() : {};
        const entry = data[kind] || {};
        const count = entry.dayKey === dayKey ? (entry.count || 0) : 0;
        if (count >= maxPerDay) {
            throw new functions.https.HttpsError(
                'resource-exhausted',
                'Daily limit reached — try again tomorrow'
            );
        }
        // Count before the API call: failed calls still consume quota,
        // which is the safe direction for spend protection.
        tx.set(ref, { [kind]: { dayKey, count: count + 1 } }, { merge: true });
    });
}

// Nothing goes to Anthropic before the person said yes (coach-yes.js). Asked
// before the daily limit, so a refusal doesn't use one up.
const COACH_OFF = 'Turn on your coach first. If the app didn’t ask you, close it and open it again.';
async function requireCoachYes(userId) {
    if (await saidYesToCoach(db.collection('users').doc(userId))) return;
    throw new functions.https.HttpsError('permission-denied', COACH_OFF, { reason: 'coach-off' });
}

// While people have to ask to join (access.js), nobody else gets anything done
// here. Every callable checks it right after who's asking.
async function requireIn(context) {
    if (await isIn(db, context.auth.uid, ADMIN_UID)) return;
    throw new functions.https.HttpsError('permission-denied', 'Ask to join Big Surf first', { reason: 'not-in' });
}

/** Money set aside for one call (ai-budget.js), or the refusal the app knows how to show. */
async function budgetFor(userId) {
    try {
        return await openBudget(db, userId, { free: userId === ADMIN_UID });
    } catch (e) {
        if (e instanceof OverBudget) throw new functions.https.HttpsError('resource-exhausted', 'Daily limit reached — try again tomorrow', { until: e.until });
        throw e;
    }
}
const tooLong = () => new functions.https.HttpsError('invalid-argument', 'That’s too long for the coach. Start a new talk.');

// VAPID keys for Web Push (generated using web-push library).
// Public key is also in push-notification-manager.js on the client. The
// PRIVATE key lives in Secret Manager as VAPID_PRIVATE_KEY. Replace the two
// together, only with scripts/new-push-key.mjs.
// The test copy has its own pair, from functions/.env.<its project>.
const VAPID_PUBLIC_KEY = 'BLUjGlf4QsWEQw2wGe9pYNt0O2LbM0Uux0NgrwhuEecBLJcjWPVbZEho0klQzRbQT06g7g9U3ICNQtDjyGO5UGk';
const PUSH_KEY = process.env.TEST_COPY_PUSH_KEY || VAPID_PUBLIC_KEY;
const vapidPrivateKey = defineSecret('VAPID_PRIVATE_KEY');

// web-push is configured LAZILY: secret values are only readable at runtime
// inside functions that declare the secret, never at module load. Every
// webpush.sendNotification caller must run this first (and bind the secret
// via runWith/secrets).
let _vapidConfigured = false;
function ensureVapidConfigured() {
    if (_vapidConfigured) return;
    if (!isKeyPair(PUSH_KEY, vapidPrivateKey.value())) {
        console.error('❌ PUSH KEY MISMATCH: VAPID_PRIVATE_KEY does not belong to VAPID_PUBLIC_KEY, so no notification will arrive. Were functions deployed from an old branch?');
    }
    webpush.setVapidDetails(
        'mailto:support@bigsurf.fit',
        PUSH_KEY,
        vapidPrivateKey.value()
    );
    _vapidConfigured = true;
}

/**
 * Schedule a push notification for rest timer
 * Called when user starts a rest timer - schedules notification to be sent after delay
 *
 * Request body:
 * - subscription: object - Web Push subscription object
 * - delaySeconds: number - How many seconds until notification should be sent
 * - exerciseName: string - Name of the exercise for the notification
 * - notificationId: string - Unique ID for this notification (for cancellation)
 */
exports.scheduleRestNotification = functions.https.onCall(async (data, context) => {
    // Verify authentication
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const { subscription, delaySeconds, exerciseName, notificationId } = data;
    const userId = context.auth.uid;

    if (!okSubscription(subscription) || !okDelay(delaySeconds) || !okRestId(notificationId, userId)) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required fields');
    }

    // Calculate when to send the notification
    const sendAt = Date.now() + (delaySeconds * 1000);

    // Store the scheduled notification in Firestore
    await db.collection('scheduled_notifications').doc(notificationId).set({
        userId: userId,
        subscription: subscription,
        sendAt: sendAt,
        exerciseName: String(exerciseName || 'your next set').slice(0, 100),
        status: 'pending',
        createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    console.log(`📅 Scheduled notification ${notificationId} for ${new Date(sendAt).toISOString()}`);

    return { success: true, notificationId: notificationId, sendAt: sendAt };
});

/**
 * Cancel a scheduled notification
 * Called when user skips the rest timer or navigates away
 */
exports.cancelRestNotification = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const { notificationId } = data;

    if (!okRestId(notificationId, context.auth.uid)) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing notificationId');
    }

    // Delete the scheduled notification
    await db.collection('scheduled_notifications').doc(notificationId).delete();

    return { success: true };
});

/**
 * Scheduled function that runs every minute to send due notifications
 * This is the core of the iOS background notification system
 */
exports.sendDueNotifications = functions.runWith({ secrets: [vapidPrivateKey] }).pubsub
    .schedule('every 1 minutes')
    .onRun(async (context) => {
        ensureVapidConfigured();
        const now = Date.now();

        // Find all notifications that are due
        const dueNotifications = await db.collection('scheduled_notifications')
            .where('status', '==', 'pending')
            .where('sendAt', '<=', now)
            .get();

        if (dueNotifications.empty) {
            console.log('📭 No due notifications');
            return null;
        }

        console.log(`📬 Found ${dueNotifications.size} due notifications`);

        const sendPromises = [];
        const updatePromises = [];

        dueNotifications.forEach((doc) => {
            const notification = doc.data();

            // Prepare the push message payload
            const payload = JSON.stringify({
                title: 'Rest Complete!',
                body: `Time for ${notification.exerciseName}`,
                icon: '/assets/brand/web-192.png',
                badge: '/assets/brand/badge-96.png',
                tag: 'rest-timer',
                data: {
                    type: 'rest-timer',
                    notificationId: doc.id
                }
            });

            // Send the notification using web-push
            sendPromises.push(
                webpush.sendNotification(notification.subscription, payload)
                    .then(() => {
                        console.log(`✅ Sent notification: ${doc.id}`);
                    })
                    .catch((error) => {
                        console.error(`❌ Failed to send notification ${doc.id}:`, describePushError(error));
                        // If subscription is invalid, mark for cleanup
                        if (error.statusCode === 410 || error.statusCode === 404) {
                            console.log(`   Subscription expired or invalid, will clean up`);
                        }
                    })
            );

            // Mark as sent
            updatePromises.push(
                doc.ref.update({ status: 'sent', sentAt: admin.firestore.FieldValue.serverTimestamp() })
            );
        });

        await Promise.all([...sendPromises, ...updatePromises]);

        // Clean up old notifications (older than 1 hour)
        const oneHourAgo = now - (60 * 60 * 1000);
        const oldNotifications = await db.collection('scheduled_notifications')
            .where('sendAt', '<', oneHourAgo)
            .get();

        const deletePromises = [];
        oldNotifications.forEach((doc) => {
            deletePromises.push(doc.ref.delete());
        });
        await Promise.all(deletePromises);

        return null;
    });

/**
 * HTTP endpoint for immediate notification (alternative to scheduled)
 * Can be used for testing or immediate notifications
 */
exports.sendImmediateNotification = functions.runWith({ secrets: [vapidPrivateKey] }).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);
    ensureVapidConfigured();

    const { subscription, title, body } = data;

    if (!okSubscription(subscription)) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing subscription');
    }

    const payload = JSON.stringify({
        title: String(title || 'Big Surf Fit').slice(0, 100),
        body: String(body || 'Notification').slice(0, 300),
        icon: '/assets/brand/web-192.png',
        badge: '/assets/brand/badge-96.png',
        tag: 'bigsurf'
    });

    try {
        await webpush.sendNotification(subscription, payload);
        console.log('✅ Sent immediate notification');
        return { success: true };
    } catch (error) {
        console.error('❌ Failed to send immediate notification:', describePushError(error));
        throw new functions.https.HttpsError('internal', 'Failed to send notification');
    }
});

/**
 * Store push subscription for a user
 * Called when user grants notification permission
 */
exports.savePushSubscription = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const { subscription } = data;
    const userId = context.auth.uid;

    if (!okSubscription(subscription)) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing subscription');
    }

    // Store/update the subscription
    await db.collection('users').doc(userId).collection('push_subscriptions').doc('current').set({
        subscription: subscription,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        platform: 'web'
    });

    console.log(`✅ Saved push subscription for user ${userId}`);

    return { success: true };
});

// ============================================================================
// NATIVE iOS PUSH NOTIFICATIONS (Capacitor/APNs)
// ============================================================================

/**
 * Save device token for native iOS push (APNs)
 * Called from Capacitor app when registering for push
 */
exports.saveDeviceToken = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const { token, platform } = data;
    const userId = context.auth.uid;

    if (!token) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing device token');
    }

    // Store the device token
    await db.collection('users').doc(userId).collection('device_tokens').doc('current').set({
        token: token,
        platform: platform || 'ios',
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    console.log(`✅ Saved device token for user ${userId} (${platform})`);

    return { success: true };
});

/**
 * Schedule a native iOS push notification
 * Uses Firebase Cloud Messaging to send to APNs
 */
exports.scheduleNativeNotification = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const { delaySeconds, exerciseName, notificationId, platform } = data;
    const userId = context.auth.uid;

    if (!okDelay(delaySeconds) || !okRestId(notificationId, userId)) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing required fields');
    }

    // Get the user's device token
    const tokenDoc = await db.collection('users').doc(userId)
        .collection('device_tokens').doc('current').get();

    if (!tokenDoc.exists) {
        throw new functions.https.HttpsError('failed-precondition', 'No device token found');
    }

    const { token } = tokenDoc.data();

    // Calculate when to send
    const sendAt = Date.now() + (delaySeconds * 1000);

    // Store scheduled notification
    await db.collection('scheduled_notifications').doc(notificationId).set({
        userId: userId,
        deviceToken: token,
        platform: platform || 'ios',
        sendAt: sendAt,
        exerciseName: String(exerciseName || 'your next set').slice(0, 100),
        status: 'pending',
        type: 'native',
        createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    console.log(`📅 Scheduled native notification ${notificationId}`);

    return { success: true, notificationId: notificationId, sendAt: sendAt };
});

/**
 * Modified sendDueNotifications to handle both web push and native iOS
 */
exports.sendDueNativeNotifications = functions.pubsub
    .schedule('every 1 minutes')
    .onRun(async (context) => {
        const now = Date.now();

        // Find native notifications that are due
        const dueNotifications = await db.collection('scheduled_notifications')
            .where('status', '==', 'pending')
            .where('type', '==', 'native')
            .where('sendAt', '<=', now)
            .get();

        if (dueNotifications.empty) {
            return null;
        }

        console.log(`📬 Found ${dueNotifications.size} due native notifications`);

        const promises = [];

        dueNotifications.forEach((doc) => {
            const notification = doc.data();

            // Send via Firebase Cloud Messaging (works with APNs)
            const message = {
                token: notification.deviceToken,
                notification: {
                    title: 'Rest Complete! 💪',
                    body: `Time for ${notification.exerciseName}`
                },
                apns: {
                    payload: {
                        aps: {
                            sound: 'default',
                            badge: 1
                        }
                    }
                }
            };

            promises.push(
                admin.messaging().send(message)
                    .then(() => {
                        console.log(`✅ Sent native notification: ${doc.id}`);
                        return doc.ref.update({
                            status: 'sent',
                            sentAt: admin.firestore.FieldValue.serverTimestamp()
                        });
                    })
                    .catch((error) => {
                        console.error(`❌ Failed native notification ${doc.id}:`, error.message);
                        return doc.ref.update({ status: 'failed', error: error.message });
                    })
            );
        });

        await Promise.all(promises);
        return null;
    });

// ============================================================================
// REVERSE GEOCODING (Location City/State lookup)
// ============================================================================

/**
 * Forward geocode an address to get coordinates
 * Uses OpenStreetMap Nominatim API (free, no API key required)
 * Called from client to bypass CORS restrictions
 */
exports.geocodeAddress = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);
    const { query } = data;

    if (!query) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing query');
    }

    return new Promise((resolve, reject) => {
        const url = `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=5&addressdetails=1`;

        const options = {
            headers: {
                'User-Agent': 'BigSurf-Workout-Tracker/1.0 (https://bigsurf.fit)'
            }
        };

        https.get(url, options, (res) => {
            let data = '';

            res.on('data', (chunk) => {
                data += chunk;
            });

            res.on('end', () => {
                try {
                    const results = JSON.parse(data);
                    resolve({ results: results });
                } catch (error) {
                    console.error('❌ Error parsing geocode response:', error);
                    resolve({ results: [] });
                }
            });
        }).on('error', (error) => {
            console.error('❌ Error calling Nominatim:', error);
            resolve({ results: [] });
        });
    });
});

/**
 * Reverse geocode coordinates to get city and state
 * Uses OpenStreetMap Nominatim API (free, no API key required)
 * Called from client to bypass CORS restrictions
 */
exports.reverseGeocode = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);
    // Authentication optional for this read-only endpoint
    const { latitude, longitude } = data;

    if (!latitude || !longitude) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing latitude or longitude');
    }

    return new Promise((resolve, reject) => {
        const url = `https://nominatim.openstreetmap.org/reverse?format=json&lat=${Number(latitude).toFixed(2)}&lon=${Number(longitude).toFixed(2)}&zoom=10`;

        const options = {
            headers: {
                'User-Agent': 'BigSurf-Workout-Tracker/1.0 (https://bigsurf.fit)'
            }
        };

        https.get(url, options, (res) => {
            let data = '';

            res.on('data', (chunk) => {
                data += chunk;
            });

            res.on('end', () => {
                try {
                    const json = JSON.parse(data);
                    const address = json.address || {};

                    // Extract city (try multiple fields)
                    const city = address.city || address.town || address.village ||
                                 address.municipality || address.suburb || null;

                    // Extract state
                    const state = address.state || address.region || null;

                    resolve({
                        city: city,
                        state: state,
                        formatted: city && state ? `${city}, ${state}` : (city || state || null)
                    });
                } catch (error) {
                    console.error('❌ Error parsing geocode response:', error);
                    resolve({ city: null, state: null, formatted: null });
                }
            });
        }).on('error', (error) => {
            console.error('❌ Error calling Nominatim:', error);
            resolve({ city: null, state: null, formatted: null });
        });
    });
});

// ============================================================================
// WITHINGS API INTEGRATION (Body Weight Sync)
// ============================================================================

/**
 * Helper: make an HTTPS POST request with form-encoded body.
 */
function httpsPost(hostname, path, params) {
    return new Promise((resolve, reject) => {
        const postData = new URLSearchParams(params).toString();
        const options = {
            hostname,
            port: 443,
            path,
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                'Content-Length': Buffer.byteLength(postData),
            },
        };

        const req = https.request(options, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                try {
                    resolve(JSON.parse(data));
                } catch (e) {
                    reject(new Error('Failed to parse Withings response: ' + data));
                }
            });
        });
        req.on('error', reject);
        req.write(postData);
        req.end();
    });
}

/**
 * Generate the Withings OAuth authorization URL.
 * Frontend calls this, then redirects the user to the returned URL.
 */
exports.withingsGetAuthUrl = functions.runWith({ secrets: [withingsClientId] })
    .https.onCall(async (data, context) => {
        if (!context.auth) {
            throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
        }
        await requireIn(context);

        const { callbackUrl } = data;
        if (!callbackUrl) {
            throw new functions.https.HttpsError('invalid-argument', 'Missing callbackUrl');
        }

        const clientId = withingsClientId.value().trim();
        const state = context.auth.uid; // Use UID as state for verification

        const params = new URLSearchParams({
            response_type: 'code',
            client_id: clientId,
            redirect_uri: callbackUrl,
            scope: 'user.metrics',
            state: state,
        });

        const url = `https://account.withings.com/oauth2_user/authorize2?${params.toString()}`;
        return { url };
    });

/**
 * Exchange the OAuth authorization code for access/refresh tokens.
 * Called by frontend after Withings redirects back with a code.
 */
exports.withingsExchangeToken = functions.runWith({ secrets: [withingsClientId, withingsClientSecret] })
    .https.onCall(async (data, context) => {
        if (!context.auth) {
            throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
        }
        await requireIn(context);

        const { code, callbackUrl } = data;
        if (!code || !callbackUrl) {
            throw new functions.https.HttpsError('invalid-argument', 'Missing code or callbackUrl');
        }

        const clientId = withingsClientId.value().trim().trim();
        const clientSecret = withingsClientSecret.value().trim().trim();
        const userId = context.auth.uid;

        console.log(`🔑 Client ID: length=${clientId.length}, ends=${clientId.slice(-4)}`);
        console.log(`🔗 Redirect URI: ${callbackUrl}`);

        try {
            const result = await httpsPost('wbsapi.withings.net', '/v2/oauth2', {
                action: 'requesttoken',
                grant_type: 'authorization_code',
                client_id: clientId,
                client_secret: clientSecret,
                code: code,
                redirect_uri: callbackUrl,
            });

            if (result.status !== 0) {
                console.error('❌ Withings token exchange failed:', result);
                throw new functions.https.HttpsError('internal', `Withings error: ${result.error || result.status}`);
            }

            const tokens = result.body;

            // Store tokens securely in Firestore
            await db.collection('users').doc(userId).collection('integrations').doc('withings').set({
                accessToken: tokens.access_token,
                refreshToken: tokens.refresh_token,
                expiresAt: Date.now() + (tokens.expires_in * 1000),
                withingsUserId: tokens.userid,
                scope: tokens.scope,
                connectedAt: admin.firestore.FieldValue.serverTimestamp(),
                lastSync: null,
            });

            console.log(`✅ Withings connected for user ${userId}`);
            return { success: true, withingsUserId: tokens.userid };
        } catch (error) {
            if (error instanceof functions.https.HttpsError) throw error;
            console.error('❌ Withings token exchange error:', error);
            throw new functions.https.HttpsError('internal', 'Token exchange failed');
        }
    });

/**
 * Refresh an expired Withings access token.
 */
async function refreshWithingsToken(userId) {
    const clientId = withingsClientId.value().trim();
    const clientSecret = withingsClientSecret.value().trim();

    const integrationDoc = await db.collection('users').doc(userId)
        .collection('integrations').doc('withings').get();

    if (!integrationDoc.exists) {
        throw new Error('Withings not connected');
    }

    const { refreshToken } = integrationDoc.data();

    const result = await httpsPost('wbsapi.withings.net', '/v2/oauth2', {
        action: 'requesttoken',
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
    });

    if (result.status !== 0) {
        // Token is invalid — user needs to re-authorize
        await db.collection('users').doc(userId)
            .collection('integrations').doc('withings')
            .update({ status: 'expired' });
        throw new Error('Withings refresh token expired — re-authorization needed');
    }

    const tokens = result.body;

    await db.collection('users').doc(userId)
        .collection('integrations').doc('withings')
        .update({
            accessToken: tokens.access_token,
            refreshToken: tokens.refresh_token,
            expiresAt: Date.now() + (tokens.expires_in * 1000),
        });

    return tokens.access_token;
}

/**
 * Fetch weight measurements from Withings and store in Firestore.
 * Called by frontend or scheduled function.
 */
exports.withingsSyncWeight = functions.runWith({ secrets: [withingsClientId, withingsClientSecret] })
    .https.onCall(async (data, context) => {
        if (!context.auth) {
            throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
        }
        await requireIn(context);

        const userId = context.auth.uid;

        try {
            // Get stored tokens
            const integrationDoc = await db.collection('users').doc(userId)
                .collection('integrations').doc('withings').get();

            if (!integrationDoc.exists) {
                throw new functions.https.HttpsError('failed-precondition', 'Withings not connected');
            }

            let { accessToken, expiresAt } = integrationDoc.data();

            // Refresh token if expired
            if (Date.now() >= expiresAt) {
                accessToken = await refreshWithingsToken(userId);
            }

            // Fetch measurements from Withings
            // meastypes: 1=weight(kg), 6=body fat(%), 8=fat mass(kg),
            //            76=muscle mass(kg), 77=hydration(kg), 88=bone mass(kg)
            // Height (type 4) is pulled separately below with no date filter —
            // users typically set height once during initial device setup, often
            // years before the 30-day sync window.
            const sinceDays = (data && data.days) || 30;
            const startDate = Math.floor((Date.now() - sinceDays * 86400000) / 1000);

            const result = await httpsPost('wbsapi.withings.net', '/measure', {
                action: 'getmeas',
                access_token: accessToken,
                meastypes: '1,6,8,76,77,88',
                category: '1', // Real measurements only (not goals)
                startdate: startDate.toString(),
                enddate: Math.floor(Date.now() / 1000).toString(),
            });

            // Separate unbounded request for height so we capture profile values
            // set at device setup years ago.
            let latestHeightCm = null;
            let latestHeightTs = 0;
            try {
                const heightResult = await httpsPost('wbsapi.withings.net', '/measure', {
                    action: 'getmeas',
                    access_token: accessToken,
                    meastypes: '4',
                    category: '1',
                });
                if (heightResult.status === 0) {
                    const groups = heightResult.body?.measuregrps || [];
                    for (const group of groups) {
                        for (const measure of group.measures) {
                            if (measure.type !== 4) continue;
                            const value = measure.value * Math.pow(10, measure.unit);
                            const cm = Math.round(value * 100 * 10) / 10;
                            if (cm > 0 && group.date > latestHeightTs) {
                                latestHeightCm = cm;
                                latestHeightTs = group.date;
                            }
                        }
                    }
                } else {
                    console.warn('Withings height lookup returned status', heightResult.status);
                }
            } catch (e) {
                console.warn('Withings height lookup failed:', e.message);
            }

            if (result.status !== 0) {
                if (result.status === 401) {
                    // Token expired during request — try refresh
                    accessToken = await refreshWithingsToken(userId);
                    // Retry not implemented here — user can sync again
                }
                throw new functions.https.HttpsError('internal', `Withings API error: status ${result.status}`);
            }

            const measureGroups = result.body?.measuregrps || [];
            let saved = 0;

            for (const group of measureGroups) {
                const date = new Date(group.date * 1000);
                const dateStr = date.toISOString().split('T')[0];
                const timestamp = date.toISOString();

                let weight = null;
                let bodyFat = null;
                let fatMassKg = null;
                let muscleMassKg = null;
                let hydrationKg = null;
                let boneMassKg = null;

                for (const measure of group.measures) {
                    const value = measure.value * Math.pow(10, measure.unit);
                    if (measure.type === 1)  weight = Math.round(value * 100) / 100; // kg
                    if (measure.type === 6)  bodyFat = Math.round(value * 10) / 10; // %
                    if (measure.type === 8)  fatMassKg = Math.round(value * 100) / 100; // kg
                    if (measure.type === 76) muscleMassKg = Math.round(value * 100) / 100; // kg
                    if (measure.type === 77) hydrationKg = Math.round(value * 100) / 100; // kg
                    if (measure.type === 88) boneMassKg = Math.round(value * 100) / 100; // kg
                    // Height (type 4) captured by the separate unbounded request above.
                }

                if (weight) {
                    const docId = `withings_${dateStr}_${group.grpid}`;
                    await db.collection('users').doc(userId).collection('measurements').doc(docId).set({
                        date: dateStr,
                        weight: weight,
                        unit: 'kg', // Withings always returns kg
                        bodyFat: bodyFat,
                        fatMass: fatMassKg,
                        muscleMass: muscleMassKg,
                        hydration: hydrationKg,
                        boneMass: boneMassKg,
                        notes: 'Withings',
                        measurements: null,
                        timestamp: timestamp,
                        source: 'withings',
                        withingsGrpId: group.grpid,
                    }, { merge: true }); // merge to avoid overwriting edits
                    saved++;
                }
            }

            // Write height to preferences/settings only if the user hasn't set
            // one themselves — avoids stomping on a manually-entered value.
            if (latestHeightCm != null) {
                const settingsRef = db.collection('users').doc(userId)
                    .collection('preferences').doc('settings');
                const settingsSnap = await settingsRef.get();
                const existing = settingsSnap.exists ? settingsSnap.data() : {};
                if (existing.profileHeightCm == null) {
                    await settingsRef.set(
                        { profileHeightCm: latestHeightCm },
                        { merge: true }
                    );
                }
            }

            // Update last sync time
            await db.collection('users').doc(userId)
                .collection('integrations').doc('withings')
                .update({ lastSync: admin.firestore.FieldValue.serverTimestamp() });

            console.log(`✅ Synced ${saved} Withings measurements for user ${userId}`);
            return { success: true, synced: saved };
        } catch (error) {
            if (error instanceof functions.https.HttpsError) throw error;
            console.error('❌ Withings sync error:', error);
            throw new functions.https.HttpsError('internal', error.message || 'Sync failed');
        }
    });

/**
 * Check Withings connection status for a user.
 */
exports.withingsStatus = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const userId = context.auth.uid;
    const doc = await db.collection('users').doc(userId)
        .collection('integrations').doc('withings').get();

    if (!doc.exists) {
        return { connected: false };
    }

    const { connectedAt, lastSync, status, expiresAt } = doc.data();
    return {
        connected: status !== 'expired',
        expired: status === 'expired',
        connectedAt: connectedAt?.toDate?.()?.toISOString() || null,
        lastSync: lastSync?.toDate?.()?.toISOString() || null,
        tokenExpired: Date.now() >= expiresAt,
    };
});

/**
 * Disconnect Withings integration — removes stored tokens.
 */
exports.withingsDisconnect = functions.https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const userId = context.auth.uid;
    await db.collection('users').doc(userId)
        .collection('integrations').doc('withings').delete();

    console.log(`✅ Withings disconnected for user ${userId}`);
    return { success: true };
});

/**
 * Test endpoint: verify Withings secrets are configured correctly.
 * Does NOT expose the secret values — just confirms they're set.
 */
exports.withingsTestConfig = functions.runWith({ secrets: [withingsClientId, withingsClientSecret] })
    .https.onCall(async (data, context) => {
        if (!context.auth) {
            throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
        }
        await requireIn(context);
        const hasClientId = !!withingsClientId.value().trim();
        const hasClientSecret = !!withingsClientSecret.value().trim();
        const clientIdPrefix = hasClientId ? withingsClientId.value().trim().substring(0, 6) + '...' : 'NOT SET';

        return {
            configured: hasClientId && hasClientSecret,
            clientIdPrefix,
            hasClientSecret,
        };
    });

// ============================================================================
// AI TRAINING COACH (Phase 17 — Claude API integration)
// ============================================================================


const WORKOUT_BUILDER_PROMPT = `You are an expert strength and conditioning coach. You build workout templates for the Big Surf workout tracker app.

You will be given the user's exercise library and training history. Generate a workout template as a JSON object.

RULES:
- Prefer exercises from the user's library when they match the focus. Use the exact name from their library.
- Ground weight suggestions in the user's recent numbers from the training context. If history shows their last bench press at 145 lbs × 8, prescribe 145 — not a generic 135. If no history exists for that lift, use 0.
- You may suggest exercises NOT in the library if they fill a gap. For any exercise not in the user's library, add an "alternatives" array with 2 substitutions the user could do instead (prefer ones from their library).
- Exercises from the user's library should NOT have an "alternatives" field.
- Each exercise needs: name, bodyPart, equipmentType, sets (number), reps (number), weight (number in user's unit or 0 if unknown).
- Order exercises: compound movements first, isolation last.
- Total exercises: 5-8 per workout.
- Include a mix of compound and isolation work appropriate for the focus.

RESPOND WITH ONLY VALID JSON matching this schema — no markdown, no explanation, no code fences:
{
  "name": "Workout Name",
  "category": "push|pull|legs|cardio|other",
  "exercises": [
    {
      "name": "Exercise Name",
      "bodyPart": "Chest|Back|Legs|Shoulders|Arms|Core",
      "equipmentType": "Machine|Dumbbell|Barbell|Cable|Bodyweight",
      "sets": 4,
      "reps": 10,
      "weight": 135,
      "fromLibrary": true
    },
    {
      "name": "New Exercise",
      "bodyPart": "Chest",
      "equipmentType": "Cable",
      "sets": 3,
      "reps": 12,
      "weight": 0,
      "fromLibrary": false,
      "alternatives": ["Library Exercise A", "Library Exercise B"]
    }
  ]
}`;

/**
 * AI Coach — on-demand training analysis using Claude API.
 * Rate limited to 1 call per 24 hours per user.
 *
 * Request data:
 * - question: string — the user's question
 * - context: string — compact training summary built client-side
 */



/**
 * One streamed Anthropic round: emits visible text deltas via `send`, and
 * reconstructs the FULL content-block list (text, thinking + signature,
 * redacted_thinking, tool_use with parsed input) so tool loops can pass the
 * assistant turn back verbatim — required when extended thinking is on.
 */
async function anthropicStreamRound(apiKey, requestBody, send, emittedTextBefore) {
    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: requestHeaders(apiKey, requestBody),
        body: JSON.stringify(requestBody),
    });
    if (!upstream.ok) {
        const errBody = await upstream.text().catch(() => '');
        throw new Error(`Claude API ${upstream.status}: ${errBody.slice(0, 300)}`);
    }

    const open = {};   // index → in-progress block
    const blocks = []; // finalized, in index order
    let stopReason = null;
    const usage = { inputTokens: 0, outputTokens: 0 };
    let billed = {}; // the whole count, cache included, for what it cost
    let emittedText = false;
    let buffer = '';
    const decoder = new TextDecoder();

    for await (const chunk of upstream.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let sep;
        while ((sep = buffer.indexOf('\n\n')) !== -1) {
            const rawEvent = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            const dataLine = rawEvent.split('\n').find(l => l.startsWith('data:'));
            if (!dataLine) continue;
            let ev;
            try { ev = JSON.parse(dataLine.slice(5).trim()); } catch { continue; }

            if (ev.type === 'message_start') {
                usage.inputTokens = ev.message?.usage?.input_tokens || 0;
                billed = { ...ev.message?.usage };
            } else if (ev.type === 'content_block_start') {
                const cb = ev.content_block || {};
                if (cb.type === 'text') open[ev.index] = { ...cb, text: '' };
                else if (cb.type === 'thinking') { open[ev.index] = { ...cb, thinking: '', signature: '' }; send({ type: 'status', text: 'Thinking…' }); }
                else if (cb.type === 'redacted_thinking') open[ev.index] = { ...cb };
                else if (cb.type === 'tool_use') open[ev.index] = { ...cb, _json: '' };
                else open[ev.index] = { ...cb };
            } else if (ev.type === 'content_block_delta') {
                const blk = open[ev.index];
                if (!blk) continue;
                if (ev.delta?.type === 'text_delta') {
                    // Separate this round's text from a previous round's with a
                    // blank line so the client's accumulated bubble reads clean.
                    if (!emittedText && emittedTextBefore) send({ type: 'delta', text: '\n\n' });
                    emittedText = true;
                    blk.text += ev.delta.text;
                    send({ type: 'delta', text: ev.delta.text });
                } else if (ev.delta?.type === 'thinking_delta') {
                    blk.thinking += ev.delta.thinking || '';
                } else if (ev.delta?.type === 'signature_delta') {
                    blk.signature = ev.delta.signature || '';
                } else if (ev.delta?.type === 'input_json_delta') {
                    blk._json += ev.delta.partial_json || '';
                }
            } else if (ev.type === 'content_block_stop') {
                const blk = open[ev.index];
                if (!blk) continue;
                if (blk.type === 'tool_use') {
                    try { blk.input = JSON.parse(blk._json || '{}'); } catch { blk.input = {}; }
                    delete blk._json;
                }
                blocks[ev.index] = blk;
                delete open[ev.index];
            } else if (ev.type === 'message_delta') {
                stopReason = ev.delta?.stop_reason || stopReason;
                if (ev.usage?.output_tokens) {
                    usage.outputTokens = ev.usage.output_tokens;
                    billed.output_tokens = ev.usage.output_tokens;
                }
            } else if (ev.type === 'error') {
                throw new Error(`Claude stream error: ${JSON.stringify(ev).slice(0, 300)}`);
            }
        }
    }

    return { blocks: blocks.filter(Boolean), stopReason, usage, billed, emittedText };
}


exports.getTrainingRecommendation = functions.runWith({
    secrets: [anthropicApiKey],
    // 120s (up from 60): the coach thinks before it answers and the
    // callable buffers the full response, so give it room before the timeout.
    timeoutSeconds: 120,
    memory: '256MB',
    // Hard concurrency ceiling — caps worst-case API burn even if the
    // per-user limiter is somehow bypassed.
    maxInstances: 2,
}).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const userId = context.auth.uid;
    const { question, context: trainingContext, messages: clientMessages } = data;

    // Accept either:
    //   - clientMessages: [{role:'user'|'assistant', content:string}, …] (new path)
    //   - question + trainingContext (legacy single-turn path)
    // We use whichever is provided; messages wins when both exist.
    const hasThread = Array.isArray(clientMessages) && clientMessages.length > 0;
    if (!hasThread && !question) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing question or messages');
    }
    if (tooBig(data)) throw tooLong();

    // Spend protection: 10 coach questions per user per day (admin exempt)
    await requireCoachYes(userId);
    await enforceAiDailyLimit(userId, 'coach', 10);
    const budget = await budgetFor(userId);

    try {
        const apiKey = anthropicApiKey.value();
        if (!apiKey) {
            throw new functions.https.HttpsError(
                'failed-precondition',
                'ANTHROPIC_API_KEY not configured. Run: firebase functions:secrets:set ANTHROPIC_API_KEY'
            );
        }

        // Call Claude API via HTTPS (no SDK dependency needed).
        // Build the message thread. When the client sends a multi-turn
        // conversation we forward it verbatim — Claude needs the prior
        // turns so it doesn't switch topics between sends. Otherwise we
        // fall back to the legacy single-turn shape.
        const apiMessages = hasThread
            ? cleanMessages(clientMessages)
            : [{
                role: 'user',
                content: `Here is my training data:\n\n${trainingContext || 'No data provided.'}\n\nUser question: ${question}\n\nGround your answer in the specific numbers and exercises above. If the data doesn't support a recommendation, say so.`,
            }];

        const requestBody = JSON.stringify({
            ...coachSettings('medium'),
            // 16k (up from 12k): thinking tokens count against max_tokens, and
            // the reasoning can eat into the budget — give the
            // visible answer room so deep analyses don't truncate.
            max_tokens: 16000,
            // Prompt caching: the system prompt + the first user turn (which
            // carries the big training-context block) are identical across the
            // turns of a conversation — cache them so multi-turn chats get
            // cheaper and faster time-to-first-token.
            // NO_ACTIONS_NOTE: this buffered path has no tools. Without this
            // line, a user asking "update my workout" gets a confident text
            // reply claiming the change was saved when nothing happened.
            system: [{ type: 'text', text: TRAINING_SCIENCE_PROMPT + NO_ACTIONS_NOTE, cache_control: { type: 'ephemeral' } }],
            messages: withPromptCaching(apiMessages),
        });

        const response = await new Promise((resolve, reject) => {
            const req = https.request({
                hostname: 'api.anthropic.com',
                path: '/v1/messages',
                method: 'POST',
                headers: {
                    ...requestHeaders(apiKey, coachSettings('medium')),
                    'Content-Length': Buffer.byteLength(requestBody),
                },
            }, (res) => {
                let body = '';
                res.on('data', chunk => { body += chunk; });
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(body);
                        if (res.statusCode === 200) {
                            resolve(parsed);
                        } else {
                            console.error('❌ Claude API error:', res.statusCode, parsed.error?.type || '');
                            reject(new Error(`Claude API error: ${res.statusCode}`));
                        }
                    } catch (e) {
                        reject(new Error('Failed to parse Claude API response'));
                    }
                });
            });
            req.on('error', reject);
            req.write(requestBody);
            req.end();
        });

        budget.add(response.model, response.usage);

        // Find the text block. With adaptive thinking, content[0] may be a
        // thinking block — we want the user-visible text, not the reasoning.
        const recommendation = response.content?.find(b => b.type === 'text')?.text
            || 'No recommendation generated.';

        // (The old coachRateLimit timestamp write lived here — superseded by
        // enforceAiDailyLimit, removed.)

        // Save coach response to history
        await db.collection('users').doc(userId)
            .collection('coachHistory').add({
                question,
                response: recommendation,
                timestamp: new Date().toISOString(),
                usage: {
                    inputTokens: response.usage?.input_tokens || 0,
                    outputTokens: response.usage?.output_tokens || 0,
                },
            });

        console.log(`✅ AI Coach response for user ${userId} (${response.usage?.input_tokens || 0} in, ${response.usage?.output_tokens || 0} out)`);

        return { recommendation };
    } catch (error) {
        if (error instanceof functions.https.HttpsError) throw error;
        console.error('❌ AI Coach error:', error);
        throw new functions.https.HttpsError('internal', 'Failed to get training recommendation');
    } finally {
        await budget.settle();
    }
});

/**
 * Streaming coach chat — 2nd-gen HTTPS function (v1 callables buffer the whole
 * response; this streams the first words in ~2s instead of a 60-120s spinner).
 *
 * Request: POST, `Authorization: Bearer <idToken>`, body
 * `{ messages: [{role, content}], question?: string }` — the same thread shape
 * the callable accepts; `question` is only used for the history doc.
 *
 * Response: SSE. Event protocol (the substrate for later tool events):
 *   {"type":"status","text":"Thinking…"}   — model is in a thinking block
 *   {"type":"delta","text":"…"}            — visible text delta
 *   {"type":"done","fullText":"…","usage":{…}} — terminal success
 *   {"type":"error","message":"…"}         — terminal error
 *
 * getTrainingRecommendation stays deployed unchanged as the fallback path —
 * prod has no build step, so cached clients keep calling it for a while.
 */
exports.coachChatStream = onRequest({
    secrets: [anthropicApiKey],
    timeoutSeconds: 540, // a whole plan, sent back once or twice by the check, takes minutes
    memory: '512MiB',
    maxInstances: 2,
    cors: true,
    invoker: 'public', // auth is enforced in-handler via the bearer ID token
}, async (req, res) => {
    if (req.method !== 'POST') {
        res.status(405).json({ error: 'POST only' });
        return;
    }

    // Manual auth — no callable context here.
    const authHeader = req.headers.authorization || '';
    const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    let userId;
    try {
        if (!idToken) throw new Error('missing token');
        userId = (await admin.auth().verifyIdToken(idToken)).uid;
    } catch (e) {
        res.status(401).json({ error: 'unauthenticated' });
        return;
    }

    if (!await isIn(db, userId, ADMIN_UID)) {
        res.status(403).json({ error: 'not-in' });
        return;
    }
    if (!await saidYesToCoach(db.collection('users').doc(userId))) {
        res.status(403).json({ error: 'coach-off', message: COACH_OFF });
        return;
    }

    if (tooBig(req.body)) {
        res.status(400).json({ error: 'invalid-argument', message: 'Too long' });
        return;
    }

    const isLive = req.body?.mode === 'live';
    // Talking about a plan on the screen (plan-talk.js): its own instructions and one tool.
    // With `running` it's the plan they're already on, and the trainer only offers (own-plan-talk.js).
    const isPlan = req.body?.mode === 'plan';
    const [talkAbout, asSent] = req.body?.talk?.running ? [ownPlanTalk, asOffered] : [planTalk, asItIs];
    try {
        // Live mode gets its own generous cap (cheap model, short answers — a
        // set-by-set conversation is many small turns).
        if (isLive) await enforceAiDailyLimit(userId, 'coachLive', 30);
        else if (isPlan) await enforceAiDailyLimit(userId, 'coachPlan', 40); // short answers, a few in a row
        else await enforceAiDailyLimit(userId, 'coach', 10);
    } catch (e) {
        res.status(429).json({ error: 'resource-exhausted', message: 'Daily coach limit reached — try again tomorrow.' });
        return;
    }

    const { messages, question, threadId: rawThreadId, unit: rawUnit, today: rawToday } = req.body || {};
    const apiMessages = cleanMessages(messages);
    if (apiMessages.length === 0) {
        res.status(400).json({ error: 'invalid-argument', message: 'Missing messages' });
        return;
    }
    // Thread id (client-generated) → one coachHistory doc per conversation,
    // updated as it grows, so past sessions can be reopened AND continued.
    const threadId = typeof rawThreadId === 'string' && /^[\w-]{6,64}$/.test(rawThreadId)
        ? rawThreadId : null;

    let budget;
    try {
        budget = await budgetFor(userId);
    } catch (e) {
        res.status(429).json({ error: 'resource-exhausted', until: e.details?.until || 'day', message: 'Coach limit reached.' });
        return;
    }

    // SSE from here on out.
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
    });
    const send = (ev) => { res.write(`data: ${JSON.stringify(ev)}\n\n`); };
    // AP-20a — filled in as the turn runs, written once at the end.
    const traceState = {
        userId, threadId: threadId || (isLive || isPlan ? `${req.body.mode}_${Date.now()}` : null),
        mode: isLive || isPlan ? req.body.mode : 'chat', route: null, model: null,
        messages: apiMessages, question: question || '',
        toolCalls: [], rounds: 0, stopReason: null, usage: {}, startedAt: Date.now(),
    };

    try {
        const apiKey = anthropicApiKey.value();
        if (!apiKey) throw new Error('ANTHROPIC_API_KEY not configured');

        // Coach memory — durable facts injected into every call (cap 30).
        let memoryBlock = '';
        let facts = [];
        try {
            const memSnap = await db.collection('users').doc(userId)
                .collection('preferences').doc('coachMemory').get();
            facts = memSnap.exists ? (memSnap.data().facts || []) : [];
            memoryBlock = memoryBlockFor(facts);
        } catch (e) {
            console.error('coach memory load failed (continuing without):', e);
        }

        // AP-15b/c — tools return weights in the user's display unit and know
        // the user's local date. Current clients send both; older cached
        // clients don't, so fall back to the settings doc (unit) and the
        // server's UTC date (today).
        let unit = rawUnit === 'kg' || rawUnit === 'lbs' ? rawUnit : null;
        if (!unit) {
            try {
                const sSnap = await db.collection('users').doc(userId).collection('preferences').doc('settings').get();
                unit = sSnap.exists && sSnap.data().weightUnit === 'kg' ? 'kg' : 'lbs';
            } catch (e) {
                unit = 'lbs';
            }
        }
        const today = typeof rawToday === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawToday) ? rawToday : null;
        const now = today || new Date().toISOString().slice(0, 10);
        const talk = isPlan ? talkAbout(await loadPlanData(db.collection('users').doc(userId), { today: now }), req.body.talk, { today: now, memoryBlock }) : null;
        if (isPlan && !talk) {
            send({ type: 'error', message: 'Your coach couldn’t see the plan. Go back and open it again.' });
            res.end();
            return;
        }
        const executors = talk ? talk.executors : makeToolExecutors({ db, userId, source: isLive ? 'live' : 'chat', unit, today });
        // Runs beside the answer, so it adds no wait (coach-memory.js).
        const noticing = !isLive && mightBeLasting(question) ? noticeLasting(apiKey, { said: question, facts }) : null;
        traceState.route = talk ? { tier: 'plan', reason: 'talking about a plan' } : routeCoachTurn({ question, isLive });
        // Mode knobs (coach-prompts.js): the coach tab gets the flagship +
        // deep thinking; live mode trades depth for time-to-first-token; an
        // AP-19 fact lookup skips the flagship.
        const modeRequest = talk ? talk.request : buildModeRequest({ isLive, route: traceState.route, memoryBlock });
        const turnMessages = talk ? talk.messagesFor(apiMessages) : withPromptCaching(apiMessages);
        if (talk) traceState.messages = turnMessages;
        traceState.model = modeRequest.model;

        // Tool loop (coach-loop.js — shared with the AP-20 eval runner): call
        // the model; when it stops for tool_use, run the tools server-side
        // (Admin SDK, scoped to this user), append the results, call again —
        // streaming text deltas the whole way. Capped at 12 rounds (a program
        // build chains list_templates + several creates + set_week_plan +
        // create_program + log_advice); the whole loop is ONE 'coach' unit.
        // The stream says what the saved answer says: plain words (coach-words.js).
        const say = plainStream(send, { said: question });
        const { fullText, usage, actionCards } = await runCoachToolLoop({
            callRound: async (body, emittedBefore) => {
                budget.check();
                const round = await anthropicStreamRound(apiKey, { ...body, stream: true }, say, emittedBefore);
                budget.add(body.model, round.billed);
                return round;
            },
            modeRequest,
            messages: turnMessages,
            executors,
            send: say,
            said: question,
            trace: traceState,
            ...(talk ? { maxRounds: TALK_ROUNDS } : {}),
        });
        say.flush();

        // TP-6 j — a coach write happened through the Admin SDK, so the app's
        // cached workouts / plan don't know. The app listens to this doc and
        // re-reads from the server (the action card does too, but on gym
        // signal that read can fall back to the stale device cache).
        // A talk about a plan changes only what's on their screen.
        if (actionCards.length && !talk) {
            try {
                await db.collection('users').doc(userId).collection('meta').doc('sync')
                    .set({ serverWriteAt: new Date().toISOString(), serverWriteBy: 'coach' }, { merge: true });
            } catch (e) { console.error('❌ sync stamp failed (non-fatal):', e); }
        }

        // What they said that will still matter next month — unless the coach
        // already noted something itself this turn.
        if (noticing && !(traceState.toolCalls || []).some(c => c.name === 'remember_fact')) {
            const added = await saveLasting(db.collection('users').doc(userId), await noticing);
            if (added.length) send({ type: 'remembered', notes: added });
        }

        // History — same doc shape the callable writes.
        // Live threads are ephemeral session talk — not saved to coachHistory. Nor is a talk about a plan.
        await writeCoachTrace({ ...traceState, usage, responseText: fullText });
        if (isLive || talk) {
            console.log(`✅ ${talk ? 'Plan talk' : 'Live coach'} for ${userId} (${usage.inputTokens} in, ${usage.outputTokens} out)`);
            send({ type: 'done', fullText: talk ? asSent(fullText, traceState.toolCalls || [], actionCards) : fullText, usage });
            res.end();
            return;
        }

        const lastUserMsg = [...apiMessages].reverse().find(m => m.role === 'user');
        // Thread title = the conversation's FIRST question (context prefix
        // stripped), stable across turns. Titling by the latest question made
        // one conversation morph names in the history list — reading as
        // several different chats.
        const firstUserMsg = apiMessages.find(m => m.role === 'user');
        const firstText = typeof firstUserMsg?.content === 'string' ? firstUserMsg.content : '';
        const qMarker = '\nQuestion: ';
        const qIdx = firstText.indexOf(qMarker);
        const threadTitle = (qIdx !== -1 ? firstText.slice(qIdx + qMarker.length) : firstText).slice(0, 200);
        const historyDoc = {
            question: question || (typeof lastUserMsg?.content === 'string' ? lastUserMsg.content : ''),
            response: fullText,
            timestamp: new Date().toISOString(),
            usage,
            ...(actionCards.length ? { actions: actionCards } : {}),
        };
        if (threadId) {
            // Full-thread doc (one per conversation, grows turn by turn) so a
            // past session can be reopened WITH its context and continued.
            const thread = apiMessages
                .filter(m => typeof m.content === 'string' && m.content)
                .map(m => ({ role: m.role, content: m.content }));
            thread.push({ role: 'assistant', content: fullText });
            await db.collection('users').doc(userId).collection('coachHistory')
                .doc(threadId).set({ ...historyDoc, question: threadTitle || historyDoc.question, threadId, messages: thread });
        } else {
            await db.collection('users').doc(userId).collection('coachHistory').add(historyDoc);
        }

        console.log(`✅ Coach stream for ${userId} (${usage.inputTokens || 0} in, ${usage.outputTokens || 0} out)`);
        send({ type: 'done', fullText, usage });
        res.end();
    } catch (error) {
        console.error('❌ coachChatStream error:', error);
        await writeCoachTrace({ ...traceState, error: error?.message || String(error) });
        // Kevin's own limit at Anthropic ran out: "try again" won't help until the 1st.
        send({ type: 'error', message: 'Coach is unavailable right now — try again.', ...(isConsoleLimit(error?.message) ? { until: 'month' } : {}) });
        res.end();
    } finally {
        await budget.settle();
    }
});

/** One small call about what they typed. A failure means nothing is noted, never a failed chat. */
async function noticeLasting(apiKey, { said, facts }) {
    try {
        const upstream = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
            body: JSON.stringify(buildMemoryRequest({ said, facts })),
            signal: AbortSignal.timeout(20000),
        });
        if (!upstream.ok) { console.error('❌ coach memory call failed:', upstream.status); return { add: [], forget: [] }; }
        return readMemoryReply(await upstream.json(), { said, facts });
    } catch (e) {
        console.error('❌ coach memory call failed:', e?.message || e);
        return { add: [], forget: [] };
    }
}

/** @returns {Promise<string[]>} the notes that were added */
async function saveLasting(userRef, found) {
    if (!found.add.length) return [];
    const ref = userRef.collection('preferences').doc('coachMemory');
    try {
        return await db.runTransaction(async (tx) => {
            const snap = await tx.get(ref);
            const facts = snap.exists ? (snap.data().facts || []) : [];
            const next = nextFacts(facts, found, { nowIso: new Date().toISOString() });
            tx.set(ref, { facts: next }, { merge: true });
            return next.filter(f => f.source === 'chat-auto' && !facts.some(o => o.id === f.id)).map(f => f.text);
        });
    } catch (e) {
        console.error('❌ coach memory save failed:', e);
        return [];
    }
}

/**
 * AP-20a — one trace per coach turn in the top-level `coachTraces`
 * collection (outside users/{uid}, whose owner-read rule would expose it;
 * Firestore rules make it admin-read only). Best effort: a trace failure
 * never fails the turn.
 */
async function writeCoachTrace(state) {
    try {
        await db.collection('coachTraces').add(buildTraceDoc({
            ...state,
            latencyMs: Date.now() - state.startedAt,
        }));
    } catch (e) {
        console.error('coach trace write failed (continuing):', e.message);
    }
}

// Machine photo ID (Phase 8) — strict-JSON identification prompt.
const MACHINE_ID_PROMPT = `You identify gym equipment from a single photo for a workout tracker app.

Return ONLY a JSON object (no markdown fences, no prose):
{
  "brand": string|null,          // visible manufacturer, e.g. "Hammer Strength", "Life Fitness" — null if not visible/known
  "name": string,                // what the machine IS, e.g. "Iso-Lateral Chest Press", "Seated Leg Curl"
  "machineFunction": string,     // short movement description, e.g. "chest press"
  "equipmentType": string,       // one of: Machine, Cable, Free Weight, Bodyweight, Cardio, Other
  "confidence": number,          // 0-1 — how sure you are of brand+name together
  "exercises": string[],         // up to 6 exercise names doable on it, most common first
  "notes": string|null,          // anything useful: plate-loaded vs selectorized, unusual setup
  "altGuess": {"brand": string|null, "name": string}|null  // second-best interpretation when confidence < 0.7
}

Rules: identify what's actually IN the photo, never invent a brand you can't see or infer confidently; a blurry/ambiguous photo gets low confidence and an honest altGuess, not a guess dressed as certainty.`;

/**
 * Identify a gym machine from a photo (Phase 8). Same shape as
 * extractDexaData: base64 in, strict JSON out, per-user daily cap.
 */
exports.identifyMachine = functions.runWith({
    secrets: [anthropicApiKey],
    timeoutSeconds: 60,
    memory: '512MB',
    maxInstances: 2,
}).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);
    const userId = context.auth.uid;
    const { imageBase64, mediaType } = data || {};
    if (!imageBase64) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing image data');
    }
    // Client downscales to ≤1024px JPEG; anything past 5 MB is a bad upload.
    const estimatedSize = (imageBase64.length * 3) / 4;
    if (estimatedSize > 5 * 1024 * 1024) {
        throw new functions.https.HttpsError('invalid-argument', 'Image too large. Maximum 5 MB.');
    }

    await requireCoachYes(userId);
    await enforceAiDailyLimit(userId, 'vision', 10);
    const budget = await budgetFor(userId);

    try {
        const apiKey = anthropicApiKey.value();
        if (!apiKey) throw new Error('ANTHROPIC_API_KEY not configured');

        const upstream = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-api-key': apiKey,
                'anthropic-version': '2023-06-01',
            },
            body: JSON.stringify({
                model: VISION_MODEL,
                max_tokens: 1000,
                system: MACHINE_ID_PROMPT,
                messages: [{
                    role: 'user',
                    content: [
                        {
                            type: 'image',
                            source: {
                                type: 'base64',
                                media_type: mediaType || 'image/jpeg',
                                data: imageBase64,
                            },
                        },
                        { type: 'text', text: 'Identify this gym machine. Return ONLY the JSON object.' },
                    ],
                }],
            }),
        });
        if (!upstream.ok) {
            const errBody = await upstream.text().catch(() => '');
            console.error('❌ Vision API error:', upstream.status, /"type":\s*"(\w+_error)"/.exec(errBody)?.[1] || '');
            throw new functions.https.HttpsError('internal', "Couldn't analyze the photo — try again.");
        }
        const response = await upstream.json();
        budget.add(VISION_MODEL, response.usage);
        const rawText = response.content?.find(b => b.type === 'text')?.text || '';
        let identified;
        try {
            const cleaned = rawText.replace(/^```json?\s*/i, '').replace(/\s*```$/i, '').trim();
            identified = JSON.parse(cleaned);
        } catch (e) {
            console.error('❌ Machine ID JSON parse failed:', rawText.length, 'characters');
            throw new functions.https.HttpsError('internal', "Couldn't read the photo — try a clearer shot.");
        }
        if (!identified.name) {
            throw new functions.https.HttpsError('internal', "Couldn't tell what this machine is — try a wider shot.");
        }
        console.log(`✅ Machine identified for ${userId}: ${identified.brand || ''} ${identified.name} (${identified.confidence})`);
        return {
            identified,
            usage: {
                inputTokens: response.usage?.input_tokens || 0,
                outputTokens: response.usage?.output_tokens || 0,
            },
        };
    } catch (error) {
        if (error instanceof functions.https.HttpsError) throw error;
        console.error('❌ Machine ID error:', error);
        throw new functions.https.HttpsError('internal', "Couldn't identify the machine");
    } finally {
        await budget.settle();
    }
});

/**
 * Template usage backfill (AP-18 — reads must not write). list_templates
 * used to write usageCount/lastUsedDate as a side effect of a read; it now
 * only reports the derived numbers, and this daily job persists them for
 * templates that still lack the denormalized count.
 */
exports.backfillTemplateUsage = functions.runWith({
    timeoutSeconds: 540,
    memory: '256MB',
    maxInstances: 1,
}).pubsub.schedule('every day 09:00').onRun(async () => {
    const userRefs = await db.collection('users').listDocuments();
    let written = 0;
    for (const userRef of userRefs) {
        try {
            const tSnap = await userRef.collection('workoutTemplates').get();
            const missing = tSnap.docs.filter(d => !d.data().archived && d.data().usageCount == null);
            if (!missing.length) continue;
            const woSnap = await userRef.collection('workouts').orderBy('date', 'desc').limit(300).get();
            const usage = deriveTemplateUsage(missing.map(d => ({ id: d.id, ...d.data() })), woSnap.docs.map(d => d.data()));
            for (const d of missing) {
                const u = usage.get(d.id);
                if (!u) continue;
                await d.ref.set({ usageCount: u.usageCount, lastUsedDate: u.lastUsedDate }, { merge: true });
                written += 1;
            }
        } catch (userErr) {
            console.error(`❌ backfillTemplateUsage failed for ${userRef.id}:`, userErr);
        }
    }
    console.log(`✅ backfillTemplateUsage: ${written} template(s) updated`);
    return null;
});

/**
 * Weekly review generation — shared by the Monday scheduled digest and the
 * on-demand requestWeeklyReview callable. Builds a compact server-side
 * summary, one cheap DIGEST_MODEL call, saves to coachHistory as
 * {type:'weekly_review'}.
 *
 * @returns {Promise<{status: string, review?: string, sessionId?: string}>}
 *   status: 'ok' | 'coach_off' | 'opted_out' | 'no_workouts' | 'already_reviewed' | 'api_error'
 */
async function generateWeeklyReviewForUser(userRef, apiKey, { force = false, sendPush = true } = {}) {
    if (!await saidYesToCoach(userRef)) return { status: 'coach_off' };
    // Request building lives in weekly-review.js (AP-20 — the eval grades it).
    const built = await buildWeeklyReviewRequest(userRef, { db, force });
    if (built.status) return { status: built.status };
    let budget;
    try {
        budget = await budgetFor(userRef.id);
    } catch (e) {
        console.log(`weeklyCoachReview skipped for ${userRef.id}: ${e.message}`);
        return { status: 'over_budget', until: e.details?.until || 'day' };
    }

    const upstream = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-api-key': apiKey,
            'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify(built.request),
    });
    if (!upstream.ok) {
        console.error(`❌ weeklyCoachReview API error for ${userRef.id}:`, upstream.status);
        await budget.settle();
        return { status: 'api_error' };
    }
    const resp = await upstream.json();
    budget.add(built.request.model, resp.usage);
    await budget.settle();
    const review = resp.content?.find(b => b.type === 'text')?.text;
    if (!review) return { status: 'api_error' };

    const sessionRef = await userRef.collection('coachHistory').add({
        type: 'weekly_review',
        question: 'Weekly review',
        response: review,
        timestamp: new Date().toISOString(),
        usage: {
            inputTokens: resp.usage?.input_tokens || 0,
            outputTokens: resp.usage?.output_tokens || 0,
        },
    });

    // Push (best effort — web push infra). Skipped for manual requests:
    // the user is already in the app looking at the result.
    if (sendPush) {
        try {
            const subSnap = await userRef.collection('push_subscriptions').doc('current').get();
            const sub = subSnap.exists ? subSnap.data().subscription : null;
            if (sub) {
                ensureVapidConfigured();
                await webpush.sendNotification(sub, JSON.stringify({
                    title: 'Big Surf Fit',
                    body: 'Your weekly training review is ready',
                    icon: '/assets/brand/web-192.png',
                    badge: '/assets/brand/badge-96.png',
                    tag: 'weekly-review',
                    // Tap deep-links to the review (service worker routes on
                    // data.url) instead of dumping the user on the dashboard.
                    data: { url: '/?open=weekly-review' },
                }));
            }
        } catch (pushErr) {
            console.log(`weeklyCoachReview push skipped for ${userRef.id}:`, describePushError(pushErr));
        }
    }

    return { status: 'ok', review, sessionId: sessionRef.id };
}

/**
 * Weekly coach review (Phase 5) — proactive digest every Monday 08:00
 * Chicago (with no time zone it ran on Los Angeles time).
 * For each user active in the last 7 days: generateWeeklyReviewForUser, push
 * "Your weekly training review is ready".
 *
 * Spend guardrails: skip users with zero workouts in the window, per-user
 * 1/week via a weekKey (survives function retries), maxInstances 1, opt-out
 * via settings.weeklyCoachReview === false (default on).
 */
exports.weeklyCoachReview = functions.runWith({
    secrets: [anthropicApiKey, vapidPrivateKey],
    timeoutSeconds: 540,
    memory: '512MB',
    maxInstances: 1,
}).pubsub.schedule('every monday 08:00').timeZone('America/Chicago').onRun(async () => {
    const apiKey = anthropicApiKey.value();
    if (!apiKey) { console.error('❌ weeklyCoachReview: no API key'); return null; }

    const userRefs = await db.collection('users').listDocuments();
    let reviewed = 0;
    for (const userRef of userRefs) {
        try {
            const result = await generateWeeklyReviewForUser(userRef, apiKey);
            if (result.status === 'ok') reviewed++;
        } catch (userErr) {
            console.error(`❌ weeklyCoachReview failed for ${userRef.id}:`, userErr);
        }
    }
    console.log(`✅ weeklyCoachReview: ${reviewed} review(s) generated`);
    return null;
});

/**
 * On-demand weekly review — "Review my week" on the coach landing. Same
 * generation as the Monday digest, but for the signed-in user right now.
 *
 * Spend guardrails: one manual review per user per day (separate from the
 * Monday weekKey, so a manual Sunday review doesn't eat Monday's digest).
 * No push — the user is in the app watching the result stream in.
 */
exports.requestWeeklyReview = functions.runWith({
    secrets: [anthropicApiKey],
    timeoutSeconds: 120,
    memory: '512MB',
    maxInstances: 2,
}).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'Sign in to get a review');
    }
    await requireIn(context);
    const apiKey = anthropicApiKey.value();
    if (!apiKey) {
        throw new functions.https.HttpsError('failed-precondition', 'Coach unavailable');
    }

    const userRef = db.collection('users').doc(context.auth.uid);

    // Deliberately NOT enforceAiDailyLimit: that limiter counts BEFORE the
    // call, so a failed generation would burn the day's only slot. Here the
    // slot is written only on success — same spend ceiling (1/day), kinder
    // failure mode. Admin exemption matches the shared limiter's.
    const todayKey = new Date().toISOString().slice(0, 10);
    const limitRef = userRef.collection('preferences').doc('aiRateLimits');
    if (context.auth.uid !== ADMIN_UID) {
        const limitSnap = await limitRef.get();
        if (limitSnap.exists && limitSnap.data().weeklyReview?.manualDate === todayKey) {
            return { status: 'rate_limited' };
        }
    }

    const result = await generateWeeklyReviewForUser(userRef, apiKey, { force: true, sendPush: false });
    if (result.status === 'ok') {
        await limitRef.set({ weeklyReview: { manualDate: todayKey } }, { merge: true });
    }
    return result;
});

/**
 * Sunday report card (TP-2) — the card is built in code (report-card.js);
 * one cheap DIGEST_MODEL turn writes two sentences and picks one of the
 * card's pre-validated options. Saved to reportCards/{weekKey}; push opens
 * /?open=report-card&week=<weekKey>.
 *
 * @returns {Promise<{status: string, weekKey?: string}>}
 */
async function generateReportCardForUser(userRef, apiKey, { force = false, sendPush = true, now = new Date() } = {}) {
    const built = await buildReportCardRequest(userRef, { force, now });
    if (built.status) return { status: built.status };
    let text = '';
    let usage = null;
    // The numbers are worked out here. Only the two sentences come from the AI.
    const withWords = await saidYesToCoach(userRef);
    // Over the limit, the card keeps its numbers and does without the words.
    const budget = withWords ? await budgetFor(userRef.id).catch((e) => { console.log(`reportCard words skipped for ${userRef.id}: ${e.message}`); return null; }) : null;
    if (budget) try {
        const upstream = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
            body: JSON.stringify(built.request),
        });
        if (upstream.ok) {
            const resp = await upstream.json();
            text = resp.content?.find(b => b.type === 'text')?.text || '';
            usage = resp.usage || null;
            budget.add(built.request.model, usage);
        } else {
            console.error(`❌ reportCard API error for ${userRef.id}:`, upstream.status);
        }
    } catch (apiErr) {
        console.error(`❌ reportCard API call failed for ${userRef.id}:`, apiErr.message);
    } finally {
        await budget.settle();
    }
    // The card stands on its own: a failed model turn saves it with the
    // computed headline and "Keep going as planned".
    const docData = reportCardDoc(built.card, text, { model: budget ? built.request.model : null, usage });
    await userRef.collection('reportCards').doc(built.week.weekKey).set(docData);

    if (sendPush) {
        try {
            const subSnap = await userRef.collection('push_subscriptions').doc('current').get();
            const sub = subSnap.exists ? subSnap.data().subscription : null;
            if (sub) {
                ensureVapidConfigured();
                await webpush.sendNotification(sub, JSON.stringify({
                    title: 'Big Surf Fit',
                    body: "Your week's report card is ready",
                    icon: '/assets/brand/web-192.png',
                    badge: '/assets/brand/badge-96.png',
                    tag: 'report-card',
                    data: { url: `/?open=report-card&week=${built.week.weekKey}` },
                }));
            }
        } catch (pushErr) {
            console.log(`reportCard push skipped for ${userRef.id}:`, describePushError(pushErr));
        }
    }
    return { status: 'ok', weekKey: built.week.weekKey };
}

/**
 * Sunday 19:30 Chicago (TP-2). Only users with settings.reportCard (rollout
 * flag) — everyone else keeps the Monday review until the page is on prod.
 * Guards: skip zero-workout weeks, one card per weekKey (retry-safe),
 * maxInstances 1.
 */
exports.sundayReportCard = functions.runWith({
    secrets: [anthropicApiKey, vapidPrivateKey],
    timeoutSeconds: 540,
    memory: '512MB',
    maxInstances: 1,
}).pubsub.schedule('every sunday 19:30').timeZone('America/Chicago').onRun(async () => {
    const apiKey = anthropicApiKey.value();
    if (!apiKey) { console.error('❌ sundayReportCard: no API key'); return null; }
    const userRefs = await db.collection('users').listDocuments();
    let built = 0;
    let rolled = 0;
    for (const userRef of userRefs) {
        // TP-3 — the plan continues first (a wave ending tonight rolls to
        // tomorrow), so the card reads the new wave. Independent of the card.
        try {
            const roll = await rollPlanForUser(userRef);
            if (roll.status === 'rolled') rolled++;
        } catch (rollErr) {
            console.error(`❌ plan roll failed for ${userRef.id}:`, rollErr);
        }
        // Then next week's exercise changes, so the card can say what they are.
        try {
            await weeklyPlanUpkeep(userRef);
        } catch (freshErr) {
            console.error(`❌ plan freshen failed for ${userRef.id}:`, freshErr);
        }
        try {
            const r = await generateReportCardForUser(userRef, apiKey);
            if (r.status === 'ok') built++;
        } catch (userErr) {
            console.error(`❌ sundayReportCard failed for ${userRef.id}:`, userErr);
        }
    }
    console.log(`✅ sundayReportCard: ${rolled} plan(s) rolled, ${built} card(s) built`);
    return null;
});

/**
 * On-demand report card — "Build this week's card" on the page. Rebuilds the
 * current week for the signed-in user (no push). One a day; admin exempt.
 */
exports.requestReportCard = functions.runWith({
    secrets: [anthropicApiKey],
    timeoutSeconds: 120,
    memory: '512MB',
    maxInstances: 2,
}).https.onCall(async (data, context) => {
    if (!context.auth) throw new functions.https.HttpsError('unauthenticated', 'Sign in to get a report card');
    await requireIn(context);
    const apiKey = anthropicApiKey.value();
    if (!apiKey) throw new functions.https.HttpsError('failed-precondition', 'Coach unavailable');
    const userRef = db.collection('users').doc(context.auth.uid);
    const todayKey = new Date().toISOString().slice(0, 10);
    const limitRef = userRef.collection('preferences').doc('aiRateLimits');
    if (context.auth.uid !== ADMIN_UID) {
        const limitSnap = await limitRef.get();
        if (limitSnap.exists && limitSnap.data().reportCard?.manualDate === todayKey) return { status: 'rate_limited' };
    }
    const result = await generateReportCardForUser(userRef, apiKey, { force: true, sendPush: false });
    if (result.status === 'ok') await limitRef.set({ reportCard: { manualDate: todayKey } }, { merge: true });
    return result;
});

/**
 * Generate a structured workout template using Claude API.
 * Separate from getTrainingRecommendation — no shared rate limit.
 *
 * Request data:
 * - focus: string — workout focus (e.g. "Push", "Pull", "Legs", "Upper Body")
 * - exerciseLibrary: string — compact list of user's exercises
 * - trainingContext: string — recent training summary
 * - unit: string — "lbs" or "kg"
 */
exports.generateWorkoutTemplate = functions.runWith({
    secrets: [anthropicApiKey],
    // 120s (up from 60): headroom for Opus 4.8 reasoning before the timeout.
    timeoutSeconds: 120,
    memory: '256MB',
    maxInstances: 2,
}).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const userId = context.auth.uid;
    const { focus, exerciseLibrary, trainingContext, unit } = data;

    if (!focus) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing workout focus');
    }
    if (tooBig(data)) throw tooLong();

    // Spend protection: 5 generated workouts per user per day (admin exempt)
    await requireCoachYes(userId);
    await enforceAiDailyLimit(userId, 'template', 5);
    const budget = await budgetFor(userId);

    try {
        const apiKey = anthropicApiKey.value();
        if (!apiKey) {
            throw new functions.https.HttpsError(
                'failed-precondition',
                'ANTHROPIC_API_KEY not configured'
            );
        }

        const userMessage = `Generate a ${focus} workout template.

User's exercise library (prefer these):
${exerciseLibrary || 'No exercises in library yet.'}

Recent training data:
${trainingContext || 'No recent data.'}

Weight unit: ${unit || 'lbs'}

Build the workout now. Return ONLY the JSON object.`;

        const requestBody = JSON.stringify({
            model: ONE_SHOT_MODEL,
            // Bumped from 4k: 4k was occasionally truncating mid-JSON when
            // the template had alternatives + weights, producing parse
            // errors that surfaced as "didn't build me a template".
            max_tokens: 12000,
            thinking: { type: 'adaptive' },
            output_config: { effort: 'high' },
            system: WORKOUT_BUILDER_PROMPT,
            messages: [{
                role: 'user',
                content: userMessage,
            }],
        });

        const response = await new Promise((resolve, reject) => {
            const req = https.request({
                hostname: 'api.anthropic.com',
                path: '/v1/messages',
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': apiKey,
                    'anthropic-version': '2023-06-01',
                    'Content-Length': Buffer.byteLength(requestBody),
                },
            }, (res) => {
                let body = '';
                res.on('data', chunk => { body += chunk; });
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(body);
                        if (res.statusCode === 200) {
                            resolve(parsed);
                        } else {
                            console.error('❌ Claude API error:', res.statusCode, parsed.error?.type || '');
                            reject(new Error(`Claude API error: ${res.statusCode}`));
                        }
                    } catch (e) {
                        reject(new Error('Failed to parse Claude API response'));
                    }
                });
            });
            req.on('error', reject);
            req.write(requestBody);
            req.end();
        });
        budget.add(ONE_SHOT_MODEL, response.usage);

        // With extended thinking enabled, content[0] is a thinking block —
        // we want the visible text. Pull whichever block holds the JSON.
        const rawText = (response.content || [])
            .filter(b => b.type === 'text')
            .map(b => b.text || '')
            .join('\n')
            .trim();

        // Robust JSON extraction: prefer a clean markdown-fence strip, but
        // fall back to "first { … last }" so a stray preamble/postamble
        // doesn't kill the whole template.
        let template;
        try {
            const fenced = rawText.replace(/^```json?\s*/i, '').replace(/\s*```$/i, '').trim();
            try {
                template = JSON.parse(fenced);
            } catch (_) {
                const start = fenced.indexOf('{');
                const end = fenced.lastIndexOf('}');
                if (start >= 0 && end > start) {
                    template = JSON.parse(fenced.slice(start, end + 1));
                } else {
                    throw new Error('No JSON object found in response');
                }
            }
        } catch (e) {
            console.error('❌ Failed to parse template JSON:', rawText.length, 'characters');
            throw new functions.https.HttpsError('internal', 'AI returned invalid template format');
        }

        // Validate basic structure
        if (!template.name || !template.exercises || !Array.isArray(template.exercises)) {
            throw new functions.https.HttpsError('internal', 'AI returned incomplete template');
        }

        console.log(`✅ Generated template "${template.name}" with ${template.exercises.length} exercises for user ${userId}`);

        return { template };
    } catch (error) {
        if (error instanceof functions.https.HttpsError) throw error;
        console.error('❌ Template generation error:', error);
        throw new functions.https.HttpsError('internal', 'Failed to generate workout template');
    } finally {
        await budget.settle();
    }
});

// ============================================================================
// DEXA SCAN EXTRACTION (Phase 18 — PDF upload + AI extraction)
// ============================================================================

const DEXA_EXTRACTION_PROMPT = `You are a medical data extraction specialist. You extract structured body composition data from DEXA (Dual-Energy X-ray Absorptiometry) scan reports.

Given a DEXA scan PDF, extract ALL available data into a JSON object. Different providers (Bodyspec, DexaFit, Hologic, GE Lunar) use different layouts — adapt accordingly.

Return ONLY a valid JSON object with this structure:
{
  "date": "YYYY-MM-DD",
  "provider": "provider name or null",
  "totalBodyFat": number (percentage, e.g. 18.5),
  "regionFat": {
    "leftArm": number or null,
    "rightArm": number or null,
    "leftLeg": number or null,
    "rightLeg": number or null,
    "trunk": number or null
  },
  "leanMass": {
    "leftArm": number or null (in lbs),
    "rightArm": number or null,
    "leftLeg": number or null,
    "rightLeg": number or null,
    "trunk": number or null
  },
  "fatMass": {
    "leftArm": number or null (in lbs),
    "rightArm": number or null,
    "leftLeg": number or null,
    "rightLeg": number or null,
    "trunk": number or null
  },
  "massUnit": "lbs" or "kg",
  "boneDensity": {
    "tScore": number or null,
    "zScore": number or null
  },
  "vat": number or null (visceral adipose tissue MASS in lbs/kg),
  "vatVolume": number or null (visceral adipose tissue VOLUME in in³/cm³, if reported),
  "totalWeight": number or null (total body weight at scan),
  "totalLeanMass": number or null (total lean mass),
  "totalFatMass": number or null (total fat mass),
  "totalBMC": number or null (total Bone Mineral Content in lbs/kg — the mass, NOT the T/Z-score),
  "rmr": number or null (Resting Metabolic Rate in calories/day, from a "Supplemental Results" or "RMR" section if present),
  "androidFatPct": number or null (android region body fat %, the lower-abdominal region),
  "gynoidFatPct": number or null (gynoid region body fat %, hips/thighs/buttocks),
  "agRatio": number or null (Android/Gynoid ratio, e.g. 0.71),
  "confidence": {
    "totalBodyFat": 0.0-1.0,
    "regionFat": 0.0-1.0,
    "leanMass": 0.0-1.0,
    "fatMass": 0.0-1.0,
    "boneDensity": 0.0-1.0,
    "vat": 0.0-1.0,
    "totalWeight": 0.0-1.0,
    "rmr": 0.0-1.0,
    "androidGynoid": 0.0-1.0
  }
}

Rules:
- If a value is not found in the report, use null and set confidence to 0.0
- If values are in grams, convert to lbs or kg (match whatever unit the report uses)
- Regional fat percentages should be the body fat % for that specific region
- The confidence score reflects how certain you are the extracted value is correct
- RESPOND WITH ONLY VALID JSON — no markdown fences, no explanation`;

exports.extractDexaData = functions.runWith({
    secrets: [anthropicApiKey],
    timeoutSeconds: 120,
    memory: '1GB',
    maxInstances: 2,
}).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'User must be authenticated');
    }
    await requireIn(context);

    const userId = context.auth.uid;
    const { pdfBase64, fileName } = data;

    if (!pdfBase64) {
        throw new functions.https.HttpsError('invalid-argument', 'Missing PDF data');
    }

    // Reject files > 10 MB (base64 is ~33% larger than raw)
    const estimatedSize = (pdfBase64.length * 3) / 4;
    if (estimatedSize > 10 * 1024 * 1024) {
        throw new functions.https.HttpsError('invalid-argument', 'File too large. Maximum 10 MB.');
    }

    // Spend protection: 5 DEXA extractions per user per day (admin exempt)
    await requireCoachYes(userId);
    await enforceAiDailyLimit(userId, 'dexa', 5);
    const budget = await budgetFor(userId);

    try {
        const apiKey = anthropicApiKey.value();
        if (!apiKey) {
            throw new functions.https.HttpsError(
                'failed-precondition',
                'ANTHROPIC_API_KEY not configured. Run: firebase functions:secrets:set ANTHROPIC_API_KEY'
            );
        }

        // Call Claude API with PDF document
        const requestBody = JSON.stringify({
            model: ONE_SHOT_MODEL,
            max_tokens: 4000,
            system: DEXA_EXTRACTION_PROMPT,
            messages: [{
                role: 'user',
                content: [
                    {
                        type: 'document',
                        source: {
                            type: 'base64',
                            media_type: 'application/pdf',
                            data: pdfBase64,
                        },
                    },
                    {
                        type: 'text',
                        text: `Extract all DEXA scan data from this report${fileName ? ` (${fileName})` : ''}. Return ONLY the JSON object.`,
                    },
                ],
            }],
        });

        // A PDF costs by the page, and a small file can have hundreds. Counting is free.
        const tokens = await countTokens({ 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }, JSON.parse(requestBody));
        if (tokens > MAX_PDF_TOKENS) {
            throw new functions.https.HttpsError('invalid-argument', 'That PDF has too many pages. Send only the scan report.');
        }

        const response = await new Promise((resolve, reject) => {
            const req = https.request({
                hostname: 'api.anthropic.com',
                path: '/v1/messages',
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': apiKey,
                    'anthropic-version': '2023-06-01',
                    'anthropic-beta': 'pdfs-2024-09-25',
                    'Content-Length': Buffer.byteLength(requestBody),
                },
            }, (res) => {
                let body = '';
                res.on('data', chunk => { body += chunk; });
                res.on('end', () => {
                    try {
                        const parsed = JSON.parse(body);
                        if (res.statusCode === 200) {
                            resolve(parsed);
                        } else {
                            console.error('❌ Claude API error:', res.statusCode, parsed.error?.type || '');
                            reject(new Error(`Claude API error: ${res.statusCode}`));
                        }
                    } catch (e) {
                        reject(new Error('Failed to parse Claude API response'));
                    }
                });
            });
            req.on('error', reject);
            req.write(requestBody);
            req.end();
        });
        budget.add(ONE_SHOT_MODEL, response.usage);

        const rawText = response.content?.[0]?.text || '';

        // Parse the JSON response — strip any markdown fences if present
        let extractedData;
        try {
            const cleaned = rawText.replace(/^```json?\s*/i, '').replace(/\s*```$/i, '').trim();
            extractedData = JSON.parse(cleaned);
        } catch (e) {
            // Never the text itself: it's someone's scan.
            console.error('❌ Failed to parse DEXA extraction JSON:', rawText.length, 'characters');
            throw new functions.https.HttpsError('internal', 'AI could not extract data from this PDF. Try manual entry.');
        }

        // Validate minimum required field
        if (extractedData.totalBodyFat === undefined || extractedData.totalBodyFat === null) {
            console.warn('⚠️ DEXA extraction missing totalBodyFat, returning partial data');
        }

        console.log(`✅ DEXA scan extracted for user ${userId}`);

        return {
            extractedData,
            usage: {
                inputTokens: response.usage?.input_tokens || 0,
                outputTokens: response.usage?.output_tokens || 0,
            },
        };
    } catch (error) {
        if (error instanceof functions.https.HttpsError) throw error;
        console.error('❌ DEXA extraction error:', error);
        throw new functions.https.HttpsError('internal', 'Failed to extract DEXA scan data');
    } finally {
        await budget.settle();
    }
});

/** Delete one talk with the coach, and what the coach was shown for it (delete-talk.js). */
exports.deleteCoachTalk = functions.runWith({
    timeoutSeconds: 60,
    maxInstances: 5,
}).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'Sign in to delete a talk');
    }
    await requireIn(context);
    const records = await deleteTalk(db, context.auth.uid, data || {});
    if (records === null) throw new functions.https.HttpsError('invalid-argument', 'Which talk?');
    console.log(`🗑️ Coach talk deleted uid=${context.auth.uid} records=${records}`);
    return { success: true };
});

// ── Account deletion (launch blocker 11b — Apple requirement) ───────────
// Deletes users/{uid} recursively, the user's docs in the top-level
// uid-keyed collections, their Storage prefix, then the Auth user (last, so
// a failure part-way leaves them able to sign in and retry). Logic and the
// full inventory live in account-deletion.js; it's idempotent.
//
// Acts ONLY on context.auth.uid — any uid in `data` is ignored.
exports.deleteAccount = functions.runWith({
    timeoutSeconds: 300,
    memory: '512MB',
    maxInstances: 5,
}).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'Sign in to delete your account');
    }
    const uid = context.auth.uid;
    // The admin account owns the global catalogs and is used every day:
    // one mis-tap would erase it. Delete it from the console if that's ever really wanted.
    if (uid === ADMIN_UID) {
        throw new functions.https.HttpsError('failed-precondition', 'The admin account can\'t be deleted from the app');
    }

    try {
        const result = await deleteUserAccount(uid, {
            db,
            auth: admin.auth(),
            bucket: admin.storage().bucket(),
        });
        // Minimal record: uid + counts only, in Cloud Logging (no Firestore
        // record — keeping one would be keeping data about a deleted user).
        console.log(`🗑️ Account deleted uid=${uid}`, JSON.stringify(result));
        return { success: true };
    } catch (error) {
        console.error(`❌ Account deletion failed uid=${uid}:`, error);
        throw new functions.https.HttpsError('internal', 'Account deletion didn\'t finish — try again');
    }
});

// Same wipe when the Auth user is deleted any other way (Firebase console,
// e.g. for an emailed deletion request). After the callable it re-sweeps
// users/{uid}, catching a debounced client write that raced the delete.
exports.onAuthUserDeleted = functions.auth.user().onDelete(async (user) => {
    try {
        const result = await deleteUserData(user.uid, { db, bucket: admin.storage().bucket() });
        console.log(`🗑️ Auth user removed — data swept uid=${user.uid}`, JSON.stringify(result));
    } catch (error) {
        console.error(`❌ Post-delete sweep failed uid=${user.uid}:`, error);
        throw error; // let the trigger's retry policy (if enabled) take another pass
    }
});

/**
 * Once a day: is Google still backing up the database? Says nothing while it
 * is. When it isn't, or can't be checked, Kevin gets a notification and a line
 * in the app's error log, every day until it's fixed.
 */
exports.watchBackups = functions.runWith({
    secrets: [vapidPrivateKey],
    maxInstances: 1,
}).pubsub.schedule('every day 10:00').timeZone('America/New_York').onRun(async () => {
    // The test project runs these functions too, and has no backups on purpose.
    if (process.env.GCLOUD_PROJECT !== 'workout-tracker-b94b6') return null;
    const problem = await checkBackups({
        project: process.env.GCLOUD_PROJECT,
        getToken: async () => (await admin.credential.applicationDefault().getAccessToken()).access_token,
    });
    if (!problem) {
        console.log('✅ watchBackups: a recent backup is there');
        return null;
    }
    console.error(`❌ watchBackups: ${problem}`);

    // The log line first: it's there even when the notification can't be sent.
    const now = new Date().toISOString();
    await db.collection('errorLogs').doc(`backup-${now.slice(0, 10)}`).set({
        userId: ADMIN_UID,
        timestamp: now,
        message: `${problem} Run: node scripts/backups.mjs status`,
        source: 'watchBackups',
        severity: 'error',
    });
    try {
        const snap = await db.collection('users').doc(ADMIN_UID).collection('push_subscriptions').doc('current').get();
        const sub = snap.exists ? snap.data().subscription : null;
        if (sub) {
            ensureVapidConfigured();
            await webpush.sendNotification(sub, JSON.stringify({
                title: 'Backups need a look',
                body: problem,
                icon: '/assets/brand/web-192.png',
                badge: '/assets/brand/badge-96.png',
                tag: 'backups',
                data: { url: '/' },
            }));
        }
    } catch (pushErr) {
        console.error('watchBackups: notification not sent:', pushErr.message);
    }
    return null;
});

/** Once a day: old logs go (old-logs.js), and requests turned down 30 days ago (access.js). */
exports.clearOldLogs = functions.runWith({
    timeoutSeconds: 300,
    maxInstances: 1,
}).pubsub.schedule('every day 04:00').timeZone('America/New_York').onRun(async () => {
    console.log('✅ clearOldLogs:', JSON.stringify(await clearOldLogs(db)));
    console.log('✅ clearOldLogs: requests to join', await clearTurnedDown(db, admin.auth()));
    return null;
});

// ── Asking to join (access.js) ───────────────────────────────────────

/** Someone new asks to join. Kevin gets an alert that opens the list. */
exports.askToJoin = functions.runWith({
    secrets: [vapidPrivateKey],
    maxInstances: 2,
}).https.onCall(async (data, context) => {
    if (!context.auth) {
        throw new functions.https.HttpsError('unauthenticated', 'Sign in first');
    }
    // Name and email come from the sign-in, never from the request.
    const { uid, token } = context.auth;
    const { status, alert } = await askToJoin(db, { uid, name: token.name, email: token.email });
    if (alert) {
        try {
            const snap = await db.collection('users').doc(ADMIN_UID).collection('push_subscriptions').doc('current').get();
            if (snap.exists) {
                ensureVapidConfigured();
                await webpush.sendNotification(snap.data().subscription, JSON.stringify({
                    ...alertFor(alert),
                    icon: '/assets/brand/web-192.png',
                    badge: '/assets/brand/badge-96.png',
                }));
            }
        } catch (e) {
            // They're on the list either way.
            console.error('❌ askToJoin: alert not sent:', describePushError(e));
        }
    }
    return { status };
});

/** Kevin turns asking on or off. On lets in everyone who has an account first. */
exports.setAskFirst = functions.runWith({
    timeoutSeconds: 300,
    maxInstances: 1,
}).https.onCall(async (data, context) => {
    if (context.auth?.uid !== ADMIN_UID) {
        throw new functions.https.HttpsError('permission-denied', 'Only the maker can do this');
    }
    return setAskFirst(db, admin.auth(), data?.on === true);
});

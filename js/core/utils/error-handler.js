// Global Error Handler - js/core/utils/error-handler.js
// Catches unhandled errors, logs them in-memory, and persists to Firestore

import { showNotification } from '../ui/ui-helpers.js';
import { AppState } from './app-state.js';
import { isOfflineError, isStorageError, reportStorageFailure, isOnline as deviceOnline, onQueuedWriteRejected, onStorageFailure, markServerReachable, onServerUnreachable, reallyNoSignal } from '../data/offline.js';

// ===================================================================
// IN-MEMORY ERROR LOG (ring buffer)
// ===================================================================

const MAX_LOG_ENTRIES = 100;
const errorLogEntries = [];
let unreadErrorCount = 0;
let onBadgeUpdate = null; // callback for UI badge

// Track errors to prevent notification spam
const errorTimestamps = [];
const MAX_ERRORS_SHOWN = 3;
const ERROR_WINDOW_MS = 5000;

/**
 * Get all logged errors (newest first).
 */
export function getErrorLog() {
    return [...errorLogEntries].reverse();
}

/**
 * Get count of unread errors since last log view.
 */
export function getUnreadErrorCount() {
    return unreadErrorCount;
}

/**
 * Mark all errors as read (called when user opens log viewer).
 */
export function markErrorsRead() {
    unreadErrorCount = 0;
    if (onBadgeUpdate) onBadgeUpdate(0);
}

/**
 * Register a callback for badge count changes.
 */
export function onErrorBadgeChange(callback) {
    onBadgeUpdate = callback;
}

/**
 * Clear all logged errors.
 */
export function clearErrorLog() {
    errorLogEntries.length = 0;
    unreadErrorCount = 0;
    if (onBadgeUpdate) onBadgeUpdate(0);
}

// ===================================================================
// CORE LOGGING
// ===================================================================

/**
 * Snapshot the current app state for error context.
 * Tells a developer what the user was doing when the error hit.
 */
export function getAppContext() {
    const ctx = {};

    // Which page/section is visible?
    const sections = [
        'dashboard', 'active-workout', 'workout-selector',
        'muscle-group-detail-section', 'exercise-detail-section', 'composition-detail-section',
        'workout-history-section', 'exercise-manager-section',
        'settings-section', 'plate-calculator-section', 'equipment-library-section',
        'location-management-section', 'gyms-section',
    ];
    for (const id of sections) {
        const el = document.getElementById(id);
        if (el && !el.classList.contains('hidden')) {
            ctx.activePage = id;
            break;
        }
    }

    // Any modal open?
    // NOTE: <dialog class="modal"> elements hide via the dialog mechanism, not
    // a .hidden class — the old selector reported them as permanently open
    // (every 7/7 bug report falsely carried openModal: add-exercise-modal).
    const openModal = document.querySelector('dialog[open], .modal:not(.hidden):not(dialog)');
    if (openModal) {
        ctx.openModal = openModal.id || openModal.className;
    }

    // Workout in progress?
    if (AppState.currentWorkout) {
        ctx.workoutType = AppState.currentWorkout.day || AppState.currentWorkout.name || null;
        // Defend against a garbage workoutStartTime: toISOString on Invalid
        // Date would throw INSIDE our error handler, which would then re-fire
        // the error handler in a nightmare loop. safeToISOString is defined
        // in date-helpers; can't import it here without a circular dep so
        // do it inline.
        let started = null;
        try {
            if (AppState.workoutStartTime) {
                const d = new Date(AppState.workoutStartTime);
                if (Number.isFinite(d.getTime())) started = d.toISOString();
            }
        } catch { /* leave started null */ }
        ctx.workoutStarted = started;

        // How many exercises / sets completed?
        const exercises = AppState.savedData?.exercises;
        if (exercises) {
            const keys = Object.keys(exercises);
            ctx.exerciseCount = keys.length;
            ctx.completedSets = keys.reduce((sum, k) => {
                const sets = exercises[k]?.sets || [];
                return sum + sets.filter(s => s.reps && s.weight).length;
            }, 0);
        }
    }

    // Focused exercise?
    if (AppState.focusedExerciseIndex !== null && AppState.focusedExerciseIndex !== undefined) {
        const ex = AppState.savedData?.exercises?.[`exercise_${AppState.focusedExerciseIndex}`];
        if (ex) ctx.focusedExercise = ex.name;
    }

    // Online status
    ctx.online = navigator.onLine;

    return ctx;
}

/**
 * Log an error entry to the in-memory buffer and optionally persist to Firestore.
 * @param {Object} entry
 * @param {string} entry.message - Human-readable message
 * @param {string} [entry.stack] - Stack trace
 * @param {string} [entry.source] - Where the error originated (function/module name)
 * @param {'error'|'warn'|'info'} [entry.severity] - Severity level
 * @param {boolean} [entry.shownToUser] - Whether user saw a toast
 * @param {Object} [entry.context] - Extra context (e.g., exerciseName, workoutType)
 */
function logError(entry) {
    // Merge caller-provided context with auto-captured app context
    const appContext = getAppContext();
    const mergedContext = entry.context
        ? { ...appContext, ...entry.context }
        : appContext;

    const record = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        message: entry.message || 'Unknown error',
        stack: entry.stack || null,
        source: entry.source || null,
        severity: entry.severity || 'error',
        shownToUser: entry.shownToUser || false,
        context: mergedContext,
        url: typeof window !== 'undefined' ? window.location.href : null,
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null,
    };

    // Add to ring buffer
    errorLogEntries.push(record);
    if (errorLogEntries.length > MAX_LOG_ENTRIES) {
        errorLogEntries.shift();
    }

    // Bump unread count and notify badge — not for quiet diagnostic traces,
    // which would turn the badge into noise on every workout start.
    if (!entry.quiet) {
        unreadErrorCount++;
        if (onBadgeUpdate) onBadgeUpdate(unreadErrorCount);
    }

    // Persist errors and warnings to Firestore (non-blocking)
    if (record.severity === 'error' || record.severity === 'warn') {
        persistErrorToFirestore(record).catch(() => {
            // Can't do much if persistence itself fails — already logged in memory
        });
    }

    return record;
}

/**
 * Public API: log a warning (non-critical).
 */
export function captureWarning(message, source, context) {
    return logError({
        message,
        source,
        severity: 'warn',
        shownToUser: false,
        context,
    });
}

/**
 * Public API: a quiet diagnostic trace (AP-2). Session-only (in-memory ring
 * buffer — shown on the Error Log page, never persisted, no badge), so a
 * per-exercise trace can't evict real errors from the 200-entry store.
 */
export function captureTrace(message, source, context) {
    return logError({
        message,
        source,
        severity: 'info',
        shownToUser: false,
        quiet: true,
        context,
    });
}

// ===================================================================
// FIRESTORE PERSISTENCE
// ===================================================================

const FIRESTORE_LOG_COLLECTION = 'errorLogs';
const MAX_FIRESTORE_LOGS = 200; // Keep last 200 in Firestore (global across all users)

async function persistErrorToFirestore(record) {
    if (!AppState.currentUser) return;

    try {
        const { db, doc, setDoc } =
            await import('../data/firebase-config.js');

        const docId = record.id;

        // Write to top-level errorLogs collection (all users, one place for devs)
        const errorRef = doc(db, FIRESTORE_LOG_COLLECTION, docId);
        await setDoc(errorRef, {
            userId: AppState.currentUser.uid,
            userEmail: AppState.currentUser.email || null,
            timestamp: record.timestamp,
            message: record.message,
            stack: record.stack,
            source: record.source,
            severity: record.severity,
            context: record.context,
            url: record.url,
            userAgent: record.userAgent,
        });

        // Trim old entries occasionally to avoid unbounded growth
        if (Math.random() < 0.05) {
            await trimFirestoreErrors();
        }
    } catch {
        // Silently fail — we still have the in-memory log
    }
}

async function trimFirestoreErrors() {
    try {
        const { db, collection, query, orderBy, getDocs, deleteDoc } =
            await import('../data/firebase-config.js');

        const logsRef = collection(db, FIRESTORE_LOG_COLLECTION);
        const q = query(logsRef, orderBy('timestamp', 'desc'));
        const snapshot = await getDocs(q);

        if (snapshot.size > MAX_FIRESTORE_LOGS) {
            const docsToDelete = snapshot.docs.slice(MAX_FIRESTORE_LOGS);
            for (const d of docsToDelete) {
                await deleteDoc(d.ref);
            }
        }
    } catch {
        // Cleanup failure is not critical
    }
}

/**
 * Load persisted errors from Firestore (all users — developer view).
 */
export async function loadPersistedErrors() {
    if (!AppState.currentUser) return [];

    try {
        const { db, collection, query, orderBy, limit, getDocs } =
            await import('../data/firebase-config.js');

        const logsRef = collection(db, FIRESTORE_LOG_COLLECTION);
        const q = query(logsRef, orderBy('timestamp', 'desc'), limit(MAX_FIRESTORE_LOGS));
        const snapshot = await getDocs(q);

        return snapshot.docs.map(d => ({ ...d.data(), id: d.id }));
    } catch {
        return [];
    }
}

/**
 * Clear all persisted errors from Firestore.
 */
export async function clearPersistedErrors() {
    if (!AppState.currentUser) return;

    try {
        const { db, collection, query, getDocs, deleteDoc } =
            await import('../data/firebase-config.js');

        const logsRef = collection(db, FIRESTORE_LOG_COLLECTION);
        const snapshot = await getDocs(query(logsRef));

        for (const d of snapshot.docs) {
            // Problem reports share this collection and have their own list.
            if (d.data().kind === 'problem-report') continue;
            await deleteDoc(d.ref);
        }
    } catch {
        // Best effort
    }
}

// ===================================================================
// GLOBAL ERROR HANDLER (enhanced from original)
// ===================================================================

/**
 * Global error handler for uncaught errors
 */
export function initializeErrorHandler() {
    // Handle uncaught JavaScript errors
    window.addEventListener('error', (event) => {
        console.error('❌ Uncaught error:', event.error);
        handleError(event.error, 'Unexpected error occurred', 'window.onerror');
        event.preventDefault();
    });

    // Handle unhandled promise rejections
    window.addEventListener('unhandledrejection', (event) => {
        console.error('❌ Unhandled promise rejection:', event.reason);
        if (isStorageError(event.reason)) reportStorageFailure(event.reason);
        else handleError(event.reason, 'Operation failed', 'unhandledrejection');
        event.preventDefault();
    });

    initializeConnectivityNotices();
}

// The dismiss action keeps the toast up long enough to read (a plain info
// toast is gone in 1.5 s).
let lastOfflineNotice = 0;
const OFFLINE_NOTICE_EVERY_MS = 10 * 60 * 1000;
function showOfflineNotice() {
    lastOfflineNotice = Date.now();
    showNotification(`No signal. ${AppState.currentWorkout ? 'Your sets are saved on this phone and upload' : 'What you change is saved on this phone and uploads'} when it's back.`, 'warning', undefined,
        { label: 'Got it', onClick: () => {} });
}

/**
 * The offline indicator: one quiet toast when the connection drops (or the
 * app opens without one) and one when it returns. Saves keep working in
 * between — Firestore's persistent cache holds them (firebase-config.js).
 */
function initializeConnectivityNotices() {
    window.addEventListener('offline', () => {
        console.warn('⚠️ Lost internet connection');
        captureWarning('Device went offline', 'network');
        showOfflineNotice();
    });

    window.addEventListener('online', () => {
        captureWarning('Device came back online', 'network');
        showNotification('Back online — syncing your changes', 'info');
        markServerReachable(); // ask the server again instead of waiting out the grace period
        // The 5-minute history cache may hold a cache-only read from while
        // offline; drop it so the next reader sees the server again.
        import('../data/data-manager.js')
            .then((m) => m.clearAllWorkoutsCache())
            .catch(() => { /* nothing cached to clear */ });
        // PF-2 — the other session caches the dashboard reads, same reason.
        import('../features/body-measurements.js').then((m) => m.clearBodyWeightCache()).catch(() => {});
        import('../features/dexa-scan.js').then((m) => m.clearDexaCache()).catch(() => {});
    });

    // Connected, but nothing answers: the browser never says 'offline'. Not on
    // every hiccup — signal at a gym comes and goes.
    onServerUnreachable(async () => {
        if (!deviceOnline() || Date.now() - lastOfflineNotice <= OFFLINE_NOTICE_EVERY_MS) return;
        if (await reallyNoSignal() && deviceOnline() && Date.now() - lastOfflineNotice > OFFLINE_NOTICE_EVERY_MS) showOfflineNotice();
    });

    // Opened at the gym with no signal: no 'offline' event fires, so say it once.
    if (!deviceOnline()) {
        setTimeout(showOfflineNotice, 1500);
    }

    // Full, or the phone dropped the app's database. Said once: every later
    // write fails the same way. Not logged: the log is a write too.
    let saidStorage = false;
    onStorageFailure((err) => {
        console.error('❌ This phone could not store a change:', err);
        if (saidStorage) return;
        saidStorage = true;
        showNotification("This phone couldn't store your last change. Keep Big Surf open while it uploads, and free up some space.", 'error', 10000);
    });

    // A write that counted as saved locally and was later refused by the
    // server (rare: a rules violation once the device reconnects). The data
    // isn't on the server, so say so — capped, because the error log itself
    // writes to Firestore and must not loop on its own refusals.
    let lateRejections = 0;
    onQueuedWriteRejected((err) => {
        console.error('❌ Queued write was rejected by the server:', err);
        lateRejections += 1;
        if (lateRejections > 3) return;
        captureWarning('Queued write rejected after reconnect', 'offline-sync', {
            code: err?.code || null,
            error: String(err?.message || err),
        });
        if (lateRejections === 1) {
            showNotification("A change couldn't sync — details are in the error log", 'error');
        }
    });
}

/**
 * Handle errors with user-friendly messages and structured logging.
 */
function handleError(error, userMessage, source) {
    const errorMessage = error?.message || '';
    const errorCode = error?.code || '';

    // Suppress certain non-critical errors from toast but STILL LOG THEM
    const isSuppressed =
        errorMessage.includes('push') ||
        errorMessage.includes('messaging') ||
        errorMessage.includes('Messaging') ||
        errorMessage.includes('getToken') ||
        errorMessage.includes('subscription') ||
        errorCode === 'messaging/unsupported-browser' ||
        errorCode === 'messaging/permission-blocked';

    if (isSuppressed) {
        // Log it but don't show toast
        logError({
            message: errorMessage || errorCode,
            stack: error?.stack,
            source: source || 'suppressed',
            severity: 'info',
            shownToUser: false,
            context: { code: errorCode, suppressed: true },
        });
        return;
    }

    // Check if we're spamming too many toasts
    const now = Date.now();
    const recentErrors = errorTimestamps.filter((time) => now - time < ERROR_WINDOW_MS);
    const canShowToast = recentErrors.length < MAX_ERRORS_SHOWN;

    if (canShowToast) {
        errorTimestamps.push(now);
    }

    // Determine severity and user-facing message
    let message = userMessage;
    let severity = 'error';

    if (!deviceOnline() && isOfflineError(error)) {
        // Offline already got its one toast; a network failure now is expected.
        severity = 'silent';
    } else if (error?.code === 'permission-denied') {
        message = 'Sign in again to continue.';
    } else if (error?.code === 'unavailable' || error?.message?.includes('timeout') || error?.message?.includes('timed out')) {
        message = 'Slow connection — saving will retry automatically.';
        severity = 'warn';
    } else if (error?.code === 'not-found') {
        message = 'Data not found. It may have been deleted.';
    } else if (error?.message?.includes('Firebase') || error?.message?.includes('firestore')) {
        message = 'Slow connection — saving will retry automatically.';
        severity = 'warn';
    } else if (error?.message?.includes('network') || error?.message?.includes('Network')) {
        message = 'Having trouble connecting. Your data will save when you\'re back online.';
        severity = 'warn';
    } else if (error?.message?.includes('Load failed') || error?.message?.includes('fetch')) {
        message = 'Couldn\'t load your data. Pull down to refresh.';
        severity = 'warn';
    }

    // Always log, even if toast is suppressed
    logError({
        message: errorMessage || message,
        stack: error?.stack,
        source,
        severity,
        shownToUser: canShowToast && severity !== 'silent',
        context: { code: errorCode, userMessage: message },
    });

    if (severity === 'silent' || !canShowToast) {
        return;
    }

    showNotification(message, severity === 'warn' ? 'warning' : 'error');
}

/**
 * Wrap async functions with error handling
 */
export function withErrorHandling(fn, errorMessage = 'Operation failed') {
    return async function (...args) {
        try {
            return await fn.apply(this, args);
        } catch (error) {
            console.error(`❌ Error in ${fn.name}:`, error);
            handleError(error, errorMessage, fn.name || 'withErrorHandling');
            throw error;
        }
    };
}

/**
 * Check if browser is online
 */
export function isOnline() {
    return navigator.onLine;
}

/**
 * Check Firebase connectivity
 */
export async function checkFirebaseConnection(db) {
    try {
        const { collection, getDocs, limit, query } = await import('../data/firebase-config.js');
        const testQuery = query(collection(db, 'exercises'), limit(1));
        await getDocs(testQuery);
        return true;
    } catch (error) {
        if (error.code === 'permission-denied') {
            return false;
        }
        console.error('Firebase connectivity check failed:', error);
        return false;
    }
}

/**
 * Show connection status in UI
 */
export function updateConnectionStatus(isConnected) {
    const statusEl = document.getElementById('connection-status');
    if (!statusEl) return;

    if (isConnected) {
        statusEl.classList.remove('offline');
        statusEl.classList.add('online');
        statusEl.innerHTML = '<i class="fas fa-check-circle"></i> Connected';
    } else {
        statusEl.classList.remove('online');
        statusEl.classList.add('offline');
        statusEl.innerHTML = '<i class="fas fa-exclamation-circle"></i> Offline';
    }
}

/**
 * Monitor connection status
 */
let connectionMonitorInterval = null;

export function startConnectionMonitoring(db) {
    if (connectionMonitorInterval) {
        clearInterval(connectionMonitorInterval);
    }

    checkFirebaseConnection(db).then((isConnected) => {
        updateConnectionStatus(isConnected);
    });

    connectionMonitorInterval = setInterval(async () => {
        const isConnected = await checkFirebaseConnection(db);
        updateConnectionStatus(isConnected);
    }, 30000);
}

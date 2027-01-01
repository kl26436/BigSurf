// Body Weight & Measurements Tracking — Phase 12
// Firestore CRUD, moving average, unit conversion, deduplication

import {
    db,
    doc,
    setDoc,
    getDocs,
    deleteDoc,
    collection,
    query,
    orderBy,
    limit,
} from '../data/firebase-config.js';
import { AppState } from '../utils/app-state.js';
import { makeSessionCache } from '../data/session-cache.js';

// PF-2 — the dashboard, Goals and the report card all read weigh-ins; once per
// 5 minutes per size, cleared by every write (save, delete, Withings sync,
// reconnect).
const _bwCache = makeSessionCache();
export function clearBodyWeightCache() { _bwCache.clear(); }
import { showNotification } from '../ui/ui-helpers.js';
import { debugLog } from '../utils/config.js';

// ===================================================================
// PURE FUNCTIONS (also used by tests)
// ===================================================================

// TP-1 — moved to body-stats.js (pure + mirrored, so goals and the report
// card can use it server-side); re-exported so callers don't change.
import { withoutHealth } from './body-stats.js';
export { calculate7DayAverage } from './body-stats.js';

/**
 * Convert a measurement entry to a different unit without mutating original.
 * @param {{weight: number, unit: string}} entry
 * @param {string} targetUnit - 'lbs' or 'kg'
 * @returns {{weight: number, unit: string}}
 */
export function convertMeasurementUnit(entry, targetUnit) {
    if (!entry || !entry.weight) return { weight: 0, unit: targetUnit };
    if (entry.unit === targetUnit) return { ...entry };

    if (entry.unit === 'lbs' && targetUnit === 'kg') {
        return { ...entry, weight: Math.round(entry.weight * 0.453592 * 10) / 10, unit: 'kg' };
    }
    if (entry.unit === 'kg' && targetUnit === 'lbs') {
        return { ...entry, weight: Math.round(entry.weight * 2.20462 * 10) / 10, unit: 'lbs' };
    }
    return { ...entry };
}

/**
 * Deduplicate entries by date, keeping the latest entry for each date.
 * @param {Array<{date: string, weight: number, timestamp: string}>} entries
 * @returns {Array} Deduplicated entries sorted by date
 */
export function deduplicateByDate(entries) {
    if (!entries || entries.length === 0) return [];
    const byDate = new Map();
    for (const entry of entries) {
        const existing = byDate.get(entry.date);
        if (!existing || (entry.timestamp && (!existing.timestamp || entry.timestamp > existing.timestamp))) {
            byDate.set(entry.date, entry);
        }
    }
    return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

// ===================================================================
// FIRESTORE CRUD
// ===================================================================

/**
 * Save a body weight entry to Firestore.
 * @param {number} weight
 * @param {string} unit - 'lbs' or 'kg'
 * @param {Object} options - { bodyFat, notes, measurements }
 */
export async function saveBodyWeight(weight, unit, options = {}) {
    if (!AppState.currentUser) {
        showNotification('Sign in to log weight', 'warning');
        return null;
    }

    const date = AppState.getTodayDateString();
    const timestamp = new Date().toISOString();
    const docId = `${date}_${Date.now()}`;

    const data = {
        date,
        weight: Number(weight),
        unit: unit || AppState.globalUnit,
        bodyFat: options.bodyFat || null,
        notes: options.notes || '',
        measurements: options.measurements || null,
        timestamp,
    };

    try {
        const userId = AppState.currentUser.uid;
        await setDoc(doc(db, 'users', userId, 'measurements', docId), data);
        clearBodyWeightCache();
        debugLog('Body weight saved:', data);
        showNotification('Weight logged', 'success', 1500);
        return { id: docId, ...data };
    } catch (error) {
        console.error('❌ Failed to save body weight:', error);
        showNotification("Couldn't save weight", 'error');
        return null;
    }
}

/**
 * Load body weight history from Firestore.
 * @param {number} [maxEntries=365] - Maximum entries to load
 * @param {{forCoach?: boolean}} [how] - forCoach: without what came from Apple Health
 * @returns {Array} Deduplicated entries sorted by date ascending
 */
export async function loadBodyWeightHistory(maxEntries = 365, { forCoach = false } = {}) {
    if (!AppState.currentUser) return [];

    try {
        const userId = AppState.currentUser.uid;
        return await _bwCache.get(`history:${maxEntries}${forCoach ? ':coach' : ''}`, userId, async () => {
            const ref = collection(db, 'users', userId, 'measurements');
            const q = query(ref, orderBy('date', 'desc'), limit(maxEntries));
            const snapshot = await getDocs(q);
            const entries = [];
            snapshot.forEach(d => entries.push({ id: d.id, ...d.data() }));
            // Deduplicate and sort ascending
            return deduplicateByDate(forCoach ? withoutHealth(entries) : entries);
        });
    } catch (error) {
        console.error('❌ Failed to load body weight history:', error);
        return [];
    }
}

/**
 * The latest body weight, for the sets of a bodyweight exercise. Not one from Apple
 * Health: sets go to the coach, and what's in Health doesn't.
 * @returns {Object|null}
 */
export async function getLatestBodyWeight() {
    if (!AppState.currentUser) return null;

    try {
        const userId = AppState.currentUser.uid;
        const ref = collection(db, 'users', userId, 'measurements');
        const q = query(ref, orderBy('timestamp', 'desc'), limit(40));
        const snapshot = await getDocs(q);

        return withoutHealth(snapshot.docs.map(d => ({ id: d.id, ...d.data() })))[0] || null;
    } catch (error) {
        console.error('❌ Failed to get latest body weight:', error);
        return null;
    }
}

/**
 * Delete a body weight entry.
 * @param {string} docId
 */
export async function deleteBodyWeight(docId) {
    if (!AppState.currentUser) return;

    try {
        const userId = AppState.currentUser.uid;
        await deleteDoc(doc(db, 'users', userId, 'measurements', docId));
        clearBodyWeightCache();
    } catch (error) {
        console.error('❌ Failed to delete body weight entry:', error);
        showNotification("Couldn't delete entry", 'error');
    }
}

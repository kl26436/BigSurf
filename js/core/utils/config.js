// js/core/utils/config.js

import { coachStreamUrl } from '../data/firebase-projects.js';
import { RULE_THRESHOLDS } from '../features/training-rules.js';

// App version — single source of truth for the settings footer and any "About"
// surface. Keep in sync with package.json#version. The service-worker cache key
// tracks deploy-tier (feature-scoped), not marketing version, so those can drift.
export const APP_VERSION = '1.0.0';

export const Config = {
    // Debug
    DEBUG_MODE: typeof window !== 'undefined' && new URL(window.location).searchParams.has('debug'),

    // Workout session
    ABANDONED_WORKOUT_TIMEOUT_HOURS: 3,
    DEFAULT_REST_TIMER_SECONDS: 90,

    // Location
    GPS_MATCH_RADIUS_METERS: 500,
    // A rough position widens the match by how far off it may be, up to this.
    GPS_MAX_MATCH_RADIUS_METERS: 1000,
    // A single gym match within this distance is trusted silently. Farther
    // out (up to the match radius) the user is asked to confirm — the "match"
    // could be a saved gym near an unsaved one (adjacent hotel gyms).
    GPS_CONFIDENT_MATCH_METERS: 150,
    // A fix this inaccurate can't distinguish gyms (or even neighborhoods) —
    // treat it as no GPS and fall back to the pick-your-gym sheet instead of
    // silently offering to save garbage coordinates on a new location.
    GPS_UNUSABLE_ACCURACY_METERS: 5000,

    // PR tracking
    PR_CUTOFF_DATE: '2025-07-01',

    // UI
    EXERCISE_MODAL_HISTORY_COUNT: 5,
    RECENT_EXERCISES_COUNT: 8,

    // Firebase
    FIREBASE_TIMEOUT_MS: 10000,
    MAX_STREAK_QUERY_LIMIT: 100,

    // Training Insights (Phase 17) — VOLUME_MEV/MRV, PLATEAU_MIN_SESSIONS and
    // the DELOAD_* thresholds come from training-rules.js#RULE_THRESHOLDS,
    // the one copy the server's coach verdicts also read (AP-16).
    ...RULE_THRESHOLDS,
    INSIGHTS_MIN_WORKOUTS: 3,   // Minimum workouts needed to show insights
    COACH_RATE_LIMIT_HOURS: 24, // Hours between AI coach calls
    // 2nd-gen streaming coach endpoint (SSE), the one of the project this page
    // talks to. The v1 callable getTrainingRecommendation remains the fallback path.
    COACH_STREAM_URL: coachStreamUrl(),
    // Kill switch for the in-workout live coach (Phase 6) — a misbehaving
    // feature can be disabled by deploy without reverting code.
    LIVE_COACH_ENABLED: true,
    // Kill switch for machine photo ID (Phase 8).
    MACHINE_ID_ENABLED: true,
    // Report a problem (Dec 2026, for the first testers). false takes every
    // button for it off the screen; nothing else depends on it.
    PROBLEM_REPORTS_ENABLED: true,
    // Sharing which machines a gym has. false hides every part of it; needs
    // the shareGym functions and their rules deployed first.
    SHARED_GYMS_ENABLED: true,
    // The account firestore.rules lets read reports (isAdmin there). This only
    // decides who sees the row; the rules decide who sees the data.
    ADMIN_UID: 'YpB4kgun28TD3eSBAR8QYfkK4a13',
};

// Consistent category icons used across all screens (FA 6.0.0 compatible)
export const CATEGORY_ICONS = {
    push: 'fa-hand-paper',
    pull: 'fa-fist-raised',
    legs: 'fa-walking',
    leg: 'fa-walking',
    cardio: 'fa-heartbeat',
    core: 'fa-bullseye',
    arms: 'fa-hand-rock',
    shoulders: 'fa-arrows-alt-v',
    chest: 'fa-hand-paper',
    back: 'fa-fist-raised',
    upper: 'fa-hand-paper',
    lower: 'fa-walking',
    'full body': 'fa-child',
    fullbody: 'fa-child',
    glutes: 'fa-fire',
    other: 'fa-dumbbell',
};

// Consistent category colors used across all screens
export const CATEGORY_COLORS = {
    Push: '#4A90D9',
    Pull: '#D94A7A',
    Legs: '#7B4AD9',
    Cardio: '#D9A74A',
    Core: '#7DD35C',
    Arms: '#D96A4A',
    'Full Body': '#4AD9D9',
    Other: '#1FA9B5',
};

/**
 * Get the Font Awesome icon class for a workout category.
 * Returns full class string like 'fas fa-dumbbell'.
 * @param {string} category
 * @returns {string}
 */
export function getCategoryIcon(category) {
    const cat = (category || '').toLowerCase();
    return `fas ${CATEGORY_ICONS[cat] || CATEGORY_ICONS.other}`;
}

/**
 * Debug-gated console.log — only outputs when ?debug is in URL.
 * Use for development/diagnostic messages. Keep console.error for real errors.
 */
export function debugLog(...args) {
    if (Config.DEBUG_MODE) console.log(...args);
}

// PF-0 — perf marks, ?debug only (prod never pays for them). perfMark('auth:settings')
// after each await on the launch and dashboard paths; perfReport() prints the table
// (window.perfReport() from the console). The regression check for PF-1…PF-4.
const _perf = [];
export function perfMark(label) {
    if (Config.DEBUG_MODE) _perf.push([label, performance.now()]);
}
export function perfReport() {
    if (!Config.DEBUG_MODE || !_perf.length) return [];
    const t0 = _perf[0][1];
    const rows = _perf.map(([l, t], i) => ({ step: l, at_ms: Math.round(t - t0), delta_ms: Math.round(t - (_perf[i - 1]?.[1] ?? t)) }));
    console.table(rows);
    return rows;
}
if (typeof window !== 'undefined') window.perfReport = perfReport;

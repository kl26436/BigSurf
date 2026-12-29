// Settings UI Module - core/ui/settings-ui.js
// User-configurable settings with Firestore persistence

import { phoneApp } from '../utils/phone-app.js';
import { isAppleMobile, isInstalled } from './home-screen.js';
import { AppState } from '../utils/app-state.js';
import { answerCoach, coachAnswer, loadAgreements, termsAnswer } from '../data/agreements.js';
import { legalIsOn } from '../features/legal.js';
import { openCoachAsk } from './coach-ask.js';
import { Config, APP_VERSION } from '../utils/config.js';
import { buildLabel } from '../utils/app-update.js';
import { showNotification, escapeHtml, escapeAttr, formatHeight, parseHeightToCm, escapeJsArg } from './ui-helpers.js';
import { confirmSheet, promptSheet } from './confirm-sheet.js';
import { openSheet, closeSheet } from './sheet.js';
import { once } from './busy.js';
import { navigateTo } from './navigation.js';
import { db, doc, setDoc, getDoc } from '../data/firebase-config.js';
import { confirmDeleteAccount } from './delete-account.js';
import { exportWorkoutData } from '../data/data-manager.js';
import { isManualDeloadActive, manualDeloadEnd, MANUAL_DELOAD_WEIGHT_PCT, weekOverrideOf } from '../features/session-intent.js';
import { pickPrimaries, applyPrimaryChoice, PATTERN_LABELS } from '../features/progress-scoreboard.js';
import { MAX_MAIN_LIFTS } from '../features/exercise-clock.js';
import { inferPattern } from '../features/movement-patterns.js';
import { isOrderPlan } from '../features/plan-days.js';
import { isFCMAvailable, getPushSubscription, initializeFCM, scheduleRestNotification } from '../utils/push-notification-manager.js';
import { weekKindLabel } from '../features/plain-language.js';
import { getUnreadErrorCount } from '../utils/error-handler.js';
import { startsWithMachinesShown } from '../features/machine-display.js';
import { relocalizeBuiltIns } from '../data/builtin-weights.js';

// Default settings — merged with user overrides on load
export const DEFAULT_SETTINGS = {
    // Workout
    weightUnit: 'lbs',
    restTimerDuration: 90,
    restTimerAutoStart: true,
    restTimerVibration: true,
    restTimerSound: false,
    // Log RPE (rate of perceived exertion, 6–10) on the heaviest set. Off by
    // default so casual users aren't taxed; opt-in shows one chip row per exercise.
    trackRpe: false,
    // "Show machine on every exercise". null = not decided yet, counts as off;
    // Home decides once from history (machine-display.js startsWithMachinesShown).
    showMachineAlways: null,
    // Check your log: what someone said is right, so it isn't listed again.
    logCheckAnswers: [],
    // Manual deload week (AP-10) — { from: 'YYYY-MM-DD', weeks: 1, weightPct: -30 }
    // or null. Expires by its date window; no cleanup job. A program's own
    // week target wins when both exist (session-intent.js).
    manualDeload: null,
    // AP-23b — the generalized week override that replaced manualDeload:
    // { from, weeks, weightPct?, setDelta?, label?, reason? } or null. Set by
    // this page's Deload toggle or the coach's "lighter this week" card;
    // beats the program's week for its window (session-intent.js).
    weekOverride: null,
    // Active-workout autofill hint ("Pre-filled from last session…") is shown
    // once per user, ever — flipped true the first time it renders.
    autofillHintSeen: false,
    holdHintSeen: false, // "Hold a picture to see it move"

    // Goals
    weeklyGoal: 5,
    // Target body weight in the user's preferred unit (lbs or kg, matching weightUnit).
    // Older than goals: a body weight goal on the Goals page comes before it.
    bodyWeightGoal: null,

    // Plate Calculator
    plateLbs: [45, 35, 25, 10, 5, 2.5],
    plateKg: [20, 15, 10, 5, 2.5, 1.25],
    plateBarLbs: 45,
    plateBarKg: 20,

    // AI coach profile — grounds the coach's answers in who it's talking to.
    // Experience deliberately reuses profileExperience (one source of truth).
    coachGoal: null,      // 'cut' | 'bulk' | 'both' | 'recomp' | 'strength' | 'general' | null
    coachInjuries: null,  // free text — safety-critical, the coach must program around it
    coachNotes: null,     // free text — schedule constraints, preferences
    weeklyCoachReview: true, // Monday digest push + review doc (server checks this)
    reportCard: false,       // TP-2 — Sunday 19:30 report card message instead of the Monday digest (server checks this)
    reportCardSeen: null,    // the last week opened from Home (its Monday), so Home shows a row instead of the pictures
    timeZone: null,          // TP-2 — IANA zone for the Sunday schedule; null = America/Chicago
    liveCoachTts: false, // live coach reads answers aloud (Phase 10)

    // Profile (user can override Firebase auth displayName; other fields are opt-in)
    profileName: null,       // override display name; null = use Firebase auth
    profileHeightCm: null,   // number (cm); convert display per unit pref
    profileExperience: null, // 'beginner' | 'intermediate' | 'advanced'

    // Dashboard / drill-down time range (W/M/3M/6M/Y/All). One canonical range
    // shared by the dashboard hero and every drill-down; persisted so the pick
    // survives reloads. Matches DEFAULT_RANGE in range-filter.js.
    dashboardRange: 'M',

    // How the machine lists were last sorted: 'part' | 'maker' | 'type'
    machineSort: 'part',

    // Meta
    hasCompletedOnboarding: false,
    seenTips: [],
    // Where the "Which gym is this?" bar was closed: positions, newest 20. It
    // doesn't ask again there. NoGps: closed with no position to remember.
    gymAskClosed: [],
    gymAskClosedNoGps: false,
    // How many times the freestyle "Save as workout" completion banner was
    // dismissed. After a few, the ask shrinks to a quiet one-line link — the
    // freestyler persona never converts, and a full banner forever reads as
    // the app insisting he's using it wrong. Never disappears entirely.
    freestyleSaveDismissals: 0,
    // Dismissed coach insight-chip signatures (e.g. 'plateau:bench press') —
    dismissedCoachChips: [],
    // CP-7 line-gap answers (`${gym}|${catalogMachineId}`) — yes/no/not sure
    // are all final for that machine at that gym; capped at 200.
};

let saveTimeout = null;

// The experience level picker, used by
// the Profile detail editor (showExperiencePicker).

const EXPERIENCE_OPTIONS = [
    { value: 'beginner',     label: 'Beginner',     desc: '< 1 year consistent training', icon: 'fa-seedling' },
    { value: 'intermediate', label: 'Intermediate', desc: '1–3 years training',           icon: 'fa-fire' },
    { value: 'advanced',     label: 'Advanced',     desc: '3+ years, know your lifts',    icon: 'fa-bolt' },
];

/**
 * Load user settings from Firestore and merge with defaults.
 * Called once on app initialization after auth.
 */
// The settings doc was actually READ this session. Until it is, a save writes
// only the keys changed here (merge) — the defaults standing in for an
// unreadable doc (offline, nothing cached) must never overwrite the real one.
let _settingsLoaded = false;
const _dirtyKeys = new Set();

export async function loadUserSettings() {
    if (!AppState.currentUser) return;
    _settingsLoaded = false;

    try {
        const settingsDoc = await getDoc(doc(db, 'users', AppState.currentUser.uid, 'preferences', 'settings'));
        const userSettings = settingsDoc.exists() ? settingsDoc.data() : {};

        // Merge: user overrides take precedence, defaults fill gaps
        // Keys changed before the read landed win over what was stored.
        const early = Object.fromEntries([..._dirtyKeys].map(k => [k, AppState.settings?.[k]]));
        AppState.settings = { ...DEFAULT_SETTINGS, ...userSettings, ...early };
        _settingsLoaded = true;
        // The app doesn't ask for a birthday any more, and doesn't keep one.
        const hadBirthday = Boolean(userSettings.profileBirthday);
        delete AppState.settings.profileBirthday;
        if (hadBirthday) debouncedSaveSettings();

        // Apply to runtime config
        applySettingsToConfig();
    } catch (error) {
        console.error('❌ Error loading settings:', error);
        AppState.settings = { ...DEFAULT_SETTINGS, ...(AppState.settings || {}) };
    }
}

/**
 * Apply loaded settings to the runtime Config object.
 */
function applySettingsToConfig() {
    const s = AppState.settings;
    if (s.restTimerDuration) Config.DEFAULT_REST_TIMER_SECONDS = s.restTimerDuration;
    if (s.weightUnit) AppState.globalUnit = s.weightUnit;
    // Built-in starter and library weights follow the unit. A new user picks
    // kg in setup AFTER the workouts loaded, so converting only at load
    // would miss them (Dec 2026).
    relocalizeBuiltIns(AppState);
    if (s.weeklyGoal) Config.WEEKLY_GOAL = s.weeklyGoal;
    // Seed the shared range from the persisted pick so dashboard + drill-downs
    // open on the user's last-used range instead of the cold-start default.
    if (s.dashboardRange) AppState.dashboardRange = s.dashboardRange;
}

/**
 * Update a single setting. Saves immediately (debounced).
 */
export function updateSetting(key, value) {
    if (!AppState.settings) AppState.settings = { ...DEFAULT_SETTINGS };
    AppState.settings[key] = value;
    _dirtyKeys.add(key);
    applySettingsToConfig();
    debouncedSaveSettings();
}

/**
 * Decide "Show machine on every exercise" once, from what this person already
 * logs. Only for a settings doc that was really read: a default standing in for
 * an unreadable one must not overwrite a choice.
 */
export function decideShowMachines(workouts) {
    if (!_settingsLoaded || (AppState.settings?.showMachineAlways ?? null) !== null) return;
    const show = startsWithMachinesShown(workouts);
    if (show !== null) updateSetting('showMachineAlways', show);
}

/**
 * Debounced save to Firestore (500ms).
 */
function debouncedSaveSettings() {
    if (saveTimeout) clearTimeout(saveTimeout);
    saveTimeout = setTimeout(async () => {
        if (!AppState.currentUser) return;
        try {
            const ref = doc(db, 'users', AppState.currentUser.uid, 'preferences', 'settings');
            if (_settingsLoaded) {
                await setDoc(ref, AppState.settings);
            } else {
                const changed = Object.fromEntries([..._dirtyKeys].map(k => [k, AppState.settings[k] ?? null]));
                await setDoc(ref, changed, { merge: true });
            }
            _dirtyKeys.clear();
        } catch (error) {
            console.error('❌ Error saving settings:', error);
        }
    }, 500);
}

/**
 * Helper: build a segmented control HTML string.
 * @param {string} settingKey - The setting to update
 * @param {Array<{value:*, label:string}>} options
 * @param {*} currentValue
 * @param {string} [parseType] - 'int' to parseInt the value
 */
function segmented(settingKey, options, currentValue, parseType) {
    return `<div class="segmented">${options.map(o =>
        `<button class="${o.value === currentValue ? 'active' : ''}" data-val="${o.value}"
            onclick="updateSetting('${settingKey}', ${parseType === 'int' ? o.value : `'${o.value}'`}); this.parentElement.querySelectorAll('button').forEach(b=>b.classList.remove('active')); this.classList.add('active');">${escapeHtml(o.label)}</button>`
    ).join('')}</div>`;
}

/** "Deload week" settings row (AP-10). */
function manualDeloadRowHTML(s) {
    const today = AppState.getTodayDateString();
    const override = weekOverrideOf(s);
    const on = isManualDeloadActive(override, today);
    return `
                <div class="srow">
                    <div class="srow-icon ic-primary"><i class="fas fa-feather"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Lighter week</div>
                        <div class="srow-desc" id="manual-deload-desc">${escapeHtml(manualDeloadDesc(override, on))}</div>
                    </div>
                    <button class="toggle ${on ? 'on' : ''}" onclick="toggleManualDeload(this)" aria-label="Lighter week" aria-pressed="${on}"></button>
                </div>`;
}

function manualDeloadDesc(override, on) {
    if (!on) return `${Math.abs(MANUAL_DELOAD_WEIGHT_PCT)}% lighter for one week — no plan needed`;
    const end = manualDeloadEnd(override);
    const endLabel = end ? new Date(`${end}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) : '';
    const levers = [];
    if (typeof override.weightPct === 'number') levers.push(`${Math.abs(override.weightPct)}% ${override.weightPct < 0 ? 'lighter' : 'heavier'}`);
    if (typeof override.setDelta === 'number' && override.setDelta) levers.push(`${override.setDelta > 0 ? '+' : ''}${override.setDelta} set${Math.abs(override.setDelta) === 1 ? '' : 's'}`);
    if (!levers.length) levers.push(`${Math.abs(MANUAL_DELOAD_WEIGHT_PCT)}% lighter`);
    // B10 — the week's kind in plain words (TP-0); override.label is a stored
    // key ('Deload'), never copy.
    return `${weekKindLabel(override)} through ${endLabel} · ${levers.join(' · ')}`;
}

/** Toggle the manual deload week; the next workouts start lighter. */
export function toggleManualDeload(btn) {
    const turnOn = !btn?.classList.contains('on');
    const value = turnOn
        ? { from: AppState.getTodayDateString(), weeks: 1, weightPct: MANUAL_DELOAD_WEIGHT_PCT, label: 'Deload' }
        : null;
    updateSetting('weekOverride', value);
    // The legacy field must not resurrect a window this toggle turned off.
    if (AppState.settings?.manualDeload) updateSetting('manualDeload', null);
    btn?.classList.toggle('on', turnOn);
    btn?.setAttribute('aria-pressed', String(turnOn));
    const desc = document.getElementById('manual-deload-desc');
    if (desc) desc.textContent = manualDeloadDesc(value, turnOn);
    showNotification(turnOn ? 'Lighter week on — workouts you start this week begin lighter' : 'Lighter week off', 'success', 2500);
}

/**
 * Helper: build a toggle button HTML string.
 */
/** iPhones don't let web apps vibrate, so the vibration switch would do nothing there. The iPhone app can. */
function canVibrate() {
    return Boolean(phoneApp()) || typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function';
}

function toggleBtn(settingKey, isOn, label) {
    // A switch needs a name and a state for screen readers (C-10).
    return `<button class="toggle ${isOn ? 'on' : ''}" aria-label="${escapeAttr(label)}" aria-pressed="${!!isOn}" onclick="this.classList.toggle('on'); this.setAttribute('aria-pressed', this.classList.contains('on')); updateSetting('${settingKey}', this.classList.contains('on'));"></button>`;
}

/**
 * Render the settings page into #settings-content.
 */
/**
 * Passive trust-level indicator (Phase 9): auto mode is toggled through the
 * coach, but checking which mode you're in shouldn't need a chat round trip.
 */
function programTrustDesc() {
    const p = AppState._activeProgram;
    if (p === undefined) return 'Checking…';
    if (!p) return coachAnswer() === true ? 'No plan yet — ask the coach to build one' : 'No plan yet';
    const auto = (p.trustLevel || 'propose') === 'auto_confirm';
    return `${p.name || 'Your plan'} — ${auto ? 'auto mode on, Start confirms each session' : 'propose-only, the coach suggests and you tap'}`;
}

/** The one switch for everything that goes to Anthropic. */
function coachRowHTML() {
    const on = coachAnswer() === true;
    return `
                <div class="srow">
                    <div class="srow-icon ic-primary"><i class="fas fa-comment-dots"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">AI coach</div>
                        <div class="srow-desc">Sends your training to Anthropic to answer you. Off: nothing is sent</div>
                    </div>
                    <button class="toggle ${on ? 'on' : ''}" id="ai-coach-toggle" aria-label="AI coach" aria-pressed="${on}" onclick="toggleAiCoach()"></button>
                </div>`;
}

export function toggleAiCoach() {
    if (coachAnswer() !== true) { openCoachAsk('coach'); return; }
    answerCoach(false).catch((e) => {
        console.error('❌ Turning off the coach failed:', e);
        showNotification('Couldn’t save that. Try again', 'error');
    });
}

/** It was turned on or off, here or in the coach. */
function drawCoachRow() {
    const on = coachAnswer() === true;
    const toggle = document.getElementById('ai-coach-toggle');
    toggle?.classList.toggle('on', on);
    toggle?.setAttribute('aria-pressed', String(on));
    document.getElementById('weekly-review-row')?.classList.toggle('hidden', !on);
}

function aboutHTML() {
    if (!legalIsOn()) return '';
    const agreed = termsAnswer()?.at;
    const day = agreed ? (agreed.toDate?.() || new Date(agreed)).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }) : '';
    const row = (page, icon, name, desc = '') => `
                <div class="srow srow--clickable" onclick="openLegalPage('${page}')">
                    <div class="srow-icon ic-muted"><i class="fas ${icon}"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">${name}</div>
                        ${desc ? `<div class="srow-desc">${desc}</div>` : ''}
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>`;
    return `
            <!-- About -->
            <div class="group-label">About</div>
            <div class="group">
                ${row('support', 'fa-life-ring', 'Support')}
                ${row('privacy', 'fa-lock', 'Privacy policy')}
                ${row('terms', 'fa-file-lines', 'Terms', day && `You agreed on ${escapeHtml(day)}`)}
                ${row('health', 'fa-heart-pulse', 'Health data notice')}
            </div>`;
}

export function renderSettings() {
    const container = document.getElementById('settings-content');
    if (!container) return;

    const s = AppState.settings || DEFAULT_SETTINGS;
    const user = AppState.currentUser;
    const displayName = user?.displayName || 'User';
    const email = user?.email || '';
    const photoURL = user?.photoURL || '';
    // The error log's door moved here from the More menu (UD-1); its badge
    // keeps the id error-log-ui.js#updateBadge looks for.
    const unreadErrors = getUnreadErrorCount();

    container.innerHTML = `
        <div class="settings-page">

            <!-- Profile card -->
            <div class="profile-card" onclick="openProfile()">
                <div class="profile-avatar">
                    ${photoURL ? `<img src="${escapeAttr(photoURL)}" alt="">` : ''}
                </div>
                <div class="profile-info">
                    <div class="profile-name">${escapeHtml(displayName)}</div>
                    <div class="profile-email">${escapeHtml(email)}</div>
                </div>
                <i class="fas fa-chevron-right profile-card__chev"></i>
            </div>

            <!-- Preferences -->
            <div class="group-label">Preferences</div>
            <div class="group">
                <div class="srow">
                    <div class="srow-icon ic-blue"><i class="fas fa-weight-hanging"></i></div>
                    <div class="srow-info"><div class="srow-name">Weight unit</div></div>
                    ${segmented('weightUnit', [
                        { value: 'lbs', label: 'lb' },
                        { value: 'kg', label: 'kg' },
                    ], s.weightUnit)}
                </div>
                <div class="srow">
                    <div class="srow-icon ic-primary"><i class="fas fa-stopwatch"></i></div>
                    <div class="srow-info"><div class="srow-name">Rest timer</div></div>
                    ${segmented('restTimerDuration', [
                        { value: 60, label: '60s' },
                        { value: 90, label: '90s' },
                        { value: 120, label: '120s' },
                        { value: 180, label: '180s' },
                    ], s.restTimerDuration, 'int')}
                </div>
                <div class="srow srow--clickable" onclick="restartOnboarding()">
                    <div class="srow-icon ic-muted"><i class="fas fa-flag-checkered"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Run setup again</div>
                        <div class="srow-desc">Revisit the setup questions to update your answers</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
            </div>

            <!-- Training -->
            <div class="group-label">Training</div>
            <div class="group">
                <div class="srow">
                    <div class="srow-icon ic-primary"><i class="fas fa-bell"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Rest timer sound</div>
                        <div class="srow-desc">Chime when rest period ends</div>
                    </div>
                    ${toggleBtn('restTimerSound', s.restTimerSound, 'Rest timer sound')}
                </div>
                <div class="srow">
                    <div class="srow-icon ic-primary"><i class="fas fa-play-circle"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Auto-start timer</div>
                        <div class="srow-desc">Start rest timer after completing a set</div>
                    </div>
                    ${toggleBtn('restTimerAutoStart', s.restTimerAutoStart, 'Auto-start timer')}
                </div>
                ${canVibrate() ? `
                <div class="srow">
                    <div class="srow-icon ic-warning"><i class="fas fa-mobile-alt"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Timer vibration</div>
                        <div class="srow-desc">Vibrate when rest timer expires</div>
                    </div>
                    ${toggleBtn('restTimerVibration', s.restTimerVibration, 'Timer vibration')}
                </div>` : ''}
                <div class="srow">
                    <div class="srow-icon ic-primary"><i class="fas fa-gauge-high"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Track effort</div>
                        <div class="srow-desc">Rate how hard your heaviest set felt (6–10) on each exercise</div>
                    </div>
                    ${toggleBtn('trackRpe', s.trackRpe, 'Track effort')}
                </div>
                <div class="srow">
                    <div class="srow-icon ic-primary"><i class="fas fa-cog"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Show machine on every exercise</div>
                        <div class="srow-desc">Off: only where you've picked one</div>
                    </div>
                    ${toggleBtn('showMachineAlways', s.showMachineAlways === true, 'Show machine on every exercise')}
                </div>
                ${manualDeloadRowHTML(s)}
                <div class="srow srow--clickable" onclick="openPrimaryLiftsSheet()">
                    <div class="srow-icon ic-primary"><i class="fas fa-chart-line"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Main lifts</div>
                        <div class="srow-desc">${escapeHtml(primaryLiftsDesc())}</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow">
                    <div class="srow-icon ic-purple"><i class="fas fa-map-marker-alt"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Auto-detect gym</div>
                        <div class="srow-desc">Use GPS to match your gyms</div>
                    </div>
                    ${toggleBtn('autoDetectLocation', s.autoDetectLocation !== false, 'Auto-detect gym')}
                </div>
                ${Config.SHARED_GYMS_ENABLED ? `<div class="srow">
                    <div class="srow-icon ic-purple"><i class="fas fa-users"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Help fill in gym lists</div>
                        <div class="srow-desc">Only at gyms you share. Off: nothing new goes out. To take a gym off, open its details.</div>
                    </div>
                    ${toggleBtn('shareGymLists', s.shareGymLists !== false, 'Help fill in gym lists')}
                </div>` : ''}
            </div>

            <!-- AI coach profile -->
            <div class="group-label">Coach</div>
            <div class="group">
                ${coachRowHTML()}
                <div class="srow srow--clickable" onclick="editCoachInjuries()">
                    <div class="srow-icon ic-warning"><i class="fas fa-band-aid"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Injuries or limitations</div>
                        <div class="srow-desc">${escapeHtml(s.coachInjuries || 'None listed — the coach plans around these')}</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow srow--clickable" onclick="editCoachNotes()">
                    <div class="srow-icon ic-blue"><i class="fas fa-sticky-note"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Coach notes</div>
                        <div class="srow-desc">${escapeHtml(s.coachNotes || 'Schedule, preferences — anything the coach should know')}</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow srow--clickable" onclick="openCoachMemorySheet()">
                    <div class="srow-icon ic-purple"><i class="fas fa-brain"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">What your coach remembers</div>
                        <div class="srow-desc">Facts saved from your conversations — view and delete</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow${coachAnswer() === true ? '' : ' hidden'}" id="weekly-review-row">
                    <div class="srow-icon ic-primary"><i class="fas fa-calendar-week"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Weekly coach review</div>
                        <div class="srow-desc">A short Monday digest of your training week</div>
                    </div>
                    ${toggleBtn('weeklyCoachReview', s.weeklyCoachReview !== false, 'Weekly coach review')}
                </div>
                <div class="srow">
                    <div class="srow-icon ic-primary"><i class="fas fa-clipboard-check"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Report card on Sunday night</div>
                        <div class="srow-desc">A message when your week is ready, instead of the Monday review</div>
                    </div>
                    <button class="toggle ${s.reportCard === true ? 'on' : ''}" aria-label="Report card on Sunday night" aria-pressed="${s.reportCard === true}" onclick="this.classList.toggle('on'); this.setAttribute('aria-pressed', this.classList.contains('on')); reportCardRemind(this.classList.contains('on'));"></button>
                </div>
                <div class="srow srow--clickable" onclick="settingsProgramRowTap()">
                    <div class="srow-icon ic-primary"><i class="fas fa-flag-checkered"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Plan</div>
                        <div class="srow-desc" id="program-trust-desc">${escapeHtml(programTrustDesc())}</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow srow--clickable" onclick="openWeekPlanSheet()">
                    <div class="srow-icon ic-blue"><i class="fas fa-calendar-alt"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">${isOrderPlan(AppState._weekPlan) ? 'Your days' : 'Your week'}</div>
                        <div class="srow-desc">${isOrderPlan(AppState._weekPlan) ? `${AppState._weekPlan.order.length} days in order, then repeat` : 'Which workout is on which day'}</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
            </div>

            <!-- Notifications (diagnostics) -->
            <div class="group-label">Notifications</div>
            <div class="group" id="notif-diag-group">
                ${renderNotificationDiagnostics()}
            </div>

            <!-- Connections -->
            <div class="group-label">Connections</div>
            <div class="group">
                <div id="withings-settings-item" class="srow srow--clickable" onclick="handleWithingsSettingsAction()">
                    <div class="srow-icon ic-blue"><i class="fas fa-link"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Withings</div>
                        <div class="srow-desc" id="withings-status-text">Weight & body composition</div>
                    </div>
                    <div class="srow-right" id="withings-status-icon">
                        <span class="srow-connect">Connect</span>
                    </div>
                </div>
            </div>

            <!-- Manage -->
            <div class="group-label">Manage</div>
            <div class="group">
                <div class="srow srow--clickable" onclick="openGymsAndMachines()">
                    <div class="srow-icon ic-muted"><i class="fas fa-location-dot"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Gyms &amp; machines</div>
                        <div class="srow-desc">Where you train and what's there</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow srow--clickable" onclick="rebuildPRsFromSettings()">
                    <div class="srow-icon ic-muted"><i class="fas fa-sync-alt"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Rebuild PRs</div>
                        <div class="srow-desc">Recalculate from workout history</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
            </div>

            <!-- Data -->
            <div class="group-label">Data</div>
            <div class="group">
                <div class="srow srow--clickable" onclick="exportWorkoutData(window.AppState)">
                    <div class="srow-icon ic-muted"><i class="fas fa-download"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Export all data</div>
                        <div class="srow-desc">Download everything as a JSON file</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow srow--clickable" onclick="exportWorkoutDataAsCSV()">
                    <div class="srow-icon ic-muted"><i class="fas fa-table"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Export workouts</div>
                        <div class="srow-desc">Every set, as a spreadsheet</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow srow--clickable" onclick="exportDataForAI(window.AppState)">
                    <div class="srow-icon ic-muted"><i class="fas fa-comment-dots"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Export for ChatGPT</div>
                        <div class="srow-desc">JSON with workouts, body weight &amp; DEXA</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow srow--clickable" onclick="showImportModal()">
                    <div class="srow-icon ic-muted"><i class="fas fa-upload"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Import</div>
                        <div class="srow-desc">Add back what's in an export file</div>
                    </div>
                    <i class="fas fa-chevron-right srow-chev"></i>
                </div>
                <div class="srow srow--clickable" onclick="showErrorLog()">
                    <div class="srow-icon ic-muted"><i class="fas fa-bug"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Error log</div>
                        <div class="srow-desc">What went wrong lately — for bug reports</div>
                    </div>
                    <div class="srow-right">
                        <span id="error-log-badge" class="error-badge${unreadErrors ? '' : ' hidden'}">${unreadErrors > 99 ? '99+' : unreadErrors}</span>
                        <i class="fas fa-chevron-right srow-chev"></i>
                    </div>
                </div>
            </div>

            ${aboutHTML()}

            <!-- Danger zone. Delete account sits here, not a tap deeper, because
                 Apple requires it to be easy to find (and the privacy policy
                 says "Settings → Delete account"); the confirm sheet + typed
                 DELETE step is what guards against mis-taps. -->
            <div class="group-label group-label--danger">Danger zone</div>
            <div class="group">
                <div class="srow srow--clickable" onclick="signOutUser()">
                    <div class="srow-icon ic-danger"><i class="fas fa-sign-out-alt"></i></div>
                    <div class="srow-info"><div class="srow-name srow-name--danger">Sign out</div></div>
                </div>
                <div class="srow srow--clickable" onclick="confirmDeleteAccount()">
                    <div class="srow-icon ic-danger"><i class="fas fa-user-xmark"></i></div>
                    <div class="srow-info">
                        <div class="srow-name srow-name--danger">Delete account</div>
                        <div class="srow-desc">Permanently erase your account and all your data</div>
                    </div>
                </div>
            </div>

            <div class="settings-footer">
                Big Surf Fit v${escapeHtml(APP_VERSION)}${buildLabel() ? `<br>Build ${escapeHtml(buildLabel())}` : ''}
            </div>
        </div>
    `;

    // Program row hydrates once the active program is known (same hydrate-once
    // pattern as the dashboard — undefined means not fetched yet).
    if (AppState._activeProgram === undefined) {
        import('../features/program-session.js').then(async m => {
            await m.loadActiveProgram();
            const el = document.getElementById('program-trust-desc');
            if (el) el.textContent = programTrustDesc();
        }).catch(() => {});
    }

    if (coachAnswer() === undefined) loadAgreements().then(drawCoachRow);

    // Update Withings connection status after DOM is ready
    if (window._withingsConnected !== undefined && window.updateWithingsUI) {
        window.updateWithingsUI(window._withingsConnected);
    } else {
        import('../features/withings-integration.js').then(({ getWithingsStatus }) => {
            getWithingsStatus().then(status => {
                if (window.updateWithingsUI) {
                    window._withingsConnected = status.connected;
                    window.updateWithingsUI(status.connected, status.lastSync);
                }
            });
        });
    }
}

// ===================================================================
// ONBOARDING
// ===================================================================

// One screen: what the app is, lb or kg, how to start. Days a week, experience
// and weight goal used to be asked here; they live in Profile and Settings, and
// the plan questions ask them when they're about to be used.
let onboardingUnit = 'lbs';
let onboardingIsRerun = false;

/** Pounds where gyms use pounds, kilos everywhere else. The buttons are right there if it's wrong. */
export function likelyUnit(language) {
    const region = /[-_]([A-Za-z]{2})\b/.exec(language || '')?.[1]?.toUpperCase();
    return !region || ['US', 'CA', 'LR', 'MM'].includes(region) ? 'lbs' : 'kg';
}

/**
 * Check if onboarding should show. Called after auth + settings load.
 */
export async function checkOnboarding() {
    if (!AppState.currentUser) return;
    if (AppState.settings?.hasCompletedOnboarding) return;

    showOnboarding();
}

function showOnboarding({ rerun = false } = {}) {
    onboardingIsRerun = rerun;
    // Someone part-way through the old five screens already chose a unit.
    const chosen = rerun || AppState.settings?.onboardingStep > 0 || AppState.settings?.weightUnit === 'kg';
    onboardingUnit = chosen ? (AppState.settings?.weightUnit || 'lbs') : likelyUnit(navigator.language);

    const overlay = document.createElement('div');
    overlay.id = 'onboarding-overlay';
    overlay.className = 'onboarding-overlay';
    document.body.appendChild(overlay);

    renderOnboarding();
}

function renderOnboarding() {
    const overlay = document.getElementById('onboarding-overlay');
    if (!overlay) return;
    const unitButton = (unit, label) =>
        `<button type="button" class="${onboardingUnit === unit ? 'active' : ''}" aria-pressed="${onboardingUnit === unit}" onclick="onboardingSetUnit('${unit}')">${label}</button>`;
    const choice = (how, icon, name, desc) => `
        <button type="button" class="onb-option onb-start" onclick="completeOnboarding('${how}')">
            <span class="onb-option__icon ic-primary"><i class="fas ${icon}" aria-hidden="true"></i></span>
            <span class="onb-option__info">
                <span class="onb-option__name">${name}</span>
                <span class="onb-option__desc">${desc}</span>
            </span>
            <i class="fas fa-chevron-right" aria-hidden="true"></i>
        </button>`;

    overlay.innerHTML = `
        <div class="onb-content">
            <img class="onb-mark" src="assets/brand/mark-256.png" alt="">
            <div class="onb-title">Log your lifts, beat last time</div>
            <div class="onb-desc">Tick off each set. Next time, your last numbers are already filled in.</div>

            <div class="onb-unit-group">
                <div class="group-label">I lift in</div>
                <div class="segmented onb-segmented">
                    ${unitButton('lbs', 'Pounds (lb)')}
                    ${unitButton('kg', 'Kilograms (kg)')}
                </div>
            </div>

            <div class="group-label">How do you want to start?</div>
            <div class="onb-options">
                ${choice('own', 'fa-plus', 'I know what I’m doing today', 'Start now and add exercises as you go')}
                ${choice('plan', 'fa-calendar-check', 'Make me a plan', 'A few questions, then pick from three')}
                ${choice('ready', 'fa-list-ul', 'Show me a workout', 'Pick a ready-made one and follow along')}
            </div>
        </div>
        <div class="onb-footer onb-footer--quiet">
            <button type="button" class="btn-text" onclick="completeOnboarding()">Look around first</button>
        </div>
    `;
}

export function onboardingSetUnit(unit) {
    onboardingUnit = unit;
    renderOnboarding();
}

/** Prompt-based editor for Target weight (in the user's unit). */
export async function editBodyWeightGoal() {
    const s = AppState.settings || DEFAULT_SETTINGS;
    const unitLabel = s.weightUnit === 'kg' ? 'kg' : 'lb';
    const current = s.bodyWeightGoal != null ? String(s.bodyWeightGoal) : '';
    const next = await promptSheet({
        title: `Target weight in ${unitLabel}`,
        message: 'Leave blank to clear your goal.',
        initialValue: current,
        confirmLabel: 'Save',
    });
    if (next == null) return;
    if (next.trim() === '') {
        updateSetting('bodyWeightGoal', null);
        return;
    }
    const n = parseFloat(next);
    if (!isFinite(n) || n <= 0) {
        showNotification('Enter a positive number', 'warn');
        return;
    }
    updateSetting('bodyWeightGoal', Math.round(n * 10) / 10);
}

/** @param {'own'|'ready'} [how] - go straight into a workout; nothing = just Home. */
export async function completeOnboarding(how) {
    if (onboardingUnit !== AppState.settings?.weightUnit) updateSetting('weightUnit', onboardingUnit);
    // The old default of 5 made a first week read "1 of 5". Three until they say otherwise.
    if (!onboardingIsRerun && AppState.settings?.weeklyGoal === DEFAULT_SETTINGS.weeklyGoal) updateSetting('weeklyGoal', 3);
    updateSetting('hasCompletedOnboarding', true);
    updateSetting('onboardingStep', 0);

    document.getElementById('onboarding-overlay')?.remove();
    if (how === 'own') await window.startFreestyleWorkout();
    else if (how === 'ready') navigateTo('ready-workouts');
    else if (how === 'plan') await window.openPlanStart('setup');
    else import('../features/first-use-tips.js').then((m) => m.showFirstUseTip('more-menu')).catch(() => {});
}

/** Run setup again from Settings. Keeps every other setting as it is. */
export function restartOnboarding() {
    document.getElementById('onboarding-overlay')?.remove();
    showOnboarding({ rerun: true });
}

// ===================================================================
// PROFILE DETAIL (§5)
// ===================================================================

/** Open the Profile detail page. */
export function openProfile() {
    navigateTo('profile-section');
    renderProfileDetail();
}

/** Render the Profile detail page with editable fields. */
export function renderProfileDetail() {
    const container = document.getElementById('profile-content');
    if (!container) return;

    const s = AppState.settings || DEFAULT_SETTINGS;
    const user = AppState.currentUser;
    const authName = user?.displayName || 'User';
    const email = user?.email || '';
    const photoURL = user?.photoURL || '';
    const displayName = s.profileName || authName;

    // Height display follows weightUnit: lbs → ft/in, kg → cm. Storage stays cm.
    const heightDisplay = s.profileHeightCm != null
        ? formatHeight(s.profileHeightCm, s.weightUnit)
        : 'Not set';
    // Fall back to the legacy `experienceLevel` key so answers entered during
    // earlier onboarding builds still display here. Writes always go to
    // profileExperience going forward.
    const expKey = s.profileExperience || s.experienceLevel;
    const exp = expKey
        ? expKey.charAt(0).toUpperCase() + expKey.slice(1)
        : 'Not set';

    container.innerHTML = `
        <div class="profile-detail">
            <div class="profile-hero">
                <div class="profile-hero__avatar">
                    ${photoURL ? `<img src="${escapeAttr(photoURL)}" alt="">` : escapeHtml((displayName || '?').charAt(0).toUpperCase())}
                </div>
                <div class="profile-hero__name">${escapeHtml(displayName)}</div>
                <div class="profile-hero__email">${escapeHtml(email)}</div>
            </div>

            <div class="group-label">Account</div>
            <div class="group">
                <div class="srow srow--clickable" onclick="editProfileName()">
                    <div class="srow-icon ic-primary"><i class="fas fa-user"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Name</div>
                    </div>
                    <div class="srow-right">
                        <span class="srow-value">${escapeHtml(displayName)}</span>
                        <i class="fas fa-chevron-right srow-chev"></i>
                    </div>
                </div>
            </div>

            <div class="group-label">Fitness profile</div>
            <div class="group">
                <div class="srow srow--clickable" onclick="editProfileHeight()">
                    <div class="srow-icon ic-blue"><i class="fas fa-ruler-vertical"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Height</div>
                    </div>
                    <div class="srow-right">
                        <span class="srow-value">${escapeHtml(heightDisplay)}</span>
                        <i class="fas fa-chevron-right srow-chev"></i>
                    </div>
                </div>
                <div class="srow srow--clickable" onclick="editProfileExperience()">
                    <div class="srow-icon ic-purple"><i class="fas fa-medal"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Experience</div>
                    </div>
                    <div class="srow-right">
                        <span class="srow-value">${escapeHtml(exp)}</span>
                        <i class="fas fa-chevron-right srow-chev"></i>
                    </div>
                </div>
            </div>
        </div>
    `;
}

/** Prompt-based editors for each profile field. */
export async function editCoachInjuries() {
    const s = AppState.settings || DEFAULT_SETTINGS;
    const next = await promptSheet({
        title: 'Injuries or limitations',
        message: 'The coach never plans exercises that load these without flagging it.',
        initialValue: s.coachInjuries || '',
        placeholder: 'e.g. bad left shoulder, no deep squats',
        confirmLabel: 'Save',
    });
    if (next != null) {
        updateSetting('coachInjuries', next.trim() || null);
        renderSettings();
    }
}

export async function editCoachNotes() {
    const s = AppState.settings || DEFAULT_SETTINGS;
    const next = await promptSheet({
        title: 'Coach notes',
        message: 'Schedule constraints, style preferences — anything durable.',
        initialValue: s.coachNotes || '',
        placeholder: 'e.g. 45-minute lunch sessions, hates burpees',
        confirmLabel: 'Save',
    });
    if (next != null) {
        updateSetting('coachNotes', next.trim() || null);
        renderSettings();
    }
}

// ── Coach memory transparency (Phase 4) ─────────────────────────────
// The coach stores durable facts via its remember_fact tool. Users must be
// able to SEE and REMOVE that memory — this sheet is the window into it.

export async function openCoachMemorySheet() {
    if (!AppState.currentUser) return;

    let facts;
    try {
        const snap = await getDoc(doc(db, 'users', AppState.currentUser.uid, 'preferences', 'coachMemory'));
        facts = snap.exists() ? (snap.data().facts || []) : [];
    } catch (e) {
        console.error('❌ Coach memory load failed:', e);
        showNotification("Couldn't load coach memory", 'error');
        return;
    }

    // SH-3b: chrome from the sheet primitive; re-opening replaces in place.
    openSheet({
        id: 'coach-memory-sheet',
        title: 'What your coach remembers',
        subtitle: 'Saved from your conversations — delete anything',
        bodyId: 'coach-memory-body',
        bodyHTML: renderCoachMemoryBody(facts),
        actions: [{ label: 'Done', onClick: 'closeCoachMemorySheet()', primary: true }],
    });
}

function renderCoachMemoryBody(facts) {
    if (!facts.length) {
        return `
            <div class="empty-state-compact">
                <i class="fas fa-brain"></i>
                <p>Nothing remembered yet</p>
                <p class="empty-state-hint">Tell the coach durable things — injuries, schedule, preferences — and they'll show up here.</p>
            </div>
        `;
    }
    return facts.map(f => `
        <div class="js-row">
            <div class="srow-info">
                <div class="srow-name">${escapeHtml(f.text)}</div>
                <div class="srow-desc">${escapeHtml((f.createdAt || '').slice(0, 10))}</div>
            </div>
            <button class="btn-text" onclick="deleteCoachFact('${escapeJsArg(f.id)}')" aria-label="Forget this">
                <i class="fas fa-trash"></i>
            </button>
        </div>
    `).join('');
}

export async function deleteCoachFact(factId) {
    const ok = await confirmSheet({
        title: 'Forget this?',
        message: "The coach won't factor it into future advice.",
        confirmLabel: 'Forget it',
        cancelLabel: 'Keep it',
        destructive: true,
    });
    if (!ok || !AppState.currentUser) return;
    try {
        const ref = doc(db, 'users', AppState.currentUser.uid, 'preferences', 'coachMemory');
        const snap = await getDoc(ref);
        const facts = (snap.exists() ? (snap.data().facts || []) : []).filter(f => f.id !== factId);
        await setDoc(ref, { facts }, { merge: true });
        const body = document.getElementById('coach-memory-body');
        if (body) body.innerHTML = renderCoachMemoryBody(facts);
        showNotification('Forgotten', 'success', 1200);
    } catch (e) {
        console.error('❌ Coach fact delete failed:', e);
        showNotification("Couldn't delete — try again", 'error');
    }
}

export function closeCoachMemorySheet(immediate = false) {
    closeSheet('coach-memory-sheet', { immediate });
}

// ── Main lifts picker (AP-21) ───────────────────────────────────────
// The dashboard scoreboard tracks the exercises tagged role:'primary' in the
// user's templates (else it picks the most-trained compound per movement
// pattern). This sheet makes the tag a choice, not a guess. A primary is
// also never rotated by the variety engine — the same meaning, one field.

const normName = (s) => String(s || '').trim().toLowerCase();

/** Active templates the user owns (defaults can't carry a role). */
function editableTemplates() {
    return (AppState.workoutPlans || []).filter(t => t?.isCustom && !t.isDefault && !t.archived && Array.isArray(t.exercises));
}

function taggedPrimaryNames() {
    const out = new Set();
    for (const t of editableTemplates()) {
        for (const ex of t.exercises) if (ex?.role === 'primary') out.add(normName(ex.machine || ex.name));
    }
    return out;
}

function primaryLiftsDesc() {
    const n = taggedPrimaryNames().size;
    return n ? `${n} picked — the dashboard trend tracks these` : 'Picked automatically from your training';
}

export function openPrimaryLiftsSheet() {
    const lifts = new Map();
    for (const t of editableTemplates()) {
        for (const ex of t.exercises) {
            const name = ex?.machine || ex?.name;
            if (!name) continue;
            const key = normName(name);
            const row = lifts.get(key) || { name, pattern: inferPattern({ ...ex, name }), templates: [] };
            row.templates.push(t.name || t.day || 'Workout');
            lifts.set(key, row);
        }
    }
    // Nothing tagged yet → pre-check what the scoreboard picks today, so the
    // user confirms rather than builds from zero.
    let checked = taggedPrimaryNames();
    if (!checked.size) {
        checked = new Set(pickPrimaries({ workouts: AppState.workouts || [], today: AppState.getTodayDateString() })
            .map(p => normName(p.name)));
    }
    const rows = [...lifts.entries()]
        .sort((a, b) => (checked.has(b[0]) - checked.has(a[0])) || a[1].name.localeCompare(b[1].name))
        .map(([key, l]) => {
            const on = checked.has(key);
            const meta = [l.pattern && PATTERN_LABELS[l.pattern], [...new Set(l.templates)].slice(0, 2).join(', ')]
                .filter(Boolean).join(' · ');
            return `
                <div class="js-row ${on ? 'current' : ''}" role="checkbox" aria-checked="${on}" tabindex="0"
                     data-lift="${escapeAttr(key)}" onclick="togglePrimaryLift(this)">
                    <div class="js-row__info">
                        <div class="js-row__name">${escapeHtml(l.name)}</div>
                        <div class="js-row__meta">${escapeHtml(meta)}</div>
                    </div>
                    <i class="${on ? 'fas fa-check-circle' : 'far fa-circle'} js-row__status ${on ? 'done' : ''}" aria-hidden="true"></i>
                </div>`;
        }).join('');

    openSheet({
        id: 'primary-lifts-sheet',
        title: 'Main lifts',
        subtitle: 'The two to four lifts you want to see go up',
        bodyId: 'primary-lifts-body',
        bodyHTML: rows || `
            <div class="empty-state-compact">
                <i class="fas fa-dumbbell"></i>
                <p>No saved workouts yet</p>
                <p class="empty-state-hint">Save a workout and its lifts show up here to pick from.</p>
            </div>`,
        actions: rows
            ? [
                { label: 'Keep current', onClick: 'closePrimaryLiftsSheet()' },
                { label: 'Save main lifts', onClick: 'savePrimaryLifts()', primary: true },
            ]
            : [{ label: 'Close', onClick: 'closePrimaryLiftsSheet()' }],
    });
}

export function togglePrimaryLift(row) {
    if (!row) return;
    const turnOn = row.getAttribute('aria-checked') !== 'true';
    if (turnOn && document.querySelectorAll('#primary-lifts-body [aria-checked="true"]').length >= MAX_MAIN_LIFTS) {
        showNotification(`Pick up to ${MAX_MAIN_LIFTS} main lifts`, 'warning');
        return;
    }
    row.setAttribute('aria-checked', String(turnOn));
    row.classList.toggle('current', turnOn);
    const icon = row.querySelector('.js-row__status');
    if (icon) icon.className = `${turnOn ? 'fas fa-check-circle' : 'far fa-circle'} js-row__status ${turnOn ? 'done' : ''}`;
}

export async function savePrimaryLifts() {
    if (!AppState.currentUser) return;
    const chosen = new Set([...document.querySelectorAll('#primary-lifts-body [aria-checked="true"]')]
        .map(r => r.dataset.lift));
    const now = new Date().toISOString();
    const writes = [];
    for (const t of editableTemplates()) {
        const exercises = applyPrimaryChoice(t.exercises, chosen);
        if (!exercises) continue;
        // Merge-write only the exercises array: every other template field
        // (kind, parentTemplateId, usage counts) stays as it is.
        writes.push(setDoc(doc(db, 'users', AppState.currentUser.uid, 'workoutTemplates', t.id),
            { exercises, lastUpdated: now }, { merge: true })
            .then(() => {
                t.exercises = exercises;
                t.lastUpdated = now;
                const twin = (AppState.templates || []).find(x => x.id === t.id);
                if (twin && twin !== t) {
                    twin.exercises = exercises;
                    twin.lastUpdated = now;
                }
            }));
    }
    try {
        await Promise.all(writes);
        closePrimaryLiftsSheet();
        showNotification(chosen.size ? 'Main lifts saved' : 'Main lifts back to automatic', 'success', 2000);
        if (document.getElementById('settings-content')?.offsetParent) renderSettings();
        const dash = document.getElementById('dashboard');
        if (dash && !dash.classList.contains('hidden')) {
            import('./dashboard-ui.js').then(m => m.showDashboard()).catch(() => {});
        }
    } catch (e) {
        console.error('❌ Main lifts save failed:', e);
        showNotification("Couldn't save — try again", 'error');
    }
}

export function closePrimaryLiftsSheet(immediate = false) {
    closeSheet('primary-lifts-sheet', { immediate });
}

// ── Week plan editor (Phase 5.5) ────────────────────────────────────
// One workout per weekday, rest days explicit. Seeds from the day chips
// templates already carry so the user confirms rather than builds from zero.

/** Program row tap: the plan when there is one, the questions for one when not. */
export function settingsProgramRowTap() {
    if (AppState._activeProgram) {
        import('../features/program-session.js').then((m) => m.openProgramDetailSheet?.()).catch(() => {});
    } else {
        window.openPlanStart?.('plan');
    }
}

// The order being swapped for fixed days while the week plan sheet is open.
let _orderToReplace = null;

/**
 * Monday to Sunday. A plan that runs in order opens its own sheet instead,
 * unless they've asked for fixed days (`replaceOrder`).
 */
export async function openWeekPlanSheet({ replaceOrder = false } = {}) {
    if (!AppState.currentUser) return;
    const [{ DAY_KEYS, DAY_LABELS, loadWeekPlan, emptyWeekPlan }, { weekdaysFromOrder }] = await Promise.all([import('../features/week-plan.js'), import('../features/order-view.js')]);
    const saved = AppState._weekPlan !== undefined ? AppState._weekPlan : await loadWeekPlan();
    // Days that are theirs have a page of their own. This sheet is for a plan the app is running.
    if (!replaceOrder && await (await import('./own-week-ui.js')).readWeek()) { navigateTo('own-week'); return; }
    if (isOrderPlan(saved) && !replaceOrder) return (await import('./order-ui.js')).openOrderEditor();
    _orderToReplace = isOrderPlan(saved) ? saved : null;
    const plan = _orderToReplace ? weekdaysFromOrder(saved.order) : saved || emptyWeekPlan();
    const templates = (AppState.workoutPlans || []).filter(t => !t.archived && (t.name || t.day));

    // Seed empty days from template day chips (suggestedDays) — confirm, don't build.
    const seeded = { ...plan.days };
    for (const d of _orderToReplace ? [] : DAY_KEYS) {
        if (seeded[d]) continue;
        const match = templates.find(t => Array.isArray(t.suggestedDays)
            && t.suggestedDays.includes(DAY_LABELS[d].toLowerCase()));
        if (match && !(plan.restDays || []).includes(d)) seeded[d] = match.id;
    }

    const options = (selected) => [
        `<option value="" ${!selected ? 'selected' : ''}>Open</option>`,
        `<option value="__rest" ${selected === '__rest' ? 'selected' : ''}>Rest day</option>`,
        ...templates.map(t => `<option value="${escapeAttr(t.id)}" ${selected === t.id ? 'selected' : ''}>${escapeHtml(t.name || t.day)}</option>`),
    ].join('');

    const leftOut = (plan.left || []).map(id => templates.find(t => t.id === id)).filter(Boolean).map(t => t.name || t.day);
    const listNames = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]);

    openSheet({
        id: 'week-plan-sheet',
        title: 'Week plan',
        subtitle: 'Missed days shift to your next open day — quietly',
        bodyClass: 'week-plan-editor',
        bodyHTML: `
            ${leftOut.length ? `<div class="order-note order-note--problem">${escapeHtml(listNames(leftOut))} ${leftOut.length === 1 ? 'doesn’t' : 'don’t'} fit in seven days. Pick ${leftOut.length === 1 ? 'a day for it, or leave it' : 'days for them, or leave them'} out.</div>` : ''}
            ${DAY_KEYS.map(d => `
                <div class="week-plan-editor__row">
                    <div class="week-plan-editor__day">${escapeHtml(DAY_LABELS[d])}</div>
                    <select class="week-plan-editor__select" data-day="${d}" aria-label="${escapeAttr(DAY_LABELS[d])}">
                        ${options((plan.restDays || []).includes(d) ? '__rest' : seeded[d])}
                    </select>
                </div>
            `).join('')}
            <div id="order-switch"></div>
            ${!AppState._activeProgram ? `
                <div class="week-plan-editor__coach" onclick="closeWeekPlanSheet(true); openPlanStart('plan')" role="button" tabindex="0">
                    <i class="fas fa-flag-checkered"></i>
                    <span>Want the weeks planned too, lighter weeks included? Get a plan</span>
                </div>` : ''}
        `,
        actions: [
            { label: 'Keep current', onClick: 'closeWeekPlanSheet()' },
            { label: 'Save plan', onClick: 'saveWeekPlanFromSheet()', primary: true },
        ],
    });
    if (_orderToReplace) return;
    drawOrderSwitch();
    document.getElementById('week-plan-sheet')?.addEventListener('change', drawOrderSwitch);
}

/** The days chosen in the open sheet, saved or not. */
function sheetDays() {
    const days = {};
    const restDays = [];
    document.querySelectorAll('#week-plan-sheet select[data-day]').forEach((sel) => {
        days[sel.dataset.day] = sel.value === '__rest' ? null : sel.value || null;
        if (sel.value === '__rest') restDays.push(sel.dataset.day);
    });
    return { days, restDays };
}

/** The other way to follow these days, once there are at least two to put in order. */
async function drawOrderSwitch() {
    const { days } = sheetDays();
    let next = null;
    if (Object.values(days).filter(Boolean).length > 1) {
        const plan = await (await import('../features/order-actions.js')).orderFromDays(days);
        next = (AppState.workoutPlans || []).find(t => t.id === plan.order[nextIn(plan)]);
    }
    const box = document.getElementById('order-switch');
    if (!box) return;
    box.innerHTML = next ? `
        <div class="order-switch">
            <div class="order-switch__title">Follow these in order instead</div>
            <div class="order-note">Miss a day and the next one waits for you. Your order starts at ${escapeHtml(next.name || next.day)}, which is what’s due.</div>
            <button type="button" class="btn btn-primary" onclick="followWeekInOrder()">Follow in order</button>
        </div>` : '';
}

/** The first day of a fresh order that isn't rest or already done. */
const nextIn = (plan) => plan.order.findIndex((v, i) => v !== 'rest' && !(plan.place?.done || []).includes(i));

export async function followWeekInOrder() {
    const { followInOrder, sameDaysEveryWeek } = await import('../features/order-actions.js');
    const before = AppState._weekPlan;
    return once('week-plan-save', async () => {
        const ok = await followInOrder(sheetDays().days);
        if (!ok) { showNotification("Couldn't save — try again", 'error'); return; }
        closeWeekPlanSheet();
        const undo = before?.days ? { label: 'Undo', onClick: () => sameDaysEveryWeek(before.days, before.restDays || []) } : null;
        showNotification('Your plan runs in order now', 'success', 0, undo);
    });
}

export async function saveWeekPlanFromSheet() {
    const [{ saveWeekPlan }, { sameDaysEveryWeek, putBack }] = await Promise.all([import('../features/week-plan.js'), import('../features/order-actions.js')]);
    const { days, restDays } = sheetDays();
    const order = _orderToReplace;
    return once('week-plan-save', async () => {
        const ok = order ? await sameDaysEveryWeek(days, restDays) : await saveWeekPlan(days, restDays);
        closeWeekPlanSheet();
        if (!ok && !order && AppState._weekPlan?.mode === 'order') { showNotification('Your plan runs in order now, so this wasn’t saved', 'info', 4000); return; }
        showNotification(ok ? 'Week plan saved' : "Couldn't save — try again", ok ? 'success' : 'error', 0, ok && order ? { label: 'Undo', onClick: () => putBack(order) } : null);
    });
}

/** `immediate` (going on to the plan questions) skips the slide-out. */
export function closeWeekPlanSheet(immediate = false) {
    closeSheet('week-plan-sheet', { immediate });
}

export async function editProfileName() {
    const s = AppState.settings || DEFAULT_SETTINGS;
    const current = s.profileName || AppState.currentUser?.displayName || '';
    const next = await promptSheet({
        title: 'Display name',
        initialValue: current,
        confirmLabel: 'Save',
    });
    if (next != null) {
        updateSetting('profileName', next.trim() || null);
        renderProfileDetail();
    }
}
export async function editProfileHeight() {
    const s = AppState.settings || DEFAULT_SETTINGS;
    const usesImperial = s.weightUnit === 'lbs';
    const current = s.profileHeightCm != null
        ? (usesImperial ? formatHeight(s.profileHeightCm, 'lbs') : String(Math.round(s.profileHeightCm)))
        : '';
    const next = await promptSheet({
        title: 'Height',
        message: usesImperial ? 'Use a format like 5\'10" or 70in.' : 'Enter a number in cm.',
        initialValue: current,
        confirmLabel: 'Save',
    });
    if (next == null) return;
    if (next.trim() === '') {
        updateSetting('profileHeightCm', null);
        renderProfileDetail();
        return;
    }
    const cm = parseHeightToCm(next, s.weightUnit);
    if (cm == null) {
        showNotification(usesImperial
            ? 'Use a format like 5\'10" or 70in'
            : 'Enter a number in cm', 'warn');
        return;
    }
    updateSetting('profileHeightCm', cm);
    renderProfileDetail();
}
/**
 * Open the Experience level picker — same three chip options the user saw
 * in onboarding step 2. Replaces the earlier prompt()-based editor because
 * a free-text prompt let users type anything the validator would then reject.
 */
export function editProfileExperience() {
    const s = AppState.settings || DEFAULT_SETTINGS;
    // Legacy fallback: pre-unification users have their choice under
    // `experienceLevel`. Read it so the picker pre-selects correctly even
    // before they re-save.
    const current = s.profileExperience || s.experienceLevel || null;

    const chips = EXPERIENCE_OPTIONS.map(o => {
        const isSelected = current === o.value;
        return `
            <div class="onb-option ${isSelected ? 'selected' : ''}"
                 onclick="selectProfileExperience('${o.value}')">
                <div class="onb-option__icon ${isSelected ? 'ic-primary' : 'ic-muted'}">
                    <i class="fas ${o.icon}"></i>
                </div>
                <div class="onb-option__info">
                    <div class="onb-option__name">${escapeHtml(o.label)}</div>
                    <div class="onb-option__desc">${escapeHtml(o.desc)}</div>
                </div>
                ${isSelected ? '<div class="onb-option__check"><i class="fas fa-check"></i></div>' : ''}
            </div>
        `;
    }).join('');

    // SH-3b: was a hand-built .picker-overlay; now the shared sheet primitive.
    openSheet({
        id: 'profile-exp-picker',
        title: 'Experience level',
        className: 'exp-picker-sheet',
        bodyHTML: `<div class="onb-options">${chips}</div>`,
        actions: [{ label: 'Close', onClick: 'closeProfileExperiencePicker()' }],
    });
}

export function selectProfileExperience(value) {
    updateSetting('profileExperience', value);
    closeProfileExperiencePicker();
    renderProfileDetail();
}

export function closeProfileExperiencePicker() {
    closeSheet('profile-exp-picker');
}

/**
 * Rebuild PRs from settings page — recalculates from full workout history.
 */
export async function rebuildPRsFromSettings() {
    try {
        const { rebuildPRsFromHistory } = await import('../features/pr-tracker.js');
        const result = await rebuildPRsFromHistory();
        if (result.success) {
            showNotification(`PRs rebuilt from ${result.workoutsProcessed} workouts`, 'success', 2000);
        } else if (result.offline) {
            showNotification('Go online to rebuild PRs', 'warning');
        } else {
            showNotification("Couldn't rebuild PRs", 'error');
        }
    } catch (error) {
        console.error('PR rebuild failed:', error);
        showNotification("Couldn't rebuild PRs", 'error');
    }
}

// ===================================================================
// DELETE ACCOUNT (launch blocker 11b)
// ===================================================================

// ===================================================================
// NOTIFICATION DIAGNOSTICS
// ===================================================================

function getNotificationDiagnostics() {
    const swSupported = 'serviceWorker' in navigator;
    const pushSupported = 'PushManager' in window;
    const permission = (typeof Notification !== 'undefined') ? Notification.permission : 'unsupported';
    const subscribed = isFCMAvailable();
    const sub = getPushSubscription();

    return {
        installed: isInstalled(),
        isIOS: isAppleMobile(),
        swSupported,
        pushSupported,
        permission,
        subscribed,
        endpoint: sub?.endpoint || null,
    };
}

function statusRow(iconClass, iconTint, name, desc, statusText, statusTone) {
    const toneClass = statusTone === 'ok' ? 'notif-status--ok'
        : statusTone === 'warn' ? 'notif-status--warn'
        : statusTone === 'err' ? 'notif-status--err'
        : '';
    return `
        <div class="srow">
            <div class="srow-icon ${iconTint}"><i class="fas ${iconClass}"></i></div>
            <div class="srow-info">
                <div class="srow-name">${escapeHtml(name)}</div>
                <div class="srow-desc">${escapeHtml(desc)}</div>
            </div>
            <div class="srow-right">
                <span class="srow-value notif-status ${toneClass}">${escapeHtml(statusText)}</span>
            </div>
        </div>
    `;
}

/** In the iPhone app there's one question: may it send alerts? */
function phoneAlertRows() {
    const allowed = phoneApp().alerts();
    const row = (icon, name, desc, action) => `
        <div class="srow srow--clickable" onclick="${action}()">
            <div class="srow-icon ic-primary"><i class="fas ${icon}"></i></div>
            <div class="srow-info">
                <div class="srow-name">${name}</div>
                <div class="srow-desc">${desc}</div>
            </div>
            <i class="fas fa-chevron-right srow-chev"></i>
        </div>`;
    if (allowed === 'granted') {
        return statusRow('fa-bell', 'ic-primary', 'Alerts', 'When your rest is over, and when your week’s review is ready', 'On', 'ok')
            + row('fa-paper-plane', 'Try it', 'Lock your phone, an alert comes in 10 seconds', 'notifDiagTest');
    }
    if (allowed === 'denied') return statusRow('fa-bell', 'ic-muted', 'Alerts', 'Turn them on in your iPhone’s Settings, under Apps → Big Surf Fit → Notifications', 'Off', 'warn'); // copy-ok: the iPhone's own setting names
    return row('fa-bell', 'Turn on alerts', 'When your rest is over, and when your week’s review is ready', 'notifDiagEnable');
}

export function renderNotificationDiagnostics() {
    if (phoneApp()) return phoneAlertRows();
    const d = getNotificationDiagnostics();

    const rows = [];

    rows.push(statusRow(
        'fa-mobile-alt', 'ic-blue',
        'PWA installation',
        d.installed ? 'Running as installed app' : 'Open in Safari — Add to Home Screen for lock-screen push',
        d.installed ? 'Installed' : 'Browser tab',
        d.installed ? 'ok' : 'warn',
    ));

    rows.push(statusRow(
        'fa-shield-alt', 'ic-primary',
        'Notification permission',
        d.permission === 'granted' ? 'You granted permission to notify'
            : d.permission === 'denied' ? 'Blocked — re-enable in browser settings'
            : 'Not asked yet',
        d.permission === 'granted' ? 'Granted'
            : d.permission === 'denied' ? 'Blocked'
            : 'Not asked',
        d.permission === 'granted' ? 'ok' : d.permission === 'denied' ? 'err' : 'warn',
    ));

    rows.push(statusRow(
        'fa-cog', 'ic-muted',
        'Service worker',
        d.swSupported ? 'Required to receive background push' : 'Not supported in this browser',
        d.swSupported ? 'Supported' : 'Unsupported',
        d.swSupported ? 'ok' : 'err',
    ));

    rows.push(statusRow(
        'fa-bell', 'ic-warm',
        'Push subscription',
        d.subscribed ? 'Ready to receive scheduled notifications' : 'Not connected yet',
        d.subscribed ? 'Ready' : 'Missing',
        d.subscribed ? 'ok' : 'err',
    ));

    let actionRow;
    if (!d.subscribed || d.permission !== 'granted') {
        // Allowed but not subscribed needs a way back too: renewing after a key
        // change can fail at launch, and a tap is what a phone may ask for.
        const allowed = d.permission === 'granted';
        actionRow = `
            <div class="srow srow--clickable" onclick="notifDiagEnable()">
                <div class="srow-icon ic-primary"><i class="fas fa-bell"></i></div>
                <div class="srow-info">
                    <div class="srow-name">${allowed ? 'Reconnect notifications' : 'Enable notifications'}</div>
                    <div class="srow-desc">${allowed ? 'This phone isn’t connected. Tap to set it up again' : 'Request permission and set up push subscription'}</div>
                </div>
                <i class="fas fa-chevron-right srow-chev"></i>
            </div>
        `;
    } else {
        actionRow = `
            <div class="srow srow--clickable" onclick="notifDiagTest()">
                <div class="srow-icon ic-primary"><i class="fas fa-paper-plane"></i></div>
                <div class="srow-info">
                    <div class="srow-name">Send test (10s delay)</div>
                    <div class="srow-desc">Lock your phone now to test lock-screen delivery</div>
                </div>
                <i class="fas fa-chevron-right srow-chev"></i>
            </div>
        `;
    }

    const iosHint = d.isIOS && !d.installed ? `
        <div class="srow srow--clickable" onclick="openHomeScreenSteps()">
            <div class="srow-icon ic-primary"><i class="fas fa-mobile-alt"></i></div>
            <div class="srow-info">
                <div class="srow-name">Put the app on your Home Screen</div>
                <div class="srow-desc">An iPhone only allows alerts from there. Show me how</div>
            </div>
            <i class="fas fa-chevron-right srow-chev"></i>
        </div>
    ` : '';

    return rows.join('') + actionRow + iosHint;
}

export async function notifDiagEnable() {
    const ok = await initializeFCM();
    if (ok) {
        showNotification('Notifications enabled', 'success');
    } else if (!phoneApp()) {
        showNotification('Could not enable — check browser permission', 'error');
    }
    // Re-render so diagnostics reflect new state
    const group = document.getElementById('notif-diag-group');
    if (group) group.innerHTML = renderNotificationDiagnostics();
}

export async function notifDiagTest() {
    const id = await scheduleRestNotification(10, 'Test notification');
    if (id) {
        showNotification('Test scheduled for 10s — lock your phone now', 'success');
    } else {
        showNotification('Test failed — check push subscription', 'error');
    }
}

// Self-wire handlers rendered only from this module's own template strings
// (cache-skew rule): the Delete account row, the coach-memory sheet + its row.
window.confirmDeleteAccount = confirmDeleteAccount;
window.openCoachMemorySheet = openCoachMemorySheet;
window.deleteCoachFact = deleteCoachFact;
window.closeCoachMemorySheet = closeCoachMemorySheet;
window.openWeekPlanSheet = openWeekPlanSheet;
window.followWeekInOrder = followWeekInOrder;
window.settingsProgramRowTap = settingsProgramRowTap;
window.saveWeekPlanFromSheet = saveWeekPlanFromSheet;
window.closeWeekPlanSheet = closeWeekPlanSheet;
window.toggleManualDeload = toggleManualDeload;
window.openPrimaryLiftsSheet = openPrimaryLiftsSheet;
window.togglePrimaryLift = togglePrimaryLift;
window.savePrimaryLifts = savePrimaryLifts;
window.closePrimaryLiftsSheet = closePrimaryLiftsSheet;

if (typeof document !== 'undefined') document.addEventListener('bigsurf:coach-answer', drawCoachRow);
if (typeof window !== 'undefined') window.toggleAiCoach = toggleAiCoach;

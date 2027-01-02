// Apple Health in the iPhone app: starts, saves, fixes and removes workouts there, shows heart rate, brings in weigh-ins - core/workout/health-link.js

import { HEALTH } from '../features/body-stats.js';
import { healthFixes, healthTimes, heartLine, heartNow, savedLine, weighInId, weighInsToSave } from '../features/health.js';
import { AppState } from '../utils/app-state.js';
import { phoneApp } from '../utils/phone-app.js';
import { confirmSheet } from '../ui/confirm-sheet.js';
import { openSheet } from '../ui/sheet.js';
import { showNotification } from '../ui/ui-helpers.js';

const SHEET = 'health-sheet';
const LOOK_BACK_MS = 60 * 24 * 60 * 60_000;
const HEART_EVERY_MS = 5000;
const AGAIN_MS = 10 * 60_000;
const LATE_MS = [5000, 15_000, 40_000]; // looking again on the finish screen

/** null in a browser, and in app versions from before Health. */
export const healthApp = () => phoneApp()?.health || null;
/** settings.appleHealth: null never asked, false "Not now", or { workouts, weight }. */
const choice = () => AppState.settings?.appleHealth ?? null;
/** Each half by itself. Cardio came later: on for whoever connected before it. */
const halves = () => (choice() ? { workouts: false, weight: false, cardio: true, ...choice() } : { workouts: false, weight: false, cardio: false });
const ALL = { workouts: true, weight: true, cardio: true };
const wants = (what) => Boolean(healthApp() && halves()[what]);
const choose = async (value) => (await import('../ui/settings-ui.js')).updateSetting('appleHealth', value);
const uid = () => AppState.currentUser?.uid;
const quietly = (what, job) => job().catch((e) => { console.error(`❌ Apple Health, ${what}:`, e); return null; });

// ── During a workout ────────────────────────────────────────────────

let heart = null; // the newest reading, { bpm, at }, or null
let timer = null;

export function heartHtml() {
    const h = heartNow(heart || {});
    if (!h) return '<span class="aw-title__heart" hidden></span>';
    return `<span class="aw-title__heart${h.old ? ' is-old' : ''}" aria-label="${h.old ? 'Last heart rate' : 'Heart rate'} ${h.bpm}${h.ago && `, ${h.ago}`}"><i class="fas fa-heart" aria-hidden="true"></i> ${h.bpm}${h.ago && ` <small>${h.ago}</small>`}</span>`;
}

function showHeart(reading) {
    if (reading.bpm && !(heart?.at > reading.at)) heart = reading;
    const el = document.querySelector('.aw-title__heart');
    if (el) el.outerHTML = heartHtml();
}

function watchHeart() {
    clearInterval(timer);
    const look = () => {
        if (document.hidden) return;
        healthApp()?.heart().then((reading) => { if (timer) showHeart(reading); }).catch(() => {});
    };
    timer = setInterval(look, HEART_EVERY_MS);
    look();
}

function stopHeart() {
    clearInterval(timer);
    timer = null;
    heart = null;
}

/** Apple's own page, when it hasn't been shown on this phone. Gives what we may do. */
async function allowed() {
    const now = await healthApp().state();
    return now.write === 'ask' ? healthApp().ask() : now;
}

/** The workout is on screen and saved. Nothing waits for this. */
export const healthStarted = () => quietly('start', async () => {
    const workout = AppState.savedData;
    const id = workout?.workoutId;
    if (!healthApp() || !id) return;
    if (!(await healthApp().state()).available) return;
    if (choice() === null) {
        const yes = await confirmSheet({
            title: 'Save workouts to Apple Health?',
            message: 'They’ll show in the Fitness app. Big Surf can also show your heart rate and calories, and pick up your body weight and cardio.',
            confirmLabel: 'Connect', cancelLabel: 'Not now',
        });
        await choose(yes ? ALL : false);
        if (yes) { await allowed(); bringWeighIns(); }
    }
    if (!wants('workouts')) return healthStopped();
    const may = await allowed();
    // Cancelled or finished while they were answering.
    if (may.write !== 'on' || AppState.savedData?.workoutId !== id || AppState.savedData.completedAt || AppState.savedData.cancelledAt) return;
    AppState.savedData.health = 'on'; // goes out with the next save
    await goOn(id, workout.startedAt);
});

async function goOn(id, startedAt) {
    const { live } = await healthApp().start({ id, uid: uid(), startsAt: Date.parse(startedAt) || Date.now() });
    if (live && AppState.savedData?.workoutId === id) watchHeart();
}

/** Back in a workout after the app was closed. */
export const healthResumed = () => quietly('resume', async () => {
    const w = AppState.savedData;
    if (wants('workouts') && w?.health === 'on' && w.workoutId) await goOn(w.workoutId, w.startedAt);
});

/** Cancelled, or ended on another device: nothing is saved from this phone. */
export const healthStopped = () => {
    stopHeart();
    return healthApp() ? quietly('stop', () => healthApp().discard()) : Promise.resolve();
};

/** When it was, with what the watch recorded after the last set left out. */
async function timesOf(workout) {
    const at = healthTimes(workout);
    return at && healthTimes(workout, (await healthApp().cardio(at)).workouts);
}

const mark = async (id, health) => (await import('../data/data-manager.js')).patchWorkout(AppState, id, { health });

const tile = (value, label) => `<div class="completion-stat" data-health><span class="completion-stat-value">${value}</span><span class="completion-stat-label">${label}</span></div>`;

/** The finish screen: saves it, then adds heart rate, calories and where it went. */
export const healthFinished = (workout, { tiles, line }) => quietly('finish', async () => {
    stopHeart();
    if (!healthApp()) return;
    const at = await timesOf(workout).catch(() => healthTimes(workout));
    const nothing = !Object.keys(workout.exercises || {}).length;
    if (workout.health !== 'on' || !at || nothing) return healthStopped();
    const done = await healthApp().finish({ id: workout.workoutId, uid: uid(), version: 1, ...at }).catch((e) => { console.error('❌ Saving to Apple Health failed:', e); return {}; });
    if (line) { line.textContent = savedLine(done); line.classList.remove('hidden'); }
    if (done.saved || done.other) mark(workout.workoutId, done.other ? 'other' : 'saved').catch((e) => console.error('❌ Marking it as in Health failed:', e));
    await showNumbers(tiles, { id: workout.workoutId, ...at });
});

/** Readings from a watch reach the phone late, so it looks again for as long as the finish screen is up. */
async function showNumbers(tiles, which) {
    if (!tiles) return;
    for (const wait of [0, ...LATE_MS]) {
        if (wait) await new Promise((done) => { setTimeout(done, wait); });
        if (!tiles.isConnected) return;
        const n = await healthApp().numbers(which);
        const html = (n.average ? tile(n.average, 'Avg heart') : '') + (n.calories ? tile(n.calories, 'Calories') : n.highest ? tile(n.highest, 'Top heart') : '');
        if (!html) continue;
        tiles.querySelectorAll('[data-health]').forEach((el) => el.remove());
        tiles.classList.add('completion-stats-grid--three');
        tiles.insertAdjacentHTML('beforeend', html);
        if (n.average && n.calories) return;
    }
}

/** A past workout's page. Read from Health each time, never kept by us. */
export const showPastHeart = (workout, el) => quietly('past workout', async () => {
    const at = workout.health && healthApp() ? await timesOf(workout) : null;
    if (!at || !el) return;
    const line = heartLine(await healthApp().numbers({ id: workout.workoutId, ...at }));
    if (!line) return;
    el.textContent = line;
    el.classList.remove('hidden');
});

export const isInHealth = (workout) => wants('workouts') && ['on', 'saved'].includes(workout?.health);

// ── Keeping Health the same as the history ──────────────────────────

/** True only when the server says so: a list that didn't load must not empty Health. */
async function reallyGone(id) {
    if ((await import('../data/workout-copies.js')).copyOf(uid(), id)) return false;
    const { db, doc, getDoc } = await import('../data/firebase-config.js');
    const snap = await getDoc(doc(db, 'users', uid(), 'workouts', id));
    if (snap.exists()) return Boolean(snap.data().cancelledAt);
    return snap.metadata?.fromCache === false;
}

let tidying = null;
/** After a change to past workouts, and when the app opens. One at a time, and again if something changed meanwhile. */
export function tidyHealth() {
    if (!wants('workouts') || !uid()) return Promise.resolve();
    tidying = (tidying || Promise.resolve()).then(() => quietly('tidy', tidy));
    return tidying;
}

async function tidy() {
    const health = healthApp();
    const who = uid();
    if (!who || (await health.state()).write !== 'on') return;
    const now = Date.now();
    const { workouts: ours } = await health.saved({ uid: who, since: now - LOOK_BACK_MS });
    const { loadAllWorkouts } = await import('../data/data-manager.js');
    const workouts = await loadAllWorkouts(AppState) || [];
    if (uid() !== who) return;
    const running = AppState.currentWorkout || window.inProgressWorkout ? (AppState.savedData?.workoutId || window.inProgressWorkout?.workoutId) : null;
    const { workouts: others } = await health.cardio({ startsAt: now - LOOK_BACK_MS, endsAt: now });
    const fix = healthFixes(ours, workouts, { now, running, others });
    for (const id of fix.missing) if (await reallyGone(id)) await health.remove({ id });
    for (const w of fix.replace) await health.save({ uid: who, ...w, again: true });
    for (const w of fix.save) {
        const done = await health.save({ uid: who, ...w });
        if (done.saved || done.other) await mark(w.id, done.other ? 'other' : 'saved');
    }
    for (const id of fix.confirm) await mark(id, 'saved');
    // A watch can hand its workout over hours later. Two days back is enough.
    for (const w of ours.filter((o) => now - o.endsAt < 2 * 24 * 60 * 60_000 && !fix.missing.includes(o.id))) {
        if (!(await health.covered({ startsAt: w.startsAt, endsAt: w.endsAt })).covered) continue;
        await health.remove({ id: w.id });
        await mark(w.id, 'other');
    }
}

// ── Body weight ─────────────────────────────────────────────────────

async function weighInsChanged() {
    (await import('../features/body-measurements.js')).clearBodyWeightCache();
    window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'measurements' } }));
}

async function writeAll(changes) {
    const { db, doc, writeBatch } = await import('../data/firebase-config.js');
    for (let i = 0; i < changes.length; i += 400) { // a batch holds 500
        const batch = writeBatch(db);
        for (const { id, doc: data } of changes.slice(i, i + 400)) {
            const ref = doc(db, 'users', uid(), 'measurements', id);
            if (data) batch.set(ref, data); else batch.delete(ref);
        }
        await batch.commit();
    }
}

/** New weigh-ins since last time, and the ones deleted in Health. */
export const bringWeighIns = () => quietly('weigh-ins', async () => {
    const who = uid();
    if (!wants('weight') || !who) return;
    const may = await healthApp().state();
    if (!may.available || may.write === 'ask') return; // Apple's page only opens from something they tapped
    const { samples, gone, anchor } = await healthApp().weighIns({ uid: who });
    // Nothing may also mean "not allowed yet": look from the start again next time.
    if (!samples.length && !gone.length) return;
    const changes = [
        ...weighInsToSave(samples, { unit: AppState.globalUnit, withings: window._withingsConnected === true }),
        ...gone.map((id) => ({ id: weighInId(id) })),
    ];
    if (uid() !== who) return;
    await writeAll(changes);
    await healthApp().keepAnchor({ uid: who, anchor });
    if (changes.length) await weighInsChanged();
});

async function fromHealth() {
    const { db, collection, getDocs, query, where } = await import('../data/firebase-config.js');
    return (await getDocs(query(collection(db, 'users', uid(), 'measurements'), where('source', '==', HEALTH)))).docs.map((d) => ({ id: d.id }));
}

// ── Cardio ──────────────────────────────────────────────────────────

/** What other apps saved between two times, for History, or null when it isn't wanted here. */
export const cardioFromHealth = (startsAt, endsAt) => quietly('cardio', async () => {
    if (!wants('cardio')) return null;
    // Connected before there was cardio: Apple asks once more, for the distance.
    if ((await healthApp().state()).more) await healthApp().ask();
    return (await healthApp().cardio({ startsAt, endsAt })).workouts;
});

// ── When the app opens ──────────────────────────────────────────────

let lastLook = 0;
function look() {
    if (!healthApp() || Date.now() - lastLook < AGAIN_MS) return;
    lastLook = Date.now();
    tidyHealth();
    bringWeighIns();
}

/** After sign-in, with the running workout (if any) already found. */
export const healthAtLaunch = () => quietly('launch', async () => {
    if (!healthApp()) return;
    const open = window.inProgressWorkout;
    // After a crash iPhone keeps the workout going: pick it up, or end one nobody is in.
    await (open?.health === 'on' && wants('workouts') ? healthApp().reattach({ id: open.workoutId }) : AppState.currentWorkout ? null : healthApp().discard());
    lastLook = 0;
    look();
});

if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (!document.hidden && uid()) look(); });
}

// ── Settings ────────────────────────────────────────────────────────

export function healthSettingsRow() {
    if (!healthApp()) return '';
    const on = Object.values(halves()).some(Boolean);
    return `
                <div class="srow srow--clickable" id="health-settings-item" onclick="openHealthSettings()">
                    <div class="srow-icon ic-primary"><i class="fas fa-heart"></i></div>
                    <div class="srow-info">
                        <div class="srow-name">Apple Health</div>
                        <div class="srow-desc">${on ? 'Connected' : 'Save workouts, show heart rate'}</div>
                    </div>
                    ${on ? '<i class="fas fa-chevron-right srow-chev"></i>' : '<div class="srow-right"><span class="srow-connect">Connect</span></div>'}
                </div>`;
}

const redrawRow = () => { const row = document.getElementById('health-settings-item'); if (row) row.outerHTML = healthSettingsRow(); };

const switchRow = (what, name, about) => `
    <div class="srow"><div class="srow-info"><div class="srow-name">${name}</div><div class="srow-desc">${about}</div></div>
        <button type="button" class="toggle ${halves()[what] ? 'on' : ''}" aria-label="${name}" aria-pressed="${halves()[what]}" onclick="switchHealth('${what}')"></button></div>`;

const NO_HEART = 'No heart rate in your workouts? Check that Heart Rate is on for Big Surf Fit in the Health app.'; // copy-ok: Apple's own name for the switch

async function drawSheet() {
    const may = await healthApp().state();
    openSheet({
        id: SHEET, title: 'Apple Health',
        bodyHTML: `
            <div class="group">
                ${switchRow('workouts', 'Workouts', may.write === 'off' ? 'Turned off in the Health app' : 'Saved to Health and Fitness')}
                ${switchRow('weight', 'Body weight', 'Comes in from Health')}
                ${switchRow('cardio', 'Cardio', 'Walks, stairs and runs show in History')}
            </div>
            <p class="health-note">${may.write === 'off' ? 'To save workouts, open the Health app, tap your picture, Apps, Big Surf Fit, and turn on Workouts.' : NO_HEART}</p>
            <p class="health-note">Big Surf shows your cardio, heart rate and calories but doesn’t keep a copy. Your coach doesn’t see anything from Health.</p>`,
    });
}

export const openHealthSettings = () => quietly('settings', async () => {
    const now = await healthApp().state();
    if (!now.available) { showNotification('This iPhone has no Apple Health', 'info'); return; }
    if (!Object.values(halves()).some(Boolean)) {
        await choose(ALL);
        await allowed();
        redrawRow();
        bringWeighIns();
    }
    await drawSheet();
});

export const switchHealth = (what) => quietly('switch', async () => {
    const on = !halves()[what];
    await choose({ ...halves(), [what]: on });
    redrawRow();
    await drawSheet();
    if (on) {
        await allowed();
        if (what === 'weight') bringWeighIns();
        return;
    }
    if (what === 'workouts') { healthStopped(); return; }
    if (what === 'cardio') return;
    const found = await fromHealth();
    if (!found.length) return;
    const drop = await confirmSheet({
        title: `Delete ${found.length} weigh-in${found.length === 1 ? '' : 's'} from Health?`,
        message: 'They’re gone from Big Surf, and stay in Apple Health. The ones you typed in stay too.',
        confirmLabel: 'Delete them', cancelLabel: 'Keep them', destructive: true,
    });
    if (!drop) return;
    try {
        await writeAll(found);
        await healthApp().keepAnchor({ uid: uid(), anchor: '' }); // turned on again, they come back
        await weighInsChanged();
    } catch (e) {
        console.error('❌ Deleting the weigh-ins from Health failed:', e);
        showNotification('Couldn’t delete the weigh-ins. Try again', 'error');
    }
});

if (typeof window !== 'undefined') {
    window.openHealthSettings = openHealthSettings;
    window.switchHealth = switchHealth;
}

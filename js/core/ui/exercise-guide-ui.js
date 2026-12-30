// "How to do it" — core/ui/exercise-guide-ui.js
//
// The picture on a list row, the sheet it opens, and the same guide on an
// exercise's own page. Data: features/exercise-guides.js.
//
// The clip has no browser controls on purpose: those can include a download
// button, and the license doesn't allow one.

import { AppState } from '../utils/app-state.js';
import { namesDone } from '../features/exercise-taxonomy.js';
import { guideMuscles, muscleFor } from '../features/muscle-map.js';
import { updateSetting } from './settings-ui.js';
import { openSheet, sheetById } from './sheet.js';
import { escapeAttr, escapeHtml, escapeJsArg } from './ui-helpers.js';
import { guideFor, guidesLoaded, loadGuide, loadGuideIndex } from '../features/exercise-guides.js';
import { resolveFormVideo, videoPlayerHtml } from '../workout/form-video.js';

const SHEET_ID = 'exercise-guide-sheet';

/** What the exercise trains, for the line under its name: "Rear delts", else its body part. */
export function muscleLabel(exerciseName, bodyPart = '') {
    return muscleFor(exerciseName, bodyPart)?.label || bodyPart || '';
}

/**
 * The small picture beside an exercise: that exercise being done, so two chest
 * exercises don't look alike. One with no picture gets a plain dumbbell, so the
 * names still line up (the hand and fist icons said nothing about a lift). It opens the guide when there is one. '' until the
 * guides are loaded (or when this database has none).
 * @param {string} exerciseName
 * @param {{onclick?: string}} [opts]
 */
export function guideThumbHtml(exerciseName, { onclick } = {}) {
    if (!guidesLoaded()) return '';
    const guide = guideFor(exerciseName);
    const src = guide?.thumb || guide?.still;
    const pic = src
        ? `<img src="${escapeAttr(src)}" alt="" loading="lazy" width="64" height="64">`
        : '<i class="fas fa-dumbbell" aria-hidden="true"></i>';
    if (!guide) return `<span class="guide-thumb guide-thumb--static">${pic}</span>`;
    return `
        <button type="button" class="guide-thumb" onclick="${onclick || openGuideJs(exerciseName)}"
                aria-label="How to do ${escapeAttr(exerciseName)}">${pic}</button>`;
}

const openGuideJs = (exerciseName) => `event.stopPropagation(); showExerciseGuide('${escapeJsArg(exerciseName)}')`;

// Large or small, on the lift screen and in an opened exercise. There is no
// setting: an exercise that's new to someone starts large, one they've done starts
// small, and a tap changes it and is remembered for that exercise.

let _doneIn = null;
let _done = new Set();

/** Has this person finished a workout with it? Today's doesn't count until it's finished. */
function doneBefore(exerciseName) {
    const workouts = AppState.workouts || [];
    if (_doneIn !== workouts) {
        _doneIn = workouts;
        _done = namesDone(workouts.filter(w => w?.completedAt));
    }
    return _done.has(String(exerciseName).trim().toLowerCase());
}

/**
 * Is this exercise's clip shown large?
 * @param {string} exerciseName
 * @param {{started?: boolean}} [opts] started: a set of it is done, so the sets matter more now
 */
export function clipIsLarge(exerciseName, { started = false } = {}) {
    const guide = guideFor(exerciseName);
    if (!guide?.clip) return false;
    return AppState.settings?.largeClips?.[guide.id] ?? (!started && !doneBefore(exerciseName));
}

/** Remember the size someone chose for this exercise. */
export function setClipLarge(exerciseName, large) {
    const guide = guideFor(exerciseName);
    if (guide?.clip) updateSetting('largeClips', { ...AppState.settings?.largeClips, [guide.id]: large });
}

/**
 * The clip, large. A tap on it runs `onclick`, which shrinks it; the steps have
 * their own button. '' when the exercise has no clip.
 * @param {string} exerciseName
 * @param {{onclick: string, onsteps?: string}} opts
 */
export function guideHeroHtml(exerciseName, { onclick, onsteps }) {
    const guide = guideFor(exerciseName);
    if (!guide?.clip) return '';
    return `
        <div class="guide-large">
            <button type="button" class="guide-clip guide-clip--hero" onclick="${onclick}" aria-expanded="true" aria-label="Shrink the ${escapeAttr(exerciseName)} animation">
                ${clipVideoHtml(guide)}
                <span class="guide-size guide-size--clip" aria-hidden="true"><i class="fas fa-compress-alt"></i></span>
            </button>
            <button type="button" class="guide-large__steps" onclick="${onsteps || openGuideJs(exerciseName)}"><span>How to do it</span></button>
        </div>`;
}

/** The small picture that grows into the clip. '' when the exercise has no clip. */
export function guideSmallHtml(exerciseName, { onclick, mark = true }) {
    const guide = guideFor(exerciseName);
    if (!guide?.clip) return '';
    const src = guide.thumb || guide.still;
    return `
        <button type="button" class="guide-thumb" onclick="${onclick}" aria-expanded="false" aria-label="Show the ${escapeAttr(exerciseName)} animation">
            ${src ? `<img src="${escapeAttr(src)}" alt="" width="64" height="64">` : '<i class="fas fa-play" aria-hidden="true"></i>'}
            ${mark ? '<span class="guide-size" aria-hidden="true"><i class="fas fa-expand-alt"></i></span>' : ''}
        </button>`;
}

function clipHtml(guide) {
    if (!guide?.clip) return '';
    return `
        <button type="button" class="guide-clip" onclick="toggleGuideClip(this)" aria-label="Pause or play the ${escapeAttr(guide.name)} animation">
            ${clipVideoHtml(guide)}
        </button>`;
}

/** The exercise large, moving when there's a clip, with a way to its steps. '' when there's no picture. */
export function guideLargeHtml(exerciseName) {
    const guide = guideFor(exerciseName);
    const src = guide?.still || guide?.thumb;
    if (!guide?.clip && !src) return '';
    return `
        <div class="guide-large">
            ${clipHtml(guide) || `<div class="guide-clip">${clipWaitingHtml(guide)}</div>`}
            <button type="button" class="guide-large__steps" onclick="${openGuideJs(exerciseName)}"><span>How to do it</span></button>
        </div>`;
}

/**
 * The clip over its still picture, and both over a dumbbell, the same one a list
 * shows for an exercise with no picture. On gym signal neither may have come yet,
 * or ever, and an empty box looks broken. The clip shows once it has a frame.
 */
export function clipVideoHtml(guide) {
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    return `
            ${clipWaitingHtml(guide)}
            <video src="${escapeAttr(guide.clip)}" ${calm ? '' : 'data-wants-play'}
                   ${calm ? '' : 'autoplay'} muted loop playsinline disablepictureinpicture preload="${calm ? 'metadata' : 'auto'}"></video>
            <span class="guide-clip__play" aria-hidden="true" ${calm ? '' : 'hidden'}><i class="fas fa-play"></i></span>`;
}

/** What stands in for a clip: a dumbbell, over it the exercise's small picture, and over that the large one. */
export function clipWaitingHtml(guide = null) {
    const pictures = [...new Set([guide?.thumb, guide?.still].filter(Boolean))];
    return `<i class="fas fa-dumbbell guide-clip__none" aria-hidden="true"></i>${pictures.map(src => `<img class="guide-clip__still" src="${escapeAttr(src)}" alt="">`).join('')}`;
}

// `data-wants-play` is whether the clip should be moving when it's on screen:
// set from the start (not with reduced motion), and changed only by a tap on it.
// Being paused for another tab, or by the phone, doesn't change it.
//
// A clip that wants to play is started here and not left to `autoplay`: that waits
// in silence for a slow download and never tries again, which left a play mark on
// the lift screen that shrank the clip when tapped (Dec 28). `data-blocked` means
// the phone said no until the next tap (Low Power Mode).

const CLIPS = '.guide-clip video[data-wants-play]';
const RETRY_MS = [1000, 2000, 4000, 8000, 15000, 30000];
const NOTHING_YET_MS = 10000;
const retries = new WeakMap(); // video → { count, timer, failed }

const shouldMove = (v) => v.isConnected && v.hasAttribute('data-wants-play') && !document.hidden && !v.closest('[hidden], .hidden');

function startClip(v) {
    if (!shouldMove(v)) return;
    v.muted = true; // a phone only lets silent video start by itself
    const wait = retries.get(v);
    if (!wait?.timer) retryLater(v, NOTHING_YET_MS, () => v.readyState === 0);
    v.play()?.catch((err) => {
        if (err?.name === 'NotAllowedError') {
            v.toggleAttribute('data-blocked', true);
            showPlayMark(v);
        } else {
            retryLater(v); // the download failed, or a redraw interrupted it
        }
    });
}

/** Try again after a while, a little longer each time. The still picture stays up meanwhile. */
function retryLater(v, ms = null, stillNeeded = () => v.paused || v.error || v.readyState === 0) {
    const r = retries.get(v) || { count: 0, timer: 0, failed: false };
    const failed = ms === null;
    // One failure is reported twice (the event and the refused play).
    if (failed && (r.failed || r.count >= RETRY_MS.length)) return;
    r.failed = failed;
    clearTimeout(r.timer);
    r.timer = setTimeout(() => {
        r.timer = 0;
        r.failed = false;
        if (!shouldMove(v) || v.hasAttribute('data-blocked') || !stillNeeded()) return;
        if (v.error || v.readyState === 0) v.load(); // start the download over
        startClip(v);
    }, ms ?? RETRY_MS[r.count++]);
    retries.set(v, r);
}

// A picture that fails gives way to what's under it.
document.addEventListener('error', (e) => { if (e.target.matches?.('.guide-clip__still')) e.target.remove(); }, true);

/** Start the clips in `root` that should be moving and can be seen. */
export function resumeClips(root) {
    root.querySelectorAll(CLIPS).forEach((v) => { if (v.paused || v.error) startClip(v); });
}

/** The play mark is only for a clip that waits for a tap: paused by one, or blocked. Never for one still loading. */
function showPlayMark(v) {
    const mark = v.parentElement?.querySelector('.guide-clip__play');
    if (mark) mark.hidden = !v.paused || (v.hasAttribute('data-wants-play') && !v.hasAttribute('data-blocked'));
}

function resumeAll() {
    // Its timer too, or the old wait starts a download over that is going fine.
    document.querySelectorAll(CLIPS).forEach((v) => { clearTimeout(retries.get(v)?.timer); retries.delete(v); });
    resumeClips(document);
}

// A phone pauses video when the app goes to the background and may not start it again.
document.addEventListener('visibilitychange', () => { if (!document.hidden) resumeAll(); });
window.addEventListener('online', resumeAll);

// A blocked clip may start on any tap, wherever it lands. On the clip itself the
// tap answers the play mark, so it doesn't also shrink the clip.
document.addEventListener('click', (e) => {
    const waiting = [...document.querySelectorAll(`${CLIPS}[data-blocked]`)];
    if (!waiting.length) return;
    const own = e.target.closest?.('button.guide-clip');
    if (own && waiting.some(v => own.contains(v))) {
        e.preventDefault();
        e.stopPropagation();
    }
    waiting.forEach((v) => { v.removeAttribute('data-blocked'); startClip(v); });
}, true);

// Media events don't bubble, so listen on the way down.
for (const type of ['play', 'playing', 'pause', 'error']) {
    document.addEventListener(type, (e) => {
        const v = e.target;
        if (!v.matches?.('.guide-clip video')) return;
        // It shows only once it has moved: an iPhone can draw nothing for one that's loaded.
        if (type === 'error') v.removeAttribute('data-has-frame');
        if (type === 'playing') v.toggleAttribute('data-has-frame', true);
        if (type === 'error') { retryLater(v); return; }
        if (type !== 'pause') v.removeAttribute('data-blocked');
        if (type === 'playing') { clearTimeout(retries.get(v)?.timer); retries.delete(v); }
        showPlayMark(v);
    }, true);
}

/**
 * Run `paint` (which redraws `root`) without restarting a clip that is still there
 * afterwards. These screens redraw on every change, and a clip that starts over
 * each time a number changes is a flicker.
 */
export function keepClips(root, paint) {
    const before = [...root.querySelectorAll('.guide-clip')];
    paint();
    const srcOf = (clip) => clip.querySelector('video')?.getAttribute('src');
    root.querySelectorAll('.guide-clip').forEach((fresh) => {
        const same = before.find(b => !b.isConnected && srcOf(b) === srcOf(fresh));
        if (!same) return;
        // The exercise may have moved, or another one may use the same clip.
        for (const attr of ['onclick', 'aria-label']) same.setAttribute(attr, fresh.getAttribute(attr));
        fresh.replaceWith(same);
    });
    // In the tap itself when a tap caused this: a phone lets video start then.
    resumeClips(root);
}

/** Pure: the text under the clip. */
export function guideTextHtml(guide, exerciseName = '') {
    const list = (items) => items.map(s => `<li>${escapeHtml(s)}</li>`).join('');
    return `
        ${guide.clipNote ? `<p class="guide-note">${escapeHtml(guide.clipNote)}</p>` : ''}
        ${guide.works.length ? `
        <dl class="guide-muscles">
            <div><dt>Works</dt><dd>${escapeHtml(guideMuscles(guide.works, exerciseName).join(', '))}</dd></div>
            ${guide.also.length ? `<div><dt>Also</dt><dd>${escapeHtml(guideMuscles(guide.also).join(', '))}</dd></div>` : ''}
        </dl>` : ''}
        ${guide.steps.length ? `<ol class="guide-steps">${list(guide.steps)}</ol>` : ''}
        ${guide.mistakes.length ? `
        <details class="guide-mistakes">
            <summary>Common mistakes</summary>
            <ul>${list(guide.mistakes)}</ul>
        </details>` : ''}`;
}

/** Fill `el` with the guide's text; says so when it can't be read. */
async function hydrateText(el, exerciseName) {
    if (!el) return;
    // Only seen when the text isn't on the phone yet.
    const slow = setTimeout(() => { el.innerHTML = '<p class="guide-note" role="status">Loading the steps…</p>'; }, 300);
    let html;
    try {
        const guide = await loadGuide(exerciseName);
        html = guide ? guideTextHtml(guide, exerciseName) : '';
    } catch {
        html = '<p class="guide-note">Couldn\'t load the steps. Check your connection and try again.</p>';
    }
    clearTimeout(slow);
    if (el.isConnected) el.innerHTML = html;
}

/**
 * The sheet. With a machine that has its own video, a second tab shows it.
 * @param {string} exerciseName
 * @param {{equipmentName?: string|null, equipmentId?: string|null, settings?: Array<{label: string, value: string}>}} [machine]
 */
export async function showExerciseGuide(exerciseName, { equipmentName = null, equipmentId = null, settings = [] } = {}) {
    const guide = guideFor(exerciseName);
    if (!guide) return;
    const sheet = openSheet({
        id: SHEET_ID,
        title: exerciseName,
        subtitle: 'How to do it',
        bodyHTML: `<div data-guide-tab="move">${clipHtml(guide)}<div data-guide-text></div></div>`,
        actions: [{ label: 'Close', onClick: 'closeExerciseGuide()' }],
    });
    resumeClips(sheet.body);
    hydrateText(sheet.body.querySelector('[data-guide-text]'), exerciseName);

    if (!equipmentName) return;
    const video = await resolveFormVideo(exerciseName, equipmentName, equipmentId);
    // The sheet may have been closed, or opened for another exercise, meanwhile.
    const move = sheet.body.querySelector('[data-guide-tab="move"]');
    if (video?.source !== 'equipment' || !move?.isConnected) return;
    move.insertAdjacentHTML('beforebegin', `
        <div class="segmented guide-tabs">
            <button type="button" class="active" aria-pressed="true" onclick="setGuideTab('move')">How to do it</button>
            <button type="button" aria-pressed="false" onclick="setGuideTab('machine')">This machine</button>
        </div>`);
    const saved = settings.map(s => `${s.label} ${s.value}`.trim()).filter(Boolean).join(' · ');
    const other = video.shows?.length && !video.shows.includes(exerciseName) ? video.shows.join(', ') : '';
    move.insertAdjacentHTML('afterend', `
        <div data-guide-tab="machine" hidden>
            <template data-guide-player>${videoPlayerHtml(video.url, equipmentName)}</template>
            <div data-guide-player-slot></div>
            <p class="guide-note">${escapeHtml(equipmentName)}${other ? `<br>The video shows ${escapeHtml(other)}` : ''}${saved ? `<br>Your settings: ${escapeHtml(saved)}` : ''}</p>
        </div>`);
}

export function setGuideTab(tab) {
    const body = sheetById(SHEET_ID)?.body;
    if (!body) return;
    body.querySelectorAll('.guide-tabs button').forEach((b, i) => {
        const on = (i === 0) === (tab === 'move');
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', String(on));
    });
    body.querySelectorAll('[data-guide-tab]').forEach(el => { el.hidden = el.dataset.guideTab !== tab; });
    // The machine's player exists only while its tab is open: nobody downloads
    // YouTube to read the steps, and leaving the tab is what stops the sound.
    const slot = body.querySelector('[data-guide-player-slot]');
    const player = body.querySelector('[data-guide-player]');
    if (slot && player && tab === 'machine' && !slot.childElementCount) slot.append(player.content.cloneNode(true));
    if (tab === 'machine') body.querySelector('.guide-clip video')?.pause();
    else {
        slot?.querySelector('video')?.pause();
        slot?.replaceChildren();
        resumeClips(body);
    }
}

export function toggleGuideClip(button) {
    const v = button.querySelector('video');
    if (!v) return;
    const play = v.paused;
    v.toggleAttribute('data-wants-play', play);
    if (play) startClip(v);
    else v.pause();
    showPlayMark(v);
}

export function closeExerciseGuide() {
    sheetById(SHEET_ID)?.close();
}

/**
 * The guide on the exercise's own page: the clip goes in `clipEl`, always large
 * there, and the steps in `textEl`.
 */
export async function hydrateGuideSection(clipEl, textEl, exerciseName) {
    if (!clipEl || !textEl) return;
    // Already loaded when it's opened from a list: draw at once, so nothing jumps.
    if (!guidesLoaded()) await loadGuideIndex();
    if (!clipEl.isConnected) return;
    const guide = guideFor(exerciseName);
    if (!guide) {
        textEl.innerHTML = '<p class="guide-note">No animation or steps for this one yet.</p>';
        return;
    }
    clipEl.innerHTML = clipHtml(guide);
    resumeClips(clipEl);
    await hydrateText(textEl, exerciseName);
}

window.showExerciseGuide = showExerciseGuide;
window.setGuideTab = setGuideTab;
window.toggleGuideClip = toggleGuideClip;
window.closeExerciseGuide = closeExerciseGuide;

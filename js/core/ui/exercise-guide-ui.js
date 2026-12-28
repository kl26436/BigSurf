// "How to do it" — core/ui/exercise-guide-ui.js
//
// The picture on a list row, the sheet it opens, and the same guide on an
// exercise's own page. Data: features/exercise-guides.js.
//
// The clip has no browser controls on purpose: those can include a download
// button, and the license doesn't allow one.

import { AppState } from '../utils/app-state.js';
import { namesDone } from '../features/exercise-taxonomy.js';
import { muscleFor } from '../features/muscle-map.js';
import { updateSetting } from './settings-ui.js';
import { openSheet, sheetById } from './sheet.js';
import { escapeAttr, escapeHtml, escapeJsArg } from './ui-helpers.js';
import { guideFor, guidesLoaded, loadGuide, loadGuideIndex } from '../features/exercise-guides.js';
import { resolveFormVideo, videoPlayerHtml } from '../workout/form-video.js';

const SHEET_ID = 'exercise-guide-sheet';

/** What the exercise trains, for the line under its name: "Rear shoulders", else its body part. */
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
            ${clipHtml(guide) || `<img class="guide-large__still" src="${escapeAttr(src)}" alt="">`}
            <button type="button" class="guide-large__steps" onclick="${openGuideJs(exerciseName)}"><span>How to do it</span></button>
        </div>`;
}

export function clipVideoHtml(guide) {
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    return `
            <video src="${escapeAttr(guide.clip)}" ${calm ? '' : 'data-wants-play'} ${guide.still ? `poster="${escapeAttr(guide.still)}"` : ''}
                   ${calm ? '' : 'autoplay'} muted loop playsinline disablepictureinpicture preload="metadata"></video>
            <span class="guide-clip__play" aria-hidden="true"><i class="fas fa-play"></i></span>`;
}

// `data-wants-play` is whether the clip should be moving when it's on screen:
// set from the start (not with reduced motion), and changed only by a tap on it.
// Being paused for another tab, or by the phone, doesn't change it.

/** Start the clips in `root` that should be moving and can be seen. */
function resumeClips(root) {
    root.querySelectorAll('.guide-clip video[data-wants-play]').forEach(v => {
        if (v.paused && !v.closest('[hidden], .hidden')) v.play()?.catch(() => { /* blocked (Low Power Mode) or offline: the play mark stays up */ });
    });
}

// A phone pauses video when the app goes to the background and may not start it again.
document.addEventListener('visibilitychange', () => { if (!document.hidden) resumeClips(document); });

// The play mark shows whenever a clip isn't moving. Media events don't bubble, so listen on the way down.
for (const type of ['play', 'pause']) {
    document.addEventListener(type, (e) => {
        if (e.target.matches?.('.guide-clip video')) e.target.parentElement.classList.toggle('guide-clip--moving', type === 'play');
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
    if (before.length) resumeClips(root);
}

/** Pure: the text under the clip. */
export function guideTextHtml(guide) {
    const list = (items) => items.map(s => `<li>${escapeHtml(s)}</li>`).join('');
    return `
        ${guide.clipNote ? `<p class="guide-note">${escapeHtml(guide.clipNote)}</p>` : ''}
        ${guide.works.length ? `
        <dl class="guide-muscles">
            <div><dt>Works</dt><dd>${escapeHtml(guide.works.join(', '))}</dd></div>
            ${guide.also.length ? `<div><dt>Also</dt><dd>${escapeHtml(guide.also.join(', '))}</dd></div>` : ''}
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
    let html;
    try {
        const guide = await loadGuide(exerciseName);
        html = guide ? guideTextHtml(guide) : '';
    } catch {
        html = '<p class="guide-note">Couldn\'t load the steps. Check your connection and try again.</p>';
    }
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
    if (play) v.play()?.catch(() => { /* blocked or offline: the still stays up */ });
    else v.pause();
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
    await hydrateText(textEl, exerciseName);
}

window.showExerciseGuide = showExerciseGuide;
window.setGuideTab = setGuideTab;
window.toggleGuideClip = toggleGuideClip;
window.closeExerciseGuide = closeExerciseGuide;

// "How to do it" — core/ui/exercise-guide-ui.js
//
// The picture on a list row, the sheet it opens, and the same guide on an
// exercise's own page. Data: features/exercise-guides.js.
//
// The clip has no browser controls on purpose: those can include a download
// button, and the license doesn't allow one.

import { AppState } from '../utils/app-state.js';
import { muscleFor } from '../features/muscle-map.js';
import { openSheet, sheetById } from './sheet.js';
import { escapeAttr, escapeHtml, escapeJsArg } from './ui-helpers.js';
import { guideFor, loadGuide, loadGuideIndex, musclePicture } from '../features/exercise-guides.js';
import { resolveFormVideo, videoPlayerHtml } from '../workout/form-video.js';

const SHEET_ID = 'exercise-guide-sheet';

/** What the exercise trains, for the line under its name: "Rear shoulders", else its body part. */
export function muscleLabel(exerciseName, bodyPart = '') {
    return muscleFor(exerciseName, bodyPart)?.label || bodyPart || '';
}

/**
 * The small picture beside an exercise: a figure with its muscle lit. Every
 * exercise for a muscle shares one figure, because a still of each exercise was
 * too busy to read at 48 px. Cardio, and a database without the figures yet, show
 * the guide's own picture. It opens the guide when there is one, else it's only a
 * picture. '' when there is nothing to show.
 * @param {string} exerciseName
 * @param {{bodyPart?: string, onclick?: string, play?: boolean}} [opts] - play: mark that a clip is behind it
 */
export function guideThumbHtml(exerciseName, { bodyPart, onclick, play = false } = {}) {
    const guide = guideFor(exerciseName);
    const muscle = muscleFor(exerciseName, bodyPart ?? bodyPartOf(exerciseName));
    const src = (muscle && musclePicture(muscle.figure)) || guide?.thumb || guide?.still;
    if (!src) return '';
    const pic = `<img src="${escapeAttr(src)}" alt="" loading="lazy" width="48" height="48">`;
    if (!guide) return `<span class="guide-thumb guide-thumb--static">${pic}</span>`;
    return `
        <button type="button" class="guide-thumb" onclick="${onclick || `event.stopPropagation(); showExerciseGuide('${escapeJsArg(exerciseName)}')`}"
                aria-label="How to do ${escapeAttr(exerciseName)}">
            ${pic}${play && guide.clip ? '<span class="guide-thumb__play" aria-hidden="true"><i class="fas fa-play"></i></span>' : ''}
        </button>`;
}

function bodyPartOf(exerciseName) {
    const key = String(exerciseName || '').trim().toLowerCase();
    return (AppState.exerciseDatabase || []).find(e => (e.name || e.machine || '').trim().toLowerCase() === key)?.bodyPart || '';
}

function clipHtml(guide) {
    if (!guide?.clip) return '';
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    return `
        <button type="button" class="guide-clip" onclick="toggleGuideClip(this)" aria-label="Pause or play the ${escapeAttr(guide.name)} animation">
            <video src="${escapeAttr(guide.clip)}" ${calm ? '' : 'data-wants-play'} ${guide.still ? `poster="${escapeAttr(guide.still)}"` : ''}
                   ${calm ? '' : 'autoplay'} muted loop playsinline disablepictureinpicture preload="metadata"></video>
            <span class="guide-clip__play" aria-hidden="true"><i class="fas fa-play"></i></span>
        </button>`;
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

/** The guide on the exercise's own page. Leaves `el` empty when there is none. */
export async function hydrateGuideSection(el, exerciseName) {
    if (!el) return;
    await loadGuideIndex();
    const guide = guideFor(exerciseName);
    if (!guide || !el.isConnected) return;
    el.innerHTML = `
        <div class="sec-head sec-head--inset"><h3>How to do it</h3></div>
        <div class="guide-section">${clipHtml(guide)}<div data-guide-text></div></div>`;
    await hydrateText(el.querySelector('[data-guide-text]'), exerciseName);
}

window.showExerciseGuide = showExerciseGuide;
window.setGuideTab = setGuideTab;
window.toggleGuideClip = toggleGuideClip;
window.closeExerciseGuide = closeExerciseGuide;

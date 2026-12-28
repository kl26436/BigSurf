// Live in-workout coach (Phase 6) — the coach under the bar.
//
// A bottom sheet over the active workout: sees the sets you just logged,
// answers in seconds (cheap fast model server-side), and returns PROPOSALS
// (next target / swap / add exercise / rest) that only change the workout
// when the user taps Apply. Design principle: pull, not push — the sheet
// exists only after the coach button is tapped, closing it stops the stream,
// and nothing mutates without a tap.
//
// The active workout is client-owned state; applies route through the SAME
// exported mutation paths the wizard uses (awInsertExercise/awSelectEquipment/
// savedData writes + debouncedSaveWorkoutData) — never a parallel write path.

import { AppState } from '../utils/app-state.js';
import { Config, debugLog } from '../utils/config.js';
import { showNotification, escapeHtml, escapeJsArg } from '../ui/ui-helpers.js';
import { formatCoachResponse } from './coach-markdown.js';
import { findBestMatch } from './fuzzy-match.js';
import { debouncedSaveWorkoutData } from '../data/data-manager.js';
import {
    renderActiveWorkout,
    awInsertExercise,
    awSelectEquipment,
    removeExerciseAt,
} from '../workout/workout-core.js';
import { micButtonHtml, ttsToggleHtml, speakCoachAnswer, stopSpeaking } from './coach-voice.js';
import { buildLiveSessionLine, buildLiveWorkoutContext } from './coach-live-context.js';
import { openSheet, closeSheet } from '../ui/sheet.js';
import { painNotesNow } from './pain-notes.js';
import { isOnline, isOfflineError, NEEDS_CONNECTION_COPY } from '../data/offline.js';

const LIVE_COACH_SHEET_ID = 'live-coach-sheet';

function leftOutLine() {
    const names = painNotesNow().avoid.names;
    return names.length ? `Left out because they hurt, never suggest: ${names.join(', ')}` : '';
}

// Ephemeral per-session thread (never saved to coachHistory).
let _liveThread = [];
let _liveThreadSession = null;
let _liveAbort = null;
let _pendingProposals = new Map(); // proposalId → proposal
let _proposalSeq = 0;

// ===================================================================
// LIVE CONTEXT (~500 tokens — NOT the full training context)
// ===================================================================

// (buildLiveSessionLine / buildLiveWorkoutContext live in coach-live-context.js
// — pure, shared with the AP-20 eval runner — and are re-exported here.)
export { buildLiveSessionLine, buildLiveWorkoutContext };

// Quick-prompt chips, computed from live state.
function quickChips() {
    const chips = ['What weight next?', "Machine's taken", 'Something hurts'];
    const elapsed = AppState.workoutStartTime
        ? Math.floor((Date.now() - AppState.workoutStartTime.getTime()) / 60000) : 0;
    if (elapsed >= 40) chips.push('Cut this short');
    return chips;
}

// ===================================================================
// SHEET
// ===================================================================

export function openLiveCoach() {
    if (!Config.LIVE_COACH_ENABLED) return;
    if (!AppState.currentWorkout || !AppState.savedData) {
        showNotification('Start a workout first', 'info');
        return;
    }
    // New workout → fresh ephemeral thread.
    if (_liveThreadSession !== AppState.savedData.startedAt) {
        _liveThread = [];
        _liveThreadSession = AppState.savedData.startedAt;
        _pendingProposals = new Map();
    }

    // SH-3b — the primitive owns chrome, keyboard inset, page lock, focus,
    // Escape and swipe-down. Chips + input bar ride in the footer so they
    // stay pinned below the scrolling thread. Re-opening replaces in place
    // (no onClose → the stream keeps going, as before). No auto-focus on
    // the input: the sheet itself takes focus, so the keyboard stays down.
    const handle = openSheet({
        id: LIVE_COACH_SHEET_ID,
        className: 'live-coach',
        title: 'Coach',
        subtitle: 'Sees your session — answers in seconds',
        bodyId: 'live-coach-messages',
        bodyClass: 'live-coach__body',
        bodyHTML: _liveThread.length === 0 ? '<div class="live-coach__hint">Ask about your next set, a swap, or anything mid-workout.</div>' : '',
        footerHTML: `
            <div class="live-coach__chips">
                ${quickChips().map(c => `<button class="chip chip--sm" onclick="liveCoachChip('${escapeJsArg(c)}')">${escapeHtml(c)}</button>`).join('')}
            </div>
            <div class="live-coach__inputbar">
                <input type="text" id="live-coach-input" class="field-input" placeholder="Ask your coach…" aria-label="Ask your coach"
                       onkeydown="if(event.key==='Enter'){liveCoachSend();}">
                ${micButtonHtml('live-coach-input')}
                <button class="live-coach__send" onclick="liveCoachSend()" aria-label="Send">
                    <i class="fas fa-arrow-up"></i>
                </button>
            </div>
        `,
        // Every dismissal (backdrop, Escape, swipe, Close, navigation)
        // stops the stream and the voice — exactly once.
        onClose: stopLiveCoach,
    });
    // The read-aloud toggle sits beside the title, as before.
    const tts = ttsToggleHtml();
    if (tts) {
        const header = handle.el.querySelector('.sheet__header');
        header?.classList.add('live-coach__header');
        header?.insertAdjacentHTML('beforeend', tts);
    }

    // Re-render prior turns of this session's thread.
    for (const m of _liveThread) {
        if (m.role === 'user') addLiveBubble('user', escapeHtml(stripLiveContext(m.content)));
        else addLiveBubble('bot', formatCoachResponse(m.content));
    }

    maybeOfferReadiness();
}

// ===================================================================
// READINESS CHECK-IN — inline first message (moved from workout start)
// ===================================================================
// Formerly a bottom sheet that popped over EVERY template start. The score is
// only ever consumed here (buildLiveWorkoutContext) and in coach history, so
// it's asked where it's used: first coach open, once per session, skippable
// by simply ignoring it. Non-coach users never see it.

let _readinessOfferedFor = null;

function maybeOfferReadiness() {
    if (AppState.savedData?.readiness || _liveThread.length > 0) return;
    const session = AppState.savedData?.startedAt;
    if (!session || _readinessOfferedFor === session) return;
    _readinessOfferedFor = session;

    const wrap = document.getElementById('live-coach-messages');
    if (!wrap) return;
    document.querySelector('.live-coach__hint')?.remove();
    const bubble = document.createElement('div');
    bubble.className = 'coach-msg coach-msg--bot';
    bubble.id = 'live-readiness';
    bubble.innerHTML = `
        <div>How are you feeling today? One tap — I'll factor it into the load.</div>
        <div class="readiness-scale">
            ${[1, 2, 3, 4, 5].map(n =>
                `<button class="readiness-scale__btn" onclick="liveCoachReadiness(${n})" aria-label="Feeling ${n} of 5">${n}</button>`
            ).join('')}
        </div>
        <div class="readiness-scale__labels"><span>Wrecked</span><span>Great</span></div>
    `;
    wrap.appendChild(bubble);
}

export function liveCoachReadiness(score) {
    if (AppState.savedData) {
        // Additive field on the workout doc — persisted by the normal save
        // path, read back into buildLiveWorkoutContext on the first turn.
        AppState.savedData.readiness = { score };
        debouncedSaveWorkoutData(AppState);
    }
    // Score is saved on the tap; the note is a purely optional follow-up
    // (context/weekly review already read readiness.note when present).
    const bubble = document.getElementById('live-readiness');
    if (bubble) {
        bubble.innerHTML = `
            <div>Feeling ${score}/5 — noted.</div>
            <div class="readiness-note">
                <input type="text" id="live-readiness-note" class="field-input" placeholder="Add a note — optional"
                       maxlength="120" aria-label="Readiness note"
                       onkeydown="if(event.key==='Enter'){liveCoachReadinessNote();}">
                <button class="readiness-note__save" onclick="liveCoachReadinessNote()">Save</button>
            </div>`;
    }
}

export function liveCoachReadinessNote() {
    const note = (document.getElementById('live-readiness-note')?.value || '').trim();
    const bubble = document.getElementById('live-readiness');
    if (note && AppState.savedData?.readiness) {
        AppState.savedData.readiness.note = note;
        debouncedSaveWorkoutData(AppState);
    }
    if (bubble) {
        const score = AppState.savedData?.readiness?.score;
        bubble.innerHTML = `Feeling ${score ?? '–'}/5${note ? ` — "${escapeHtml(note)}"` : ' — noted.'}`;
    }
}

export function closeLiveCoach() {
    // closeSheet fires onClose (stopLiveCoach); if the sheet is already
    // gone, still stop — closing never leaves a stream or voice running.
    if (!closeSheet(LIVE_COACH_SHEET_ID)) stopLiveCoach();
}

function stopLiveCoach() {
    // Closing stops the stream — no "wait!". And the voice.
    stopSpeaking();
    try { _liveAbort?.abort(); } catch { /* already done */ }
    _liveAbort = null;
}

function stripLiveContext(content) {
    // First turn carries the live-state block; show only the question.
    const marker = '\nQuestion: ';
    const i = content.indexOf(marker);
    return i === -1 ? content : content.slice(i + marker.length);
}

function addLiveBubble(role, html) {
    const wrap = document.getElementById('live-coach-messages');
    if (!wrap) return null;
    document.querySelector('.live-coach__hint')?.remove();
    const bubble = document.createElement('div');
    bubble.className = `coach-msg coach-msg--${role}`;
    bubble.innerHTML = html;
    wrap.appendChild(bubble);
    wrap.scrollTop = wrap.scrollHeight;
    return bubble;
}

export function liveCoachChip(text) {
    const input = document.getElementById('live-coach-input');
    if (input) input.value = text;
    liveCoachSend();
}

export async function liveCoachSend() {
    const input = document.getElementById('live-coach-input');
    const text = (input?.value || '').trim();
    if (!text) return;
    if (input) input.value = '';

    addLiveBubble('user', escapeHtml(text));
    if (!isOnline()) {
        // Nothing to send it to — say so now instead of after a 15 s watchdog.
        addLiveBubble('bot', `<i class="fas fa-wifi text-muted coach-msg-icon"></i> ${escapeHtml(NEEDS_CONNECTION_COPY)}`);
        return;
    }
    const bubble = addLiveBubble('bot', `
        <div class="coach-loading">
            <i class="fas fa-spinner fa-spin"></i>
            <span>Thinking…</span>
        </div>
    `);

    // First turn carries the compact live state.
    const elapsedMinutes = AppState.workoutStartTime
        ? Math.floor((Date.now() - AppState.workoutStartTime.getTime()) / 60000) : 0;
    const userTurn = _liveThread.length === 0
        ? `Live workout state:\n${buildLiveWorkoutContext({
            currentWorkout: AppState.currentWorkout,
            savedData: AppState.savedData,
            globalUnit: AppState.globalUnit,
            equipment: AppState._cachedEquipment || [],
            elapsedMinutes,
            plates: (AppState.globalUnit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs) || null,
            sessionIntent: AppState.savedData?.sessionIntent || null,
            injuries: [AppState.settings?.coachInjuries, leftOutLine()].filter(Boolean).join('. '),
            exerciseUnits: AppState.exerciseUnits || {},
        })}\n\nQuestion: ${text}`
        : text;
    _liveThread.push({ role: 'user', content: userTurn });

    // Watchdog: gyms are dead zones — if the stream goes silent for 15s,
    // abort into the normal error bubble instead of spinning forever.
    let lastEventAt = Date.now();
    let watchdog = null;

    try {
        const token = await AppState.currentUser?.getIdToken?.();
        if (!token) throw new Error('unauthenticated');
        _liveAbort = new AbortController();
        watchdog = setInterval(() => {
            if (Date.now() - lastEventAt > 15000) _liveAbort?.abort('timeout');
        }, 5000);

        const resp = await fetch(Config.COACH_STREAM_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
                mode: 'live', messages: _liveThread,
                unit: AppState.globalUnit || 'lbs', today: AppState.getTodayDateString(),
            }),
            signal: _liveAbort.signal,
        });
        if (resp.status === 429) {
            _liveThread.pop();
            if (bubble) bubble.innerHTML = `<i class="fas fa-clock text-warning coach-msg-icon"></i> Daily live-coach limit reached — the full coach tab still works.`;
            return;
        }
        if (!resp.ok || !resp.body) throw new Error(`stream ${resp.status}`);

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let acc = '';
        let finished = false;

        while (!finished) {
            const { value, done } = await reader.read();
            if (done) break;
            lastEventAt = Date.now();
            buffer += decoder.decode(value, { stream: true });
            let sep;
            while ((sep = buffer.indexOf('\n\n')) !== -1) {
                const raw = buffer.slice(0, sep);
                buffer = buffer.slice(sep + 2);
                const dataLine = raw.split('\n').find(l => l.startsWith('data:'));
                if (!dataLine) continue;
                let ev;
                try { ev = JSON.parse(dataLine.slice(5).trim()); } catch { continue; }

                if (ev.type === 'delta') {
                    acc += ev.text || '';
                    if (bubble) bubble.innerHTML = formatCoachResponse(acc);
                    const wrap = document.getElementById('live-coach-messages');
                    if (wrap) wrap.scrollTop = wrap.scrollHeight;
                } else if (ev.type === 'proposal' && ev.proposal) {
                    renderProposalCard(ev.proposal, bubble);
                } else if (ev.type === 'status' && bubble && !acc) {
                    bubble.innerHTML = `
                        <div class="coach-loading">
                            <i class="fas fa-spinner fa-spin"></i>
                            <span>${escapeHtml(ev.text || 'Working…')}</span>
                        </div>`;
                } else if (ev.type === 'done') {
                    acc = ev.fullText || acc;
                    if (bubble) bubble.innerHTML = formatCoachResponse(acc || '…');
                    finished = true;
                } else if (ev.type === 'error') {
                    throw new Error(ev.message || 'stream error');
                }
            }
        }
        _liveThread.push({ role: 'assistant', content: acc });
        speakCoachAnswer(acc); // live mode TTS — no-op unless the toggle is on
    } catch (e) {
        _liveThread.pop();
        // Manual close (sheet dismissed) stays silent; a watchdog timeout or
        // network failure gets the honest bubble.
        const timedOut = _liveAbort?.signal?.reason === 'timeout';
        if (e?.name === 'AbortError' && !timedOut) return;
        debugLog('live coach failed:', e);
        if (bubble) {
            bubble.innerHTML = !isOnline() || isOfflineError(e)
                ? `<i class="fas fa-wifi text-muted coach-msg-icon"></i> ${escapeHtml(NEEDS_CONNECTION_COPY)}`
                : `<i class="fas fa-exclamation-circle text-muted coach-msg-icon"></i> Couldn't reach the coach — try again.`;
        }
    } finally {
        if (watchdog) clearInterval(watchdog);
        _liveAbort = null;
    }
}

// ===================================================================
// PROPOSALS — cards with Apply / Dismiss
// ===================================================================

const PROPOSAL_TITLES = {
    next_target: (p) => `Next set: ${[p.weight != null ? `${p.weight} ${AppState.globalUnit || 'lbs'}` : null, p.reps != null ? `${p.reps} reps` : null].filter(Boolean).join(' × ')} — ${p.exercise}`,
    swap: (p) => `Swap ${p.fromExercise} → ${p.toExercise}${p.equipment ? ` (${p.equipment})` : ''}`,
    add_exercise: (p) => `Add ${p.exercise} ${p.sets}×${p.reps}${p.weight != null ? ` @ ${p.weight}` : ''}`,
    rest: (p) => `Rest ${p.seconds}s before the next set`,
    skip_exercise: (p) => (p.endSession ? 'End the session here' : `Skip ${p.exercise} today`),
};

function renderProposalCard(proposal, streamingBubble) {
    const id = `prop_${++_proposalSeq}`;
    _pendingProposals.set(id, proposal);
    const title = (PROPOSAL_TITLES[proposal.kind] || (() => 'Suggestion'))(proposal);

    const wrap = document.getElementById('live-coach-messages');
    if (!wrap) return;
    const card = document.createElement('div');
    card.className = 'live-proposal';
    card.id = id;
    card.innerHTML = `
        <div class="live-proposal__title">${escapeHtml(title)}</div>
        ${proposal.why ? `<div class="live-proposal__why">${escapeHtml(proposal.why)}</div>` : ''}
        <div class="live-proposal__actions">
            <button class="live-proposal__apply" onclick="applyLiveProposal('${id}')">Apply</button>
            <button class="live-proposal__dismiss" onclick="dismissLiveProposal('${id}')">Dismiss</button>
        </div>
    `;
    wrap.appendChild(card);
    // Keep the in-progress answer as the last bubble.
    if (streamingBubble?.parentElement === wrap) wrap.appendChild(streamingBubble);
    wrap.scrollTop = wrap.scrollHeight;
}

// Dismissal is silent and final — remove the card, say nothing.
export function dismissLiveProposal(id) {
    _pendingProposals.delete(id);
    document.getElementById(id)?.remove();
}

export function applyLiveProposal(id) {
    const p = _pendingProposals.get(id);
    if (!p) return;
    // AP-23g — ending the session hands over to the normal finish flow
    // (incomplete-sets check, summary); nothing to re-render here.
    if (p.kind === 'skip_exercise' && p.endSession) {
        logSkip(p);
        dismissLiveProposal(id);
        closeLiveCoach();
        window.awFinishWorkout?.();
        return;
    }
    let confirmMsg = null;
    try {
        if (p.kind === 'next_target') confirmMsg = applyNextTarget(p);
        else if (p.kind === 'swap') confirmMsg = applySwap(p);
        else if (p.kind === 'add_exercise') confirmMsg = applyAddExercise(p);
        else if (p.kind === 'rest') confirmMsg = applyRest(p);
        else if (p.kind === 'skip_exercise') confirmMsg = applySkip(p);
    } catch (e) {
        console.error('❌ Apply proposal failed:', e);
    }
    if (!confirmMsg) {
        showNotification("Couldn't apply — do it manually", 'warning');
        return;
    }
    dismissLiveProposal(id);
    addLiveBubble('bot', `<i class="fas fa-check text-primary coach-msg-icon"></i> ${escapeHtml(confirmMsg)}`);
    debouncedSaveWorkoutData(AppState);
    renderActiveWorkout();
}

function findExerciseIdx(name) {
    const target = (name || '').trim().toLowerCase();
    const exercises = AppState.currentWorkout?.exercises || [];
    const exact = exercises.findIndex(e => (e.machine || e.name || '').toLowerCase() === target);
    if (exact !== -1) return exact;
    // The model phrases names its own way ("Barbell Bench Press" vs "Bench
    // Press") — fall back to the same fuzzy matcher machine-id uses so Apply
    // doesn't silently no-op over wording.
    const names = exercises.map(e => e.machine || e.name || '');
    const best = findBestMatch(name || '', names, 0.75);
    return best ? names.indexOf(best.match) : -1;
}

export function applyNextTarget(p) {
    const idx = findExerciseIdx(p.exercise);
    if (idx === -1) return null;
    const key = `exercise_${idx}`;
    if (!AppState.savedData.exercises[key]) AppState.savedData.exercises[key] = { sets: [] };
    const saved = AppState.savedData.exercises[key];
    const planned = AppState.currentWorkout.exercises[idx].sets || 3;
    if (!saved.sets) saved.sets = [];
    // Target the first incomplete set slot.
    let slot = saved.sets.findIndex(s => !s?.completed);
    if (slot === -1) {
        // No incomplete slot materialized: target the next unlogged slot, or
        // — when every planned set is already logged — append an EXTRA set.
        // Never overwrite a completed set (that would silently un-log it).
        slot = saved.sets.length;
        if (slot >= planned) AppState.currentWorkout.exercises[idx].sets = slot + 1;
    }
    // The app's own markers must not survive a coach-applied target: a kept
    // `_suggested` re-renders the ↑ "app bumped this" marker on a value the
    // app didn't pick (AP-9). `_adjusted` (deload ↓) goes when the weight does.
    const existing = { ...(saved.sets[slot] || {}) };
    delete existing._suggested;
    if (p.weight != null) delete existing._adjusted;
    saved.sets[slot] = {
        ...existing,
        ...(p.weight != null ? { weight: p.weight, originalUnit: AppState.globalUnit || 'lbs' } : {}),
        ...(p.reps != null ? { reps: p.reps } : {}),
        completed: false,
    };
    return `Applied — ${p.exercise} next set: ${[p.weight != null ? `${p.weight} ${AppState.globalUnit || 'lbs'}` : null, p.reps != null ? `${p.reps} reps` : null].filter(Boolean).join(' × ')}.`;
}

function applySwap(p) {
    const idx = findExerciseIdx(p.fromExercise);
    if (idx === -1) return null;
    const key = `exercise_${idx}`;
    const saved = AppState.savedData.exercises?.[key];
    const hasCompletedSets = (saved?.sets || []).some(s => s?.completed);

    if (hasCompletedSets) {
        // Work already logged on the old exercise — keep it (history integrity)
        // and add the replacement after it.
        awInsertExercise(p.toExercise);
        const newIdx = AppState.currentWorkout.exercises.length - 1;
        if (p.equipment) awSelectEquipment(newIdx, p.equipment);
        return `Added ${p.toExercise} — ${p.fromExercise}'s logged sets stay.`;
    }

    // Nothing logged → swap in place.
    const ex = AppState.currentWorkout.exercises[idx];
    if (ex.machine) ex.machine = p.toExercise; else ex.name = p.toExercise;
    ex.equipment = p.equipment || null;
    ex.equipmentId = null; // stale id must not survive a swap
    if (saved) { saved.equipment = p.equipment || null; saved.equipmentId = null; }
    if (p.equipment) awSelectEquipment(idx, p.equipment);
    return `Swapped to ${p.toExercise}.`;
}

function applyAddExercise(p) {
    awInsertExercise(p.exercise);
    const idx = AppState.currentWorkout.exercises.length - 1;
    const ex = AppState.currentWorkout.exercises[idx];
    if (p.sets) ex.sets = p.sets;
    if (p.reps) ex.defaultReps = p.reps;
    if (p.weight != null) {
        const key = `exercise_${idx}`;
        if (!AppState.savedData.exercises[key]) AppState.savedData.exercises[key] = { sets: [] };
        AppState.savedData.exercises[key].sets[0] = {
            weight: p.weight, reps: p.reps || null,
            originalUnit: AppState.globalUnit || 'lbs', completed: false,
        };
    }
    return `Added ${p.exercise} ${p.sets}×${p.reps}.`;
}

/** The reason travels with the workout doc — "why was bench skipped on the 24th?" */
function logSkip(p) {
    if (!AppState.savedData) return;
    AppState.savedData.skipped = [
        ...(AppState.savedData.skipped || []),
        { exercise: p.exercise || null, endSession: !!p.endSession, why: p.why || null, at: new Date().toISOString() },
    ];
}

function applySkip(p) {
    const idx = findExerciseIdx(p.exercise);
    if (idx === -1) return null;
    logSkip(p);
    if (!removeExerciseAt(idx)) return null;
    return `Skipped ${p.exercise} — noted on today's workout.`;
}

function applyRest(p) {
    // One-shot override consumed by the next rest-timer start.
    AppState._nextRestOverride = p.seconds;
    return `Next rest set to ${p.seconds}s.`;
}

// Self-wire handlers rendered from this module's own template strings.
// (openLiveCoach renders in active-workout-ui's header → wired via main.js.)
if (typeof window !== 'undefined') {
    window.liveCoachSend = liveCoachSend;
    window.liveCoachChip = liveCoachChip;
    window.liveCoachReadiness = liveCoachReadiness;
    window.liveCoachReadinessNote = liveCoachReadinessNote;
    window.applyLiveProposal = applyLiveProposal;
    window.dismissLiveProposal = dismissLiveProposal;
    window.closeLiveCoach = closeLiveCoach;
}

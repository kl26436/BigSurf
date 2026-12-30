// Live in-workout coach (Phase 6) — the coach under the bar.
//
// The same panel as everywhere (ui/coach-panel.js), opened from the button at
// the top right of the workout. This part sees the sets you just logged,
// answers in seconds (a fast model on the server), and returns PROPOSALS
// (next target / swap / add exercise / rest) that only change the workout
// when the user taps Apply.
//
// The active workout is client-owned state; applies route through the SAME
// exported mutation paths the wizard uses (awInsertExercise/swapForToday/
// savedData writes + debouncedSaveWorkoutData) — never a parallel write path.

import { coachAnswer, coachIsOff, coachSaidYes } from '../data/agreements.js';
import { AppState } from '../utils/app-state.js';
import { Config, debugLog } from '../utils/config.js';
import { showNotification, escapeHtml, unitLabel } from '../ui/ui-helpers.js';
import { formatCoachResponse } from './coach-markdown.js';
import { findBestMatch } from './fuzzy-match.js';
import { debouncedSaveWorkoutData } from '../data/data-manager.js';
import {
    renderActiveWorkout,
    addExtraToday,
    awInsertExercise,
    removeExerciseAt,
} from '../workout/workout-core.js';
import { planDone } from '../workout/something-extra.js';
import { speakCoachAnswer } from './coach-voice.js';
import { buildLiveSessionLine, buildLiveWorkoutContext } from './coach-live-context.js';
import { answering, bubble, coachIsOpen, dropLine, foldCoach, keepLast, settle, talkIsBusy, todaysLines } from '../ui/coach-panel.js';
import { asTurns } from './coach-day.js';
import { painNotesNow } from './pain-notes.js';
import { isOnline, isOfflineError, NEEDS_CONNECTION_COPY } from '../data/offline.js';
import { limitFrom, limitWords } from './coach-limits.js';

function leftOutLine() {
    const names = painNotesNow().avoid.names;
    return names.length ? `Left out because they hurt, never suggest: ${names.join(', ')}` : '';
}

const _pendingProposals = new Map(); // proposalId → { proposal, node }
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

/** What the panel needs to know about it here. @param {string} on - "in Push" */
export function livePage(on) {
    return {
        via: 'live', on, about: null,
        hello: () => 'I can see your sets. Ask about your next one, a machine that’s taken, or anything that hurts.',
        asks: quickChips,
        extra: offerReadiness,
        send: (words, { note = '' } = {}) => liveCoachSend(words, on, note),
    };
}

// ===================================================================
// READINESS CHECK-IN — inline first message (moved from workout start)
// ===================================================================
// Formerly a bottom sheet that popped over EVERY template start. The score is
// only ever consumed here (buildLiveWorkoutContext) and in coach history, so
// it's asked where it's used: first coach open, once per session, skippable
// by simply ignoring it. Non-coach users never see it.

let _readinessOfferedFor = null;

function offerReadiness(el) {
    const session = AppState.savedData?.startedAt;
    // Answered, and they've moved on.
    if (AppState.savedData?.readiness && talkIsBusy()) el.innerHTML = '';
    if (el.childElementCount || !session || AppState.savedData.readiness || _readinessOfferedFor === session) return;
    _readinessOfferedFor = session;
    el.innerHTML = `
        <div id="live-readiness">
            <div>How are you feeling today? One tap, and I’ll count it in.</div>
            <div class="readiness-scale">
                ${[1, 2, 3, 4, 5].map(n =>
        `<button type="button" class="readiness-scale__btn" onclick="liveCoachReadiness(${n})" aria-label="Feeling ${n} of 5">${n}</button>`
    ).join('')}
            </div>
            <div class="readiness-scale__labels"><span>Wrecked</span><span>Great</span></div>
        </div>`;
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

const spinner = (text) => `
        <div class="coach-loading">
            <i class="fas fa-spinner fa-spin"></i>
            <span>${escapeHtml(text)}</span>
        </div>`;

/** @returns {Promise<boolean>} false when no answer came */
export async function liveCoachSend(text, on, note = '') {
    if (!AppState.currentWorkout || !AppState.savedData) {
        showNotification('That workout is finished', 'info');
        return false;
    }
    if (coachAnswer() !== true && !await coachSaidYes()) return false;
    const at = { via: 'live', on };
    const before = [...todaysLines()];
    bubble('user', escapeHtml(text), { text, ...at });
    if (!isOnline()) {
        // Nothing to send it to — say so now instead of after a 15 s watchdog.
        settle(bubble('bot', `<i class="fas fa-wifi text-muted coach-msg-icon"></i> ${escapeHtml(NEEDS_CONNECTION_COPY)}`, at), { failed: true });
        return false;
    }
    const line = bubble('bot', spinner('Thinking…'), at);
    const quit = new AbortController();
    answering(() => quit.abort());

    // The compact live state goes with every question: sets were logged since the last one.
    const elapsedMinutes = AppState.workoutStartTime
        ? Math.floor((Date.now() - AppState.workoutStartTime.getTime()) / 60000) : 0;
    const userTurn = `Live workout state:\n${buildLiveWorkoutContext({
            currentWorkout: AppState.currentWorkout,
            savedData: AppState.savedData,
            globalUnit: AppState.globalUnit,
            equipment: AppState._cachedEquipment || [],
            elapsedMinutes,
            plates: (AppState.globalUnit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs) || null,
            sessionIntent: AppState.savedData?.sessionIntent || null,
            injuries: [AppState.settings?.coachInjuries, leftOutLine()].filter(Boolean).join('. '),
            exerciseUnits: AppState.exerciseUnits || {},
        })}${note ? `\n\n${note}` : ''}\n\nQuestion: ${text}`;

    // Watchdog: gyms are dead zones — if the stream goes silent for 15s,
    // abort into the normal error bubble instead of spinning forever.
    let lastEventAt = Date.now();
    let watchdog = null;

    try {
        const token = await AppState.currentUser?.getIdToken?.();
        if (!token) throw new Error('unauthenticated');
        watchdog = setInterval(() => {
            if (Date.now() - lastEventAt > 15000) quit.abort('timeout');
        }, 5000);

        const resp = await fetch(Config.COACH_STREAM_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({
                mode: 'live', messages: asTurns(before, userTurn, 'live'),
                unit: AppState.globalUnit || 'lbs', today: AppState.getTodayDateString(),
            }),
            signal: quit.signal,
        });
        if (resp.status === 429) {
            const until = await limitFrom(resp);
            line.innerHTML = `<i class="fas fa-clock text-warning coach-msg-icon"></i> ${limitWords(until, 'That’s all your coach can answer during workouts today. You can still ask from Home.')}`;
            settle(line, { failed: true });
            return false;
        }
        if (resp.status === 403) coachIsOff();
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
                    line.innerHTML = formatCoachResponse(acc);
                } else if (ev.type === 'proposal' && ev.proposal) {
                    renderProposalCard(ev.proposal, line, at);
                } else if (ev.type === 'status' && !acc) {
                    line.innerHTML = spinner(ev.text || 'Working…');
                } else if (ev.type === 'done') {
                    acc = ev.fullText || acc;
                    line.innerHTML = formatCoachResponse(acc || '…');
                    finished = true;
                } else if (ev.type === 'error') {
                    throw Object.assign(new Error(ev.message || 'stream error'), { until: ev.until });
                }
            }
        }
        if (!finished) throw new Error('the answer was cut off');
        settle(line, { text: acc });
        if (coachIsOpen()) speakCoachAnswer(acc); // no-op unless the toggle is on
        return true;
    } catch (e) {
        debugLog('live coach failed:', e);
        line.innerHTML = !isOnline() || isOfflineError(e)
            ? `<i class="fas fa-wifi text-muted coach-msg-icon"></i> ${escapeHtml(NEEDS_CONNECTION_COPY)}`
            : e?.until ? `<i class="fas fa-clock text-warning coach-msg-icon"></i> ${limitWords(e.until)}`
            : '<i class="fas fa-exclamation-circle text-muted coach-msg-icon"></i> I couldn’t answer. Try again.';
        settle(line, { failed: true });
        return false;
    } finally {
        if (watchdog) clearInterval(watchdog);
        answering(null);
    }
}

// ===================================================================
// PROPOSALS — cards with Apply / Dismiss
// ===================================================================

const PROPOSAL_TITLES = {
    next_target: (p) => `Next set: ${[p.weight != null ? `${p.weight} ${unitLabel(AppState.globalUnit)}` : null, p.reps != null ? `${p.reps} reps` : null].filter(Boolean).join(' × ')} — ${p.exercise}`,
    swap: (p) => `Swap ${p.fromExercise} → ${p.toExercise}${p.equipment ? ` (${p.equipment})` : ''}`,
    add_exercise: (p) => `Add ${p.exercise} ${p.sets}×${p.reps}${p.weight != null ? ` @ ${p.weight}` : ''}`,
    rest: (p) => `Rest ${p.seconds}s before the next set`,
    skip_exercise: (p) => (p.endSession ? 'End the session here' : `Skip ${p.exercise} today`),
};

function renderProposalCard(proposal, line, at) {
    const id = `prop_${++_proposalSeq}`;
    const title = (PROPOSAL_TITLES[proposal.kind] || (() => 'Suggestion'))(proposal);
    const node = bubble('bot', `
        <div class="live-proposal__title">${escapeHtml(title)}</div>
        ${proposal.why ? `<div class="live-proposal__why">${escapeHtml(proposal.why)}</div>` : ''}
        <div class="live-proposal__actions">
            <button type="button" class="live-proposal__dismiss" onclick="dismissLiveProposal('${id}')">Leave it</button>
            <button type="button" class="live-proposal__apply" onclick="applyLiveProposal('${id}')">Do it</button>
        </div>`, at);
    node.className = 'live-proposal';
    node.id = id;
    _pendingProposals.set(id, { proposal, node });
    keepLast(line); // the answer stays under the card
}

// Dismissal is silent and final — remove the card, say nothing.
export function dismissLiveProposal(id) {
    const card = _pendingProposals.get(id);
    _pendingProposals.delete(id);
    if (card) dropLine(card.node);
}

export async function applyLiveProposal(id) {
    const card = _pendingProposals.get(id);
    if (!card) return;
    const p = card.proposal;
    if (!AppState.currentWorkout || !AppState.savedData) {
        dismissLiveProposal(id);
        showNotification('That workout is finished', 'info');
        return;
    }
    // AP-23g — ending the session hands over to the normal finish flow
    // (incomplete-sets check, summary); nothing to re-render here.
    if (p.kind === 'skip_exercise' && p.endSession) {
        logSkip(p);
        dismissLiveProposal(id);
        foldCoach();
        window.awFinishWorkout?.();
        return;
    }
    let confirmMsg = null;
    _pendingProposals.delete(id); // a second tap while it's working does nothing
    try {
        if (p.kind === 'next_target') confirmMsg = applyNextTarget(p);
        else if (p.kind === 'swap') confirmMsg = await applySwap(p);
        else if (p.kind === 'add_exercise') confirmMsg = applyAddExercise(p);
        else if (p.kind === 'rest') confirmMsg = applyRest(p);
        else if (p.kind === 'skip_exercise') confirmMsg = applySkip(p);
    } catch (e) {
        console.error('❌ Apply proposal failed:', e);
    }
    if (!confirmMsg) {
        _pendingProposals.set(id, card);
        showNotification("Couldn't change it — do it yourself in the workout", 'warning');
        return;
    }
    Object.assign(card.node, { className: 'coach-panel__did', innerHTML: `<span>${escapeHtml(confirmMsg)}</span>` });
    settle(card.node, { did: confirmMsg, changed: true });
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

/** Same path as Swap exercise in the ⋮ menu: today only, sets already done stay, with an Undo. */
async function applySwap(p) {
    const idx = findExerciseIdx(p.fromExercise);
    if (idx === -1) return null;
    const { swapForToday } = await import('../workout/something-else-ui.js');
    const done = await swapForToday(idx, { name: p.toExercise, equipment: p.equipment || null });
    if (!done) return null;
    if (done.asking) return `Pick what you’re doing on ${done.name}.`;
    return done.kept ? `${done.name} is in. The sets you did on ${p.fromExercise} stay.` : `Swapped to ${done.name}.`;
}

function applyAddExercise(p) {
    // Everything planned is done: this one's for today, and the saved workout stays as it is.
    if (planDone()) addExtraToday({ name: p.exercise, sets: p.sets || 2, reps: p.reps || 12 });
    else awInsertExercise(p.exercise);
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
if (typeof window !== 'undefined') {
    window.liveCoachReadiness = liveCoachReadiness;
    window.liveCoachReadinessNote = liveCoachReadinessNote;
    window.applyLiveProposal = applyLiveProposal;
    window.dismissLiveProposal = dismissLiveProposal;
}

// The coach for everything that isn't one plan or a running workout: it has the
// whole log. Asks, shows the answer as it comes, and the cards for what the
// server did. The panel it talks in is ui/coach-panel.js.

import { coachAnswer, coachIsOff, coachSaidYes } from '../data/agreements.js';
import { AppState } from '../utils/app-state.js';
import { showNotification, escapeHtml, convertWeight, escapeJsArg } from '../ui/ui-helpers.js';
import { answering, bubble as addChatBubble, coachDay, foldCoach, keepLast, openCoach, settle, showTalk, todaysLines, wholeOn } from '../ui/coach-panel.js';
import { dayOf, saidElsewhere, talkId } from './coach-day.js';
import { askHere, isWeekReview } from './coach-pick.js';
import { TrainingInsights } from './training-insights.js';
import { Config, debugLog, getCategoryIcon } from '../utils/config.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { formatCoachResponse } from './coach-markdown.js';
import {
    templatesChangedNote, buildRecentThreadsContext,
    contextRefreshReason, contextTurn, cardsLine, shouldAskExperience,
} from './coach-context.js';
import { once } from '../ui/busy.js';
import { buildChatContext } from './coach-context-builder.js';
import { weekOverrideOf } from './session-intent.js';
import { loadWeekPlan, currentWeekPlan } from './week-plan.js';
import { isOrderPlan } from './plan-days.js';
import { scaleSessionSetTargets } from './program-session.js';
import { weightIncrement, scaleLoadableWeight } from './progression.js';
import { buildOutcomesContext, buildFeedbackContext, computeAdviceOutcome } from './coach-outcomes.js';
import { loadPainNotes } from './pain-notes.js';
import { isOnline, isOfflineError, NEEDS_CONNECTION_COPY } from '../data/offline.js';
import { limitFrom, limitWords } from './coach-limits.js';


// Conversation history for the current chat session. Each entry is
// { role: 'user' | 'assistant', content: string }. The Cloud Function
// sends the full thread to Claude so the model can carry context across
// turns instead of forgetting the topic between sends.
let _coachConversation = [];
// Template names as of the thread's first turn — context is only attached
// once, so mid-conversation template changes get a one-line freshness note
// instead of a full context resend.
let _coachThreadTemplateNames = null;
// One coachHistory doc per conversation (server updates it each turn), so
// past sessions restore with full context. Generated on the first turn.
let _coachThreadId = null;
// AP-15e — when the thread's last full context block was attached (ms
// epoch; 0 = never, e.g. a review-seeded thread) and whether a coach write
// has landed since. Either one stale → the next turn re-sends the block.
let _coachContextAt = 0;
let _coachWroteSinceContext = false;
// The plan cards the last answer showed. They change nothing, so they aren't a
// write; the next question says what they were (cardsLine).
let _coachPreviews = [];
let _coachAnswering = false;
// Using a plan from its card, or going back, changes what the coach was told.
if (typeof window !== 'undefined') window.addEventListener?.('bigsurf:data-changed', (e) => { if (e.detail?.what === 'plan') _coachWroteSinceContext = true; });

// ===================================================================
// WHAT IT IS ON EACH SCREEN
// ===================================================================

/** Three things worth asking, from their own log. */
function suggest({ view, exercise }) {
    const workouts = AppState.workouts || [];
    const now = { view, exercise, hasPlan: Boolean(AppState._weekPlan || AppState._activeProgram), goals: AppState._goalCount || 0, workouts: workouts.length };
    if (workouts.length) {
        try {
            const stalled = TrainingInsights.detectPlateaus(workouts).map(x => x.exercise);
            now.stalled = exercise ? stalled.find(n => n.toLowerCase() === exercise.toLowerCase()) || null : stalled[0] || null;
            // AP-15a — the same per-week average the coach is told.
            now.low = TrainingInsights.averageWeeklyVolume(workouts, AppState.exerciseDatabase || [], { today: AppState.getTodayDateString() }).volume.find(v => v.status === 'low')?.bodyPart.toLowerCase() || null;
            now.tired = Boolean(TrainingInsights.checkDeloadNeeded(workouts)?.needed);
        } catch (e) { debugLog('coach: suggestions from the log failed', e); }
    }
    return askHere(now);
}

/**
 * What the panel needs to know about it here.
 * @param {{view: string|null, on: string, exercise?: string}} where
 */
export function chatPage({ view, on, exercise = '' }) {
    warmEquipment();
    return {
        via: 'chat', on,
        about: exercise ? { label: exercise, tell: `They're on the page for ${exercise}.` } : null,
        hello: () => 'Ask me anything about your training. I know what you’ve logged.',
        asks: () => suggest({ view, exercise }),
        extra: firstThings,
        send: (words, more) => (isWeekReview(words) ? requestWeeklyReviewNow() : askCoach(words, more)),
    };
}

/** So the first question can carry what their gym has. */
function warmEquipment() {
    if (AppState._cachedEquipment?.length || AppState._equipmentWarmPromise) return;
    AppState._equipmentWarmPromise = (async () => {
        try {
            AppState._cachedEquipment = await new FirebaseWorkoutManager(AppState).getUserEquipment();
        } catch { AppState._equipmentWarmPromise = null; /* it still works without */ }
    })();
}

/** Above the suggestions while nothing's been said: the one question it needs, and how its last advice went. */
function firstThings(el) {
    if (todaysLines().length) { el.innerHTML = ''; return; }
    if (el.childElementCount) return;
    el.innerHTML = `
        <div id="coach-track-record" class="coach-track-record hidden">
            <i class="fas fa-chart-line coach-track-record__icon" aria-hidden="true"></i>
            <span id="coach-track-record-txt" class="coach-track-record__txt"></span>
        </div>
        <div id="coach-experience-ask" class="coach-experience-ask hidden" aria-live="polite">
            <div class="coach-experience-ask__q">How long have you been lifting?</div>
            <div class="coach-experience-ask__choices">
                ${EXPERIENCE_CHOICES.map(c => `<button type="button" class="chip chip--sm" onclick="answerCoachExperience('${c.value}')">${escapeHtml(c.label)}</button>`).join('')}
            </div>
        </div>`;
    hydrateCoachTrackRecord();
    hydrateExperienceAsk();
}

/**
 * Today's talk, read back: what the coach was told and said, so it goes on from there.
 * @param {{messages?: Array, at?: string, review?: string|null}} was
 */
export function pickUp({ messages, at, review }) {
    const id = talkId(coachDay());
    if (_coachThreadId === id && _coachConversation.length) return;
    _coachThreadId = id;
    _coachThreadTemplateNames = (AppState.workoutPlans || []).map(t => t.name || t.day).filter(Boolean);
    _coachWroteSinceContext = false;
    _coachPreviews = [];
    _coachConversation = (Array.isArray(messages) ? messages : []).filter(m => m?.role && typeof m.content === 'string').map(m => ({ role: m.role, content: m.content }));
    // How old the training data in it is, at most: its last turn.
    _coachContextAt = _coachConversation.length ? Date.parse(at) || 0 : 0;
    if (review && !_coachConversation.length) tellReview(review);
}

/** The review is part of the talk. It has none of their data in it, so the next question brings that. */
function tellReview(text) {
    _coachConversation.push({ role: 'user', content: 'Give me my weekly training review.' }, { role: 'assistant', content: text });
}

/** They deleted today's talk: the next question starts a new one. */
export function forgetThread() {
    _coachThreadId = null;
    _coachConversation = [];
}

/** Another day, or another person. */
function freshThread() {
    const id = talkId(coachDay());
    if (_coachThreadId === id) return;
    _coachThreadId = null;
    pickUp({});
}

/** The profile's three experience levels, in the words of the question. */
const EXPERIENCE_CHOICES = [
    { value: 'beginner', label: 'Under a year' },
    { value: 'intermediate', label: '1–3 years' },
    { value: 'advanced', label: '3 years or more' },
];

/**
 * PR 0: one line on the coach landing when experience was skipped at setup and
 * there are 20+ workouts (shouldAskExperience). The answer goes to the same
 * profileExperience the profile page edits, so it's asked once.
 */
async function hydrateExperienceAsk() {
    if (!AppState.currentUser || !document.getElementById('coach-experience-ask')) return;
    try {
        const s = AppState.settings || {};
        if (s.profileExperience || s.experienceLevel) return; // known: skip the history read
        const { loadAllWorkouts } = await import('../data/data-manager.js');
        const workouts = await loadAllWorkouts(AppState);
        if (!shouldAskExperience(AppState.settings || {}, workouts)) return;
        document.getElementById('coach-experience-ask')?.classList.remove('hidden');
    } catch (e) {
        debugLog('coach experience ask failed:', e);
    }
}

export function answerCoachExperience(value) {
    if (!EXPERIENCE_CHOICES.some(c => c.value === value)) return undefined;
    return once('coach-experience', async () => {
        const { updateSetting } = await import('../ui/settings-ui.js');
        updateSetting('profileExperience', value);
        document.getElementById('coach-experience-ask')?.classList.add('hidden');
    });
}

/**
 * Payoff loop made visible (Phase 7): surface the most recent checkable
 * advice outcome as one quiet line on the landing, so "did it work?" doesn't
 * require remembering to interrogate the coach. Async-hydrates the slot
 * rendered by renderAICoachSection; silently absent until data qualifies.
 */
async function hydrateCoachTrackRecord() {
    if (!AppState.currentUser || !document.getElementById('coach-track-record')) return;
    try {
        const [{ db, collection, query, orderBy, limit, getDocs }, { loadAllWorkouts }] = await Promise.all([
            import('../data/firebase-config.js'),
            import('../data/data-manager.js'),
        ]);
        const snap = await getDocs(query(
            collection(db, 'users', AppState.currentUser.uid, 'coachAdvice'),
            orderBy('date', 'desc'), limit(25)
        ));
        const advice = snap.docs.map(d => d.data());
        if (!advice.length) return;
        const workouts = await loadAllWorkouts(AppState);
        const today = AppState.getTodayDateString();
        const line = advice.map(a => computeAdviceOutcome(a, workouts, today)).find(Boolean);
        if (!line) return;
        const el = document.getElementById('coach-track-record');
        const txt = document.getElementById('coach-track-record-txt');
        if (!el || !txt) return; // user navigated away mid-hydrate
        // The context line leads with the date for the LLM; for humans the
        // fact reads better without it.
        txt.textContent = line.replace(/^\d{4}-\d{2}-\d{2} — /, '');
        el.classList.remove('hidden');
    } catch (e) {
        debugLog('coach track record hydrate failed:', e);
    }
}

// ===================================================================
// ASK COACH (Cloud Function call)
// ===================================================================

/** The coach's "no connection" bubble — every network-only coach path shows the same one. */
function offlineBubbleHtml() {
    return `<i class="fas fa-wifi text-muted coach-msg-icon"></i> ${escapeHtml(NEEDS_CONNECTION_COPY)}`;
}

/**
 * Ask, and show the answer as it comes.
 * @param {string} question
 * @param {{note?: string, about?: {tell?: string}|null}} [more] - what they're looking at, for the coach only
 * @returns {Promise<boolean>} false when nothing came of it
 */
export async function askCoach(question, { note = '', about = null } = {}) {
    if (!question || !question.trim() || _coachAnswering) return false;
    if (coachAnswer() !== true && !await coachSaidYes()) return false;
    freshThread();
    const extras = [saidElsewhere(todaysLines(), 'chat'), note, about?.tell ? `(${about.tell})` : ''].filter(Boolean);
    const at = wholeOn();

    addChatBubble('user', escapeHtml(question.trim()), { text: question.trim(), ...at });

    if (!isOnline()) {
        // Don't build the context or burn the retry on a dead connection.
        settle(addChatBubble('bot', offlineBubbleHtml(), at), { failed: true });
        return false;
    }

    // Add loading bubble
    const loadingBubble = addChatBubble('bot', `
        <div class="coach-loading">
            <i class="fas fa-spinner fa-spin"></i>
            <span>Looking at your training…</span>
        </div>
    `, at);
    answering(() => {});

    // Freshness state before this turn — restored if the turn fails, so a
    // dropped refresh turn re-sends its block on the retry (AP-15e).
    const freshnessBefore = { at: _coachContextAt, wrote: _coachWroteSinceContext, previews: _coachPreviews };
    _coachAnswering = true;
    let answered;

    try {
        // The first turn is the only one that carries the equipment block —
        // wait briefly for the warm kicked off by chatPage rather than
        // silently omitting the library the user spent time building.
        if (AppState._equipmentWarmPromise && (!AppState._cachedEquipment || AppState._cachedEquipment.length === 0)) {
            await Promise.race([
                AppState._equipmentWarmPromise,
                new Promise((resolve) => setTimeout(resolve, 2500)),
            ]);
        }

        // Build training context locally. We pull the FULL workout history
        // (cached for 5 min via data-manager) so the coach can spot trends
        // over months instead of just the last 8 weeks. loadInsightsData's
        // 8-week window is too narrow once a user has any meaningful history.
        const { loadAllWorkouts, settleWorkoutSaves } = await import('../data/data-manager.js');
        // AP-15i — "Review this session" opens while the finish-save may
        // still be in flight; read history only after it lands.
        await settleWorkoutSaves();
        const allWorkouts = await loadAllWorkouts(AppState);
        let healthSummary = '';
        try {
            healthSummary = await buildHealthSummary(AppState.globalUnit || 'lbs');
        } catch (e) { debugLog('coach: health summary failed', e); }

        // PRs — the coach can't say "that's 95% of your all-time best" without
        // the record book. Non-fatal if unavailable.
        let prList = [];
        try {
            const { PRTracker } = await import('./pr-tracker.js');
            await PRTracker.loadPRData?.();
            prList = PRTracker.getAllPRs?.() || [];
        } catch (e) { debugLog('coach: PRs unavailable', e); }

        // Track record (Phase 7) + active program (Phase 9): what happened
        // after past advice, style feedback, and the current program week.
        // All non-fatal if unavailable.
        let outcomesBlock = '';
        let feedbackBlock = '';
        let threadsBlock = '';
        let program = null;
        let planChanges = [];
        const todayStr = AppState.getTodayDateString();
        try {
            const { db, collection, query, orderBy, limit, getDocs, where } = await import('../data/firebase-config.js');
            const uid = AppState.currentUser.uid;
            const [advSnap, histSnap, progSnap, changeSnap] = await Promise.all([
                getDocs(query(collection(db, 'users', uid, 'coachAdvice'), orderBy('date', 'desc'), limit(25))),
                getDocs(query(collection(db, 'users', uid, 'coachHistory'), orderBy('timestamp', 'desc'), limit(10))),
                getDocs(query(collection(db, 'users', uid, 'programs'), where('active', '==', true), limit(1))),
                getDocs(query(collection(db, 'users', uid, 'planChanges'), orderBy('week', 'desc'), limit(13))),
            ]);
            planChanges = changeSnap.docs.map(d => d.data());
            const advice = advSnap.docs.map(d => d.data());
            outcomesBlock = buildOutcomesContext(advice, allWorkouts, todayStr, { unit: AppState.globalUnit || 'lbs' });
            const recentFeedback = histSnap.docs.flatMap(d => Object.values(d.data().feedback || {}));
            feedbackBlock = buildFeedbackContext(recentFeedback);
            // AP-15h — what was asked and answered in recent threads.
            threadsBlock = buildRecentThreadsContext(
                histSnap.docs.map(d => ({ id: d.id, ...d.data() })),
                { excludeThreadId: _coachThreadId });
            if (!progSnap.empty) program = progSnap.docs[0].data();
        } catch (e) { debugLog('coach: outcomes/program unavailable', e); }

        // TP-1 — goals + events with their measured status (the same
        // sentences the Goals page shows). Non-fatal.
        let goalsBlock = '';
        let planBlock = '';
        let currentPlan = null;
        try {
            const [{ loadGoalsWithStatus }, { formatGoalsContext }] = await Promise.all([import('./goals.js'), import('./goal-progress.js')]);
            const g = await loadGoalsWithStatus({ forCoach: true });
            goalsBlock = formatGoalsContext({ goals: g.goals, events: g.events, data: g.data });
            // TP-3 / A2 — the plan line: split, cadence, this week's kind, the next lighter week.
            try {
                const [{ loadPlan, loadPrograms }, { buildPlanTimeline, formatPlanContext }] = await Promise.all([import('./plan.js'), import('./plan-timeline.js')]);
                const [plan, programs] = await Promise.all([loadPlan(), loadPrograms()]);
                const notes = await loadPainNotes();
                currentPlan = { ...plan, hurts: notes.hurts, avoid: { ...plan?.avoid, names: [...new Set([...(plan?.avoid?.names || []), ...notes.avoid.names])] } };
                const weekPlan = currentWeekPlan({ workouts: g.data.workouts, templates: g.data.templates, today: g.data.today });
                const timeline = buildPlanTimeline({ plan, weekPlan, programs, templates: g.data.templates, workouts: g.data.workouts, goals: g.goals, events: g.events, measurements: g.data.measurements, dexa: g.data.dexa, override: weekOverrideOf(AppState.settings), today: g.data.today, unit: g.data.unit });
                planBlock = formatPlanContext({ plan, weekPlan, templates: g.data.templates, timeline, goalsRows: g.rows, events: g.events, today: g.data.today });
            } catch (planErr) { debugLog('coach: plan line unavailable', planErr); }
            // TP-2 — the last Sunday report card: its headline and its one proposal.
            const { db, collection, query, orderBy, limit, getDocs } = await import('../data/firebase-config.js');
            const rc = await getDocs(query(collection(db, 'users', AppState.currentUser.uid, 'reportCards'), orderBy('weekKey', 'desc'), limit(1)));
            if (!rc.empty) {
                const r = rc.docs[0].data();
                const o = r.chosenOption;
                goalsBlock += `Last report card (week of ${r.weekKey}): ${r.narrative || r.card?.headline || ''}${o ? ` Proposed: ${o.label}${r.applied?.kind === o.kind ? ' (applied)' : ''}.` : ''} (get_report_card has the whole card)\n`;
            }
        } catch (e) { debugLog('coach: goals unavailable', e); }

        // AP-15b — the Today line needs the week plan; hydrate it if the
        // dashboard hasn't (undefined = never fetched, null = none set).
        if (AppState._weekPlan === undefined) {
            try { await loadWeekPlan(); } catch (e) { debugLog('coach: week plan unavailable', e); }
        }
        // AP-20c — the block is built by the pure coach-context-builder.js
        // (the eval runner builds the same block from scenario fixtures).
        // Order is priority: Today line, program / deload directive, the
        // rules' verdicts (AP-16), then evidence.
        const unitForCtx = AppState.globalUnit || 'lbs';
        const { context, sections } = buildChatContext({
            today: todayStr,
            workouts: allWorkouts,
            templates: AppState.workoutPlans || [],
            weekPlan: currentWeekPlan({ workouts: allWorkouts, today: todayStr }),
            program,
            // AP-9 — an in-progress session's intent (AP-6) covers deloads the
            // program line can't see (manual deload, legacy label on resume).
            intent: AppState.savedData?.sessionIntent || null,
            currentLocation: AppState.savedData?.location || null,
            settings: AppState.settings || {},
            unit: unitForCtx,
            exerciseDatabase: AppState.exerciseDatabase || [],
            thresholds: Config,
            manualDeload: weekOverrideOf(AppState.settings),
            prList,
            equipment: AppState._cachedEquipment || [],
            healthSummary,
            outcomesBlock,
            threadsBlock,
            feedbackBlock,
            goalsBlock,
            planBlock,
            plan: currentPlan,
            planChanges,
        });
        if (Config.DEBUG_MODE) {
            const size = Object.fromEntries(Object.entries(sections).map(([k, v]) => [k, (v || '').length]));
            debugLog(`coach context: ${context.length} chars (~${Math.round(context.length / 4)} tokens)`, size);
        }

        // Append the user's turn to the running conversation. The first user
        // turn gets the training context prepended so Claude grounds its
        // answers in real numbers. Later turns carry just the question — plus
        // a one-line note when the template list changed — UNLESS the block is
        // stale (thread reopened >24 h later, or a coach write landed since
        // the last block): then the whole block is re-sent (AP-15e).
        const templateNames = (AppState.workoutPlans || []).map(t => t.name || t.day).filter(Boolean);
        const refresh = contextRefreshReason({
            turns: _coachConversation.length,
            contextAt: _coachContextAt,
            wroteSinceContext: _coachWroteSinceContext,
        });
        const cards = [cardsLine(_coachPreviews), ...extras].filter(Boolean).join('\n');
        let userTurn;
        if (refresh) {
            _coachThreadTemplateNames = templateNames;
            userTurn = contextTurn(cards ? `${context}\n${cards}` : context, question.trim(), refresh);
            _coachContextAt = Date.now();
            _coachWroteSinceContext = false;
        } else {
            const note = templatesChangedNote(_coachThreadTemplateNames || [], templateNames);
            if (note) _coachThreadTemplateNames = templateNames;
            userTurn = note + (cards ? `${cards}\nQuestion: ${question.trim()}` : question.trim());
        }
        _coachPreviews = [];
        _coachConversation.push({ role: 'user', content: userTurn });

        // Streaming with ONE automatic retry. The old fallback to the
        // buffered callable is GONE: post-tools, that path has no tools —
        // it narrates actions it can't perform (live-tested: 'archive
        // everything else' fell back and nothing happened). An honest error
        // beats a silently lobotomized coach.
        //
        // The retry is guarded on side effects: once the first attempt has
        // rendered an action card or proposal, a server-side write already
        // ran — re-driving the whole turn would execute it AGAIN (duplicate
        // template, double advice log, double quota). Fail honestly instead.
        const streamStats = { sideEffects: 0, previews: 0, partialText: '' };
        let recommendation = await streamCoachResponse(question.trim(), loadingBubble, streamStats);
        if (recommendation == null && streamStats.sideEffects === 0) {
            if (loadingBubble) {
                loadingBubble.innerHTML = `
                    <div class="coach-loading">
                        <i class="fas fa-spinner fa-spin"></i>
                        <span>Connection hiccup — retrying…</span>
                    </div>
                `;
            }
            recommendation = await streamCoachResponse(question.trim(), loadingBubble, streamStats);
        }
        const streamed = recommendation != null;
        if (recommendation == null) {
            if (streamStats.sideEffects > 0) {
                // Keep the turn and record what did happen so a follow-up
                // ("continue") has context instead of re-instructing the writes.
                const onlyPreviews = streamStats.previews === streamStats.sideEffects;
                _coachConversation.push({
                    role: 'assistant',
                    content: streamStats.partialText
                        || (onlyPreviews ? '[Answer interrupted — the cards above are previews, nothing was changed.]' : '[Answer interrupted — the actions shown above were already applied.]'),
                });
                throw new Error(onlyPreviews ? 'stream-died-after-previews' : 'stream-died-after-actions');
            }
            throw new Error('stream-failed');
        }

        // Track the assistant's reply so the next user message includes it.
        // History is saved SERVER-side on both paths (the old extra client-side
        // save produced duplicate coachHistory docs).
        _coachConversation.push({ role: 'assistant', content: recommendation });

        // Thumbs (7.3) — only on the streaming path (the thread doc exists
        // under _coachThreadId there; the callable fallback has no doc id).
        if (streamed && loadingBubble && _coachThreadId) {
            attachFeedbackRow(loadingBubble, _coachThreadId, _coachConversation.length - 1);
        }
        answered = true;
        settle(loadingBubble, { text: recommendation });

    } catch (error) {
        console.error('AI Coach error:', error);

        // The user turn didn't produce an answer — drop it so a retry doesn't
        // send a double question.
        if (_coachConversation[_coachConversation.length - 1]?.role === 'user') {
            _coachConversation.pop();
            _coachContextAt = freshnessBefore.at;
            _coachWroteSinceContext = freshnessBefore.wrote || _coachWroteSinceContext;
            _coachPreviews = freshnessBefore.previews;
        }

        const errorMessage = error.message || '';
        let errorHtml;

        if (errorMessage === 'stream-died-after-actions') {
            errorHtml = `<i class="fas fa-exclamation-circle text-muted coach-msg-icon"></i> Connection dropped mid-answer — anything shown above was already applied. Ask me to continue for the rest.`;
        } else if (errorMessage === 'stream-died-after-previews') {
            errorHtml = `<i class="fas fa-exclamation-circle text-muted coach-msg-icon"></i> Connection dropped mid-answer. The cards above still work, and your plan hasn’t changed. Ask me to continue for the rest.`;
        } else if (!isOnline() || isOfflineError(error)) {
            errorHtml = offlineBubbleHtml();
        } else if (errorMessage.includes('resource-exhausted') || errorMessage.includes('limit') || errorMessage.includes('rate')) {
            errorHtml = `<i class="fas fa-clock text-warning coach-msg-icon"></i> ${limitWords(error.until)}`;
        } else if (errorMessage.includes('not-found') || errorMessage.includes('internal')) {
            errorHtml = `<i class="fas fa-cloud text-muted coach-msg-icon"></i> Your coach isn’t available right now. Try again later.`;
        } else {
            errorHtml = `<i class="fas fa-exclamation-circle text-muted coach-msg-icon"></i> Couldn't reach the coach. Check your connection and try again.`;
        }

        loadingBubble.innerHTML = errorHtml;
        // What it did before the line dropped stays in the talk.
        settle(loadingBubble, errorMessage.startsWith('stream-died-after') ? { text: 'My answer got cut off here.' } : { failed: true });
        answered = errorMessage.startsWith('stream-died-after');
    } finally {
        _coachAnswering = false;
        answering(null);
    }
    return answered;
}

/** See this plan, on one of the coach's cards: the coach builds it for them. */
export function coachSeePlan(name) {
    if (_coachAnswering) {
        showNotification('Your coach is still answering', 'info');
        return undefined;
    }
    return askCoach(`Show me ${name}`);
}

/** Says what was noted, and where to change it. Nobody should wonder what the coach keeps. */
function rememberedHTML(notes) {
    if (!notes.length) return '';
    return `
        <button class="coach-remembered" onclick="openCoachMemorySheet()">
            <i class="fas fa-bookmark"></i>
            <span>Noted for next time: ${escapeHtml(notes.join(' '))}</span>
        </button>`;
}

/**
 * Stream the coach's answer into `bubble` via the v2 SSE endpoint.
 * Returns the full response text, or null on failure (endpoint missing,
 * network error, stream died before finishing) — the caller decides whether
 * to retry. Throws ONLY for the rate-limit case — retrying would just burn
 * another quota unit on the same refusal.
 *
 * `stats` (optional out-param): `sideEffects` counts action_card/proposal
 * events seen (each means a server-side tool already ran — the caller must
 * NOT silently re-drive the turn); `partialText` carries whatever text had
 * streamed before a failure.
 */
async function streamCoachResponse(question, bubble, stats = {}) {
    let acc = '';
    const fail = () => { stats.partialText = acc; return null; };
    try {
        const token = await AppState.currentUser?.getIdToken?.();
        if (!token || !Config.COACH_STREAM_URL) return null;

        const resp = await fetch(Config.COACH_STREAM_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${token}`,
            },
            // unit + today (AP-15b/c): the server's read tools convert to the
            // user's unit and answer "today" in the user's timezone.
            body: JSON.stringify({
                messages: _coachConversation, question, threadId: _coachThreadId,
                unit: AppState.globalUnit || 'lbs', today: AppState.getTodayDateString(),
            }),
        });
        if (resp.status === 429) throw Object.assign(new Error('resource-exhausted'), { until: await limitFrom(resp) });
        if (resp.status === 403) coachIsOff();
        if (!resp.ok || !resp.body) return null;

        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let done = false;
        let remembered = [];

        while (!done) {
            const { value, done: rDone } = await reader.read();
            if (rDone) break;
            buffer += decoder.decode(value, { stream: true });
            let sep;
            while ((sep = buffer.indexOf('\n\n')) !== -1) {
                const raw = buffer.slice(0, sep);
                buffer = buffer.slice(sep + 2);
                const dataLine = raw.split('\n').find(l => l.startsWith('data:'));
                if (!dataLine) continue;
                let ev;
                try { ev = JSON.parse(dataLine.slice(5).trim()); } catch { continue; }

                if (ev.type === 'status' && bubble) {
                    // Mid-answer statuses (a tool running) append below the text
                    // already streamed; pre-text statuses replace the spinner.
                    if (!acc) {
                        bubble.innerHTML = `
                            <div class="coach-loading">
                                <i class="fas fa-spinner fa-spin"></i>
                                <span>${escapeHtml(ev.text || 'Thinking…')}</span>
                            </div>
                        `;
                    } else {
                        bubble.innerHTML = `${formatCoachResponse(acc)}
                            <div class="coach-loading">
                                <i class="fas fa-spinner fa-spin"></i>
                                <span>${escapeHtml(ev.text || 'Working…')}</span>
                            </div>`;
                    }
                } else if (ev.type === 'action_card' && ev.card) {
                    stats.sideEffects = (stats.sideEffects || 0) + 1;
                    if (PREVIEW_CARDS.includes(ev.card.kind)) stats.previews = (stats.previews || 0) + 1;
                    handleCoachActionCard(ev.card, bubble);
                } else if (ev.type === 'proposal' && ev.proposal?.kind === 'session_adjustments') {
                    stats.sideEffects = (stats.sideEffects || 0) + 1;
                    renderSessionAdjustmentCard(ev.proposal, bubble);
                } else if (ev.type === 'proposal' && ev.proposal?.kind === 'week_adjustment') {
                    stats.sideEffects = (stats.sideEffects || 0) + 1;
                    renderWeekAdjustmentCard(ev.proposal, bubble);
                } else if (ev.type === 'delta') {
                    acc += ev.text || '';
                    if (bubble) bubble.innerHTML = formatCoachResponse(acc);
                } else if (ev.type === 'remembered') {
                    remembered = (ev.notes || []).filter(n => typeof n === 'string');
                } else if (ev.type === 'done') {
                    acc = ev.fullText || acc;
                    if (bubble) bubble.innerHTML = formatCoachResponse(acc) + rememberedHTML(remembered);
                    done = true;
                } else if (ev.type === 'error') {
                    debugLog('coach stream error event:', ev.message);
                    if (ev.until && !stats.sideEffects) throw Object.assign(new Error('resource-exhausted'), { until: ev.until });
                    return fail();
                }
            }
        }
        // Stream ended without a `done` event → treat as failure.
        return done ? acc : fail();
    } catch (e) {
        if ((e.message || '').includes('resource-exhausted')) throw e;
        debugLog('coach stream failed:', e);
        return fail();
    }
}

/** Cards that only show something: types to pick from, and a plan to look over. */
const PREVIEW_CARDS = ['program_choices', 'plan_draft'];

/** The plan cards are drawn by their own file, loaded when the first one arrives. */
async function showPlanCard(card, streamingBubble = null) {
    // Its place is taken now, so cards stay in order and above the answer.
    const spot = addChatBubble('bot', '<div class="coach-loading"><i class="fas fa-spinner fa-spin"></i></div>');
    spot.classList.add('coach-msg--plan');
    if (streamingBubble) keepLast(streamingBubble);
    try {
        const { planCardHTML, markPlanCard } = await import('../ui/coach-plan-cards.js');
        spot.innerHTML = planCardHTML(card);
        if (card.kind === 'plan_used') markPlanCard(card.draftId, card.undo?.beforeId);
    } catch (e) {
        console.error('❌ Plan card failed to load:', e);
        spot.innerHTML = '<p>Couldn’t show this card. Check your connection, then ask me to show it again.</p>';
    }
}

/**
 * A write-tool completed server-side: render its action card as a chat bubble
 * (keeping the streaming text bubble last) and refresh the Workouts tab data
 * so the created/updated template is live without a reload.
 */
function handleCoachActionCard(card, streamingBubble) {
    if (PREVIEW_CARDS.includes(card.kind)) {
        _coachPreviews.push(card);
        showPlanCard(card, streamingBubble);
        return;
    }
    const kept = { did: `${card.name || card.program?.name || 'Your plan'}: ${card.diffSummary || card.summary || 'saved'}`, changed: true };
    const addReceipt = (html) => addChatBubble('bot', html, kept);
    // A server-side write landed — the next turn's context block is stale.
    _coachWroteSinceContext = true;
    if (card.kind === 'program_set' && card.program) {
        // Program creation is the biggest commitment the coach can make —
        // it gets a landing moment (hero-weight receipt with review + undo),
        // not a one-line chat card that reads like every other reply.
        const p = card.program;
        const id = `pcard_${++_programCardSeq}`;
        if (card.undo?.newProgramId) _pendingProgramUndo.set(id, card.undo);
        // Spell out the end date so "4 weeks" isn't calendar math the user has
        // to do in their head. Block ends on the last day of the last week.
        let throughStr = '';
        if (p.startDate && p.weeks) {
            const end = new Date(`${p.startDate}T12:00:00`);
            end.setDate(end.getDate() + p.weeks * 7 - 1);
            if (!Number.isNaN(end.getTime())) {
                throughStr = ` · through ${end.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
            }
        }
        // CP-4 — rotation receipt: every accessory swap per template, so the
        // block's variety is visible and explainable at the landing moment.
        let rotationHtml = '';
        if (Array.isArray(p.rotation) && p.rotation.length) {
            const rows = [];
            for (const r of p.rotation) {
                rows.push(`<div class="coach-diff__tpl">${escapeHtml(r.name || '')}</div>`);
                for (const s of (r.swaps || [])) {
                    rows.push(`
                        <div class="coach-diff__row coach-diff__row--changed">
                            <i class="fas fa-arrow-right-arrow-left" aria-hidden="true"></i>
                            <span class="coach-diff__text">${escapeHtml(s.from)} → <b>${escapeHtml(s.to)}</b> · ${escapeHtml(s.equipment)}, ${escapeHtml(s.reason)}</span>
                        </div>`);
                }
            }
            rotationHtml = `<div class="coach-diff">${rows.join('')}</div>`;
        }
        addReceipt(`
            <div class="coach-action-card coach-action-card--receipt coach-program-card" id="${id}">
                <div class="coach-program-card__head">
                    <div class="coach-action-card__icon coach-action-card__icon--other"><i class="fas fa-flag-checkered"></i></div>
                    <div class="coach-action-card__body">
                        <div class="coach-program-card__title">${escapeHtml(p.name || 'Plan set')}</div>
                        <div class="coach-program-card__meta">${p.weeks} weeks${throughStr} · ${escapeHtml(p.goal || '')}${p.deloadWeek ? ` · lighter week is week ${p.deloadWeek}` : ''}</div>
                    </div>
                    <span class="coach-receipt-tag">Applied</span>
                </div>
                <div class="coach-action-card__desc">${escapeHtml(truncate(card.summary || '', 140))}</div>
                ${rotationHtml}
                <div class="coach-action-card__actions">
                    <button class="live-proposal__apply" onclick="openBlockPage()">View plan</button>
                    <button class="live-proposal__dismiss" onclick="openWeekPlanSheet()">Week plan</button>
                    ${card.undo?.newProgramId ? `<button class="live-proposal__dismiss" onclick="undoProgramCreate('${id}')">Undo</button>` : ''}
                </div>
            </div>
        `);
        AppState._weekPlan = undefined;
        AppState._activeProgram = undefined;
    } else if (card.kind === 'week_plan_set' || card.kind === 'program_set') {
        // Schedule/program-adjust RECEIPT — the write already happened
        // server-side (the ask was the consent). The Applied tag says so;
        // this card must never read like a tap-to-apply proposal.
        const icon = card.kind === 'program_set' ? 'fa-flag-checkered' : 'fa-calendar-week';
        addReceipt(`
            <div class="coach-action-card coach-action-card--receipt" onclick="openWeekPlanSheet()">
                <div class="coach-action-card__icon coach-action-card__icon--other"><i class="fas ${icon}"></i></div>
                <div class="coach-action-card__body">
                    <div class="coach-action-card__title">${escapeHtml(card.name || 'Week plan updated')}</div>
                    <div class="coach-action-card__desc">${escapeHtml(truncate(card.summary || '', 110))}</div>
                </div>
                <span class="coach-receipt-tag">Applied</span>
                <i class="fas fa-chevron-right coach-action-card__chev"></i>
            </div>
        `);
        // Invalidate the cached plan + program so the dashboard re-reads them
        // (programs set the week plan too).
        AppState._weekPlan = undefined;
        AppState._activeProgram = undefined;
    } else if (card.kind === 'plan_used') {
        // They said yes in words, so the server switched the plan.
        showPlanCard(card, streamingBubble);
        AppState._weekPlan = undefined;
        AppState._activeProgram = undefined;
        Promise.all([import('./plan.js'), import('../ui/settings-ui.js')]).then(([plan, settings]) => {
            plan.clearPlanCache();
            for (const [key, value] of Object.entries(card.settings || {})) if (AppState.settings?.[key] !== value) settings.updateSetting(key, value);
        }).catch((e) => debugLog('coach: plan caches not cleared', e));
    } else if (card.kind === 'primaries_set') {
        // AP-23d — the scoreboard's main lifts were set in conversation.
        addReceipt(`
            <div class="coach-action-card coach-action-card--receipt">
                <div class="coach-action-card__icon coach-action-card__icon--other"><i class="fas fa-chart-line"></i></div>
                <div class="coach-action-card__body">
                    <div class="coach-action-card__title">${escapeHtml(card.name || 'Main lifts set')}</div>
                    <div class="coach-action-card__desc">${escapeHtml(truncate(card.summary || '', 110))}</div>
                </div>
                <span class="coach-receipt-tag">Applied</span>
            </div>
        `);
    } else if (card.kind === 'plan_set') {
        // TP-3 — the plan's standing shape changed (cadence, pause, swaps, split).
        addReceipt(`
            <div class="coach-action-card coach-action-card--receipt" onclick="openBlockPage()">
                <div class="coach-action-card__icon coach-action-card__icon--other"><i class="fas fa-calendar-week"></i></div>
                <div class="coach-action-card__body">
                    <div class="coach-action-card__title">${escapeHtml(card.name || 'Plan updated')}</div>
                    <div class="coach-action-card__desc">${escapeHtml(truncate(card.summary || '', 140))}</div>
                </div>
                <span class="coach-receipt-tag">Applied</span>
                <i class="fas fa-chevron-right coach-action-card__chev"></i>
            </div>
        `);
        AppState._weekPlan = undefined;
        AppState._activeProgram = undefined;
    } else if (card.kind === 'goal_set' || card.kind === 'event_added') {
        // TP-1 — a goal or a date landed; the Goals page has it.
        const icon = card.kind === 'goal_set' ? 'fa-bullseye' : 'fa-calendar-day';
        addReceipt(`
            <div class="coach-action-card coach-action-card--receipt" onclick="openGoalsPage()">
                <div class="coach-action-card__icon coach-action-card__icon--other"><i class="fas ${icon}"></i></div>
                <div class="coach-action-card__body">
                    <div class="coach-action-card__title">${escapeHtml(card.name || (card.kind === 'goal_set' ? 'Goal set' : 'Date added'))}</div>
                    <div class="coach-action-card__desc">${escapeHtml(truncate(card.summary || '', 140))}</div>
                </div>
                <span class="coach-receipt-tag">Applied</span>
                <i class="fas fa-chevron-right coach-action-card__chev"></i>
            </div>
        `);
    } else if (card.kind === 'template_replaced') {
        // CP-5 — a whole-day rewrite lands as ONE receipt with a structured
        // diff and an undo, instead of six single-field cards to tap.
        const id = `rcard_${++_replaceCardSeq}`;
        if (card.undo?.priorExercises) _pendingReplaceUndo.set(id, { templateId: card.templateId, ...card.undo });
        const d = card.diff || {};
        const row = (cls, icon, label, text) => `
            <div class="coach-diff__row coach-diff__row--${cls}">
                <i class="fas ${icon}" aria-hidden="true"></i>
                <span class="coach-diff__label">${label}</span>
                <span class="coach-diff__text">${escapeHtml(text)}</span>
            </div>`;
        const rows = [
            ...(d.added || []).map(t => row('added', 'fa-plus', 'Added', t)),
            ...(d.removed || []).map(t => row('removed', 'fa-minus', 'Removed', t)),
            ...(d.changed || []).map(t => row('changed', 'fa-arrow-right-arrow-left', 'Changed', t)),
            ...(d.kept?.length ? [row('kept', 'fa-check', 'Kept', d.kept.join(', '))] : []),
        ].join('');
        const catKey = (card.category || 'other').toLowerCase();
        addReceipt(`
            <div class="coach-action-card coach-action-card--receipt coach-program-card" id="${id}">
                <div class="coach-program-card__head">
                    <div class="coach-action-card__icon coach-action-card__icon--${catKey}"><i class="${getCategoryIcon(card.category)}"></i></div>
                    <div class="coach-action-card__body">
                        <div class="coach-program-card__title">${escapeHtml(card.name || 'Workout rewritten')}</div>
                        <div class="coach-program-card__meta">${card.exerciseCount} exercise${card.exerciseCount === 1 ? '' : 's'}${card.why ? ` · ${escapeHtml(card.why)}` : ''}</div>
                    </div>
                    <span class="coach-receipt-tag">Applied</span>
                </div>
                <div class="coach-diff">${rows}</div>
                <div class="coach-action-card__actions">
                    <button class="live-proposal__apply" onclick="openCoachTemplate('${escapeJsArg(card.templateId)}')">Open workout</button>
                    ${card.undo?.priorExercises ? `<button class="live-proposal__dismiss" onclick="undoReplaceDay('${id}')">Undo</button>` : ''}
                </div>
            </div>
        `);
    } else {
        const descLabel = card.kind === 'template_updated'
            ? (card.diffSummary ? truncate(card.diffSummary, 64) : 'Updated')
            : 'Created';
        addReceipt(renderActionCard({
            templateId: card.templateId,
            name: card.name,
            category: card.category,
            exerciseCount: card.exerciseCount || 0,
            descLabel,
        }));
    }
    // Keep the in-progress answer as the last bubble.
    if (streamingBubble) keepLast(streamingBubble);

    // Fire-and-forget: the write happened via the Admin SDK, so every cached
    // copy (workouts, week plan, program) is stale. One path for every card
    // kind (TP-6 j) — and if the re-read falls back to the device cache on
    // bad signal, the next screen that opens asks the server again.
    import('../data/server-sync.js')
        .then(({ refreshAfterServerWrite }) => refreshAfterServerWrite('coach-card'))
        .catch((e) => debugLog('coach: refresh after write failed', e));
}

// ===================================================================
// FEEDBACK (7.3) — thumbs on answers, stored on the thread doc
// ===================================================================

function attachFeedbackRow(bubble, threadId, turnIdx) {
    const row = document.createElement('div');
    row.className = 'coach-feedback';
    row.innerHTML = `
        <button class="coach-feedback__btn" onclick="rateCoachAnswer(this, '${escapeJsArg(threadId)}', ${turnIdx}, 'up')" aria-label="Good answer"><i class="far fa-thumbs-up"></i></button>
        <button class="coach-feedback__btn" onclick="rateCoachAnswer(this, '${escapeJsArg(threadId)}', ${turnIdx}, 'down')" aria-label="Not helpful"><i class="far fa-thumbs-down"></i></button>
    `;
    bubble.appendChild(row);
}

export async function rateCoachAnswer(btn, threadId, turnIdx, val) {
    const row = btn.closest('.coach-feedback');
    if (row) row.innerHTML = `<span class="coach-feedback__done">${val === 'up' ? 'Glad it helped' : 'Noted'}</span>`;
    try {
        const { db, doc, setDoc } = await import('../data/firebase-config.js');
        await setDoc(doc(db, 'users', AppState.currentUser.uid, 'coachHistory', threadId),
            { feedback: { [turnIdx]: val } }, { merge: true });
    } catch (e) {
        debugLog('coach feedback save failed:', e);
    }
}

// ===================================================================
// PROGRAM-CREATE UNDO — receipt cards write first (the ask was the
// consent), so the undo is the exit ramp. Restores the prior week plan,
// retires the created program, and reactivates the one it superseded.
// ===================================================================

const _pendingProgramUndo = new Map();
let _programCardSeq = 0;

// replace_day undo (CP-5) — restores the exercise list the rewrite replaced.
const _pendingReplaceUndo = new Map();
let _replaceCardSeq = 0;

export async function undoReplaceDay(cardId) {
    const u = _pendingReplaceUndo.get(cardId);
    if (!u?.templateId || !Array.isArray(u.priorExercises) || !AppState.currentUser) return;
    const card = document.getElementById(cardId);
    try {
        const { db, doc, setDoc } = await import('../data/firebase-config.js');
        const patch = { exercises: u.priorExercises, lastUpdated: new Date().toISOString() };
        if (u.priorName) patch.name = u.priorName;
        await setDoc(doc(db, 'users', AppState.currentUser.uid, 'workoutTemplates', u.templateId), patch, { merge: true });
        _pendingReplaceUndo.delete(cardId);
        if (card) {
            card.outerHTML = `
                <div class="coach-action-card coach-action-card--undone">
                    <div class="coach-action-card__icon coach-action-card__icon--other"><i class="fas fa-rotate-left"></i></div>
                    <div class="coach-action-card__body">
                        <div class="coach-action-card__title">Rewrite undone</div>
                        <div class="coach-action-card__desc">${escapeHtml(u.priorName || 'Workout')} restored to its previous exercises</div>
                    </div>
                </div>`;
        }
        showNotification('Workout restored', 'success');
        try {
            const mgr = new FirebaseWorkoutManager(AppState);
            AppState.workoutPlans = await mgr.getUserWorkoutTemplates({ fromServer: true });
            const sel = await import('../ui/template-selection.js');
            sel.clearSelectorCache?.();
            sel.acceptCoachTemplateRefresh?.();
        } catch (e) { debugLog('coach: workoutPlans refresh after undo failed', e); }
    } catch (e) {
        console.error('❌ Rewrite undo failed:', e);
        showNotification("Couldn't undo — ask the coach to revert it", 'error');
    }
}

export async function undoProgramCreate(cardId) {
    const u = _pendingProgramUndo.get(cardId);
    if (!u?.newProgramId || !AppState.currentUser) return;
    const card = document.getElementById(cardId);
    try {
        const { db, doc, getDoc, setDoc, deleteDoc } = await import('../data/firebase-config.js');
        const uid = AppState.currentUser.uid;
        const nowIso = new Date().toISOString();
        // A program that scheduled itself unschedules itself too, unless a plan
        // that runs in order has replaced its days since.
        const nowSaved = await getDoc(doc(db, 'users', uid, 'preferences', 'weekPlan'));
        const replaced = nowSaved.exists() && isOrderPlan(nowSaved.data());
        if (replaced) {
            debugLog('coach: the plan runs in order now, so its days stay');
        } else if (u.priorPlan) {
            await setDoc(doc(db, 'users', uid, 'preferences', 'weekPlan'), u.priorPlan);
        } else {
            await deleteDoc(doc(db, 'users', uid, 'preferences', 'weekPlan'));
        }
        await setDoc(doc(db, 'users', uid, 'programs', u.newProgramId),
            { active: false, state: 'undone', lastUpdated: nowIso }, { merge: true });
        if (u.priorProgramId) {
            await setDoc(doc(db, 'users', uid, 'programs', u.priorProgramId),
                { active: true, state: 'active', lastUpdated: nowIso }, { merge: true });
        }
        // CP-4 — a block that rotated accessories un-rotates them too.
        const restored = Array.isArray(u.priorTemplates) ? u.priorTemplates : [];
        for (const t of restored) {
            if (!t?.templateId || !Array.isArray(t.exercises)) continue;
            await setDoc(doc(db, 'users', uid, 'workoutTemplates', t.templateId),
                { exercises: t.exercises, lastUpdated: nowIso }, { merge: true });
        }
        _pendingProgramUndo.delete(cardId);
        AppState._weekPlan = undefined;
        AppState._activeProgram = undefined;
        if (card) {
            card.outerHTML = `
                <div class="coach-action-card coach-action-card--undone">
                    <div class="coach-action-card__icon coach-action-card__icon--other"><i class="fas fa-rotate-left"></i></div>
                    <div class="coach-action-card__body">
                        <div class="coach-action-card__title">Plan undone</div>
                        <div class="coach-action-card__desc">${replaced ? 'Your days stay as they are' : 'Week plan restored'}${u.priorProgramId ? ' · previous program reactivated' : ''}${restored.length ? ` · ${restored.length} workout${restored.length === 1 ? '' : 's'} un-rotated` : ''}</div>
                    </div>
                </div>`;
        }
        if (restored.length) {
            try {
                const mgr = new FirebaseWorkoutManager(AppState);
                AppState.workoutPlans = await mgr.getUserWorkoutTemplates({ fromServer: true });
                const sel = await import('../ui/template-selection.js');
                sel.clearSelectorCache?.();
                sel.acceptCoachTemplateRefresh?.();
            } catch (e) { debugLog('coach: workoutPlans refresh after program undo failed', e); }
        }
        showNotification('Plan undone', 'success');
    } catch (e) {
        console.error('❌ Program undo failed:', e);
        showNotification("Couldn't undo — ask the coach to revert it", 'error');
    }
}

// ===================================================================
// SESSION ADJUSTMENTS (5.6.1) — one-session riff, template never touched
// ===================================================================

const _pendingSessionAdj = new Map();
let _sessionAdjSeq = 0;

async function renderSessionAdjustmentCard(proposal, streamingBubble) {
    let template = (AppState.workoutPlans || []).find(t => t.id === proposal.templateId);
    if (!template) {
        // The proposal may target a template created earlier in this same
        // turn — the fire-and-forget refresh after its action card can still
        // be in flight. Fetch fresh before giving up so the card never
        // silently drops.
        try {
            const mgr = new FirebaseWorkoutManager(AppState);
            AppState.workoutPlans = await mgr.getUserWorkoutTemplates({ fromServer: true });
            template = (AppState.workoutPlans || []).find(t => t.id === proposal.templateId);
        } catch (e) { debugLog('session-adjustment template refresh failed:', e); }
    }
    if (!template) {
        // Surface this to errorLogs — 9/15 + 7/25: "coach gave me a workout
        // card but it never showed up in my workouts". No template doc existed
        // for that session, and a debugLog left no trail to tell whether the
        // tool write failed or the proposal targeted an id that was never
        // created.
        import('../utils/error-handler.js')
            .then(({ captureWarning }) => captureWarning(
                'Coach proposal targets a template that does not exist',
                'ai-coach-ui.sessionAdjustment',
                { templateId: proposal.templateId, proposalKind: proposal.kind || null, name: proposal.name || null }
            ))
            .catch(() => {});
        return;
    }
    const id = `sadj_${++_sessionAdjSeq}`;
    _pendingSessionAdj.set(id, proposal);
    const bits = [];
    if (proposal.weightPct != null) bits.push(`${proposal.weightPct > 0 ? '+' : ''}${proposal.weightPct}% weight`);
    if (proposal.addExercises?.length) bits.push(`+${proposal.addExercises.length} exercise${proposal.addExercises.length === 1 ? '' : 's'}`);
    if (proposal.dropExercises?.length) bits.push(`skip ${proposal.dropExercises.join(', ')}`);

    addChatBubble('bot', `
        <div class="coach-action-card coach-action-card--session" id="${id}">
            <div class="coach-action-card__icon coach-action-card__icon--other"><i class="fas fa-sliders-h"></i></div>
            <div class="coach-action-card__body">
                <div class="coach-action-card__title">Start ${escapeHtml(template.name || '')} — ${escapeHtml(proposal.label)}</div>
                <div class="coach-action-card__desc">${escapeHtml(bits.join(' · '))}${proposal.why ? ` · ${escapeHtml(proposal.why)}` : ''} · today only, workout unchanged</div>
                <div class="coach-action-card__actions">
                    <button class="live-proposal__apply" onclick="applySessionAdjustments('${id}')">Start session</button>
                    <button class="live-proposal__dismiss" onclick="dismissSessionAdjustments('${id}')">Dismiss</button>
                </div>
            </div>
        </div>
    `);
    if (streamingBubble) keepLast(streamingBubble);
}

// ── Week adjustment card (AP-23b) ───────────────────────────────────
// "Last week was hard" → one card: the affected sessions and the levers.
// Nothing changes until the tap; the tap writes settings.weekOverride (it
// beats the program's week for its window) and, with extendBlock, pushes the
// program's start back so no block week is lost.

const _pendingWeekAdj = new Map();
let _weekAdjSeq = 0;

function weekAdjLevers(p) {
    const bits = [];
    if (p.weightPct != null) bits.push(`${p.weightPct > 0 ? '+' : ''}${p.weightPct}% weight`);
    if (p.setDelta) bits.push(`${p.setDelta > 0 ? '+' : ''}${p.setDelta} set${Math.abs(p.setDelta) === 1 ? '' : 's'}`);
    return bits.join(' · ');
}

function renderWeekAdjustmentCard(proposal, streamingBubble) {
    const id = `wadj_${++_weekAdjSeq}`;
    _pendingWeekAdj.set(id, proposal);
    const sessions = (proposal.sessions || []).map(x => {
        const day = new Date(`${x.date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' });
        return `${day} ${x.name}`;
    });
    const end = new Date(`${proposal.from}T12:00:00`);
    end.setDate(end.getDate() + (proposal.weeks || 1) * 7 - 1);
    const through = Number.isNaN(end.getTime()) ? '' : end.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    addChatBubble('bot', `
        <div class="coach-action-card coach-action-card--session" id="${id}">
            <div class="coach-action-card__icon coach-action-card__icon--other"><i class="fas fa-feather"></i></div>
            <div class="coach-action-card__body">
                <div class="coach-action-card__title">${escapeHtml(proposal.label || 'Adjusted week')} — ${escapeHtml(weekAdjLevers(proposal))}</div>
                <div class="coach-action-card__desc">${sessions.length ? escapeHtml(sessions.join(' · ')) : 'Every session you start'}${through ? ` · through ${escapeHtml(through)}` : ''}${proposal.extendBlock ? ' · your plan moves back a week' : ''}${proposal.why ? ` · ${escapeHtml(proposal.why)}` : ''}</div>
                <div class="coach-action-card__actions">
                    <button class="live-proposal__apply" onclick="applyWeekAdjustment('${id}')">Make it so</button>
                    <button class="live-proposal__dismiss" onclick="dismissWeekAdjustment('${id}')">Dismiss</button>
                </div>
            </div>
        </div>
    `);
    if (streamingBubble) keepLast(streamingBubble);
}

export function dismissWeekAdjustment(id) {
    _pendingWeekAdj.delete(id);
    document.getElementById(id)?.remove();
}

export async function applyWeekAdjustment(id) {
    const p = _pendingWeekAdj.get(id);
    if (!p || !AppState.currentUser) return;
    const value = {
        from: p.from,
        weeks: p.weeks || 1,
        ...(p.weightPct != null ? { weightPct: p.weightPct } : {}),
        ...(p.setDelta ? { setDelta: p.setDelta } : {}),
        label: p.label || 'Adjusted week',
        ...(p.why ? { reason: p.why } : {}),
        setBy: 'coach',
    };
    try {
        const { updateSetting } = await import('../ui/settings-ui.js');
        updateSetting('weekOverride', value);
        if (AppState.settings?.manualDeload) updateSetting('manualDeload', null);
        if (p.extendBlock && p.programId) {
            // Push the block's start LATER by the override's length: the week
            // number then stays put through the override, and the remaining
            // weeks run after it instead of being skipped.
            const program = AppState._activeProgram;
            const startDate = program?.id === p.programId ? program.startDate : null;
            const { db, doc, getDoc, setDoc } = await import('../data/firebase-config.js');
            const ref = doc(db, 'users', AppState.currentUser.uid, 'programs', p.programId);
            const current = startDate || (await getDoc(ref)).data()?.startDate;
            if (current) {
                const d = new Date(`${current}T12:00:00`);
                d.setDate(d.getDate() + (p.weeks || 1) * 7);
                const next = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
                await setDoc(ref, { startDate: next, lastUpdated: new Date().toISOString() }, { merge: true });
                AppState._activeProgram = undefined;
            }
        }
        _pendingWeekAdj.delete(id);
        const card = document.getElementById(id);
        if (card) {
            card.querySelector('.coach-action-card__actions')?.remove();
            card.classList.add('coach-action-card--receipt');
            card.insertAdjacentHTML('beforeend', '<span class="coach-receipt-tag">Applied</span>');
        }
        _coachWroteSinceContext = true;
        showNotification(`${value.label} set — starts with your next workout`, 'success');
    } catch (e) {
        console.error('❌ Week adjustment failed:', e);
        showNotification("Couldn't set the week — try again", 'error');
    }
}

export function dismissSessionAdjustments(id) {
    _pendingSessionAdj.delete(id);
    document.getElementById(id)?.remove();
}

export async function applySessionAdjustments(id) {
    const p = _pendingSessionAdj.get(id);
    const template = p && (AppState.workoutPlans || []).find(t => t.id === p.templateId);
    if (!template) return;
    dismissSessionAdjustments(id);
    foldCoach();

    try {
        // Start from the EXISTING template through the normal path, then apply
        // the one-session overrides to the (already deep-cloned) session copy.
        // Kept the running workout, or a start was already in flight: the
        // one-session tweaks belong to a new session, never the running one.
        // planWeek: false — the coach's one-session proposal is this
        // session's adjustment, as it always was; adding the plan week's
        // levers on top would stack the two.
        if (!(await window.startWorkout(template.name, { planWeek: false }))) return;

        const unit = AppState.globalUnit || 'lbs';
        const step = weightIncrement(unit,
            unit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs);
        const cw = AppState.currentWorkout;
        if (!cw?.exercises) return;

        if (p.dropExercises?.length) {
            const drop = new Set(p.dropExercises.map(n => n.toLowerCase()));
            // Filter and RE-KEY savedData in lockstep — savedData.exercises is
            // keyed by index (exercise_N), so a raw filter of cw.exercises
            // misaligns every exercise after the first dropped one (same
            // re-key awDeleteExercise does).
            const keep = [];
            const newSaved = {};
            cw.exercises.forEach((ex, i) => {
                if (drop.has((ex.machine || ex.name || '').toLowerCase())) return;
                newSaved[`exercise_${keep.length}`] = AppState.savedData?.exercises?.[`exercise_${i}`] || { sets: [] };
                keep.push(ex);
            });
            cw.exercises = keep;
            if (AppState.savedData?.exercises) AppState.savedData.exercises = newSaved;
        }
        if (p.weightPct != null) {
            const f = 1 + p.weightPct / 100;
            for (const ex of cw.exercises) {
                if (typeof ex.weight === 'number' && ex.weight > 0) {
                    ex.weight = scaleLoadableWeight(ex.weight, f, step);
                }
            }
            // Scale the autofilled per-set targets too — they're what the set
            // rows render; ex.weight alone never reaches the screen when a
            // last session exists.
            scaleSessionSetTargets(f);
        }
        for (const add of (p.addExercises || [])) {
            cw.exercises.push({
                machine: add.machine || add.name,
                sets: add.sets || 3,
                defaultReps: add.reps || 10,
                ...(add.weight != null ? { weight: add.weight } : {}),
                ...(add.equipment ? { equipment: add.equipment } : {}),
            });
        }

        // History honesty: the workout doc records what this session WAS.
        if (AppState.savedData) {
            AppState.savedData.basedOn = p.templateId;
            AppState.savedData.sessionLabel = p.label;
        }

        const { renderActiveWorkout } = await import('../workout/workout-core.js');
        const { debouncedSaveWorkoutData } = await import('../data/data-manager.js');
        renderActiveWorkout();
        debouncedSaveWorkoutData(AppState);
        showNotification(`${p.label} session started — workout unchanged`, 'success');
    } catch (e) {
        console.error('❌ Session adjustments failed:', e);
        showNotification("Couldn't start the adjusted session", 'error');
    }
}

// ===================================================================
// TRAINING CONTEXT BUILDER
// ===================================================================

/**
 * Build a body-composition section for the coach: weight + body-fat trend from
 * tracked measurements (Withings/manual) plus full DEXA history with
 * scan-to-scan deltas and lean-mass asymmetry. Returns '' when no data.
 * Kept async + separate from buildTrainingContext because it reads Firestore.
 */
async function buildHealthSummary(unit) {
    let out = '';

    // --- Weight + body-fat trend (Withings scale / manual entries) ---
    try {
        const { loadBodyWeightHistory } = await import('./body-measurements.js');
        const hist = await loadBodyWeightHistory(365, { forCoach: true }); // ascending by date, deduped
        if (hist.length > 0) {
            const toUnit = (e) => convertWeight(e.weight, e.unit || 'lbs', unit);
            const newest = hist[hist.length - 1];
            const wNow = toUnit(newest);
            out += `\nBody weight & composition (tracked, latest ${newest.date}): ${wNow} ${unit}`;
            if (newest.bodyFat != null) out += `, ${newest.bodyFat}% body fat`;
            if (newest.muscleMass != null) out += `, ${convertWeight(newest.muscleMass, 'kg', unit)} ${unit} muscle mass`;
            out += `\n`;

            // Change vs the earliest entry within each look-back window.
            // Guard the arithmetic: a malformed newest.date makes newestMs NaN
            // and then new Date(NaN).toISOString() throws RangeError, which
            // used to bubble up as an unhandled rejection and crash the whole
            // context build. Skip cleanly on invalid input.
            const newestMs = new Date(newest.date).getTime();
            const changeOver = (days) => {
                if (!Number.isFinite(newestMs)) return null;
                const cutoffMs = newestMs - days * 86400000;
                const cutoff = new Date(cutoffMs);
                if (!Number.isFinite(cutoff.getTime())) return null;
                const cutoffStr = cutoff.toISOString().slice(0, 10);
                const past = hist.find(e => e.date >= cutoffStr);
                return (!past || past.date === newest.date) ? null : { from: toUnit(past), date: past.date };
            };
            for (const days of [30, 90, 365]) {
                const past = changeOver(days);
                if (!past) continue;
                const diff = Math.round((wNow - past.from) * 10) / 10;
                out += `  ${days === 365 ? '1-yr' : days + '-day'} change: ${diff > 0 ? '+' : ''}${diff} ${unit} (from ${past.from} on ${past.date})\n`;
            }

            // Monthly trajectory (last reading per month, up to 12 months) so the
            // coach sees the shape of the cut/bulk, not just two endpoints.
            const byMonth = new Map();
            for (const e of hist) byMonth.set(e.date.slice(0, 7), e); // ascending → last wins
            const months = [...byMonth.entries()].slice(-12);
            if (months.length >= 3) {
                out += `  Monthly trend:\n`;
                for (const [ym, e] of months) {
                    out += `    ${ym}: ${toUnit(e)} ${unit}${e.bodyFat != null ? ` · ${e.bodyFat}% BF` : ''}\n`;
                }
            }
        }
    } catch (e) { debugLog('coach health: weight history failed', e); }

    // --- DEXA history (lean/fat/regional) ---
    try {
        const { loadDexaHistory, compareDexaScans, analyzeImbalances } = await import('./dexa-scan.js');
        const scans = await loadDexaHistory(50); // newest-first
        if (scans.length > 0) {
            out += `\nDEXA scans (${scans.length} total, newest first):\n`;
            for (const s of scans.slice(0, 5)) {
                const mu = s.massUnit || 'lbs';
                const parts = [];
                if (s.totalBodyFat != null) parts.push(`${s.totalBodyFat}% body fat`);
                if (s.totalLeanMass != null) parts.push(`${s.totalLeanMass} ${mu} lean`);
                if (s.totalFatMass != null) parts.push(`${s.totalFatMass} ${mu} fat`);
                if (s.totalWeight != null) parts.push(`${s.totalWeight} ${mu} total`);
                if (s.vat != null) parts.push(`VAT ${s.vat}`);
                if (s.rmr != null) parts.push(`RMR ${s.rmr} cal/day`);
                if (s.boneDensity?.tScore != null) parts.push(`bone T-score ${s.boneDensity.tScore}`);
                out += `  ${s.date}: ${parts.join(' · ')}\n`;
            }
            // Metabolic / fat-distribution markers from the most recent scan.
            const n = scans[0];
            const metab = [];
            if (n.agRatio != null) metab.push(`A/G ratio ${n.agRatio}${n.agRatio < 1 ? ' (healthy)' : ' (elevated)'}`);
            if (n.androidFatPct != null) metab.push(`android ${n.androidFatPct}%`);
            if (n.gynoidFatPct != null) metab.push(`gynoid ${n.gynoidFatPct}%`);
            if (n.totalBMC != null) metab.push(`bone mineral content ${n.totalBMC} ${n.massUnit || 'lbs'}`);
            if (n.vatVolume != null) metab.push(`VAT volume ${n.vatVolume} in³`);
            if (metab.length > 0) out += `  Latest metabolic/distribution: ${metab.join(' · ')}\n`;
            if (scans.length >= 2) {
                const d = compareDexaScans(scans[1], scans[0]); // (older, newer)
                if (d) {
                    const bits = [];
                    if (d.totalLeanMass != null) bits.push(`lean ${d.totalLeanMass > 0 ? '+' : ''}${d.totalLeanMass}`);
                    if (d.totalFatMass != null) bits.push(`fat ${d.totalFatMass > 0 ? '+' : ''}${d.totalFatMass}`);
                    if (d.totalBodyFat != null) bits.push(`body fat ${d.totalBodyFat > 0 ? '+' : ''}${d.totalBodyFat}%`);
                    if (bits.length) out += `  Since previous scan (${d.daysBetween} days): ${bits.join(' · ')}\n`;
                }
            }
            const imbalances = analyzeImbalances(scans[0]);
            if (imbalances.length > 0) {
                out += `  Lean-mass asymmetry (latest scan): `
                    + imbalances.map(i => `${i.region.toLowerCase()} — ${i.weaker.toLowerCase()} side ${i.percentDiff}% smaller (${i.severity})`).join('; ')
                    + `\n`;
            }
        }
    } catch (e) { debugLog('coach health: dexa failed', e); }

    return out;
}


// ===================================================================
// RESPONSE FORMATTING
// ===================================================================

// (formatCoachResponse moved to coach-markdown.js — pure, unit-tested, and
// extended with headers / numbered lists / inline code.)

// ===================================================================
// COACH HISTORY
// ===================================================================

// (saveCoachSession removed — the server writes coachHistory on both the
// streaming and callable paths; the client-side write was a duplicate.)

/** A plan made in this talk can still be used, so its card comes back with it. null when there's none. */
export async function planCardFrom(talk) {
    const { cardFromChat, planCardHTML } = await import('../ui/coach-plan-cards.js');
    const card = await cardFromChat({ threadId: talk.threadId || talk.id, timestamp: talk.timestamp });
    if (!card) return null;
    if (!card.usedAt && (talk.threadId || talk.id) === _coachThreadId) _coachPreviews.push(card);
    return Object.assign(document.createElement('div'), { className: 'coach-msg coach-msg--bot coach-msg--plan', innerHTML: planCardHTML(card) });
}

/**
 * Manual "Review my week" — the same review the Monday digest writes,
 * generated on demand via the requestWeeklyReview callable. Renders into the
 * chat and seeds a thread so follow-ups work like any conversation.
 */
export async function requestWeeklyReviewNow() {
    if (!AppState.currentUser || _coachAnswering || (coachAnswer() !== true && !await coachSaidYes())) return false;
    freshThread();
    const at = wholeOn();
    addChatBubble('user', 'How did my week go?', { text: 'How did my week go?', ...at });
    if (!isOnline()) {
        settle(addChatBubble('bot', offlineBubbleHtml(), at), { failed: true });
        return false;
    }
    _coachAnswering = true;
    const line = addChatBubble('bot', `
        <div class="coach-loading">
            <i class="fas fa-spinner fa-spin"></i>
            <span>Looking at your week…</span>
        </div>
    `, at);
    answering(() => {});
    const say = (text) => { line.innerHTML = formatCoachResponse(text); settle(line, { text }); };
    try {
        const { getFunctions, httpsCallable } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-functions.js');
        const { data } = await httpsCallable(getFunctions(), 'requestWeeklyReview')({});
        if (data.status === 'ok' && data.review) {
            tellReview(data.review);
            say(data.review);
        } else if (data.status === 'no_workouts') say('There are no finished workouts in the last 7 days. Finish one and ask me again.');
        else if (data.status === 'rate_limited') say('You already had a review today. Ask me anything about it.');
        else if (data.status === 'over_budget') say(limitWords(data.until));
        else {
            if (data.status === 'coach_off') coachIsOff();
            throw new Error(`review: ${data.status}`);
        }
        return true;
    } catch (error) {
        console.error('❌ Weekly review request failed:', error);
        // Callables report a dropped connection as 'internal' — check the device too.
        line.innerHTML = !isOnline() || isOfflineError(error) ? offlineBubbleHtml() : 'I couldn’t look at your week. Try again.';
        settle(line, { failed: true });
        return false;
    } finally {
        _coachAnswering = false;
        answering(null);
    }
}

/**
 * Deep-link target for the weekly-review push notification: open the coach
 * and show the newest weekly review directly (the notification used to dump
 * users on the dashboard with no path to the review it announced).
 */
export async function openLatestWeeklyReview() {
    if (!AppState.currentUser) return;
    await openCoach();
    try {
        const { db, collection, query, orderBy, limit, getDocs } = await import('../data/firebase-config.js');
        // Recent sessions filtered client-side — a where('type'...) would need
        // a composite index for no real gain at this volume.
        const snap = await getDocs(query(
            collection(db, 'users', AppState.currentUser.uid, 'coachHistory'),
            orderBy('timestamp', 'desc'), limit(15)
        ));
        const docs = [];
        snap.forEach(d => docs.push({ id: d.id, ...d.data() }));
        const review = docs.find(s => s.type === 'weekly_review');
        if (!review) return;
        // Today's is already in the talk.
        if (dayOf(review) !== coachDay()) showTalk(review);
    } catch (e) {
        debugLog('openLatestWeeklyReview failed:', e);
    }
}

/**
 * Render a coach action card (spec §8). Used when the bot completes an action
 * the user can drill into — e.g. template created/updated.
 */
function renderActionCard({ templateId, name, category, exerciseCount, descLabel }) {
    const iconClass = getCategoryIcon(category);
    const catKey = (category || 'other').toLowerCase();
    return `
        <div class="coach-action-card" onclick="openCoachTemplate('${escapeJsArg(templateId)}')">
            <div class="coach-action-card__icon coach-action-card__icon--${catKey}"><i class="${iconClass}"></i></div>
            <div class="coach-action-card__body">
                <div class="coach-action-card__title">${escapeHtml(name)}</div>
                <div class="coach-action-card__desc">${escapeHtml(descLabel)} · ${exerciseCount} exercise${exerciseCount === 1 ? '' : 's'}</div>
            </div>
            <i class="fas fa-chevron-right coach-action-card__chev"></i>
        </div>
    `;
}

/**
 * Open a template from a coach action card — closes the coach and routes to
 * the template editor in workout-management.
 */
export function openCoachTemplate(templateId) {
    if (!templateId) return;
    foldCoach();
    window.editTemplate?.(templateId, false);
}

// ===================================================================
// HELPERS
// ===================================================================

function truncate(str, len) {
    if (!str) return '';
    return str.length > len ? str.slice(0, len) + '…' : str;
}

// Self-wire handlers referenced only from this module's own template strings,
// so template + handler ship together and can't version-skew under prod's
// year-long JS cache. (Most of this file's handlers are wired via main.js.)
window.answerCoachExperience = answerCoachExperience;
window.applySessionAdjustments = applySessionAdjustments;
window.dismissSessionAdjustments = dismissSessionAdjustments;
window.applyWeekAdjustment = applyWeekAdjustment;
window.dismissWeekAdjustment = dismissWeekAdjustment;
window.rateCoachAnswer = rateCoachAnswer;
window.undoProgramCreate = undoProgramCreate;
window.coachSeePlan = coachSeePlan;
window.undoReplaceDay = undoReplaceDay;


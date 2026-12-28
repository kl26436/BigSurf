// AI Coach UI Module - core/features/ai-coach-ui.js
// Client-side UI for the AI Training Coach (Phase 17.4)
// Handles modal, prompt cards, freeform input, and coach history display

import { AppState } from '../utils/app-state.js';
import { showNotification, escapeHtml, convertWeight, closeModal, escapeJsArg } from '../ui/ui-helpers.js';
import { formatRelativeDate } from '../utils/date-helpers.js';
import { navigateTo, navigateBack } from '../ui/navigation.js';
import { TrainingInsights } from './training-insights.js';
import { Config, debugLog, getCategoryIcon } from '../utils/config.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { formatCoachResponse } from './coach-markdown.js';
import {
    templatesChangedNote, buildRecentThreadsContext,
    contextRefreshReason, contextTurn, cardsLine, visibleQuestion, shouldAskExperience,
} from './coach-context.js';
import { once } from '../ui/busy.js';
import { buildChatContext, buildTrainingContext as buildTrainingContextPure } from './coach-context-builder.js';
import { weekOverrideOf } from './session-intent.js';
import { loadWeekPlan, currentWeekPlan } from './week-plan.js';
import { isOrderPlan } from './plan-days.js';
import { scaleSessionSetTargets } from './program-session.js';
import { weightIncrement, scaleLoadableWeight } from './progression.js';
import { buildOutcomesContext, buildFeedbackContext, computeAdviceOutcome } from './coach-outcomes.js';
import { micButtonHtml } from './coach-voice.js';
import { painNotesNow, loadPainNotes } from './pain-notes.js';
import { isOnline, isOfflineError, NEEDS_CONNECTION_COPY } from '../data/offline.js';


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
// AI COACH MODAL
// ===================================================================

/**
 * Compute personalized prompt cards from AppState.workouts.
 * Prioritizes contextual prompts (stalled lifts, volume imbalance, deload),
 * then fills remaining slots with generic starter prompts. Always returns 4.
 */
// The program door prompt — shared by the coach landing fallback card and
// the external entry points (dashboard starter row, Settings program row,
// week-plan sheet cross-sell).
// TP-5 — the intake starts here: the coach asks what it can't compute (days, minutes, anything fixed, goals) and builds the rest.
const PROGRAM_STARTER_PROMPT = 'Which types of plan would suit me? Ask me what you need to know first.';

function getContextualPrompts() {
    const workouts = AppState.workouts || [];
    const exerciseDatabase = AppState.exerciseDatabase || [];
    const prompts = [];

    if (workouts.length > 0) {
        try {
            const plateaus = TrainingInsights.detectPlateaus(workouts);
            if (plateaus.length > 0) {
                const p = plateaus[0];
                const name = p.exercise;
                prompts.push({
                    icon: 'fa-chart-line',
                    iconClass: '',
                    text: `My ${name} has stalled at ${p.weight} ${AppState.globalUnit || 'lbs'} across ${p.sessions} sessions. Analyze my recent data and suggest strategies to break through.`,
                    html: `Why has my <strong>${escapeHtml(name.toLowerCase())}</strong> stalled? Should I back off or take a lighter week?`,
                });
            }
        } catch (e) { debugLog('coach prompts: plateau check failed', e); }

        try {
            // AP-15a — same per-week average the chat context sends (the old
            // slice(0, 20) summed ~4 weeks of workouts and called it "per week").
            const { volume: volumes } = TrainingInsights.averageWeeklyVolume(workouts, exerciseDatabase, { today: AppState.getTodayDateString() });
            const low = volumes.find(v => v.status === 'low');
            const high = volumes.find(v => v.status === 'high');
            if (low) {
                prompts.push({
                    icon: 'fa-balance-scale',
                    iconClass: 'coach-prompt-card__icon--warning',
                    text: `My ${low.bodyPart} volume is only ${low.avgWeeklySets} working sets per week (average over the last ${low.weeks} week${low.weeks === 1 ? '' : 's'}). How should I rebalance my plan to hit all muscle groups?`,
                    html: `My <strong>${escapeHtml(low.bodyPart)}</strong> volume is low — how do I rebalance?`,
                });
            } else if (high) {
                prompts.push({
                    icon: 'fa-balance-scale',
                    iconClass: 'coach-prompt-card__icon--warning',
                    text: `My ${high.bodyPart} volume is ${high.avgWeeklySets} sets per week (average over the last ${high.weeks} week${high.weeks === 1 ? '' : 's'}). Am I overtraining? How should I adjust?`,
                    html: `Am I overtraining <strong>${escapeHtml(high.bodyPart)}</strong>?`,
                });
            }
        } catch (e) { debugLog('coach prompts: volume check failed', e); }

        try {
            const deload = TrainingInsights.checkDeloadNeeded(workouts);
            if (deload?.needed && deload.source === 'fatigue') {
                prompts.push({
                    icon: 'fa-running',
                    iconClass: 'coach-prompt-card__icon--core',
                    text: `My effort is climbing at the same weights (${deload.reasons[0]}). Should I take the lighter week a week early? Plan it for me.`,
                    html: `Take the <strong>lighter week a week early</strong>? Effort is climbing.`,
                });
            } else if (deload?.needed) {
                prompts.push({
                    icon: 'fa-running',
                    iconClass: 'coach-prompt-card__icon--core',
                    text: `I've trained hard for ${deload.consecutiveHardWeeks} consecutive weeks. Plan a lighter week for me.`,
                    html: `Plan a <strong>lighter week</strong> — I've gone hard ${deload.consecutiveHardWeeks} weeks straight.`,
                });
            }
        } catch (e) { debugLog('coach prompts: deload check failed', e); }
    }

    const usedIcons = new Set(prompts.map(p => p.icon));
    const fallbacks = [
        // Program door (Phase 9) — without a card, programs only exist for
        // users who already know to type the word "program". Hidden once one
        // is active (undefined = not hydrated yet; show it, harmless).
        ...(!AppState._activeProgram ? [{
            icon: 'fa-flag-checkered',
            iconClass: '',
            text: PROGRAM_STARTER_PROMPT,
            html: `Which <strong>types of plan</strong> would suit me?`,
        }] : []),
        {
            icon: 'fa-calendar-alt',
            iconClass: 'coach-prompt-card__icon--warm',
            text: 'Does my plan still fit how I really train? If not, what would you change?',
            html: `Does <strong>my plan</strong> still fit how I train?`,
        },
        {
            icon: 'fa-balance-scale',
            iconClass: 'coach-prompt-card__icon--warning',
            text: 'Analyze my volume distribution and identify any muscle groups I am neglecting or overtraining.',
            html: `Check my <strong>push / pull volume</strong> balance this month.`,
        },
        {
            icon: 'fa-chart-line',
            iconClass: '',
            text: 'Summarize my training trends over the last month and highlight wins and concerns.',
            html: `Summarize my <strong>training trends</strong> this month.`,
        },
        {
            icon: 'fa-running',
            iconClass: 'coach-prompt-card__icon--core',
            text: "Help me plan a lighter week. I'm feeling beat up and need recovery.",
            html: `Help me take it lighter — I'm feeling beat up.`,
        },
    ];

    for (const fb of fallbacks) {
        if (prompts.length >= 4) break;
        if (!usedIcons.has(fb.icon)) {
            prompts.push(fb);
            usedIcons.add(fb.icon);
        }
    }

    return prompts.slice(0, 4);
}

/**
 * Render the AI Coach page into #ai-coach-section. Does NOT navigate — caller
 * decides. Used both by `showAICoach()` (direct entry) and by navigation.js
 * case 'ai-coach' (tab/more-menu entry) so the section is never empty.
 */
export function renderAICoachSection() {
    const section = document.getElementById('ai-coach-section');
    if (!section) return;

    const prompts = getContextualPrompts();
    // "Review my week" leads the list — the same review the Monday digest
    // writes, but on demand, so it's reachable without waiting for the push.
    const reviewCardHtml = `
                        <div class="coach-prompt-card" onclick="requestWeeklyReviewNow()">
                            <div class="coach-prompt-card__icon"><i class="fas fa-calendar-week"></i></div>
                            <div class="coach-prompt-card__text">Review my week — how did my training go?</div>
                        </div>`;
    const promptsHtml = reviewCardHtml + prompts.map(p => `
                        <div class="coach-prompt-card" onclick="askCoach('${escapeJsArg(p.text)}')">
                            <div class="coach-prompt-card__icon${p.iconClass ? ' ' + p.iconClass : ''}"><i class="fas ${p.icon}"></i></div>
                            <div class="coach-prompt-card__text">${p.html}</div>
                        </div>`).join('');

    section.innerHTML = `
        <div class="page-header">
            <div class="page-header__left">
                <button class="page-header__back" onclick="closeAICoach()" aria-label="Back"><i class="fas fa-chevron-left"></i></button>
                <div class="page-header__title">Coach</div>
            </div>
            <div class="page-header__actions">
                ${Config.MACHINE_ID_ENABLED ? `
                <button class="page-header__icon-btn" onclick="openMachineIdCamera()" aria-label="Identify a machine by photo" title="Identify by photo">
                    <i class="fas fa-camera"></i>
                </button>` : ''}
                <button class="page-header__icon-btn" onclick="openCoachHistory()" aria-label="Past conversations"><i class="fas fa-history"></i></button>
            </div>
        </div>

        <div class="coach-chat-container">
            <div id="coach-chat-area" class="coach-chat-area">
                <div id="coach-empty-state" class="coach-empty-state">
                    <div class="coach-hero">
                        <div class="coach-hero__icon"><i class="fas fa-robot"></i></div>
                        <div class="coach-hero__title">Ask anything</div>
                        <div class="coach-hero__desc">I know your training history.</div>
                        <div id="coach-track-record" class="coach-track-record hidden">
                            <i class="fas fa-chart-line coach-track-record__icon"></i>
                            <span id="coach-track-record-txt" class="coach-track-record__txt"></span>
                        </div>
                    </div>

                    <div id="coach-experience-ask" class="coach-experience-ask hidden" aria-live="polite">
                        <div class="coach-experience-ask__q">How long have you been lifting?</div>
                        <div class="coach-experience-ask__choices">
                            ${EXPERIENCE_CHOICES.map(c => `<button class="chip chip--sm" onclick="answerCoachExperience('${c.value}')">${escapeHtml(c.label)}</button>`).join('')}
                        </div>
                    </div>

                    <!-- Past reviews lead when they exist (revealed by loadCoachHistory);
                         the prompt cards below are the "start something new" fallback. -->
                    <div id="coach-history-section" class="coach-history-section hidden"></div>

                    <div class="coach-prompt-intro">Try asking…</div>
                    <div class="coach-prompt-list">${promptsHtml}
                    </div>
                </div>

                <div id="coach-chat-messages" class="coach-chat"></div>
            </div>

            <div class="coach-input-bar">
                <input id="coach-chat-input" type="text" placeholder="Ask your coach anything\u2026"
                    onkeydown="if(event.key==='Enter'){event.preventDefault();sendCoachMessage();}">
                ${micButtonHtml('coach-chat-input')}
                <button class="coach-input-bar__send" onclick="sendCoachMessage()" aria-label="Send"><i class="fas fa-arrow-up"></i></button>
            </div>
        </div>
    `;

    loadCoachHistory();
    hydrateCoachTrackRecord();
    hydrateExperienceAsk();

    // One-time nudge: programs are the coach's biggest capability and
    // otherwise invisible until you ask (owner discoverability review).
    if (!AppState._activeProgram) {
        import('./first-use-tips.js').then((m) => m.showFirstUseTip('coach-programs')).catch(() => {});
    }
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

/**
 * Show the AI Coach page. Direct entry point — renders + navigates.
 * @param {string|{question: string}} [prefillContext] - Exercise name for the
 *   pre-filled plateau question, or `{question}` to auto-ask any prompt.
 */
export function showAICoach(prefillContext) {
    renderAICoachSection();
    navigateTo('ai-coach-section');

    // Warm the equipment cache so buildTrainingContext can include the user's
    // actual gym inventory in the prompt. Fire-and-forget — if it lands
    // before the first askCoach call, great; if not, the next call picks it up.
    if (!AppState._cachedEquipment || AppState._cachedEquipment.length === 0) {
        AppState._equipmentWarmPromise = (async () => {
            try {
                const wm = new FirebaseWorkoutManager(AppState);
                AppState._cachedEquipment = await wm.getUserEquipment();
            } catch { /* non-fatal — coach still works without equipment */ }
        })();
    }

    // AU-14 — { prefill } puts a suggested question in the input and focuses
    // it; the user edits or sends. Seeded prompts never send on their own
    // (a "Discuss block" tap cost a deep-tier turn on a question nobody typed).
    if (prefillContext && typeof prefillContext === 'object' && typeof prefillContext.prefill === 'string') {
        prefillCoachInput(prefillContext.prefill);
        return;
    }

    // { question } / exercise name → auto-ask. Kept ONLY for asks whose
    // question is the feature: the post-workout session review, the plateau
    // chip and weekly-review follow-ups.
    if (prefillContext) {
        const question = typeof prefillContext === 'object'
            ? prefillContext.question
            : `My ${prefillContext} has plateaued. Analyze my recent data for this exercise and suggest strategies to break through.`;
        if (question) {
            setTimeout(() => { askCoach(question); }, 300);
        }
    }
}

/** AU-14 — fill the coach input (cursor at the end) without sending. */
export function prefillCoachInput(text) {
    const put = () => {
        const input = document.getElementById('coach-chat-input');
        if (!input) return false;
        input.value = text;
        input.focus();
        input.setSelectionRange?.(text.length, text.length);
        return true;
    };
    if (!put()) setTimeout(put, 100);
}

// ===================================================================
// INSIGHT DEEP LINKS (5.7.4) — quiet dismissible chips into the coach.
// Pull, not push: passive, dismissible, max one per surface, never notify.
// ===================================================================

/** Chip tap → prefilled plateau thread for that exercise. */
export function coachChipAsk(exercise) {
    showAICoach(exercise);
}

/**
 * Dismissal is silent and final for THIS finding — the signature persists in
 * settings so the same stall never re-renders; a new stall (different
 * exercise) gets its own chip. List is capped so it can't grow unbounded.
 */
export function coachChipDismiss(event, sig) {
    event?.stopPropagation?.();
    event?.target?.closest?.('.coach-chip')?.remove();
    const list = (AppState.settings?.dismissedCoachChips || []).filter(s => s !== sig).slice(-19);
    list.push(sig);
    if (AppState.settings) AppState.settings.dismissedCoachChips = list;
    import('../ui/settings-ui.js')
        .then(m => m.updateSetting('dismissedCoachChips', list))
        .catch(() => { /* persists next session at worst */ });
}

/** Post-workout "Review this session" chip → coach with a session-review prompt. */
export function reviewSessionWithCoach(workoutName) {
    try { closeModal('workout-completion-modal'); } catch { /* modal may already be gone */ }
    showAICoach({
        question: `Review my ${workoutName || 'workout'} session from today — how did it go compared to recent sessions, and what should I change next time?`,
    });
}

/**
 * Program door from outside the coach (dashboard starter row, Settings
 * program row, week-plan sheet cross-sell): open the coach and ask for a
 * program — the same prompt the landing's starter card sends.
 */
export function startProgramChat() {
    // The tap may come from inside the week-plan sheet — close it first.
    import('../ui/settings-ui.js').then((m) => m.closeWeekPlanSheet?.(true)).catch(() => {});
    // AU-14 — prefilled, not sent: a program build is the most expensive
    // turn there is; the user starts it.
    showAICoach({ prefill: PROGRAM_STARTER_PROMPT });
}

/**
 * Close the AI Coach page. Back is HIERARCHICAL: from an open chat, the first
 * back returns to the coach landing (past conversations + starter prompts);
 * only from the landing does back leave the section. Matches how every chat
 * app works — and how the owner expected it to work.
 */
export function closeAICoach() {
    const chatMessages = document.getElementById('coach-chat-messages');
    if (chatMessages && chatMessages.children.length > 0) {
        openCoachHistory();
        return;
    }
    navigateBack();
}

/**
 * Return to the coach landing (history list + starter prompts). Also ENDS the
 * current thread: a new question from the landing starts a fresh conversation
 * instead of silently appending to the old one (which merged unrelated topics
 * into a single history row). Reopening a past conversation still continues it.
 */
export function openCoachHistory() {
    resetCoachUI();
    loadCoachHistory();
    document.getElementById('coach-chat-area')?.scrollTo({ top: 0, behavior: 'smooth' });
}

/**
 * Send a message from the chat input bar.
 */
export function sendCoachMessage() {
    const input = document.getElementById('coach-chat-input');
    if (!input) return;
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    askCoach(text);
}

// ===================================================================
// ASK COACH (Cloud Function call)
// ===================================================================

/**
 * Add a chat bubble to the conversation area.
 * @param {'user'|'bot'} role
 * @param {string} html - innerHTML for the bubble
 */
function addChatBubble(role, html) {
    // Hide empty state on first message
    const emptyState = document.getElementById('coach-empty-state');
    if (emptyState) emptyState.classList.add('hidden');

    const wrap = document.getElementById('coach-chat-messages');
    if (!wrap) return;

    const bubble = document.createElement('div');
    bubble.className = `coach-msg coach-msg--${role}`;
    bubble.innerHTML = html;
    wrap.appendChild(bubble);

    // Scroll to bottom
    const chatArea = document.getElementById('coach-chat-area');
    if (chatArea) chatArea.scrollTop = chatArea.scrollHeight;

    return bubble;
}

/** The coach's "no connection" bubble — every network-only coach path shows the same one. */
function offlineBubbleHtml() {
    return `<i class="fas fa-wifi text-muted coach-msg-icon"></i> ${escapeHtml(NEEDS_CONNECTION_COPY)}`;
}

/**
 * Call the Cloud Function and display the response as chat bubbles.
 * @param {string} question - The user's question
 */
export async function askCoach(question) {
    if (!question || !question.trim()) {
        showNotification('Type a question', 'warning');
        return;
    }

    // Add user bubble
    addChatBubble('user', escapeHtml(question.trim()));

    if (!isOnline()) {
        // Don't build the context or burn the retry on a dead connection.
        addChatBubble('bot', offlineBubbleHtml());
        return;
    }

    // Add loading bubble
    const loadingBubble = addChatBubble('bot', `
        <div class="coach-loading">
            <i class="fas fa-spinner fa-spin"></i>
            <span>Analyzing your training data…</span>
        </div>
    `);

    // Freshness state before this turn — restored if the turn fails, so a
    // dropped refresh turn re-sends its block on the retry (AP-15e).
    const freshnessBefore = { at: _coachContextAt, wrote: _coachWroteSinceContext, previews: _coachPreviews };
    _coachAnswering = true;

    try {
        // The first turn is the only one that carries the equipment block —
        // wait briefly for the warm kicked off by showAICoach rather than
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
            const g = await loadGoalsWithStatus();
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
        const cards = cardsLine(_coachPreviews);
        let userTurn;
        if (refresh) {
            _coachThreadTemplateNames = templateNames;
            _coachThreadId = _coachThreadId || `thread_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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
            errorHtml = `<i class="fas fa-clock text-warning coach-msg-icon"></i> Daily coach limit reached — try again tomorrow. Your dashboard insights are always available.`;
        } else if (errorMessage.includes('not-found') || errorMessage.includes('internal')) {
            errorHtml = `<i class="fas fa-cloud text-muted coach-msg-icon"></i> The coach isn't set up on this server yet. The insights on your dashboard are always available.`;
        } else {
            errorHtml = `<i class="fas fa-exclamation-circle text-muted coach-msg-icon"></i> Couldn't reach the coach. Check your connection and try again.`;
        }

        if (loadingBubble) {
            loadingBubble.innerHTML = errorHtml;
        }
    } finally {
        _coachAnswering = false;
    }
}

/** See this plan, on one of the coach's cards: the coach builds it for them. */
export function coachSeePlan(name) {
    if (_coachAnswering) {
        showNotification('The coach is still answering', 'info');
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
        if (resp.status === 429) throw new Error('resource-exhausted');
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
                    scrollCoachChatIfNearBottom();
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
                    scrollCoachChatIfNearBottom();
                } else if (ev.type === 'remembered') {
                    remembered = (ev.notes || []).filter(n => typeof n === 'string');
                } else if (ev.type === 'done') {
                    acc = ev.fullText || acc;
                    if (bubble) bubble.innerHTML = formatCoachResponse(acc) + rememberedHTML(remembered);
                    scrollCoachChatIfNearBottom();
                    done = true;
                } else if (ev.type === 'error') {
                    debugLog('coach stream error event:', ev.message);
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
    if (!spot) return;
    spot.classList.add('coach-msg--plan');
    if (streamingBubble?.parentElement) streamingBubble.parentElement.appendChild(streamingBubble);
    try {
        const { planCardHTML, markPlanCard } = await import('../ui/coach-plan-cards.js');
        spot.innerHTML = planCardHTML(card);
        if (card.kind === 'plan_used') markPlanCard(card.draftId, card.undo?.beforeId);
    } catch (e) {
        console.error('❌ Plan card failed to load:', e);
        spot.innerHTML = '<p>Couldn’t show this card. Check your connection, then ask me to show it again.</p>';
    }
    scrollCoachChatIfNearBottom();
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
        addChatBubble('bot', `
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
        addChatBubble('bot', `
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
        addChatBubble('bot', `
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
        addChatBubble('bot', `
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
        addChatBubble('bot', `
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
        addChatBubble('bot', `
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
        addChatBubble('bot', renderActionCard({
            templateId: card.templateId,
            name: card.name,
            category: card.category,
            exerciseCount: card.exerciseCount || 0,
            descLabel,
        }));
    }
    // Keep the in-progress answer as the last bubble.
    if (streamingBubble?.parentElement) {
        streamingBubble.parentElement.appendChild(streamingBubble);
    }
    scrollCoachChatIfNearBottom();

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
    if (streamingBubble?.parentElement) streamingBubble.parentElement.appendChild(streamingBubble);
    scrollCoachChatIfNearBottom();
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
    if (streamingBubble?.parentElement) streamingBubble.parentElement.appendChild(streamingBubble);
    scrollCoachChatIfNearBottom();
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
    closeAICoach();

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

/**
 * Auto-scroll the chat as chunks arrive — but only when the user is already
 * near the bottom, so manual scroll-up to reread isn't fought.
 */
function scrollCoachChatIfNearBottom() {
    const chatArea = document.getElementById('coach-chat-area');
    if (!chatArea) return;
    const distanceFromBottom = chatArea.scrollHeight - chatArea.scrollTop - chatArea.clientHeight;
    if (distanceFromBottom < 160) {
        chatArea.scrollTop = chatArea.scrollHeight;
    }
}

/**
 * Reset the coach UI to show empty state again.
 */
export function resetCoachUI() {
    const emptyState = document.getElementById('coach-empty-state');
    const chatMessages = document.getElementById('coach-chat-messages');

    if (emptyState) emptyState.classList.remove('hidden');
    if (chatMessages) chatMessages.innerHTML = '';
    // New chat → drop the in-memory conversation thread.
    _coachConversation = [];
    _coachThreadTemplateNames = null;
    _coachThreadId = null;
    _coachContextAt = 0;
    _coachWroteSinceContext = false;
    _coachPreviews = [];
}

// ===================================================================
// TRAINING CONTEXT BUILDER
// ===================================================================

/**
 * Build a token-efficient summary of training data for the Claude API.
 * Aim for ~1500-2000 tokens of context to keep API costs low.
 *
 * @param {Array} workouts - Recent workouts (up to 8 weeks)
 * @returns {string} Compact training summary
 */
function buildTrainingContext(workouts, healthSummary = '', prList = []) {
    // AP-20c — pure builder; this wrapper only supplies AppState.
    return buildTrainingContextPure({
        workouts,
        settings: { ...(AppState.settings || {}), leftOut: painNotesNow().avoid.names },
        unit: AppState.globalUnit || 'lbs',
        exerciseDatabase: AppState.exerciseDatabase || [],
        today: AppState.getTodayDateString(),
        templates: AppState.workoutPlans || [],
        weekPlan: currentWeekPlan({ workouts }),
        equipment: AppState._cachedEquipment || [],
        prList,
        healthSummary,
        thresholds: Config,
    });
}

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
        const hist = await loadBodyWeightHistory(365); // ascending by date, deduped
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

/**
 * Load past coaching sessions and render in the modal.
 *
 * Shows `_historyShown` threads (5 until expanded — "Show more" pages by 20,
 * sticky for the session). One extra doc is fetched to know whether the
 * Show-more row should render at all.
 */
let _historyShown = 5;

async function loadCoachHistory() {
    if (!AppState.currentUser) return;

    const historySection = document.getElementById('coach-history-section');
    if (!historySection) return;

    try {
        const { db, collection, query, orderBy, limit, getDocs } = await import('../data/firebase-config.js');
        const q = query(
            collection(db, 'users', AppState.currentUser.uid, 'coachHistory'),
            orderBy('timestamp', 'desc'),
            limit(_historyShown + 1)
        );

        const snapshot = await getDocs(q);
        if (snapshot.empty) return;

        const hasMore = snapshot.docs.length > _historyShown;
        const sessions = snapshot.docs.slice(0, _historyShown)
            .map(doc => ({ id: doc.id, ...doc.data() }));

        historySection.classList.remove('hidden');
        historySection.innerHTML = `
            <div class="coach-history-header">
                <i class="fas fa-history"></i>
                <span>Past reviews</span>
            </div>
            ${sessions.map(s => `
                <div class="coach-history-item" onclick="showPastCoachSession('${escapeJsArg(s.id)}')">
                    <div class="coach-history-question">${s.type === 'weekly_review' ? '<i class="fas fa-calendar-week coach-history-review-icon"></i> ' : ''}${escapeHtml(truncate(coachSessionTitle(s), 60))}</div>
                    <div class="coach-history-date">${formatRelativeDate(s.timestamp, { daysAgo: true })}</div>
                </div>
            `).join('')}
            ${hasMore ? `
                <button class="btn-text coach-history-more" onclick="loadMoreCoachHistory()">Show more</button>
            ` : ''}
        `;

        // Store sessions for viewing
        window._coachHistorySessions = sessions;
    } catch (error) {
        debugLog('Failed to load coach history:', error);
    }
}

export function loadMoreCoachHistory() {
    _historyShown += 20;
    loadCoachHistory();
}

/** A plan made in this chat can still be used, so its card comes back with it. */
async function bringBackPlanCard(threadId, timestamp) {
    try {
        const { cardFromChat } = await import('../ui/coach-plan-cards.js');
        const card = await cardFromChat({ threadId, timestamp });
        if (!card || _coachThreadId !== threadId) return;
        if (!card.usedAt) _coachPreviews.push(card);
        showPlanCard(card);
    } catch (e) { debugLog('coach: plan card not brought back', e); }
}

/**
 * Show a past coaching session in the response area.
 */
export function showPastCoachSession(sessionId) {
    const sessions = window._coachHistorySessions || [];
    const session = sessions.find(s => s.id === sessionId);
    if (!session) return;

    // Hide empty state and clear current chat
    const emptyState = document.getElementById('coach-empty-state');
    if (emptyState) emptyState.classList.add('hidden');
    const chatMessages = document.getElementById('coach-chat-messages');
    if (chatMessages) chatMessages.innerHTML = '';

    if (Array.isArray(session.messages) && session.messages.length > 0) {
        // Full-thread doc: rebuild the conversation so a follow-up continues
        // exactly where it left off (same threadId → same history doc).
        _coachConversation = session.messages
            .filter(m => m && m.role && typeof m.content === 'string')
            .map(m => ({ role: m.role, content: m.content }));
        _coachThreadId = session.threadId || session.id;
        _coachThreadTemplateNames = (AppState.workoutPlans || []).map(t => t.name || t.day).filter(Boolean);
        // The thread's newest block is as old as its last turn — reopening a
        // day later re-sends a fresh one on the next question (AP-15e).
        _coachContextAt = Date.parse(session.timestamp) || 0;
        _coachWroteSinceContext = false;
        _coachPreviews = [];

        for (const m of _coachConversation) {
            if (m.role === 'user') {
                // Context-carrying turns (the first, and any refresh) hold the
                // big training-context block — show just the typed question.
                addChatBubble('user', escapeHtml(visibleQuestion(m.content) || m.content));
            } else {
                addChatBubble('bot', formatCoachResponse(m.content));
            }
        }
        const firstBubble = chatMessages?.firstElementChild;
        if (firstBubble) {
            const label = document.createElement('div');
            label.className = 'coach-past-label';
            label.innerHTML = `<i class="fas fa-history"></i> From ${formatRelativeDate(session.timestamp, { daysAgo: true })}`;
            firstBubble.insertBefore(label, firstBubble.firstChild);
        }
        bringBackPlanCard(_coachThreadId, session.timestamp);
        return;
    }

    if (session.type === 'weekly_review') {
        // Weekly reviews seed a thread so follow-ups work like a normal chat
        // (the coach's tools can pull anything deeper it needs).
        _coachConversation = [
            { role: 'user', content: 'Give me my weekly training review.' },
            { role: 'assistant', content: session.response },
        ];
        _coachThreadId = session.id;
        _coachThreadTemplateNames = (AppState.workoutPlans || []).map(t => t.name || t.day).filter(Boolean);
        // A review thread never carried the context block (profile,
        // injuries, unit) — the first follow-up attaches it (AP-15f).
        _coachContextAt = 0;
        _coachWroteSinceContext = false;
        const reviewBubble = addChatBubble('bot', formatCoachResponse(session.response));
        if (reviewBubble) {
            const label = document.createElement('div');
            label.className = 'coach-past-label';
            label.innerHTML = `<i class="fas fa-calendar-week"></i> Weekly review · ${formatRelativeDate(session.timestamp, { daysAgo: true })}`;
            reviewBubble.insertBefore(label, reviewBubble.firstChild);
        }
        return;
    }

    // Legacy single-pair doc (no stored thread) — render read-only; replying
    // starts a fresh thread rather than pretending there's context.
    _coachConversation = [];
    _coachThreadId = null;
    addChatBubble('user', escapeHtml(session.question));
    const botBubble = addChatBubble('bot', formatCoachResponse(session.response));
    if (botBubble) {
        // Prepend a timestamp label
        const label = document.createElement('div');
        label.className = 'coach-past-label';
        label.innerHTML = `<i class="fas fa-history"></i> From ${formatRelativeDate(session.timestamp, { daysAgo: true })}`;
        botBubble.insertBefore(label, botBubble.firstChild);
    }
}

/**
 * Manual "Review my week" — the same review the Monday digest writes,
 * generated on demand via the requestWeeklyReview callable. Renders into the
 * chat and seeds a thread so follow-ups work like any conversation.
 */
let _reviewNowPending = false;
export async function requestWeeklyReviewNow() {
    if (!AppState.currentUser || _reviewNowPending) return;

    const emptyState = document.getElementById('coach-empty-state');
    if (emptyState) emptyState.classList.add('hidden');
    addChatBubble('user', 'Give me my weekly training review.');
    if (!isOnline()) {
        addChatBubble('bot', offlineBubbleHtml());
        scrollCoachChatIfNearBottom();
        return;
    }
    _reviewNowPending = true;
    const loadingBubble = addChatBubble('bot', `
        <div class="coach-loading">
            <i class="fas fa-spinner fa-spin"></i>
            <span>Reviewing your week…</span>
        </div>
    `);

    try {
        const { getFunctions, httpsCallable } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-functions.js');
        const call = httpsCallable(getFunctions(), 'requestWeeklyReview');
        const { data } = await call({});

        if (data.status === 'ok' && data.review) {
            _coachConversation = [
                { role: 'user', content: 'Give me my weekly training review.' },
                { role: 'assistant', content: data.review },
            ];
            _coachThreadId = data.sessionId || null;
            _coachThreadTemplateNames = (AppState.workoutPlans || []).map(t => t.name || t.day).filter(Boolean);
            _coachContextAt = 0; // first follow-up attaches the full context (AP-15f)
            _coachWroteSinceContext = false;
            if (loadingBubble) loadingBubble.innerHTML = formatCoachResponse(data.review);
        } else if (data.status === 'no_workouts') {
            if (loadingBubble) loadingBubble.innerHTML = 'No completed workouts in the last 7 days — finish a session and ask again.';
        } else if (data.status === 'rate_limited') {
            if (loadingBubble) loadingBubble.innerHTML = "You already got a review today — it's under Past reviews. Ask a follow-up instead.";
        } else {
            if (loadingBubble) loadingBubble.innerHTML = "Couldn't generate a review — try again.";
        }
    } catch (error) {
        console.error('❌ Weekly review request failed:', error);
        // Callables report a dropped connection as 'internal' — check the device too.
        if (loadingBubble) {
            loadingBubble.innerHTML = !isOnline() || isOfflineError(error)
                ? offlineBubbleHtml()
                : "Couldn't generate a review — try again.";
        }
    } finally {
        _reviewNowPending = false;
    }
    scrollCoachChatIfNearBottom();
}

/**
 * Deep-link target for the weekly-review push notification: open the coach
 * and show the newest weekly review directly (the notification used to dump
 * users on the dashboard with no path to the review it announced).
 */
export async function openLatestWeeklyReview() {
    if (!AppState.currentUser) return;
    showAICoach();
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
        const sessions = window._coachHistorySessions || [];
        if (!sessions.some(s => s.id === review.id)) sessions.push(review);
        window._coachHistorySessions = sessions;
        showPastCoachSession(review.id);
    } catch (e) {
        debugLog('openLatestWeeklyReview failed:', e);
    }
}

// ===================================================================
// WORKOUT BUILDER
// ===================================================================

// Holds the generated template while user reviews it
let _pendingTemplate = null;

/**
 * Regenerate throws away the whole preview — including any exercises the user
 * removed or alternatives they swapped in — so confirm before discarding it.
 * Wired at the bottom of this file (not main.js) so the button template and
 * its handler can't version-skew apart under prod's year-long JS cache.
 */
export async function confirmRegenerateWorkout() {
    const { confirmSheet } = await import('../ui/confirm-sheet.js');
    const ok = await confirmSheet({
        title: 'Regenerate workout?',
        message: 'This replaces the preview below with a fresh one.',
        confirmLabel: 'Regenerate', cancelLabel: 'Keep this one',
    });
    if (ok) showWorkoutBuilder();
}

/**
 * Show the workout focus picker inside a bot chat bubble.
 */
export function showWorkoutBuilder() {
    // Hide empty state
    const emptyState = document.getElementById('coach-empty-state');
    if (emptyState) emptyState.classList.add('hidden');

    addChatBubble('user', 'Build me a workout');
    addChatBubble('bot', `
        <div class="builder-focus-picker">
            <h3 class="builder-title">What kind of workout?</h3>
            <div class="builder-focus-grid">
                <button class="builder-focus-btn" onclick="generateWorkoutTemplate('Push')">
                    <i class="fas fa-hand-paper"></i>
                    <span>Push</span>
                    <span class="builder-focus-hint">Chest, Shoulders, Triceps</span>
                </button>
                <button class="builder-focus-btn" onclick="generateWorkoutTemplate('Pull')">
                    <i class="fas fa-fist-raised"></i>
                    <span>Pull</span>
                    <span class="builder-focus-hint">Back, Biceps</span>
                </button>
                <button class="builder-focus-btn" onclick="generateWorkoutTemplate('Legs')">
                    <i class="fas fa-walking"></i>
                    <span>Legs</span>
                    <span class="builder-focus-hint">Quads, Hams, Glutes, Calves</span>
                </button>
                <button class="builder-focus-btn" onclick="generateWorkoutTemplate('Upper Body')">
                    <i class="fas fa-child"></i>
                    <span>Upper Body</span>
                    <span class="builder-focus-hint">Chest, Back, Shoulders, Arms</span>
                </button>
                <button class="builder-focus-btn" onclick="generateWorkoutTemplate('Lower Body')">
                    <i class="fas fa-walking"></i>
                    <span>Lower Body</span>
                    <span class="builder-focus-hint">Full leg day</span>
                </button>
                <button class="builder-focus-btn" onclick="generateWorkoutTemplate('Full Body')">
                    <i class="fas fa-child"></i>
                    <span>Full Body</span>
                    <span class="builder-focus-hint">All major groups</span>
                </button>
            </div>
            <div class="builder-custom-wrap">
                <input type="text" id="builder-custom-focus" class="coach-textarea" placeholder="Or type a custom focus… (e.g. Arms, Chest & Tris)">
                <button class="btn btn-primary btn-small" onclick="generateWorkoutTemplate(document.getElementById('builder-custom-focus').value)">
                    <i class="fas fa-magic"></i> Generate
                </button>
            </div>
        </div>
    `);
}

/**
 * Call the Cloud Function to generate a workout template.
 * @param {string} focus - Workout focus (e.g. "Push", "Legs")
 */
export async function generateWorkoutTemplate(focus) {
    if (!focus || !focus.trim()) {
        showNotification('Pick a focus or type one in', 'warning');
        return;
    }

    // Add loading bubble
    const loadingBubble = addChatBubble('bot', `
        <div class="coach-loading">
            <i class="fas fa-spinner fa-spin"></i>
            <span>Building your ${escapeHtml(focus)} workout…</span>
        </div>
    `);

    try {
        // Build exercise library context
        const exerciseLibrary = buildExerciseLibraryContext();
        // Pull full history so the generator can set weights from real
        // numbers, not stale 8-week-old ones.
        const { loadAllWorkouts } = await import('../data/data-manager.js');
        const allWorkouts = await loadAllWorkouts(AppState);
        const trainingContext = buildTrainingContext(allWorkouts);
        const unit = AppState.globalUnit || 'lbs';

        // Call Cloud Function
        const { getFunctions, httpsCallable } = await import('https://www.gstatic.com/firebasejs/10.7.1/firebase-functions.js');
        const functions = getFunctions();
        const generate = httpsCallable(functions, 'generateWorkoutTemplate');

        const result = await generate({
            focus: focus.trim(),
            exerciseLibrary,
            trainingContext,
            unit,
        });

        _pendingTemplate = result.data.template;
        if (loadingBubble) renderTemplatePreview(loadingBubble);

    } catch (error) {
        console.error('Template generation error:', error);
        if (loadingBubble) {
            // Not the raw error: offline, a callable just says 'internal'.
            loadingBubble.innerHTML = !isOnline() || isOfflineError(error)
                ? offlineBubbleHtml()
                : `<i class="fas fa-exclamation-circle text-muted coach-msg-icon"></i> Couldn't generate workout — try again.`;
        }
    }
}

/**
 * Build a compact list of the user's exercises for the AI prompt.
 */
function buildExerciseLibraryContext() {
    const db = AppState.exerciseDatabase || [];
    if (db.length === 0) return 'No exercises in library.';

    // Group by body part for readability
    const byPart = {};
    for (const ex of db) {
        const part = ex.bodyPart || 'Other';
        if (!byPart[part]) byPart[part] = [];
        byPart[part].push(`${ex.name} (${ex.equipmentType || 'Unknown'})`);
    }

    let out = '';
    for (const [part, exercises] of Object.entries(byPart)) {
        out += `${part}: ${exercises.join(', ')}\n`;
    }
    return out;
}

/**
 * Render the template preview with exercise cards.
 */
function renderTemplatePreview(container) {
    const t = _pendingTemplate;
    if (!t) return;

    const exerciseCards = t.exercises.map((ex, i) => {
        const isNew = ex.fromLibrary === false;
        const altHtml = isNew && ex.alternatives && ex.alternatives.length > 0
            ? `<div class="preview-alts">
                <span class="preview-alts-label">Substitutes:</span>
                ${ex.alternatives.map(alt => `<span class="preview-alt-chip">${escapeHtml(alt)}</span>`).join('')}
               </div>`
            : '';

        const newBadge = isNew
            ? '<span class="preview-new-badge">New</span>'
            : '';

        return `
            <div class="preview-exercise-card ${isNew ? 'preview-exercise-new' : ''}">
                <div class="preview-exercise-header">
                    <span class="preview-exercise-num">${i + 1}</span>
                    <div class="preview-exercise-info">
                        <div class="preview-exercise-name">${escapeHtml(ex.name)} ${newBadge}</div>
                        <div class="preview-exercise-meta">${escapeHtml(ex.bodyPart || '')} &middot; ${escapeHtml(ex.equipmentType || '')}</div>
                    </div>
                    <div class="preview-exercise-prescription">
                        <span class="preview-sets">${ex.sets}&times;${ex.reps}</span>
                        ${ex.weight ? `<span class="preview-weight">${ex.weight} ${AppState.globalUnit || 'lbs'}</span>` : ''}
                    </div>
                </div>
                ${altHtml}
                <button class="preview-remove-btn" onclick="removePreviewExercise(${i})" title="Remove" aria-label="Remove exercise">
                    <i class="fas fa-times"></i>
                </button>
            </div>
        `;
    }).join('');

    container.innerHTML = `
        <div class="template-preview">
            <div class="preview-header">
                <div>
                    <h3 class="preview-template-name">${escapeHtml(t.name)}</h3>
                    <span class="preview-exercise-count">${t.exercises.length} exercises</span>
                </div>
                <button class="btn btn-secondary btn-small" onclick="confirmRegenerateWorkout()">
                    <i class="fas fa-redo"></i> Regenerate
                </button>
            </div>

            <div class="preview-exercise-list">
                ${exerciseCards}
            </div>

            <div class="preview-actions">
                <button class="btn btn-primary" onclick="saveGeneratedTemplate()">
                    <i class="fas fa-save"></i> Save as workout
                </button>
                <button class="btn btn-secondary" onclick="resetCoachUI()">Discard workout</button>
            </div>
        </div>
    `;
}

/**
 * Remove an exercise from the pending template preview.
 */
export function removePreviewExercise(index) {
    if (!_pendingTemplate || !_pendingTemplate.exercises) return;
    _pendingTemplate.exercises.splice(index, 1);

    // Find the last bot bubble that contains the template preview
    const wrap = document.getElementById('coach-chat-messages');
    if (!wrap) return;
    const botBubbles = wrap.querySelectorAll('.coach-msg--bot');
    const lastBot = botBubbles[botBubbles.length - 1];
    if (lastBot) renderTemplatePreview(lastBot);
}

/**
 * Save the generated template to Firestore.
 */
export async function saveGeneratedTemplate() {
    if (!_pendingTemplate) return;

    try {
        const wm = new FirebaseWorkoutManager(AppState);

        // Map AI output to the template schema
        const templateData = {
            name: _pendingTemplate.name,
            category: (_pendingTemplate.category || 'other').toLowerCase(),
            exercises: _pendingTemplate.exercises.map(ex => ({
                name: ex.name,
                machine: ex.name,
                bodyPart: ex.bodyPart || 'General',
                equipmentType: ex.equipmentType || 'Machine',
                sets: ex.sets || 3,
                reps: ex.reps || 10,
                weight: ex.weight || 0,
                tags: [],
                group: null,
            })),
        };

        const savedId = await wm.saveWorkoutTemplate(templateData);

        // Refresh workout plans in AppState
        const templates = await wm.getUserWorkoutTemplates();
        AppState.workoutPlans = templates;

        const exerciseCount = templateData.exercises.length;
        _pendingTemplate = null;

        showNotification(`"${templateData.name}" saved!`, 'success');

        // Stay in the coach and surface an action card so the user can jump
        // straight to the new template (matches PAGES-REDESIGN §8 spec).
        addChatBubble('bot', renderActionCard({
            templateId: savedId,
            name: templateData.name,
            category: templateData.category,
            exerciseCount,
            descLabel: 'Saved',
        }));

    } catch (error) {
        console.error('Error saving generated template:', error);
        showNotification("Couldn't save workout", 'error');
        import('../utils/error-handler.js')
            .then(({ captureWarning }) => captureWarning(
                'Coach-generated template failed to save',
                'ai-coach-ui.saveGeneratedTemplate',
                { name: _pendingTemplate?.name || null, error: error?.message || String(error) }
            ))
            .catch(() => {});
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
    closeAICoach();
    // Wait for navigation transition so the template editor opens on top of
    // the returned-to section rather than racing the fade-out.
    setTimeout(() => {
        if (typeof window.editTemplate === 'function') {
            window.editTemplate(templateId, false);
        }
    }, 200);
}

// ===================================================================
// HELPERS
// ===================================================================

function truncate(str, len) {
    if (!str) return '';
    return str.length > len ? str.slice(0, len) + '…' : str;
}

/**
 * Stable list title for a history doc: the conversation's FIRST question.
 * Existing thread docs were titled by their LATEST question (the server
 * overwrote it each turn) — derive from the stored messages so old docs
 * display coherently without a data migration.
 */
function coachSessionTitle(s) {
    if (Array.isArray(s.messages) && s.messages.length > 0) {
        const first = s.messages.find(m => m.role === 'user');
        if (first?.content) {
            const marker = '\nQuestion: ';
            const i = first.content.indexOf(marker);
            return i !== -1 ? first.content.slice(i + marker.length) : first.content;
        }
    }
    return s.question || '';
}

// Self-wire handlers referenced only from this module's own template strings,
// so template + handler ship together and can't version-skew under prod's
// year-long JS cache. (Most of this file's handlers are wired via main.js.)
window.confirmRegenerateWorkout = confirmRegenerateWorkout;
window.answerCoachExperience = answerCoachExperience;
window.applySessionAdjustments = applySessionAdjustments;
window.dismissSessionAdjustments = dismissSessionAdjustments;
window.applyWeekAdjustment = applyWeekAdjustment;
window.dismissWeekAdjustment = dismissWeekAdjustment;
window.rateCoachAnswer = rateCoachAnswer;
window.undoProgramCreate = undoProgramCreate;
window.coachSeePlan = coachSeePlan;
window.undoReplaceDay = undoReplaceDay;
window.requestWeeklyReviewNow = requestWeeklyReviewNow;
window.loadMoreCoachHistory = loadMoreCoachHistory;


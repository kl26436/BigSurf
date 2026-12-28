// The coach's plan cards in the chat: types to pick from, a plan to look over,
// and the plan they're now on. Loaded when the first one arrives. Nothing here
// changes a plan by itself: "Use this plan" does, through plan-start-ui.js.

import { typeCard, daysStrip, roundLine, count } from './plan-type-card.js';
import { colorOf } from '../features/order-view.js';
import { dayOfTalk } from '../features/coach-day.js';
import { escapeHtml, escapeAttr, escapeJsArg } from './ui-helpers.js';

const isRest = (d) => !d || /^rest$/i.test(d);

export function planCardHTML(card) {
    if (card.kind === 'program_choices') return choicesHTML(card.choices || []);
    if (card.kind === 'plan_draft') return draftHTML(card);
    return usedHTML(card);
}

function choicesHTML(choices) {
    return `<div class="coach-plans">${choices.map(c => typeCard({ ...c, days: c.days.map(d => (isRest(d) ? null : d)) }, {
        pick: c.pick ? "Coach's pick" : '', onClick: `coachSeePlan('${escapeJsArg(c.name)}')`,
    })).join('')}</div>`;
}

function draftHTML({ draftId, name, order = [], days = [], usedAt = null, beforeId = null }) {
    const dayOf = (k) => days.find(d => d.key === k) || null;
    const list = order.map(dayOf);
    return `
        <section class="hero-card plan-type coach-plan" data-draft="${escapeAttr(draftId)}">
            <h3 class="plan-type__name">${escapeHtml(name)}</h3>
            ${daysStrip(list.map(d => d?.name || null))}
            <p class="plan-type__about">${escapeHtml(roundLine(list))}.</p>
            <ol class="coach-plan__days">${list.map(d => `
                <li><span class="order-day__color cat-txt-${d ? colorOf(d) : 'none'}" aria-hidden="true"></span><span class="coach-plan__name">${escapeHtml(d?.name || 'Day off')}</span>${d ? `<span class="coach-plan__count">${count(d.exercises, 'exercise')}</span>` : ''}</li>`).join('')}
            </ol>
            <div class="coach-plan__do">${usedAt ? inUseHTML(draftId, beforeId) : buttonsHTML(draftId)}</div>
        </section>`;
}

const buttonsHTML = (draftId) => `
    <button type="button" class="btn btn-secondary btn-block" onclick="openPlanDraft('${escapeJsArg(draftId)}')">See every exercise</button>
    <button type="button" class="btn btn-primary btn-block" onclick="usePlanDraft('${escapeJsArg(draftId)}', this)">Use this plan</button>`;

const inUseHTML = (draftId, beforeId) => `
    <p class="plan-type__about"><i class="fas fa-check text-success" aria-hidden="true"></i> You're on this plan now</p>
    ${beforeId ? `<button type="button" class="btn btn-secondary btn-block" onclick="undoPlanDraft('${escapeJsArg(draftId)}', '${escapeJsArg(beforeId)}')">Go back to my old plan</button>` : ''}`;

function usedHTML({ name, summary, draftId, undo }) {
    return `
        <section class="hero-card plan-type coach-plan" data-draft="${escapeAttr(draftId)}">
            <h3 class="plan-type__name">${escapeHtml(name)}</h3>
            <p class="plan-type__about">${escapeHtml(summary || '')}</p>
            <div class="coach-plan__do">${inUseHTML(draftId, undo?.beforeId)}</div>
        </section>`;
}

/** Every card for this plan says the same: in use, or ready to use. */
export function markPlanCard(draftId, beforeId = null) {
    document.querySelectorAll('.coach-plan').forEach((el) => {
        if (el.dataset.draft !== draftId) return;
        const spot = el.querySelector('.coach-plan__do');
        if (spot) spot.innerHTML = beforeId ? inUseHTML(draftId, beforeId) : buttonsHTML(draftId);
    });
}

/** The preview a past chat ended on, or null. Chats keep their words, not their cards. */
export async function cardFromChat({ threadId, timestamp } = {}) {
    const day = dayOfTalk(threadId);
    const began = day ? new Date(`${day}T00:00:00`).getTime() : Number(/^thread_(\d+)_/.exec(threadId || '')?.[1]);
    const ended = Date.parse(timestamp);
    if (!began || !ended) return null;
    const { latestDraft } = await import('../features/plan-use.js');
    const draft = await latestDraft();
    const made = Date.parse(draft?.createdAt);
    // The chat is saved when its answer ends, so a draft made in it is older than that.
    if (!(made >= began && made <= ended + 60000)) return null;
    return { ...draft, kind: 'plan_draft', draftId: draft.id, days: draft.days.map(d => ({ key: d.key, name: d.name, exercises: d.exercises.length })) };
}

if (typeof window !== 'undefined') {
    window.openPlanDraft = async (id) => (await import('./plan-start-ui.js')).openPlanDraft(id);
    window.usePlanDraft = async (id, btn) => (await import('./plan-start-ui.js')).usePlanDraft(id, btn);
    window.undoPlanDraft = async (id, beforeId) => (await import('./plan-start-ui.js')).undoPlanDraft(id, beforeId);
}

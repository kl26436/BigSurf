// @vitest-environment jsdom
// The coach's plan cards in the chat: types to pick from, a preview, using it,
// going back, and what the coach is told next. Real coach page, real plan
// rules, in-memory Firestore; only the model's stream is scripted.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { sayYesToCoach } from '../fixtures/coach-yes.js';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({ store: new Map(), toasts: [], sent: [], stream: [] }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (...a) => h.toasts.push(a) }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { clearAllWorkoutsCache } = await import('../../js/core/data/data-manager.js');
const { clearPlanCache } = await import('../../js/core/features/plan.js');
const { clearPainNotes } = await import('../../js/core/features/pain-notes.js');
const coach = await import('../../js/core/features/ai-coach-ui.js');
const cards = await import('../../js/core/ui/coach-plan-cards.js');
const panel = await import('../../js/core/ui/coach-panel.js');
const planUi = await import('../../js/core/ui/plan-start-ui.js');
const { offerPrograms, designPlan, planOptions } = await import('../../functions/plan-design.js');
const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
Element.prototype.scrollIntoView = () => {}; // jsdom has none

const win = globalThis.jsdom.window;
Object.assign(win, planUi, cards, { coachSeePlan: coach.coachSeePlan, scrollTo: () => {} });

const TODAY = AppState.getTodayDateString();
const get = (p) => h.store.get(`users/u1/${p}`);
const chat = () => document.getElementById('coach-panel');
// What was said, without the suggestions and the box.
const log = () => document.getElementById('coach-chat-messages');
const button = (label, root = document) => [...root.querySelectorAll('button')].find(b => (b.getAttribute('aria-label') || b.textContent).trim() === label);
const says = (text) => vi.waitFor(() => expect(h.toasts.at(-1)?.[0]).toBe(text), { timeout: 4000 });
const shows = (text) => vi.waitFor(() => expect(chat().textContent).toContain(text), { timeout: 4000 });

// The same person for the server's rules and the app.
const settings = { profileExperience: 'advanced', weeklyGoal: 6 };
const data = () => ({ plan: null, weekPlan: null, programs: [], templates: [], workouts: [], equipment: [], locations: [], library, events: [], settings, notes: null });
const serverRef = { collection: (n) => ({ doc: (id) => ({ set: async (d) => { h.store.set(`users/u1/${n}/${id}`, JSON.parse(JSON.stringify(d))); } }) }) };
const answers = { days: 5, minutes: 60, goal: 'both', gym: 'full', experience: 'years' };
const offer = () => offerPrograms({ answers }, data(), { today: TODAY }).actionCard;
async function preview(over = {}) {
    const { starter } = planOptions({ ...data(), plan: { answers: { days: 5, minutes: 60, goal: 'both', gymLevel: 'full' } } }, { today: TODAY, type: 'eight-workouts' });
    const out = await designPlan(serverRef, { ...starter, name: 'Eight days', why: 'Shoulders and arms get their own day.', answers, ...over }, data(), { today: TODAY, nowIso: new Date().toISOString() });
    expect(out.error).toBeUndefined();
    return out.actionCard;
}

const sse = (events) => {
    const bytes = new TextEncoder().encode(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''));
    let sent = false;
    return { ok: true, status: 200, body: { getReader: () => ({ read: async () => (sent ? { done: true } : (sent = true, { done: false, value: bytes })) }) } };
};
const answer = (text, ...shown) => [...shown.map(card => ({ type: 'action_card', card })), { type: 'delta', text }, { type: 'done', fullText: text }];
const lastTurn = () => h.sent.at(-1).messages.at(-1).content;

beforeEach(async () => {
    await panel.talkSaved();
    panel.forgetTalk();
    h.store.clear(); h.toasts = []; h.sent = []; h.stream = [];
    clearAllWorkoutsCache(); clearPlanCache(); clearPainNotes();
    Object.assign(AppState, {
        currentUser: { uid: 'u1', getIdToken: async () => 't' }, settings: { ...settings }, workouts: [], workoutPlans: [], exerciseDatabase: library, _cachedLocations: [], _cachedEquipment: [],
        _weekPlan: { days: { mon: 'push' }, restDays: [] }, _activeProgram: null, currentWorkout: null,
    });
    h.store.set('users/u1/preferences/weekPlan', { days: { mon: 'push' }, restDays: [] });
    h.store.set('users/u1/plan/current', { name: 'Mine', answers: { date: '2026-01-01' } });
    globalThis.fetch = async (_url, req) => { h.sent.push(JSON.parse(req.body)); return sse(h.stream.shift() || answer('OK')); };
    document.body.innerHTML = '';
    await sayYesToCoach(h.store);
    await panel.openCoach();
});

describe('types to pick from', () => {
    it('come as cards above the words, one marked, and a tap asks for that one', async () => {
        const card = offer();
        h.stream = [answer('I’d pick the first.', card), answer('Here it is.')];
        await coach.askCoach('What could I do?');
        await shows('Coach\'s pick');
        expect([...chat().querySelectorAll('.plan-type__name')].map(e => e.textContent)).toEqual(card.choices.map(c => c.name));
        expect(chat().querySelectorAll('.plan-type__pick')).toHaveLength(1);
        expect(chat().textContent).toContain('The catch');
        expect(log().lastElementChild.textContent).toContain('I’d pick the first.');
        button(`See ${card.choices[1].name}`).click();
        await shows('Here it is.');
        expect(lastTurn()).toContain(`Question: Show me ${card.choices[1].name}`);
        expect(lastTurn()).toContain(`2. ${card.choices[1].name}`);
        expect(lastTurn()).not.toMatch(/training data/);        // looking changes nothing, so nothing is sent again
        await coach.askCoach('And then?');
        expect(lastTurn()).toBe('And then?');
    });
    it('a tap while the coach is still talking waits', async () => {
        h.stream = [answer('One')];
        const first = coach.askCoach('Hi');
        coach.coachSeePlan('Heavy and light');
        expect(h.toasts.at(-1)[0]).toBe('Your coach is still answering');
        await first;
        expect(h.sent).toHaveLength(1);
    });
    it('names in a friend’s plan can’t break the page', async () => {
        const nasty = '<img src=x onerror=alert(1)>';
        h.stream = [answer('x', { kind: 'program_choices', choices: [{ id: null, name: `It's ${nasty}`, about: nasty, why: nasty, catch: '', stay: null, pick: false, days: [nasty, 'Rest'] }] })];
        await coach.askCoach('My friend…');
        await vi.waitFor(() => expect(chat().querySelector('.plan-type')).toBeTruthy());
        expect(chat().querySelector('img')).toBeNull();
        expect(chat().textContent).not.toContain('Stay on it');
        chat().querySelector('.plan-type button').click();
        await vi.waitFor(() => expect(h.sent).toHaveLength(2));
        expect(lastTurn()).toContain(`Show me It's ${nasty}`);
    });
});

describe('a preview', () => {
    const show = async () => {
        const card = await preview();
        h.stream = [answer('Have a look.', card)];
        await coach.askCoach('Show me Eight different workouts');
        await shows('Use this plan');
        return card;
    };
    it('changes nothing until Use this plan, and then says so and can go back', async () => {
        const { draftId } = await show();
        expect(chat().querySelectorAll('.coach-plan__days li').length).toBeGreaterThan(8);
        expect(get('preferences/weekPlan')).toEqual({ days: { mon: 'push' }, restDays: [] });
        button('Use this plan').click();
        await says('Your new plan starts today');
        expect(get('preferences/weekPlan').mode).toBe('order');
        expect(get('plan/current')).toMatchObject({ name: 'Eight days', programId: 'eight-workouts' });
        expect(get('plan/current').answers.date).toBeUndefined();           // the old answers don't linger
        expect(AppState.settings).toMatchObject({ weeklyGoal: 5, profileExperience: 'advanced' });
        expect(get(`planDrafts/${draftId}`).usedAt).toBeTruthy();
        expect(chat().textContent).toContain('You\'re on this plan now');
        expect(button('Use this plan')).toBeUndefined();
        // The coach hears about it: the plan it was told about isn't theirs any more.
        await coach.askCoach('What’s first?');
        expect(lastTurn()).toContain('Fresh training data');
        button('Go back to my old plan').click();
        await says('Your old plan is back');
        expect(get('preferences/weekPlan')).toMatchObject({ mode: 'week', days: { mon: 'push' } });
        expect(AppState.settings.weeklyGoal).toBe(6);
        expect(get(`planDrafts/${draftId}`).usedAt).toBeNull();
        expect(button('Use this plan')).toBeTruthy();                       // they can change their mind again
    });
    it('opens day by day, and a changed exercise is what gets used', async () => {
        const { draftId } = await show();
        button('See every exercise').click();
        await vi.waitFor(() => expect(document.querySelector('#plan-start .plan-day')).toBeTruthy(), { timeout: 4000 });
        const sheet = document.getElementById('plan-start');
        expect(sheet.textContent).toContain('Shoulders and arms get their own day.');
        expect(sheet.textContent).toContain('What probably comes next');
        const row = sheet.querySelector('.plan-day .order-day');
        const before = row.querySelector('.row-card__title').textContent;
        row.click();
        const other = document.querySelector('#plan-start-swap .order-day');
        const to = other.querySelector('.row-card__title').textContent;
        other.click();
        await vi.waitFor(() => expect(get(`planDrafts/${draftId}`).days.some(d => d.exercises.some(e => e.name === to))).toBe(true));
        expect(to).not.toBe(before);
        expect(get(`planDrafts/${draftId}`).answers.days).toBe(5);
        [...document.querySelectorAll('#plan-start .sheet__footer button')].find(b => b.textContent.trim() === 'Use this plan').click();
        await says('Your new plan starts today');
        await vi.waitFor(() => expect(document.getElementById('plan-start')).toBeNull(), { timeout: 4000 });
        expect([...h.store.entries()].filter(([k]) => k.includes('/workoutTemplates/plan_')).some(([, t]) => t.exercises[0].name === to)).toBe(true);
        expect(chat().textContent).toContain('You\'re on this plan now');
    });
    it('a plan of their own idea opens too, without a type', async () => {
        const card = await preview({ type: null, name: 'Your friend’s plan' });
        expect(get(`planDrafts/${card.draftId}`).programId).toBeNull();
        await planUi.openPlanDraft(card.draftId);
        const sheet = document.getElementById('plan-start');
        expect(sheet.textContent).toContain('Your friend’s plan');
        expect(sheet.textContent).not.toContain('What probably comes next');
    });
    it('not while a workout is running, and a missing one says so', async () => {
        const { draftId } = await show();
        AppState.currentWorkout = { exercises: {} };
        button('Use this plan').click();
        await says('Finish or cancel your workout first');
        expect(get('preferences/weekPlan').mode).toBeUndefined();
        AppState.currentWorkout = null;
        h.store.delete(`users/u1/planDrafts/${draftId}`);
        button('Use this plan').click();
        await says('This plan isn’t here any more. Ask the coach to make it again.');
        await planUi.openPlanDraft(draftId);
        expect(document.getElementById('plan-start').textContent).toContain('This plan isn’t here any more');
    });
    it('comes back with its talk, from Earlier talks', async () => {
        const threadId = `thread_${Date.now() - 1000}_abc`;
        await preview();
        h.store.set(`users/u1/coachHistory/${threadId}`, { threadId, timestamp: new Date().toISOString(), messages: [{ role: 'user', content: 'Build me one' }, { role: 'assistant', content: 'Here' }] });
        button('Earlier talks').click();
        await shows('Build me one');
        chat().querySelector('.coach-panel__past').click();
        await shows('Use this plan');
        // A chat from before it was made doesn't get it.
        panel.showTalk({ id: 'thread_1000_x', threadId: 'thread_1000_x', timestamp: '2020-01-01T00:00:00Z', messages: [{ role: 'user', content: 'Old' }] });
        await new Promise(r => setTimeout(r, 30));
        expect(chat().querySelector('.coach-plan')).toBeNull();
    });
    it('a dropped connection after a preview says nothing has changed', async () => {
        const card = await preview();
        h.stream = [[{ type: 'action_card', card }]];                        // cut off before the words
        await coach.askCoach('Build me one');
        await shows('your plan hasn’t changed');
        expect(h.sent).toHaveLength(1);
        await shows('Use this plan');
    });
});

describe('a yes in words', () => {
    it('shows the plan they’re on, and every card for it agrees', async () => {
        const card = await preview();
        h.stream = [answer('Have a look.', card), answer('Done.', { kind: 'plan_used', name: 'Eight days', summary: 'Starts today with Chest', draftId: card.draftId, settings: { weeklyGoal: 5 }, undo: { beforeId: 'before_1' } })];
        await coach.askCoach('Build it');
        await shows('Use this plan');
        const inOrder = { mode: 'order', order: ['a', 'rest'], nextIndex: 0, updatedAt: 'x' };
        h.store.set('users/u1/preferences/weekPlan', inOrder);                // the server's write
        await coach.askCoach('Yes, use it');
        await shows('Starts today with Chest');
        await vi.waitFor(() => expect(button('Use this plan')).toBeUndefined());
        await vi.waitFor(() => expect(AppState.settings.weeklyGoal).toBe(5));
        await vi.waitFor(() => expect(AppState._weekPlan?.mode ?? 'order').toBe('order'));
    });
});

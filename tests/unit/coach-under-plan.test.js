// @vitest-environment jsdom
// The coach under a plan being tried out: the same panel, docked in the sheet.
// The words, the change on the screen, Undo, folding, and what happens when an
// answer doesn't come.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sayYesToCoach } from '../fixtures/coach-yes.js';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({
    store: new Map(), toasts: [], sent: [], reply: null, finds: [],
    AppState: { currentUser: { uid: 'u1', getIdToken: async () => 'token' }, getTodayDateString: () => '2027-01-06', workoutPlans: [], settings: {} },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/data/data-manager.js', () => ({ loadAllWorkouts: async () => [] }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (...a) => h.toasts.push(a) }));
vi.mock('../../js/core/ui/settings-ui.js', () => ({ updateSetting: () => {} }));
vi.mock('../../js/core/ui/navigation.js', () => ({ navigateTo: () => {} }));
vi.mock('../../js/core/ui/gear-note.js', async (orig) => ({ ...(await orig()), rememberFind: async (...a) => { h.finds.push(a); return null; } }));

const ui = await import('../../js/core/ui/plan-start-ui.js');
const panel = await import('../../js/core/ui/coach-panel.js');
const { clearPlanCache } = await import('../../js/core/features/plan.js');
const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
Element.prototype.scrollIntoView = () => {};
window.scrollTo = () => {};
Object.assign(globalThis.jsdom.window, ui);

const sheet = () => document.getElementById('plan-start');
const button = (label, root = document) => [...root.querySelectorAll('button')].find(b => b.textContent.replace(/\s+/g, ' ').trim() === label);
const tap = (label, root) => { const b = button(label, root); if (!b) throw new Error(`no button "${label}"`); b.click(); };
const talk = () => sheet().querySelector('#coach-panel');
const log = () => ['[role="log"]', '.coach-panel__offer'].map(q => talk().querySelector(q).textContent).join(' ').replace(/\s+/g, ' ').trim();
const input = () => talk().querySelector('textarea');
const say = (words) => { input().value = words; talk().querySelector('form').requestSubmit(); };
const names = (n = 0) => [...sheet().querySelectorAll('.plan-day[data-day]')][n] && [...[...sheet().querySelectorAll('.plan-day[data-day]')][n].querySelectorAll('.row-card__title')].map(e => e.textContent);
const until = (f) => vi.waitFor(f, { timeout: 4000 });

/** A stream of events, as the server sends them. */
const stream = (events) => new Response(new ReadableStream({ start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); c.close(); } }));
const dropFirst = (body) => { const d = body.talk.plan.days[0]; return { kind: 'plan_change', days: [{ key: d.key, name: d.name, exercises: d.exercises.slice(1).map(e => ({ ...e, machine: e.name })) }] }; };

beforeEach(async () => {
    vi.useFakeTimers({ now: new Date('2027-01-06T15:00:00Z'), toFake: ['Date'] });
    panel.forgetTalk();
    document.body.innerHTML = '';
    h.store.clear(); h.toasts = []; h.sent = []; h.finds = [];
    Object.assign(h.AppState, {
        workoutPlans: [], settings: { weeklyGoal: 4 }, exerciseDatabase: library, _weekPlan: null, _activeProgram: null,
        _cachedEquipment: [], _cachedLocations: [{ id: 'l1', name: 'Downtown Gym', isDefault: true, visitCount: 3 }], currentWorkout: null, templates: null,
    });
    clearPlanCache();
    await sayYesToCoach(h.store);
    ui.forgetShownPlans();
    h.reply = () => stream([{ type: 'done', fullText: 'Sure.' }]);
    vi.stubGlobal('fetch', async (url, opts) => { const body = JSON.parse(opts.body); h.sent.push(body); return h.reply(body, opts); });
    ui.openPlanStart('setup');
    await until(() => { if (!document.querySelector('#plan-start .plan-ask')) throw new Error('loading'); });
    tap('Show my plan');
    sheet().querySelector('#plan-cards .btn-primary').click();
});
afterEach(async () => { await panel.talkSaved(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('talking about the plan that’s open', () => {
    it('is open under a plan, and out of the way under the cards', () => {
        expect(talk().classList.contains('coach-panel--folded')).toBe(false);
        tap('Back to the plans');
        expect(talk().classList.contains('coach-panel--folded')).toBe(true);
    });
    it('sends their words with the plan on the screen and the day that’s open', async () => {
        say('Why is this first?');
        expect(log()).toContain('Why is this first?');
        await until(() => expect(log()).toContain('Sure.'));
        expect(h.sent[0]).toMatchObject({ mode: 'plan', question: 'Why is this first?', today: '2027-01-06' });
        expect(h.sent[0].messages).toEqual([{ role: 'user', content: 'Why is this first?' }]);
        expect(h.sent[0].talk.plan.days[0].exercises.map(e => e.name)).toEqual(names());
        expect(h.sent[0].talk.openDay).toBe(h.sent[0].talk.plan.days[0].key);
        expect(input().value).toBe('');
    });
    it('a change shows in the plan, says what changed, and Undo puts it back', async () => {
        const before = names();
        h.reply = (b) => stream([{ type: 'action_card', card: dropFirst(b) }, { type: 'delta', text: 'Took it' }, { type: 'done', fullText: 'Took it out.' }]);
        say('Drop the first one');
        await until(() => expect(log()).toContain('Took it out.'));
        expect(names()).toEqual(before.slice(1));
        expect(log()).toContain(`${before[0]} is out`);
        tap('Undo', talk());
        expect(names()).toEqual(before);
        expect(log()).toContain('Put back the way it was');
        expect(button('Undo', talk())).toBeUndefined();
    });
    it('connected, but nothing answers: says so in seconds, with their words back in the box', async () => {
        vi.stubGlobal('fetch', (url, opts) => (String(url).startsWith('/version.json') ? Promise.reject(new TypeError('Failed to fetch'))
            : new Promise((_, no) => { opts.signal.addEventListener('abort', () => no(new DOMException('Aborted', 'AbortError'))); })));
        say('Why is this first?');
        await until(() => expect(log()).toContain('the coach needs a connection'));
        expect(input().value).toBe('Why is this first?');
    });
    it('nothing is saved by talking', async () => {
        const kept = () => JSON.stringify([...h.store.entries()].filter(([k]) => !k.includes('coachHistory')));
        const had = kept();
        h.reply = (b) => stream([{ type: 'action_card', card: dropFirst(b) }, { type: 'done', fullText: 'Done.' }]);
        say('Drop the first one');
        await until(() => expect(log()).toContain('Done.'));
        expect(kept()).toBe(had);
    });
    it('the next message says what they changed themselves since', async () => {
        h.reply = (b) => stream([{ type: 'action_card', card: dropFirst(b) }, { type: 'done', fullText: 'Took it out.' }]);
        say('Drop the first one');
        await until(() => expect(log()).toContain('Took it out.'));
        tap('Undo', talk());
        h.reply = () => stream([{ type: 'done', fullText: 'Fine.' }]);
        say('I like it after all');
        await until(() => expect(log()).toContain('Fine.'));
        expect(h.sent[1].messages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);
        expect(h.sent[1].messages[2].content).toMatch(/^\(Since your last answer they changed the plan themselves\. .+ is in/);
    });
    it('what the gym has is remembered, and Undo forgets it', async () => {
        h.reply = (b) => stream([{ type: 'action_card', card: { ...dropFirst(b), finds: { 'ab wheel': 'no' }, locationId: 'l1' } }, { type: 'done', fullText: 'Noted.' }]);
        say('No ab wheel here');
        await until(() => expect(log()).toContain('Noted.'));
        await until(() => expect(h.finds).toEqual([['l1', 'ab wheel', 'no']]));
        tap('Undo', talk());
        await until(() => expect(h.finds.at(-1)).toEqual(['l1', 'ab wheel', null]));
    });
    it('an exercise can be asked about from its own page', async () => {
        const [first] = names();
        sheet().querySelector('.plan-day .row-card').click();
        tap('Ask your coach');
        expect(document.getElementById('plan-start-swap')).toBeNull();
        expect(talk().textContent).toContain(`About ${first}`);
        say('What is this?');
        await until(() => expect(log()).toContain('Sure.'));
        expect(h.sent[0].talk.picked).toEqual({ day: h.sent[0].talk.plan.days[0].key, name: first });
        expect(talk().textContent).not.toContain('What about it');
    });
    it('changes and the talk are still there after a look at the other plans', async () => {
        const before = names();
        h.reply = (b) => stream([{ type: 'action_card', card: dropFirst(b) }, { type: 'done', fullText: 'Took it out.' }]);
        say('Drop the first one');
        await until(() => expect(log()).toContain('Took it out.'));
        tap('Back to the plans');
        sheet().querySelector('#plan-cards .btn-primary').click();
        expect(names()).toEqual(before.slice(1));
        expect(log()).toContain('Took it out.');
    });
});

describe('out of the way when they’re done with it', () => {
    const bar = () => talk().querySelector('.coach-panel__bar');
    const folded = () => talk().classList.contains('coach-panel--folded');
    const line = () => bar().textContent.replace(/\s+/g, ' ').trim();
    const swipe = (el, by) => {
        const at = (type, y) => el.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: type === 'touchend' ? [] : [{ clientX: 100, clientY: y }], changedTouches: [{ clientX: 100, clientY: y }] }));
        at('touchstart', 300);
        at('touchend', 300 + by);
    };
    const chat = async () => { say('Why is this first?'); await until(() => expect(log()).toContain('Sure.')); };

    it('a tap folds it to one line, and another brings the whole talk back', async () => {
        await chat();
        expect([folded(), bar().getAttribute('aria-expanded'), line()]).toEqual([false, 'true', 'Coach']);
        input().value = 'half a thought';
        bar().click();
        expect([folded(), bar().getAttribute('aria-expanded'), line()]).toEqual([true, 'false', 'Talk to your coach']);
        bar().click();
        expect(folded()).toBe(false);
        expect(log()).toContain('Why is this first? Sure.');
        expect(input().value).toBe('half a thought');
    });
    it('the keyboard goes with it', async () => {
        await chat();
        input().focus();
        bar().click();
        expect(document.activeElement).not.toBe(input());
    });
    it('a swipe down folds it and a swipe up opens it, and a small slip does nothing', async () => {
        await chat();
        swipe(bar(), 15);
        expect(folded()).toBe(false);
        swipe(bar(), 80);
        expect(folded()).toBe(true);
        swipe(bar(), -80);
        expect(folded()).toBe(false);
        swipe(talk().querySelector('[role="log"]'), 80);
        expect(folded()).toBe(true);
    });
    it('swiping down in a long talk scrolls it, until its start is in view', async () => {
        await chat();
        talk().querySelector('[role="log"]').scrollTop = 40;
        swipe(talk().querySelector('[role="log"]'), 80);
        expect(folded()).toBe(false);
        swipe(input(), 80);
        expect(folded()).toBe(false);
    });
    it('a tap on the plan folds it and still does what it always did', async () => {
        await chat();
        sheet().querySelector('.plan-day .row-card').click();
        expect(document.getElementById('plan-start-swap')).toBeTruthy();
        expect(folded()).toBe(true);
    });
    it('before anything is said, a tap on the plan leaves it be', () => {
        sheet().querySelector('.plan-day .row-card').click();
        expect(folded()).toBe(false);
    });
    it('asking about an exercise opens it again', async () => {
        await chat();
        sheet().querySelector('.plan-day .row-card').click();
        tap('Ask your coach');
        expect(folded()).toBe(false);
        expect(document.activeElement).toBe(input());
    });
    it('folded while an answer is coming, it says so, and says when it’s there', async () => {
        let go;
        h.reply = () => new Promise((r) => { go = () => r(stream([{ type: 'done', fullText: 'Because it’s the biggest.' }])); });
        say('Why is this first?');
        bar().click();
        expect(line()).toBe('Your coach is answering…');
        await until(() => { if (!go) throw new Error('not asked yet'); });
        go();
        await until(() => expect(line()).toBe('Your coach answered'));
        expect(folded()).toBe(true);
        bar().click();
        expect(log()).toContain('Because it’s the biggest.');
        bar().click();
        expect(line()).toBe('Talk to your coach');
    });
    it('stays folded when the plan is drawn again', async () => {
        await chat();
        bar().click();
        tap('Back to the plans');
        sheet().querySelector('#plan-cards .btn-primary').click();
        expect(folded()).toBe(true);
    });
});

describe('one tap', () => {
    /** Open the sheet for the first exercise that has something else to do instead. */
    const change = (n = 0) => { const row = sheet().querySelectorAll('.plan-day .row-card')[n]; row.click(); return row.querySelector('.row-card__title').textContent; };
    it('"Not at my gym" swaps it, remembers it, and says so in the talk, with Undo', async () => {
        const before = names();
        const name = change();
        tap('Not at my gym');
        await until(() => expect(log()).toContain(`My gym doesn’t have this: ${name}`));
        expect(document.getElementById('plan-start-swap')).toBeNull();
        expect(names()).not.toContain(name);
        expect(names().length).toBe(before.length);
        await until(() => expect(h.finds).toEqual([['l1', expect.any(String), 'no']]));
        expect(log()).toContain(`${name} is out`);
        tap('Undo', talk());
        expect(names()).toEqual(before);
        await until(() => expect(h.finds.at(-1)[2]).toBeNull());
    });
    it('"Too similar" puts in a different kind, without asking anyone', async () => {
        const before = names();
        const name = change();
        tap('Too similar');
        expect(names()).not.toContain(name);
        expect(names().slice(1)).toEqual(before.slice(1));
        expect(log()).toContain(`${name} is too similar`);
        expect(h.sent).toEqual([]);
        expect(h.finds).toEqual([]);
    });
    it('while the talk is folded it stays folded, and its line says there’s something to undo', async () => {
        say('Why is this first?');
        await until(() => expect(log()).toContain('Sure.'));
        const before = names();
        const line = () => talk().querySelector('.coach-panel__bar').textContent.trim();
        const name = change();
        tap('Too similar');
        expect(names()).not.toContain(name);
        expect(talk().classList.contains('coach-panel--folded')).toBe(true);
        expect(line()).toBe('Changed. See it or undo');
        talk().querySelector('.coach-panel__bar').click();
        tap('Undo', talk());
        expect(names()).toEqual(before);
    });
    it('when nothing takes its place, what was remembered can still be undone', async () => {
        const { tapped } = panel;
        const before = names();
        let undone = 0;
        tapped('My gym doesn’t have this: Plank', { text: 'Got it.', change: () => ({ after: null, undo: () => { undone += 1; } }) });
        expect(log()).toContain('Your gym’s gear is up to date.');
        expect(names()).toEqual(before);
        expect(undone).toBe(0);
    });
    it('at home it doesn’t talk about a gym', async () => {
        h.AppState._cachedLocations[0].equipmentLevel = 'home';
        ui.closePlanStart();
        ui.forgetShownPlans();
        ui.openPlanStart('setup');
        await until(() => { if (!document.querySelector('#plan-start .plan-ask')) throw new Error('loading'); });
        tap('Show my plan');
        sheet().querySelector('#plan-cards .btn-primary').click();
        const name = change();
        expect(button('Not at my gym')).toBeUndefined();
        tap('I don’t have this');
        expect(log()).toContain(`I don’t have this: ${name}`);
    });
    it('the trainer hears about it with the next message', async () => {
        const name = change();
        tap('Too similar');
        say('Better?');
        await until(() => expect(log()).toContain('Sure.'));
        const [me, it2, now] = h.sent[0].messages;
        expect(me).toEqual({ role: 'user', content: `${name} is too similar` });
        expect(it2.role).toBe('assistant');
        expect(now.content).toBe('Better?');
    });
});

describe('when no answer comes', () => {
    it('their words go back in the box, so they can send them again', async () => {
        h.reply = () => { throw new TypeError('offline'); };
        say('Make it shorter');
        await until(() => expect(log()).toContain('didn’t go through'));
        expect(input().value).toBe('Make it shorter');
    });
    it('a day’s worth of answers used up is said as it is', async () => {
        h.reply = () => new Response('{}', { status: 429 });
        say('Hello');
        await until(() => expect(log()).toContain('tomorrow'));
    });
    it('an answer cut off halfway isn’t taken for a whole one', async () => {
        h.reply = () => stream([{ type: 'delta', text: 'I would' }]);
        say('Hello');
        await until(() => expect(log()).toContain('didn’t go through'));
    });
    it('one at a time: a second message waits', async () => {
        let go;
        h.reply = () => new Promise((r) => { go = () => r(stream([{ type: 'done', fullText: 'One.' }])); });
        say('First');
        await until(() => expect(h.sent.length).toBe(1));
        say('Second');
        expect(h.sent.length).toBe(1);
        expect(input().value).toBe('Second');
        go();
        await until(() => expect(log()).toContain('One.'));
        expect(input().value).toBe('Second');
    });
    it('words from the trainer can’t break the page', async () => {
        h.reply = () => stream([{ type: 'done', fullText: '<img src=x onerror=1>' }]);
        say('Hello');
        await until(() => expect(log()).toContain('<img'));
        expect(talk().querySelector('img')).toBeNull();
    });
});

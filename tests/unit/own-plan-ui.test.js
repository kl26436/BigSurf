// @vitest-environment jsdom
// Talking to the trainer about the plan someone is on: what they'd change shows
// in the plan first, and nothing is saved until they say for how long.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({
    store: new Map(), toasts: [], sent: [], reply: null, finds: [], fail: false, gate: null, workouts: [], changed: 0,
    AppState: { currentUser: { uid: 'u1', getIdToken: async () => 'token' }, getTodayDateString: () => '2027-01-06', workoutPlans: [], settings: {} },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const mock = (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store);
    return { ...mock, writeBatch: (...a) => { const b = mock.writeBatch(...a); return { ...b, set: b.set, commit: async () => { await h.gate; if (h.fail) throw new Error('offline'); return b.commit(); } }; } };
});
vi.mock('../../js/core/data/data-manager.js', () => ({ loadAllWorkouts: async () => h.workouts }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (...a) => h.toasts.push(a) }));
vi.mock('../../js/core/ui/settings-ui.js', () => ({ updateSetting: (k, v) => { h.AppState.settings[k] = v; } }));
vi.mock('../../js/core/ui/gear-note.js', async (orig) => ({ ...(await orig()), rememberFind: async (...a) => { h.finds.push(a); return null; } }));

const ui = await import('../../js/core/ui/own-plan-ui.js');
const { clearPlanCache } = await import('../../js/core/features/plan.js');
const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
Element.prototype.scrollIntoView = () => {};
Object.assign(globalThis.jsdom.window, ui);
window.addEventListener('bigsurf:data-changed', () => { h.changed += 1; });

const TODAY = '2027-01-06'; // a Wednesday
const T = (id) => `users/u1/workoutTemplates/${id}`;
const ex = (name, sets = 3, reps = 10, more = {}) => ({ name, machine: name, sets, reps, ...more });
const LEGS = [ex('Leg Press', 4, 10, { equipment: 'Hammer Strength Leg Press', video: 'mine' }), ex('Machine Squat'), ex('Pendulum Squat Machine'), ex('Seated Leg Curl Machine', 3, 12)];
const PUSH = [ex('Seated Chest Press'), ex('Cable Lateral Raise'), ex('Triceps Pushdown')];

const sheet = () => document.getElementById('own-plan');
const tidy = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const button = (label, root = sheet()) => [...root.querySelectorAll('button')].find(b => tidy(b) === label);
const tap = (label, root) => { const b = button(label, root); if (!b) throw new Error(`no button "${label}"`); b.click(); };
const talk = () => sheet().querySelector('.plan-talk');
const words = () => tidy(talk());
const line = () => tidy(talk().querySelector('.plan-talk__bar'));
const input = () => talk().querySelector('textarea');
const say = (w) => { input().value = w; talk().querySelector('form').requestSubmit(); };
const day = (key) => sheet().querySelector(`.plan-day[data-day="${key}"]`);
/** Each exercise on the screen, with what would happen to it. */
const rows = (key = 'day3') => [...day(key).querySelectorAll('.row-card')].map(r => [tidy(r.querySelector('.row-card__title > span')), r.querySelector('.own-tag') ? tidy(r.querySelector('.own-tag')) : ''].filter(Boolean).join(' | '));
const until = (f) => vi.waitFor(f, { timeout: 4000 });
const saved = (id = 'legs') => h.store.get(T(id)).exercises.map(e => e.name);

const stream = (events) => new Response(new ReadableStream({ start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); c.close(); } }));
const row = (name, sets = 3, reps = 10) => ({ name, sets, reps });
const offer = (exercises, over = {}) => ({ kind: 'plan_offer', today: false, lines: ['Wednesday, Legs: Machine Squat is out, Leg Extension is in.'], days: [{ key: 'day3', name: 'Legs', exercises }], canToday: true, canAlways: true, ...over });
const TRADE = [row('Leg Press', 4), row('Leg Extension', 3, 12), row('Pendulum Squat Machine'), row('Seated Leg Curl Machine', 3, 12)];
const offers = (card, text = 'I’d trade one of the squats.') => { h.reply = () => stream([{ type: 'action_card', card }, { type: 'done', fullText: text }]); };
const offered = async (card = offer(TRADE)) => { offers(card); say('These two feel the same'); await until(() => expect(words()).toContain('Not in your plan yet')); };

const close = async () => { sheet().querySelector('[aria-label="Close"]').click(); await until(() => expect(sheet()).toBeNull()); };
/** As workout-session.js leaves it: the saved workout, and a log of its own. */
const started = (t = { id: 'legs', name: 'Legs' }) => Object.assign(h.AppState, { currentWorkout: { ...t, exercises: [] }, savedData: { templateId: t.id || null, workoutType: t.name } });
const open = async (at) => { await ui.openOwnPlan(at); };
beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(`${TODAY}T15:00:00Z`), toFake: ['Date'] });
    document.body.innerHTML = '';
    h.store.clear(); h.toasts = []; h.sent = []; h.finds = []; h.fail = false; h.gate = null; h.workouts = []; h.changed = 0;
    const plans = [{ id: 'push', name: 'Push', exercises: structuredClone(PUSH) }, { id: 'legs', name: 'Legs', exercises: structuredClone(LEGS) }];
    for (const { id, ...t } of plans) h.store.set(T(id), structuredClone(t));
    h.store.set('users/u1/plan/current', { name: 'Two a week', answers: { goal: 'muscle' } });
    Object.assign(h.AppState, {
        workoutPlans: plans, templates: plans, settings: { weeklyGoal: 2 }, exerciseDatabase: library, _activeProgram: null,
        _weekPlan: { days: { mon: 'push', wed: 'legs' }, restDays: ['sun'] },
        _cachedEquipment: [], _cachedLocations: [{ id: 'l1', name: 'Downtown Gym', isDefault: true, visitCount: 3 }], currentWorkout: null, savedData: {},
    });
    clearPlanCache();
    ui.forgetOwnTalk();
    h.reply = () => stream([{ type: 'done', fullText: 'Sure.' }]);
    vi.stubGlobal('fetch', async (url, opts) => { const body = JSON.parse(opts.body); h.sent.push(body); return h.reply(body, opts); });
    await open();
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the plan with the trainer under it', () => {
    it('opens on today’s workout, and says what the trainer can do', () => {
        expect(tidy(sheet().querySelector('.sheet__header'))).toContain('Your plan');
        expect(tidy(sheet().querySelector('.sheet__header'))).toContain('Two a week · Today is Legs');
        expect(day('day3').open).toBe(true);
        expect(day('day1').open).toBe(false);
        expect(tidy(day('day3').querySelector('summary'))).toMatch(/^Wednesday · Legs Today · \d+ min/);
        expect(rows()).toEqual(LEGS.map(e => e.name));
        expect(words()).toContain('Today is Legs. If something’s in the way, or you want it different, tell me. I’ll show you what I’d change first, and your plan stays as it is until you say so.');
        expect(button('The leg press is taken')).toBeTruthy();
    });
    it('sends their words with the plan, the day and what it’s about', async () => {
        day('day3').querySelectorAll('.row-card')[1].click();
        expect(words()).toContain('About Machine Squat');
        expect(input().placeholder).toBe('What about it?');
        say('Why this one?');
        await until(() => expect(words()).toContain('Sure.'));
        const [body] = h.sent;
        expect(body).toMatchObject({ mode: 'plan', question: 'Why this one?', today: TODAY });
        expect(body.messages).toEqual([{ role: 'user', content: 'Why this one?' }]);
        expect(body.talk).toMatchObject({ openDay: 'day3', picked: { day: 'day3', name: 'Machine Squat' }, running: { today: 'day3', state: 'todo', ids: { day1: 'push', day3: 'legs' }, just: null, offer: null } });
    });
    it('a tap on a chosen exercise lets go of it', () => {
        const second = () => day('day3').querySelectorAll('.row-card')[1];
        second().click();
        expect(second().getAttribute('aria-pressed')).toBe('true');
        second().click();
        expect(second().getAttribute('aria-pressed')).toBe('false');
        expect(words()).not.toContain('About Machine Squat');
    });
    it('a day off, a workout that’s done and one that’s running are said as they are', async () => {
        h.AppState._weekPlan = { days: { mon: 'push', fri: 'legs' }, restDays: ['wed'] };
        ui.forgetOwnTalk();
        await open();
        expect(words()).toContain('There’s no workout today. Tell me what you’d like different. I’ll show you what I’d change first, and your plan stays as it is until you say so.');
        h.AppState._weekPlan = { days: { mon: 'push', wed: 'legs' } };
        h.workouts = [{ id: 'w', date: TODAY, templateId: 'legs', workoutType: 'Legs', completedAt: 'x', exercises: {} }];
        ui.forgetOwnTalk();
        await open();
        expect(words()).toContain('Legs is done for today.');
        h.workouts = [];
        started();
        ui.forgetOwnTalk();
        await open();
        expect(words()).toContain('You’re in the middle of Legs, and that workout stays as it is.');
        say('It’s taken');
        await until(() => expect(h.sent.at(-1).talk.running).toMatchObject({ today: 'day3', state: 'running' }));
    });
    it('a running workout that isn’t in the plan, and one found again after the app was closed', async () => {
        started({ id: null, name: 'Workout' });
        ui.forgetOwnTalk();
        await open();
        expect(words()).toContain('You’re in the middle of a workout, and it stays as it is.');
        expect(tidy(sheet().querySelector('.sheet__header'))).toContain('A workout is going on now');
        expect(tidy(sheet())).not.toContain('undefined');
        Object.assign(h.AppState, { currentWorkout: null, savedData: {} });
        window.inProgressWorkout = { templateId: 'legs', workoutType: 'Legs', exercises: {} };
        ui.forgetOwnTalk();
        await open();
        delete window.inProgressWorkout;
        expect(words()).toContain('You’re in the middle of Legs');
    });
    it('without a plan it goes nowhere, and says so to the button that asked', async () => {
        document.body.innerHTML = '';
        h.AppState._weekPlan = null;
        expect(await ui.openOwnPlan()).toBe(false);
        expect(sheet()).toBeNull();
    });
});

describe('what the trainer would change', () => {
    it('is marked in the plan, and nothing is saved', async () => {
        const had = JSON.stringify([...h.store.entries()]);
        await offered();
        expect(rows()).toEqual(['Leg Press', 'Machine Squat | Would go', 'Leg Extension | Would come in', 'Pendulum Squat Machine', 'Seated Leg Curl Machine']);
        expect(words()).toContain('Not in your plan yet Wednesday, Legs: Machine Squat is out, Leg Extension is in. Leave it Just today From now on');
        expect(button('From now on').className).toContain('btn-primary');
        expect(button('Just today').className).not.toContain('btn-primary');
        expect(JSON.stringify([...h.store.entries()])).toBe(had);
        expect(h.AppState.settings.justToday).toBeUndefined();
    });
    it('Leave it leaves it, and the trainer knows', async () => {
        await offered();
        tap('Leave it');
        expect(words()).toContain('Left as it was.');
        expect(rows()).toEqual(LEGS.map(e => e.name));
        h.reply = () => stream([{ type: 'done', fullText: 'Fine.' }]);
        say('Something else?');
        await until(() => expect(words()).toContain('Fine.'));
        expect(h.sent[1].messages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);
        expect(h.sent[1].messages[1].content).toContain('They said no.');
        expect(h.sent[1].talk.running.offer).toBeNull();
    });
    it('From now on saves it, keeps what they set up, and Undo puts it back', async () => {
        await offered();
        tap('From now on');
        await until(() => expect(words()).toContain('Done. Your plan is like this from today on. What you’ve logged stays the same.'));
        expect(saved()).toEqual(['Leg Press', 'Leg Extension', 'Pendulum Squat Machine', 'Seated Leg Curl Machine']);
        expect(h.store.get(T('legs')).exercises[0].video).toBe('mine');
        expect(rows()).toEqual(['Leg Press', 'Leg Extension', 'Pendulum Squat Machine', 'Seated Leg Curl Machine']);
        expect(h.changed).toBe(1);
        tap('Undo');
        await until(() => expect(saved()).toEqual(LEGS.map(e => e.name)));
        await until(() => expect(rows()).toEqual(LEGS.map(e => e.name)));
        expect(words()).toContain('Put back the way it was.');
        expect(button('Undo')).toBeUndefined();
    });
    it('Just today changes today and leaves the plan alone', async () => {
        await offered(offer(TRADE, { today: true }));
        expect(button('Just today').className).toContain('btn-primary');
        tap('Just today');
        await until(() => expect(words()).toContain('Done, just for today. Next Legs day is back to normal.'));
        expect(saved()).toEqual(LEGS.map(e => e.name));
        expect(h.AppState.settings.justToday).toMatchObject({ date: TODAY, templateId: 'legs' });
        expect(rows()).toEqual(TRADE.map(e => e.name));
        expect(tidy(day('day3'))).toContain('Just for today. Next time it’s back to normal.');
        h.reply = () => stream([{ type: 'done', fullText: 'Good.' }]);
        say('Thanks');
        await until(() => expect(words()).toContain('Good.'));
        expect(h.sent[1].talk.running.just.map(e => e.name)).toEqual(TRADE.map(e => e.name));
        expect(h.sent[1].messages[1].content).toContain('They took it, just for today.');
        tap('Undo');
        await until(() => expect(h.AppState.settings.justToday).toBeNull());
        expect(rows()).toEqual(LEGS.map(e => e.name));
    });
    it('about another day there’s one button, and that day opens', async () => {
        await offered(offer([row('Seated Chest Press', 4), row('Cable Lateral Raise')], { days: [{ key: 'day1', name: 'Push', exercises: [row('Seated Chest Press', 4), row('Cable Lateral Raise')] }], canToday: false }));
        expect(day('day1').open).toBe(true);
        expect(rows('day1')).toEqual(['Seated Chest Press | Would change', 'Cable Lateral Raise', 'Triceps Pushdown | Would go']);
        expect(tidy(day('day1'))).toContain('4 sets of 10, was 3 sets of 10');
        expect(button('Just today')).toBeUndefined();
        expect(button('From now on')).toBeUndefined();
        tap('Change my plan');
        await until(() => expect(words()).toContain('Done. Your plan is like this from now on.'));
        expect(saved('push')).toEqual(['Seated Chest Press', 'Cable Lateral Raise']);
    });
    it('a newer one takes over, and only that one can be taken', async () => {
        await offered();
        offers(offer([row('Leg Press', 4), row('Pendulum Squat Machine')], { lines: ['Two lifts only.'] }), 'Then keep it short.');
        expect(input().placeholder).toBe('Or something else…');
        say('Shorter');
        await until(() => expect(words()).toContain('Two lifts only.'));
        expect(words()).not.toContain('Leg Extension is in.');
        expect([...talk().querySelectorAll('[data-do="offer-always"]')].length).toBe(1);
        expect(h.sent[1].talk.running.offer.days[0].exercises.map(e => e.name)).toEqual(TRADE.map(e => e.name));
    });
    it('stays there while they ask about it', async () => {
        await offered();
        h.reply = () => stream([{ type: 'done', fullText: 'Because it’s easier on you.' }]);
        say('Why that one?');
        await until(() => expect(words()).toContain('Because it’s easier on you.'));
        expect(rows()).toContain('Leg Extension | Would come in');
        tap('From now on');
        await until(() => expect(saved()).toContain('Leg Extension'));
    });
    it('folded, the line says a change is waiting', async () => {
        await offered();
        talk().querySelector('.plan-talk__bar').click();
        expect(line()).toBe('A change is waiting for your OK');
        talk().querySelector('.plan-talk__bar').click();
        tap('Leave it');
        talk().querySelector('.plan-talk__bar').click();
        expect(line()).toBe('Talk to your trainer');
    });
    it('a plan that changed meanwhile isn’t written over', async () => {
        await offered();
        const other = [ex('Hack Squat Machine')];
        h.store.set(T('legs'), { name: 'Legs', exercises: other });
        tap('From now on');
        await until(() => expect(words()).toContain('Your plan changed while we were talking, so I left it alone. Ask me again.'));
        expect(saved()).toEqual(['Hack Squat Machine']);
        expect(button('From now on')).toBeUndefined();
        expect(rows()).toEqual(['Hack Squat Machine']);
    });
    it('when saving fails the offer is still there', async () => {
        await offered();
        h.fail = true;
        tap('From now on');
        await until(() => expect(h.toasts.at(-1)?.[0]).toBe('Couldn’t save it — try again'));
        expect(saved()).toEqual(LEGS.map(e => e.name));
        expect(button('From now on').disabled).toBe(false);
        expect(rows()).toContain('Machine Squat | Would go');
    });
    it('one that isn’t about this plan is thrown away', async () => {
        offers(offer(TRADE, { days: [{ key: 'day9', name: 'Arms', exercises: TRADE }] }));
        say('Change arms');
        await until(() => expect(words()).toContain('I’d trade one of the squats.'));
        expect(words()).not.toContain('Not in your plan yet');
    });
    it('the answer got lost, but what it would change is there', async () => {
        h.reply = () => stream([{ type: 'action_card', card: offer(TRADE) }]);
        say('These two feel the same');
        await until(() => expect(words()).toContain('Here’s what I’d change. The rest of my answer got lost.'));
        expect(button('From now on')).toBeTruthy();
    });
});

describe('what their gym has', () => {
    it('is remembered at once, and Undo forgets it', async () => {
        h.reply = () => stream([{ type: 'action_card', card: { kind: 'plan_offer', finds: { 'ab wheel': 'yes' }, locationId: 'l1' } }, { type: 'done', fullText: 'Good to know.' }]);
        say('We do have an ab wheel');
        await until(() => expect(words()).toContain('Your gym’s gear is up to date.'));
        await until(() => expect(h.finds).toEqual([['l1', 'ab wheel', 'yes']]));
        tap('Undo');
        await until(() => expect(h.finds.at(-1)).toEqual(['l1', 'ab wheel', null]));
        expect(words()).toContain('Put back the way it was.');
    });
    it('comes along with an offer, and stays when the offer is turned down', async () => {
        await offered(offer(TRADE, { finds: { 'ab wheel': 'no' }, locationId: 'l1' }));
        await until(() => expect(h.finds).toEqual([['l1', 'ab wheel', 'no']]));
        tap('Leave it');
        expect(h.finds.length).toBe(1);
    });
});

describe('coming back to it', () => {
    it('the talk and an open offer are still there, on the same day', async () => {
        await offered();
        await close();
        await open();
        expect(words()).toContain('These two feel the same');
        expect(rows()).toContain('Leg Extension | Would come in');
        tap('From now on');
        await until(() => expect(saved()).toContain('Leg Extension'));
        await close();
        await open();
        tap('Undo');
        await until(() => expect(saved()).toContain('Machine Squat'));
        await until(() => expect(rows()).toEqual(LEGS.map(e => e.name)));
    });
    it('Undo puts today back on the screen too, and the trainer sees it like that', async () => {
        await offered(offer(TRADE, { today: true }));
        tap('Just today');
        await until(() => expect(words()).toContain('Done, just for today.'));
        await close();
        await open();
        expect(rows()).toEqual(TRADE.map(e => e.name));
        tap('Undo');
        await until(() => expect(rows()).toEqual(LEGS.map(e => e.name)));
        h.reply = () => stream([{ type: 'done', fullText: 'Fine.' }]);
        say('Something else?');
        await until(() => expect(words()).toContain('Fine.'));
        expect(h.sent.at(-1).talk.running.just).toBeNull();
    });
    it('closed while it’s being saved, Undo is there when they’re back', async () => {
        await offered();
        tap('From now on');
        await close();
        await until(() => expect(saved()).toContain('Leg Extension'));
        await new Promise(r => setTimeout(r, 20));
        await open();
        expect(rows()).toEqual(TRADE.map(e => e.name));
        tap('Undo');
        await until(() => expect(rows()).toEqual(LEGS.map(e => e.name)));
    });
    it('back before it’s saved: the marks go once it is', async () => {
        await offered();
        let save;
        h.gate = new Promise(r => { save = r; });
        tap('From now on');
        await close();
        await open();
        save();
        await until(() => expect(rows()).toEqual(TRADE.map(e => e.name)));
        await until(() => expect(button('Undo')).toBeTruthy());
        h.reply = () => stream([{ type: 'done', fullText: 'Fine.' }]);
        say('Good');
        await until(() => expect(words()).toContain('Fine.'));
        expect(h.sent.at(-1).talk.running.offer).toBeNull();
    });
    it('an offer for today is gone once that workout has started', async () => {
        await offered(offer(TRADE, { today: true }));
        await close();
        started();
        await open();
        expect(words()).toContain('These two feel the same');
        expect(words()).not.toContain('Not in your plan yet');
        expect(rows()).toEqual(LEGS.map(e => e.name));
    });
    it('the next day starts over', async () => {
        await offered();
        await close();
        h.AppState.getTodayDateString = () => '2027-01-07';
        await open();
        h.AppState.getTodayDateString = () => TODAY;
        expect(words()).not.toContain('These two feel the same');
    });
    it('can open on a day and an exercise', async () => {
        await close();
        await open({ templateId: 'push', name: 'Cable Lateral Raise' });
        expect(day('day1').open).toBe(true);
        expect(words()).toContain('About Cable Lateral Raise');
    });
});

// @vitest-environment jsdom
// Talking to the coach about the plan someone is on, over Home: what they'd
// change is marked in the page first, and nothing is saved until they say for
// how long. Real panel, real plan; Home is only its list and the plan's days.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { sayYesToCoach } from '../fixtures/coach-yes.js';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({
    store: new Map(), toasts: [], sent: [], reply: null, finds: [], fail: false, gate: null, workouts: [], changed: 0, whole: [], here: null,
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

// The part with the whole log, which answers what the plan part can't.
const whole = { via: 'chat', on: 'on Home', asks: () => [], send: async (words, more) => { h.whole.push([words, more]); return true; } };
vi.mock('../../js/core/ui/coach-here.js', () => ({ coachHere: async () => h.here() }));

const ui = await import('../../js/core/ui/own-plan-ui.js');
const panel = await import('../../js/core/ui/coach-panel.js');
const { rowsHtml } = await import('../../js/core/ui/home-ui.js');
const { drawMarks } = await import('../../js/core/ui/coach-marks.js');
const { todaysVersion } = await import('../../js/core/features/just-today.js');
const { withMoved, workoutOn } = await import('../../js/core/features/moved-days.js');
const { clearPlanCache } = await import('../../js/core/features/plan.js');
const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
Element.prototype.scrollIntoView = () => {};
Element.prototype.getClientRects = () => [{}];
window.addEventListener('bigsurf:data-changed', () => { h.changed += 1; drawHome(); });

const TODAY = '2027-01-06'; // a Wednesday
const T = (id) => `users/u1/workoutTemplates/${id}`;
const ex = (name, sets = 3, reps = 10, more = {}) => ({ name, machine: name, sets, reps, ...more });
const LEGS = [ex('Leg Press', 4, 10, { equipment: 'Hammer Strength Leg Press', video: 'mine' }), ex('Machine Squat'), ex('Pendulum Squat Machine'), ex('Seated Leg Curl Machine', 3, 12)];
const PUSH = [ex('Seated Chest Press'), ex('Cable Lateral Raise'), ex('Triceps Pushdown')];

const tidy = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const box = () => document.getElementById('coach-panel');
const button = (label, root = box()) => [...root.querySelectorAll('button')].find(b => tidy(b) === label);
const later = (ms) => vi.setSystemTime(Date.now() + ms);
const tap = (label, root) => { const b = button(label, root); if (!b) throw new Error(`no button "${label}"`); if (label === 'Undo') later(1000); b.click(); }; // Undo waits a second after a change
const words = () => tidy(box());
const line = () => document.getElementById('coach-wait')?.textContent || '';
const input = () => box().querySelector('textarea');
const say = (w) => { input().value = w; box().querySelector('form').requestSubmit(); };

/** Home's list of today's workout, and the other day as the Plan page names it. */
function drawHome() {
    const page = document.getElementById('page');
    if (!page) return;
    const t = h.AppState.workoutPlans.find(x => x.id === 'legs');
    const rows = todaysVersion(t, h.AppState.settings, TODAY)?.rows || t.exercises;
    page.innerHTML = `${rowsHtml(rows.map(e => ({ name: e.name, line: '', tone: '' })), 'legs')}<button class="plan-row" data-coach-day="push">Push</button>`;
    drawMarks();
}
/** Each exercise on Home, with what would happen to it. */
const marks = (el) => [tidy(el.querySelector('.home-ex__name')), el.querySelector('.own-tag') ? tidy(el.querySelector('.own-tag')) : ''].filter(Boolean).join(' | ');
const rows = () => [...document.querySelectorAll('#page .home-list .home-ex')].map(marks);
const pushRows = () => [...document.querySelectorAll('#page .coach-changes > div')].map(marks);
const pick = (n) => document.querySelectorAll('#page .home-ex')[n].click();
const until = (f) => vi.waitFor(f, { timeout: 4000 });
const saved = (id = 'legs') => h.store.get(T(id)).exercises.map(e => e.name);

const stream = (events) => new Response(new ReadableStream({ start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); c.close(); } }));
const row = (name, sets = 3, reps = 10) => ({ name, sets, reps });
const offer = (exercises, over = {}) => ({ kind: 'plan_offer', today: false, lines: ['Wednesday, Legs: Machine Squat is out, Leg Extension is in.'], days: [{ key: 'day3', name: 'Legs', exercises }], canToday: true, canAlways: true, ...over });
const TRADE = [row('Leg Press', 4), row('Leg Extension', 3, 12), row('Pendulum Squat Machine'), row('Seated Leg Curl Machine', 3, 12)];
const offers = (card, text = 'I’d trade one of the squats.') => { h.reply = () => stream([{ type: 'action_card', card }, { type: 'done', fullText: text }]); };
const offered = async (card = offer(TRADE)) => { offers(card); say('These two feel the same'); await until(() => expect(words()).toContain('Nothing has changed yet')); };

const close = async () => { panel.foldCoach(); expect(box().hidden).toBe(true); };
/** As workout-session.js leaves it: the saved workout, and a log of its own. */
const started = (t = { id: 'legs', name: 'Legs' }) => Object.assign(h.AppState, { currentWorkout: { ...t, exercises: [] }, savedData: { templateId: t.id || null, workoutType: t.name } });
const open = async () => { drawHome(); await panel.openCoach(); };
/** Nothing of the talk is left, not even what was saved. */
const startOver = () => { panel.forgetTalk(); ui.forgetOwnTalk(); h.store.delete(`users/u1/coachHistory/talk_${TODAY}`); };
const plansOnly = () => JSON.stringify([...h.store.entries()].filter(([k]) => !k.includes('coachHistory')));
beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(`${TODAY}T15:00:00Z`), toFake: ['Date'] });
    panel.forgetTalk();
    ui.forgetOwnTalk();
    document.body.innerHTML = '<main id="page"></main>';
    h.atPlan = false; h.whole = [];
    h.here = async () => { const own = await ui.ownPage({ on: 'on Home', atPlan: h.atPlan }); return own ? { ...own, whole } : whole; };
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
    h.reply = () => stream([{ type: 'done', fullText: 'Sure.' }]);
    vi.stubGlobal('fetch', async (url, opts) => { const body = JSON.parse(opts.body); h.sent.push(body); return h.reply(body, opts); });
    await sayYesToCoach(h.store);
    await open();
});
afterEach(async () => { await panel.talkSaved(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('the coach over Home', () => {
    it('says what it can do about today, and what it’s about', () => {
        expect(words()).toContain('Today is Legs. If something’s in the way, or you want it different, tell me. I’ll show you what I’d change first, and your plan stays as it is until you say so.');
        expect(words()).toContain('About today’s Legs');
        expect(button('The leg press is taken')).toBeTruthy();
        expect(rows()).toEqual(LEGS.map(e => e.name));
    });
    it('asks its other half about anything else, and only then', async () => {
        say('How much did I bench last month?');
        await until(() => expect(h.whole).toEqual([['How much did I bench last month?', expect.anything()]]));
        expect(h.sent).toEqual([]);
        box().querySelector('[data-do="not-about"]').click();
        expect(words()).not.toContain('About today’s Legs');
        say('This hurts my elbow');
        await until(() => expect(h.whole.length).toBe(2));
        expect(h.whole[1][1].about).toBeNull();
    });
    it('sends their words with the plan, the day and what it’s about', async () => {
        pick(1);
        expect(words()).toContain('About Machine Squat');
        expect(input().placeholder).toBe('What about it?');
        say('Why this one?');
        await until(() => expect(words()).toContain('Sure.'));
        const [body] = h.sent;
        expect(body).toMatchObject({ mode: 'plan', question: 'Why this one?', today: TODAY });
        expect(body.messages).toEqual([{ role: 'user', content: 'Why this one?' }]);
        expect(body.talk).toMatchObject({ openDay: 'day3', picked: { day: 'day3', name: 'Machine Squat' }, running: { today: 'day3', state: 'todo', ids: { day1: 'push', day3: 'legs' }, just: null, offer: null } });
    });
    it('the x lets go of a chosen exercise', () => {
        const chosen = () => [...document.querySelectorAll('#page .is-picked')].map(marks);
        pick(1);
        expect(chosen()).toEqual(['Machine Squat']);
        box().querySelector('[data-do="not-about"]').click();
        expect(chosen()).toEqual([]);
        expect(words()).toContain('About today’s Legs');
    });
    it('folded, a tap on the page does what it always did', async () => {
        const opened = [];
        globalThis.jsdom.window.showExerciseDetail = (n) => opened.push(n);
        await close();
        pick(1);
        expect(opened).toEqual(['Machine Squat']);
        expect(words()).not.toContain('About Machine Squat');
        await open();
        pick(1);
        expect(opened.length).toBe(1);
        expect(words()).toContain('About Machine Squat');
    });
    it('a day off, a workout that’s done and one that’s running are said as they are', async () => {
        h.AppState._weekPlan = { days: { mon: 'push', fri: 'legs' }, restDays: ['wed'] };
        startOver();
        await open();
        expect(words()).toContain('There’s no workout today. Tell me what you’d like different. I’ll show you what I’d change first, and your plan stays as it is until you say so.');
        h.AppState._weekPlan = { days: { mon: 'push', wed: 'legs' } };
        h.workouts = [{ id: 'w', date: TODAY, templateId: 'legs', workoutType: 'Legs', completedAt: 'x', exercises: {} }];
        startOver();
        await open();
        expect(words()).toContain('Legs is done for today.');
        h.workouts = [];
        started();
        startOver();
        await open();
        expect(words()).toContain('You’re in the middle of Legs, and that workout stays as it is.');
        say('It’s taken');
        await until(() => expect(h.sent.at(-1).talk.running).toMatchObject({ today: 'day3', state: 'running' }));
    });
    it('a running workout that isn’t in the plan, and one found again after the app was closed', async () => {
        started({ id: null, name: 'Workout' });
        startOver();
        await open();
        expect(words()).toContain('You’re in the middle of a workout, and it stays as it is.');
        expect(words()).not.toContain('undefined');
        Object.assign(h.AppState, { currentWorkout: null, savedData: {} });
        window.inProgressWorkout = { templateId: 'legs', workoutType: 'Legs', exercises: {} };
        startOver();
        await open();
        delete window.inProgressWorkout;
        expect(words()).toContain('You’re in the middle of Legs');
    });
    it('without a plan its other half answers', async () => {
        startOver();
        h.AppState._weekPlan = null;
        expect(await ui.ownPage({ on: 'on Home', atPlan: false })).toBeNull();
        await open();
        say('Hello');
        await until(() => expect(h.whole.map(w => w[0])).toEqual(['Hello']));
    });
});

describe('what the trainer would change', () => {
    it('is marked in the plan, and nothing is saved', async () => {
        const had = plansOnly();
        await offered();
        expect(rows()).toEqual(['Leg Press', 'Machine Squat | Would go', 'Leg Extension | Would come in', 'Pendulum Squat Machine', 'Seated Leg Curl Machine']);
        expect(words()).toContain('Nothing has changed yet Wednesday, Legs: Machine Squat is out, Leg Extension is in. Leave it Just today From now on');
        expect(button('From now on').className).toContain('btn-primary');
        expect(button('Just today').className).not.toContain('btn-primary');
        expect(plansOnly()).toBe(had);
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
        h.reply = () => stream([{ type: 'done', fullText: 'Good.' }]);
        say('Thanks');
        await until(() => expect(words()).toContain('Good.'));
        expect(h.sent[1].talk.running.just.map(e => e.name)).toEqual(TRADE.map(e => e.name));
        expect(h.sent[1].messages[1].content).toContain('They took it, just for today.');
        tap('Undo');
        await until(() => expect(h.AppState.settings.justToday).toBeNull());
        expect(rows()).toEqual(LEGS.map(e => e.name));
    });
    const PUSH_OFFER = [row('Seated Chest Press', 4), row('Cable Lateral Raise')];
    const pushOffer = () => offer(PUSH_OFFER, { days: [{ key: 'day1', name: 'Push', exercises: PUSH_OFFER }], canToday: false });
    it('another day can be changed for that day once (Kevin, Dec 29: Thursday, asked on a rest day)', async () => {
        await offered(pushOffer());
        tap('Just this Monday');
        await until(() => expect(words()).toContain('Done, just for this Monday. After that it’s back to normal.'));
        expect(saved('push')).toEqual(PUSH.map(e => e.name));
        const push = h.AppState.workoutPlans.find(t => t.id === 'push');
        const on = (date) => todaysVersion(push, h.AppState.settings, date)?.rows.map(e => e.name) || null;
        expect(on('2027-01-11')).toEqual(PUSH_OFFER.map(e => e.name)); // Monday
        expect(on('2027-01-12')).toEqual(PUSH_OFFER.map(e => e.name)); // a day late
        expect(on('2027-01-18')).toBeNull();                           // the Monday after
        h.reply = () => stream([{ type: 'done', fullText: 'Good.' }]);
        say('Thanks');
        await until(() => expect(words()).toContain('Good.'));
        expect(h.sent[1].messages[1].content).toContain('They took it, for that day once.');
        tap('Undo');
        await until(() => expect(h.AppState.settings.justLater).toBeNull());
        expect(on('2027-01-11')).toBeNull();
    });
    it('not when that workout is on two days: it wouldn’t be clear which', async () => {
        h.AppState._weekPlan = { days: { mon: 'push', wed: 'legs', fri: 'push' }, restDays: ['sun'] };
        startOver();
        await open();
        await offered(pushOffer());
        expect(words()).not.toContain('Just this');
        expect(button('Change my plan')).toBeTruthy();
    });
    it('about another day it’s marked under that day, and it’s marked under that day', async () => {
        await offered(offer([row('Seated Chest Press', 4), row('Cable Lateral Raise')], { days: [{ key: 'day1', name: 'Push', exercises: [row('Seated Chest Press', 4), row('Cable Lateral Raise')] }], canToday: false }));
        expect(rows()).toEqual(LEGS.map(e => e.name));
        expect(pushRows()).toEqual(['Seated Chest Press | Would change', 'Triceps Pushdown | Would go']);
        expect(tidy(document.getElementById('page'))).toContain('4 sets of 10, was 3 sets of 10');
        expect(button('Just today')).toBeUndefined();
        tap('From now on');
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
        expect([...box().querySelectorAll('[data-do="offer-always"]')].length).toBe(1);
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
    it('folded, one line says a change is waiting, and opens it again', async () => {
        await offered();
        await close();
        expect(line()).toBe('A change is waiting for your OK');
        expect(rows()).toContain('Leg Extension | Would come in');
        document.getElementById('coach-wait').click();
        await until(() => expect(button('Leave it')).toBeTruthy());
        tap('Leave it');
        await close();
        expect(line()).toBe('');
    });
    it('waits out of sight while they look at another plan', async () => {
        await offered();
        const el = document.body.appendChild(Object.assign(document.createElement('div'), { innerHTML: '<div class="sheet__body"></div><div class="sheet__footer"></div>' }));
        panel.dockCoach({ el }, { via: 'plan', on: 'on Heavy and light', plan: () => null, asks: () => [] });
        expect(button('From now on')).toBeUndefined();
        expect(words()).not.toContain('waiting for your OK');
        panel.undockCoach();
        expect(button('From now on')).toBeTruthy();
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
        expect(words()).not.toContain('Nothing has changed yet');
    });
    it('the answer got lost, but what it would change is there', async () => {
        h.reply = () => stream([{ type: 'action_card', card: offer(TRADE) }]);
        say('These two feel the same');
        await until(() => expect(words()).toContain('Here’s what I’d change. The rest of my answer got lost.'));
        expect(button('From now on')).toBeTruthy();
    });
});

describe('other days, this once', () => {
    // Wednesday is legs, Monday was missed. Legs goes to tomorrow, today is a rest day.
    const card = (moves = [[TODAY, 'rest'], ['2027-01-07', 'day3']]) => ({ kind: 'plan_offer', moves: moves.map(([date, key]) => ({ date, key })), lines: [] });
    const days = () => [...box().querySelectorAll('.coach-day')].map(tidy);
    const moved = (c = card(), w = 'I can’t train today') => { offers(c, 'I’d do legs tomorrow.'); say(w); return until(() => expect(words()).toContain('Nothing has changed yet')); };
    const onDate = (date) => workoutOn(withMoved(h.AppState._weekPlan, h.AppState.settings, TODAY), date);

    it('sends the coming days along', async () => {
        say('Why this one?');
        await until(() => expect(words()).toContain('Sure.'));
        const { ahead } = h.sent[0].talk.running;
        expect(ahead.days.map(d => d.key)).toEqual(['day3', 'rest', 'rest', 'rest', 'rest', 'day1', 'rest']);
        expect(ahead.missed).toEqual([{ date: '2027-01-04', key: 'day1', to: expect.anything() }].map(m => ({ ...m, to: ahead.missed[0].to })));
    });
    it('are on one card, old and new, and nothing is saved', async () => {
        const had = plansOnly();
        await moved();
        expect(days().slice(0, 2)).toEqual(['Today Rest was Legs', 'Tomorrow Legs was rest']);
        expect(words()).toContain('Only this week. Next week is back to normal. Leave itChange this week');
        expect(box().classList.contains('coach-panel--days')).toBe(true);
        expect(rows()).toEqual(LEGS.map(e => e.name));
        expect([plansOnly(), h.AppState.settings.movedDays]).toEqual([had, undefined]);
    });
    it('a day unfolds to its exercises, and its page opens with the card still waiting', async () => {
        await moved();
        const legs = () => box().querySelector('[data-do="card-1"]');
        expect(box().querySelector('[data-do="card-0"]')).toBeNull(); // a rest day has nothing in it
        expect(legs().getAttribute('aria-expanded')).toBe('false');
        legs().click();
        expect(legs().getAttribute('aria-expanded')).toBe('true');
        expect([...box().querySelectorAll('.coach-day__in .coach-day__name')].map(e => e.firstChild.textContent)).toEqual(LEGS.map(e => e.name));
        expect(tidy(box().querySelector('.coach-day__in .coach-day__sub'))).toMatch(/^\d sets? of \d/);
        window.navigateTo = vi.fn();
        box().querySelector('[data-do="card-page-legs"]').click();
        await until(() => expect(window.navigateTo).toHaveBeenCalledWith('workout-editor'));
        expect(panel.coachIsOpen()).toBe(false);
        expect(document.getElementById('coach-wait').textContent).toBe('A change is waiting for your OK');
        await panel.openCoach();
        expect(legs().getAttribute('aria-expanded')).toBe('true');
        expect([h.sent.length, h.AppState.settings.movedDays]).toEqual([1, undefined]);
        legs().click();
        expect(box().querySelector('.coach-day__in')).toBeNull();
        tap('Change this week');
        await until(() => expect(words()).toContain('Done, just for this week.'));
        delete window.navigateTo;
    });
    it('Change this week keeps them beside the plan, and Undo takes them away', async () => {
        await moved();
        const plan = structuredClone(h.AppState._weekPlan);
        tap('Change this week');
        await until(() => expect(words()).toContain('Done, just for this week.'));
        expect([onDate(TODAY), onDate('2027-01-07'), onDate('2027-01-13')]).toEqual(['rest', 'legs', 'legs']);
        expect(h.AppState._weekPlan).toEqual(plan);
        expect(h.changed).toBe(1);
        expect(words()).not.toContain('Change this week');
        h.reply = () => stream([{ type: 'done', fullText: 'Good.' }]);
        say('Thanks');
        await until(() => expect(words()).toContain('Good.'));
        expect(h.sent[1].messages[1].content).toContain('(You offered: Today: rest. Tomorrow: Legs. They took it, for those days once.)');
        expect(h.sent[1].talk.running.ahead.days.slice(0, 2)).toMatchObject([{ key: 'rest', usual: 'day3' }, { key: 'day3', usual: 'rest' }]);
        tap('Undo');
        await until(() => expect(h.AppState.settings.movedDays).toBeNull());
        expect(words()).toContain('Put back the way it was.');
    });
    it('a quick second tap on Change this week isn’t an Undo', async () => {
        await moved();
        tap('Change this week');
        await until(() => expect(words()).toContain('Done, just for this week.'));
        button('Undo').click();
        later(900);
        button('Undo').click();
        expect([onDate(TODAY), onDate('2027-01-07')]).toEqual(['rest', 'legs']);
        expect(words()).toContain('Done, just for this week.');
        later(100);
        button('Undo').click();
        await until(() => expect(h.AppState.settings.movedDays).toBeNull());
    });
    it('says it when today’s is ready to start', async () => {
        await moved(card([[TODAY, 'day1'], ['2027-01-07', 'day3']]));
        tap('Change this week');
        await until(() => expect(words()).toContain('Done, just for this week. Push is ready to start.'));
    });
    it('says what’s left out', async () => {
        await moved(card([[TODAY, 'rest']]));
        expect(words()).toContain('Legs is left out this time. Only this week.');
    });
    it('Leave it leaves it', async () => {
        await moved();
        tap('Leave it');
        expect(words()).toContain('Left as it was.');
        expect(h.AppState.settings.movedDays).toBeUndefined();
    });
    it('not once today’s workout has started', async () => {
        await moved();
        started();
        tap('Change this week');
        await until(() => expect(words()).toContain('Your plan changed while we were talking, so I left it alone.'));
        expect(h.AppState.settings.movedDays).toBeUndefined();
    });
    it('days that are like that already are no offer', async () => {
        offers(card([[TODAY, 'day3']]), 'It’s like that.');
        say('Legs today');
        await until(() => expect(words()).toContain('It’s like that.'));
        expect(words()).not.toContain('Nothing has changed yet');
    });
    it('from another screen it’s still the plan’s part that answers, and what they say next about it', async () => {
        const { page } = { page: { ...whole, on: 'on History', forDays: () => ui.ownPage({ on: 'on History', atPlan: false }) } };
        startOver();
        h.here = async () => page;
        await open();
        await moved(card(), 'I’m flying on Friday, so can I do it tomorrow?');
        expect(h.whole).toEqual([]);
        say('And what about the day after?');
        await until(() => expect(h.sent.length).toBe(2));
        await until(() => expect(input().placeholder).toBe('Or something else…'));
        say('How much did I bench last month?');
        await until(() => expect(h.whole.length).toBe(1));
        tap('Change this week');
        await until(() => expect(onDate('2027-01-07')).toBe('legs'));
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
        expect(words()).not.toContain('Nothing has changed yet');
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
    it('another phone, or the app opened again, has the talk but not the buttons', async () => {
        await offered();
        await panel.talkSaved();
        panel.forgetTalk();
        ui.forgetOwnTalk();
        await open();
        await until(() => expect(words()).toContain('These two feel the same'));
        expect(words()).toContain('Machine Squat is out, Leg Extension is in. You didn’t take it.');
        expect(button('From now on')).toBeUndefined();
        expect(rows()).toEqual(LEGS.map(e => e.name));
        say('And now?');
        await until(() => expect(h.sent.length).toBe(2));
        expect(h.sent[1].messages.map(m => m.role)).toEqual(['user', 'assistant', 'user']);
    });
    it('a talk from before this plan part was asked goes along with where it was said', async () => {
        startOver();
        h.store.set(`users/u1/coachHistory/talk_${TODAY}`, { day: TODAY, timestamp: `${TODAY}T14:00:00Z`, talk: [{ who: 'me', text: 'My knee aches', at: `${TODAY}T14:00:00Z`, on: 'on History', via: 'chat' }, { who: 'it', text: 'Go easy.', at: `${TODAY}T14:00:05Z`, on: 'on History', via: 'chat' }] });
        await open();
        await until(() => expect(words()).toContain('My knee aches'));
        say('So what about today?');
        await until(() => expect(h.sent.length).toBe(1));
        expect(h.sent[0].messages[0].content).toMatch(/, on History\) My knee aches$/);
        expect(h.sent[0].messages.at(-1).content).toBe('So what about today?');
    });
});

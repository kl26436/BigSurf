// @vitest-environment jsdom
// Telling the coach something is different for a while, over Home: the card, one
// tap that changes the coming workouts, Undo, and what goes along with a
// message. Real panel, real plan; the coach's answers are played.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { sayYesToCoach } from '../fixtures/coach-yes.js';

const h = vi.hoisted(() => ({
    store: new Map(), sent: [], reply: null, workouts: [], whole: [], here: null, places: [], asked: [], undone: 0,
    AppState: { currentUser: { uid: 'u1', getIdToken: async () => 'token' }, getTodayDateString: () => '2027-01-06', workoutPlans: [], settings: {} },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/data/data-manager.js', () => ({ loadAllWorkouts: async () => h.workouts }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));
vi.mock('../../js/core/ui/settings-ui.js', () => ({ updateSetting: (k, v) => { h.AppState.settings[k] = v; } }));
vi.mock('../../js/core/features/gyms-around.js', () => ({
    placesFor: async (said, o) => { h.asked.push([said, o]); return h.places; }, forgetPlaces: () => {},
    machinesTaken: async (gym, rows) => ({ rows: rows.map(r => (r.equipment ? { ...r, equipmentId: 'there' } : r)), undo: async () => { h.undone += 1; } }),
}));
const whole = { via: 'chat', on: 'on Home', asks: () => [], send: async (words, more) => { h.whole.push([words, more]); return true; } };
vi.mock('../../js/core/ui/coach-here.js', () => ({ coachHere: async () => h.here() }));

const ui = await import('../../js/core/ui/own-plan-ui.js');
const panel = await import('../../js/core/ui/coach-panel.js');
const { todaysVersion } = await import('../../js/core/features/just-today.js');
const { clearPlanCache } = await import('../../js/core/features/plan.js');
const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
Element.prototype.scrollIntoView = () => {};

const TODAY = '2027-01-06'; // a Wednesday, leg day
const ex = (name, more = {}) => ({ name, machine: name, sets: 3, reps: 10, ...more });
const LEGS = [ex('Leg Press', { equipment: 'Hammer Strength Leg Press', equipmentId: 'e1' }), ex('Machine Squat')];
const PUSH = [ex('Seated Chest Press'), ex('Triceps Pushdown')];
const tidy = (el) => el.textContent.replace(/\s+/g, ' ').trim();
const box = () => document.getElementById('coach-panel');
const words = () => tidy(box());
const tap = (label) => { const b = [...box().querySelectorAll('button')].find(x => tidy(x) === label && !x.disabled); if (!b) throw new Error(`no button "${label}" in ${words()}`); if (label === 'Undo') vi.setSystemTime(Date.now() + 1000); b.click(); }; // Undo waits a second after a change
const say = (w) => { box().querySelector('textarea').value = w; box().querySelector('form').requestSubmit(); };
const until = (f) => vi.waitFor(f, { timeout: 4000 });
const stream = (events) => new Response(new ReadableStream({ start(c) { for (const e of events) c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`)); c.close(); } }));
const answers = (card, text = 'Here you go.') => { h.reply = () => stream([...(card ? [{ type: 'action_card', card }] : []), { type: 'done', fullText: text }]); };
const names = (id = 'legs', on = TODAY) => { const t = h.AppState.workoutPlans.find(x => x.id === id); return (todaysVersion(t, h.AppState.settings, on)?.rows || t.exercises).map(r => r.name); };
const day = (key, name, rows) => ({ key, name, rows, out: [] });
const GYM = { kind: 'plan_offer', lines: ['Today’s Legs with what Harbor Fitness has.'], now: { why: 'gym', gym: 'Harbor Fitness', until: TODAY, days: [day('day3', 'Legs', [{ name: 'Leg Press', sets: 3, reps: 10, equipment: 'Matrix Leg Press', on: true, wasOn: 'Hammer Strength Leg Press' }, { name: 'Goblet Squats', sets: 3, reps: 10, was: 'Machine Squat' }])] } };
const TRIP = { kind: 'plan_offer', lines: ['Every workout with dumbbells only, through Tuesday.'], now: { why: 'trip', until: '2027-01-12', has: ['dumbbells'], days: [day('day1', 'Push', [{ name: 'Dumbbell Floor Press', sets: 3, reps: 10, was: 'Seated Chest Press' }]), day('day3', 'Legs', [{ name: 'Goblet Squats', sets: 3, reps: 10, was: 'Leg Press' }])] } };
const PAIN = { kind: 'plan_offer', ask: { what: 'pain', joint: 'shoulder' }, lines: ['How bad the shoulder is.'] };
const offered = async (card, w) => { answers(card); say(w); await until(() => expect(box().querySelector('.coach-panel__card')).toBeTruthy()); };

let ownOnHome = true;
beforeEach(async () => {
    vi.useFakeTimers({ now: new Date(`${TODAY}T15:00:00Z`), toFake: ['Date'] });
    panel.forgetTalk();
    ui.forgetOwnTalk();
    document.body.innerHTML = '<main id="page"></main>';
    Object.assign(h, { sent: [], whole: [], places: [], asked: [], undone: 0, workouts: [] });
    ownOnHome = true;
    h.here = async () => {
        const own = async () => ({ ...(await ui.ownPage({ on: 'on Home', atPlan: false })), whole });
        return ownOnHome ? own() : { ...whole, forDays: own };
    };
    h.store.clear();
    const plans = [{ id: 'push', name: 'Push', exercises: structuredClone(PUSH) }, { id: 'legs', name: 'Legs', exercises: structuredClone(LEGS) }];
    for (const { id, ...t } of plans) h.store.set(`users/u1/workoutTemplates/${id}`, structuredClone(t));
    h.store.set('users/u1/plan/current', { name: 'Two a week', answers: { goal: 'muscle' } });
    Object.assign(h.AppState, {
        workoutPlans: plans, templates: plans, settings: { weeklyGoal: 2 }, exerciseDatabase: library, _activeProgram: null, _weekPlan: { days: { mon: 'push', wed: 'legs' }, restDays: ['sun'] },
        _cachedEquipment: [], _cachedLocations: [], currentWorkout: null, savedData: {},
    });
    clearPlanCache();
    answers(null);
    vi.stubGlobal('fetch', async (url, opts) => { const body = JSON.parse(opts.body); h.sent.push(body); return h.reply(body); });
    await sayYesToCoach(h.store);
    await panel.openCoach();
});
afterEach(async () => { await panel.talkSaved(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('another gym', () => {
    it('sends where they are, shows the card, and one tap is today only', async () => {
        h.places = [{ name: 'Harbor Fitness', sure: true, machines: [{ name: 'Matrix Leg Press', does: ['Leg Press'], doubted: false }] }];
        await offered(GYM, 'I’m at a different gym today');
        expect(h.sent[0].talk.running).toMatchObject({ places: h.places, whole: true, now: null });
        expect(names()).toEqual(['Leg Press', 'Machine Squat']);
        tap('Use this today');
        await until(() => expect(words()).toContain('Done, just for today. Start light on the ones that are new to you.'));
        expect(names()).toEqual(['Leg Press', 'Goblet Squats']);
        expect(todaysVersion(h.AppState.workoutPlans[1], h.AppState.settings, TODAY)).toMatchObject({ note: 'at Harbor Fitness, just today', rows: [{ equipment: 'Matrix Leg Press', equipmentId: 'there' }, {}] });
        expect(names('legs', '2027-01-13')).toEqual(['Leg Press', 'Machine Squat']);
        expect(h.AppState.workoutPlans[1].exercises).toEqual(LEGS);
        tap('Undo');
        await until(() => expect(h.undone).toBe(1));
        expect(names()).toEqual(['Leg Press', 'Machine Squat']);
    });
    it('not when that workout has started since', async () => {
        await offered(GYM, 'I’m at a different gym today');
        Object.assign(h.AppState, { currentWorkout: { exercises: [] }, savedData: { templateId: 'legs', workoutType: 'Legs' } });
        tap('Use this today');
        await until(() => expect(words()).toMatch(/already started|changed while/));
        expect(h.AppState.settings.justToday).toBeFalsy();
    });
});

describe('a trip', () => {
    it('is every workout until then, with one Undo', async () => {
        await offered(TRIP, 'I’m traveling until Tuesday and only have dumbbells');
        tap('Use this for the trip');
        await until(() => expect(words()).toContain('Done, through Tuesday'));
        expect([names(), names('push', '2027-01-11'), names('legs', '2027-01-13')]).toEqual([['Goblet Squats'], ['Dumbbell Floor Press'], ['Leg Press', 'Machine Squat']]);
        say('What about Friday?');
        await until(() => expect(h.sent).toHaveLength(2));
        expect(h.sent[1].talk.running.now).toMatchObject({ why: 'trip', until: '2027-01-12', has: ['dumbbells'] });
        expect(JSON.stringify(h.sent[1].messages)).toContain('They took it');
    });
    it('undone, everything is as it was, with what was there for today', async () => {
        const before = { date: TODAY, templateId: 'legs', was: [{ name: 'Leg Press', sets: 3, reps: 10, equipment: 'Hammer Strength Leg Press' }, { name: 'Machine Squat', sets: 3, reps: 10, equipment: null }], rows: [LEGS[1]], lines: ['x'] };
        h.AppState.settings.justToday = before;
        panel.forgetTalk();
        await panel.openCoach();
        await offered(TRIP, 'I’m traveling until Tuesday and only have dumbbells');
        tap('Use this for the trip');
        await until(() => expect(words()).toContain('Done, through Tuesday'));
        expect(names()).toEqual(['Goblet Squats']);
        tap('Undo');
        await until(() => expect(names()).toEqual(['Machine Squat']));
        expect(h.AppState.settings).toMatchObject({ forNow: null, justToday: before });
    });
    it('a day in the card opens without sending anything', async () => {
        await offered(TRIP, 'I’m traveling until Tuesday and only have dumbbells');
        box().querySelector('[data-do="card-0"]').click();
        expect(words()).toContain('was Leg Press');
        box().querySelector('[data-do="card-0"]').click();
        expect(words()).not.toContain('was Leg Press');
        expect(words()).toContain('Back to normal');
        expect(h.sent).toHaveLength(1);
    });
});

describe('a sore joint', () => {
    it('asks on a card, and what they tap is their answer', async () => {
        await offered(PAIN, 'My shoulder’s bugging me');
        tap('6'); tap('Yes');
        answers({ kind: 'plan_offer', pause: true, lines: ['Pause the plan.'] });
        tap('Show me');
        await until(() => expect(words()).toContain('Pause my plan'));
        expect(h.sent[1].question).toBe('6 out of 10, and worse the next morning');
        expect(words()).not.toContain('How bad is it');
        tap('Pause my plan');
        await until(() => expect(h.store.get('users/u1/plan/current').paused).toBe(true));
        tap('Undo');
        await until(() => expect(h.store.get('users/u1/plan/current').paused).toBe(false));
    });
    it('the question isn’t kept as a change they turned down', async () => {
        await offered(PAIN, 'My shoulder’s bugging me');
        await panel.talkSaved();
        expect(JSON.stringify(h.store.get(`users/u1/coachHistory/talk_${TODAY}`))).not.toContain('You didn’t take it');
        panel.foldCoach();
        expect(document.getElementById('coach-wait').textContent).toBe('Your coach has a question');
    });
});

describe('a card taller than the room there is', () => {
    it('gets the room for lists and questions, and a new one opens at its top', async () => {
        await offered({ kind: 'plan_offer', ask: { what: 'seen', gym: 'Harbor Fitness' }, lines: ['What’s at the gym.'] }, 'I’m at a different gym today');
        expect(box().classList.contains('coach-panel--days')).toBe(true);
        const offer = box().querySelector('.coach-panel__offer');
        offer.scrollTop = 80;
        tap('Dumbbells');
        expect(offer.scrollTop).toBe(80);
        answers(TRIP);
        tap('Show me the workout');
        await until(() => expect(words()).toContain('Use this for the trip'));
        expect(offer.scrollTop).toBe(0);
        offer.scrollTop = 80;
        box().querySelector('[data-do="card-0"]').click(); // unfolds where it is
        expect(offer.scrollTop).toBe(80);
    });
});

describe('the pictures', () => {
    const pics = () => box().querySelectorAll('.coach-panel__card img').length;
    const INDEX = { muscles: { quads: '/quads.webp', chest: '/chest.webp' }, guides: [{ id: 'x', name: 'Leg Press' }] };
    it('without any, the card is there with the plain figure, and asks once', async () => {
        await offered(GYM, 'I’m at a different gym today');
        await new Promise(r => setTimeout(r, 30));
        expect([pics(), box().querySelectorAll('.coach-panel__card .fa-person').length]).toEqual([0, 2]);
    });
    it('come in when the list of them arrives after the card', async () => {
        h.store.set('exerciseGuides/_index', INDEX);
        answers(GYM);
        say('I’m at a different gym');
        await until(() => expect(words()).toContain('Use this today'));
        await until(() => expect(pics()).toBe(2));
    });
});

describe('the same on every page', () => {
    it('anything it can’t do goes to the part that can, in the same talk', async () => {
        h.reply = () => stream([{ type: 'delta', text: 'Let me look.' }, { type: 'action_card', card: { kind: 'hand_over' } }, { type: 'done', fullText: '' }]);
        say('Give me something for grip');
        await until(() => expect(h.whole).toHaveLength(1));
        expect(h.whole[0][0]).toBe('Give me something for grip');
        expect(words()).not.toContain('Let me look');
        expect(words()).not.toMatch(/didn’t go through/);
    });
    it('from another page the plan part answers these, and what they say next about the card', async () => {
        ownOnHome = false;
        panel.forgetTalk();
        await panel.openCoach();
        await offered(GYM, 'I’m at a different gym today');
        say('There’s no leg press');
        await until(() => expect(h.sent).toHaveLength(2));
        expect(h.whole).toEqual([]);
        expect(h.sent[1].talk.running.offer.now).toMatchObject({ why: 'gym', gym: 'Harbor Fitness' });
    });
});

// @vitest-environment jsdom
// Getting a plan from a few questions: what's asked, what's offered, the
// preview, and what's saved. The picking itself is tested in plan-start.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';

const h = vi.hoisted(() => ({
    store: new Map(), log: [], toasts: [], set: [], went: [],
    AppState: { currentUser: { uid: 'u1' }, getTodayDateString: () => '2027-01-06', workoutPlans: [], settings: {} },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/data/data-manager.js', () => ({ loadAllWorkouts: async () => h.log }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (...a) => h.toasts.push(a) }));
vi.mock('../../js/core/ui/settings-ui.js', () => ({ updateSetting: (k, v) => { h.AppState.settings[k] = v; h.set.push([k, v]); } }));
vi.mock('../../js/core/ui/confirm-sheet.js', () => ({ confirmSheet: async (o) => { h.asked = o; return true; } }));
vi.mock('../../js/core/ui/navigation.js', () => ({ navigateTo: (v) => h.went.push(v) }));

const ui = await import('../../js/core/ui/plan-start-ui.js');
const { clearPlanCache } = await import('../../js/core/features/plan.js');
const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));

Element.prototype.scrollIntoView = () => {}; // jsdom has none
window.scrollTo = () => {};
Object.assign(globalThis.jsdom.window, ui); // buttons call these by name

const sheet = () => document.getElementById('plan-start');
const words = (el = sheet()) => { const d = document.createElement('div'); d.innerHTML = el.innerHTML.replace(/<(?=[a-z/])/g, ' <'); return d.textContent.replace(/\s+/g, ' ').trim(); };
const button = (label, root = document) => [...root.querySelectorAll('button')].find(b => b.textContent.replace(/\s+/g, ' ').trim() === label);
const tap = (label, root) => { const b = button(label, root); if (!b) throw new Error(`no button "${label}"`); b.click(); };
const settle = () => new Promise(r => setTimeout(r, 30));
const says = (msg) => vi.waitFor(() => expect(h.toasts.at(-1)?.[0]).toBe(msg), { timeout: 4000 });
const on = () => [...document.querySelectorAll('#plan-start [aria-pressed="true"]')].map(b => b.textContent.trim());
const saved = (path) => h.store.get(`users/u1/${path}`);
const under = (name) => [...h.store.entries()].filter(([k]) => k.startsWith(`users/u1/${name}/`)).map(([, v]) => v);

beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-06T15:00:00Z'), toFake: ['Date'] });
    document.body.innerHTML = '';
    h.store.clear(); h.toasts = []; h.set = []; h.went = []; h.log = [];
    Object.assign(h.AppState, {
        workoutPlans: [], settings: { weeklyGoal: 3 }, exerciseDatabase: library, _weekPlan: null, _activeProgram: null,
        _cachedEquipment: [], _cachedLocations: [], currentWorkout: null, templates: null,
    });
    clearPlanCache();
});
afterEach(() => vi.useRealTimers());

const open = async (from = 'setup') => { ui.openPlanStart(from); await vi.waitFor(() => { if (!document.querySelector('#plan-start .plan-ask')) throw new Error('still loading'); }, { timeout: 4000 }); };

describe('the questions', () => {
    it('someone new sees five, plus their gym, already filled in where the app can', async () => {
        await open();
        expect([...document.querySelectorAll('#plan-start .field-label')].slice(0, 6).map(e => e.textContent)).toEqual([
            'Days you really get to the gym', 'Time for each workout', 'What you want most', 'Lifting for', 'Changing exercises', 'What’s your gym like?',
        ]);
        expect(on().slice(0, 5)).toEqual(['3', '60 min', 'Both', 'New', 'Some']);
        expect(button('Skip, I just want to log')).toBeTruthy();
    });
    it('what they have at home is only asked for a home gym', async () => {
        await open();
        const home = document.getElementById('plan-ask-home');
        expect(home.hidden).toBe(true);
        tap('Home');
        expect(home.hidden).toBe(false);
        tap('Hotel or small');
        expect(home.hidden).toBe(true);
    });
    it('every choice is a real button that says whether it’s on', async () => {
        await open();
        tap('4');
        expect(on()).toContain('4');
        expect(on()).not.toContain('3');
        tap('Shoulders');
        expect(on()).toContain('Shoulders');
        tap('Shoulders');
        expect(on()).not.toContain('Shoulders');
    });
    it('a gym’s name can’t break the page', async () => {
        h.AppState._cachedLocations = [{ id: 'l1', name: 'Bob’s <img src=x>' }];
        await open();
        expect(document.querySelector('#plan-start img')).toBeNull();
        expect(words()).toContain('What’s Bob’s <img src=x> like?');
    });
});

describe('three to pick from, and the preview', () => {
    it('says why each suits them and what the catch is, with one marked', async () => {
        await open();
        tap('Show my plan');
        expect(document.querySelectorAll('.plan-type').length).toBe(3);
        expect(document.querySelectorAll('.plan-type__pick').length).toBe(1);
        const first = words(document.querySelector('.plan-type'));
        for (const part of ['Our pick', 'Full body', 'Why it suits you', 'The catch', 'Stay on it 8 to 16 weeks', 'See this plan']) expect(first).toContain(part);
    });
    it('every type is listed, and one they can’t pick says why and isn’t a button', async () => {
        await open();
        tap('Show my plan'); tap('See every type');
        const rows = [...document.querySelectorAll('#plan-start .order-day')];
        expect(rows.length).toBe(12); // eleven, and Build my own
        const eight = rows.find(r => r.textContent.includes('Eight different workouts'));
        expect(eight.tagName).toBe('DIV');
        expect(words(eight)).toContain('Made for 5 to 6 days a week');
    });
    it('eight workouts and a day off: shown day by day, and the day off can move', async () => {
        h.AppState.settings.profileExperience = 'advanced';
        await open('plan');
        tap('6'); tap('Show my plan'); tap('See every type');
        [...document.querySelectorAll('#plan-start .order-day')].find(r => r.textContent.includes('Eight different workouts')).click();
        const days = () => [...document.querySelectorAll('.plan-day')].map(d => /Day off/.test(d.textContent) ? 'off' : 'on').join(' ');
        tap('After all 8 workouts');
        expect(days()).toBe('on on on on on on on on off');
        tap('After 4 workouts');
        expect(days()).toBe('on on on on off on on on on off');
        tap('Back');
        expect(words()).toContain('Every type');
    });
    it('an exercise can be changed before anything is saved', async () => {
        await open();
        tap('Show my plan');
        button('See this plan').click();
        const row = () => document.querySelectorAll('.plan-day .order-day .row-card__title')[1].textContent;
        const was = row();
        document.querySelectorAll('.plan-day .order-day')[1].click();
        const to = document.querySelector('#plan-start-swap .order-day .row-card__title').textContent;
        document.querySelector('#plan-start-swap .order-day').click();
        expect(row()).toBe(to);
        expect(to).not.toBe(was);
        expect(h.store.size).toBe(0);
    });
    it('a home with nothing to pull on is told so, and can still look', async () => {
        await open();
        tap('Home'); tap('Dumbbells'); tap('Show my plan');
        expect(words()).toContain('There’s nothing to pull on. A band or a pull-up bar fixes that.');
        expect(button('Change my answers')).toBeTruthy();
        tap('See it anyway');
        expect(words()).toContain('Worth fixing first');
    });
});

describe('using it', () => {
    it('saves the plan, their goal and experience, and goes Home', async () => {
        await open();
        tap('4'); tap('Regular gym'); tap('Show my plan'); button('See this plan').click(); tap('Use this plan');
        await says('Your new plan starts today');
        expect(saved('preferences/weekPlan').mode).toBe('order');
        expect(saved('plan/current')).toMatchObject({ paused: false, answers: { days: 4, gymLevel: 'standard', experience: 'new' } });
        expect(under('workoutTemplates').length).toBeGreaterThan(1);
        expect(h.AppState.settings).toMatchObject({ weeklyGoal: 4, profileExperience: 'beginner' });
        expect(h.went).toEqual(['dashboard']);
        h.toasts.at(-1)[3].onClick();
        await says('Plan removed');
        expect(saved('plan/current').paused).toBe(true);
        expect(h.AppState.settings.weeklyGoal).toBe(3);
        expect(under('workoutTemplates').every(t => t.archived)).toBe(true);
    });
    it('not while a workout is running', async () => {
        await open();
        tap('Show my plan'); button('See this plan').click();
        h.AppState.currentWorkout = { exercises: [] };
        tap('Use this plan');
        await says('Finish or cancel your workout first');
        expect(h.store.size).toBe(0);
        expect(sheet()).toBeTruthy();
    });
    it('someone with a plan stays on the Plan page, and gets a way back to the old one', async () => {
        h.AppState.workoutPlans = [{ id: 'push', name: 'Push <b>', exercises: [{ name: 'Flat Barbell Bench Press', sets: 3, reps: 8 }] }];
        h.AppState._weekPlan = { days: { mon: 'push' }, restDays: [] };
        h.store.set('users/u1/workoutTemplates/push', h.AppState.workoutPlans[0]);
        h.store.set('users/u1/preferences/weekPlan', h.AppState._weekPlan);
        h.store.set('users/u1/plan/current', { name: 'Mine <b>', variety: 'some' });
        await open('plan');
        tap('Show my plan'); button('See this plan').click();
        expect(words()).toContain('Your old plan is kept for 30 days, so you can go back.');
        tap('Use this plan');
        await says('Your new plan starts today');
        expect(h.went).toEqual([]);
        document.body.insertAdjacentHTML('beforeend', '<div id="plan-go-back"></div>');
        await ui.drawGoBack(saved('plan/current'));
        const spot = document.getElementById('plan-go-back');
        expect(words(spot)).toBe('Go back to my old plan Mine <b>');
        await ui.planGoBack(saved('plan/current').beforeId);
        expect(h.asked.message).toBe('Its days and workouts come back. What you’ve logged stays in History.');
        expect(saved('preferences/weekPlan')).toMatchObject({ mode: 'week', days: { mon: 'push' } });
        expect(saved('plan/current').name).toBe('Mine <b>');
        expect(h.toasts.at(-1)[0]).toBe('Your old plan is back');
    });
    it('a failed save says so and leaves the sheet open', async () => {
        await open();
        tap('Show my plan'); button('See this plan').click();
        const fb = await import('../../js/core/data/firebase-config.js');
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
        const get = vi.spyOn(fb, 'getDocs').mockRejectedValue(new Error('offline'));
        tap('Use this plan');
        await says("Couldn't save your plan — try again");
        expect(sheet()).toBeTruthy();
        expect(h.store.size).toBe(0);
        get.mockRestore(); quiet.mockRestore();
    });
});

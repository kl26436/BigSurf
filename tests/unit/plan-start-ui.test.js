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
        for (const part of ['Our pick', 'Why it suits you', 'Each workout', 'How it runs', 'The catch', 'Stay on it 8 to 16 weeks', 'See this plan']) expect(first).toContain(part);
    });
    it('every type is listed, and one they can’t pick says why and isn’t a button', async () => {
        await open();
        tap('Show my plan'); tap('See every type');
        const rows = [...document.querySelectorAll('#plan-start .order-day')];
        expect(rows.length).toBe(24); // eleven, twelve more, and Build my own
        // The ones they can pick come first.
        const can = rows.slice(0, -1).map(r => r.tagName === 'BUTTON');
        expect(can.lastIndexOf(true)).toBeLessThan(can.indexOf(false));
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
        tap('Back to the list');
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

describe('three plans that keep changing', () => {
    const cards = () => [...document.querySelectorAll('#plan-start .plan-type__name')].map(e => e.textContent);
    const said = () => document.getElementById('plan-said').textContent.trim();
    const seen = () => [...document.querySelectorAll('#plan-seen button')].map(e => e.textContent.trim());
    const lifting = async (change = {}) => {
        Object.assign(h.AppState.settings, { profileExperience: 'intermediate' });
        await open('plan');
        tap('Big gym'); tap(change.days || '5'); tap('Show my plan');
    };
    beforeEach(() => ui.forgetShownPlans());

    it('5 days, 6 days, then 5 again: nine different plans, without leaving the page', async () => {
        await lifting();
        const all = [...cards()];
        tap('6');
        expect(said()).toBe('Three for 6 days a week. You haven’t seen any of these yet.');
        expect(document.querySelector('#plan-start .sheet__subtitle').textContent).toBe('6 days a week, 60 minutes');
        all.push(...cards());
        tap('5');
        all.push(...cards());
        expect(all).toHaveLength(9);
        expect(new Set(all).size).toBe(9);
        expect(document.activeElement).not.toBe(null);
    });
    it('“Show me three more” brings others, and the ones before are kept to go back to', async () => {
        await lifting();
        const first = cards();
        tap('Show me three more');
        expect(cards().filter(n => first.includes(n))).toEqual([]);
        expect(seen()).toEqual(first.map(n => `${n}, 5 days`));
        document.querySelector('#plan-seen button').click();
        expect(document.querySelector('#plan-start .sheet__title').textContent).toBe(first[0]);
        tap('Back to the plans');
        expect(seen()).toHaveLength(3);
    });
    it('only the time changed: the same three with fewer exercises', async () => {
        await lifting();
        const first = cards();
        tap('45 min');
        expect(cards()).toEqual(first);
        expect(said()).toMatch(/^The same three, built again for 45 minutes: \d+( to \d+)? fewer exercises in each\./);
        expect(seen()).toEqual([]);
    });
    it('goal and what they want more of bring new ones, and say what for', async () => {
        await lifting();
        tap('Strength');
        expect(said()).toMatch(/^Three for getting stronger\./);
        tap('Arms');
        expect(said()).toMatch(/^Three with more for arms\./);
        expect(words(document.querySelector('.plan-type'))).toMatch(/What you want more of Biceps \d+ sets a week and triceps \d+\./);
        tap('Arms');
        expect(said()).toMatch(/^Three that spread the work evenly\./);
    });
    it('back to the questions and forward again with the same answers shows the same three', async () => {
        await lifting();
        const first = cards();
        tap('Change answers'); tap('Show my plan');
        expect(cards()).toEqual(first);
        tap('Change answers'); tap('A lot'); tap('Show my plan');
        expect(cards()).toEqual(first);
        tap('Change answers'); tap('4'); tap('Strength'); tap('Show my plan');
        expect(said()).toMatch(/^Three for your new answers\./);
        expect(cards().filter(n => first.includes(n))).toEqual([]);
    });
    it('once every kind has been shown they come round again, and the card says what’s different', async () => {
        await lifting();
        for (let i = 0; i < 6 && !/come round again/.test(said()); i += 1) tap('Show me three more');
        expect(said()).toBe('Three more. You’ve seen every kind that fits, so these come round again with different exercises.');
        expect(words(document.querySelector('.plan-type'))).toMatch(/You’ve seen this kind\. \d+ exercises are different this time\./);
    });
    it('closing doesn’t forget what was shown; using a plan or another person does', async () => {
        await lifting();
        const first = cards();
        tap('Change answers'); tap('Close');
        await open('plan'); tap('Big gym'); tap('5'); tap('Show my plan');
        expect(cards().filter(n => first.includes(n))).toEqual([]);
        expect(seen()).toHaveLength(3);
        h.AppState.currentUser = { uid: 'u2' };
        await open('plan'); tap('Big gym'); tap('5'); tap('Show my plan');
        expect(cards()).toEqual(first);
        expect(seen()).toEqual([]);
        h.AppState.currentUser = { uid: 'u1' };
    });
    it('someone who has answered before starts on the plans, with their other answers a tap away', async () => {
        h.AppState.settings.profileExperience = 'intermediate';
        h.store.set('users/u1/plan/current', { name: 'Mine', programId: 'push-pull-legs', answers: { days: 5, minutes: 75, goal: 'both', gymLevel: 'full' } });
        await open('plan');
        expect(cards()).toHaveLength(3);
        expect(cards()).not.toContain('Push, pull, legs');
        expect(words()).toMatch(/\d+ kinds of plan fit these answers\. You’re on Push, pull, legs, so that one is left out\./);
        expect(button('Close')).toBeTruthy();
        tap('Your gym, experience and anything sore');
        expect(words()).toContain('Is anything sore?');
        tap('Show my plan');
        expect(button('Change answers')).toBeTruthy();
    });
    it('one they saw for another number of days is used with those days', async () => {
        await lifting();
        tap('6');
        document.querySelector('#plan-seen button').click();
        tap('Use this plan');
        await says('Your new plan starts today');
        expect(saved('plan/current').answers.days).toBe(5);
        expect(h.AppState.settings.weeklyGoal).toBe(5);
    });
    it('when one kind is all there is, it doesn’t promise three more', async () => {
        await lifting({ days: '2' });
        expect(cards()).toHaveLength(1);
        expect(button('Show me three more')).toBeUndefined();
        expect(words()).toContain('This is the only kind that fits these answers.');
    });
    it('a day can be about something else, and that can be undone', async () => {
        await lifting();
        button('See this plan').click();
        const day = document.querySelector('.plan-day[data-day]');
        day.dispatchEvent(new Event('toggle'));
        expect(words(day)).toContain('Make this day about something else');
        const names = () => [...document.querySelectorAll('.plan-day__name')].map(e => e.textContent);
        const before = names();
        const chip = day.querySelector('.plan-day__else .chip');
        const to = chip.textContent.trim();
        chip.click();
        expect(names()[0]).toBe(`Day 1 · ${to}`);
        expect(names().slice(1)).toEqual(before.slice(1));
        expect(document.querySelector('#plan-start .sheet__title').textContent).toMatch(/, your way$/);
        h.toasts.at(-1)[3].onClick();
        expect(names()).toEqual(before);
        expect(h.store.size).toBe(0);
    });
    it('says why the plan looks like it does', async () => {
        await lifting();
        button('See this plan').click();
        expect(words()).toMatch(/Why it looks like this .*Most work goes to .* \(\d+ sets a week\).*If you miss a day, the next workout waits for you\./);
    });
    it('someone new isn’t asked to redesign a day', async () => {
        await open();
        tap('Show my plan'); button('See this plan').click();
        const day = document.querySelector('.plan-day[data-day]');
        day.dispatchEvent(new Event('toggle'));
        expect(words()).not.toContain('Make this day about something else');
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

describe('gear nobody knows the gym has', () => {
    const GYM = { id: 'g1', name: 'Main Street Gym', equipmentLevel: 'full' };
    const gymNow = () => saved('locations/g1');
    const ready = () => vi.waitFor(() => { if (!document.querySelector('#plan-start .plan-day')) throw new Error('still loading'); }, { timeout: 4000 });
    const row = (name, more = {}) => ({ name, machine: name, sets: 3, reps: 10, ...more });
    /** The coach put an ab wheel in it. */
    const draft = async (gym = GYM, days = [{ key: 'a', name: 'Core', exercises: [row('Leg Press', { role: 'primary', pattern: 'knee-dominant' }), row('Ab Wheel Rollout')] }]) => {
        h.store.set('users/u1/locations/g1', { ...gym });
        h.AppState._cachedLocations = [{ ...gym }];
        h.store.set('users/u1/planDrafts/d1', { name: 'Two days', programId: null, order: ['a', 'rest'], days, answers: { days: 3, experience: 'years' }, why: 'Because.' });
        ui.openPlanDraft('d1');
        await ready();
    };
    const note = () => document.querySelector('#plan-start .gear-note');
    const inDay = () => [...document.querySelectorAll('#plan-start .plan-day .row-card__title')].map(e => e.textContent);

    it('says it isn’t sure, what to look for, and what to do instead', async () => {
        await draft();
        expect(words(note())).toMatch(/^Is there an ab wheel at Main Street Gym\? A small wheel with a handle on each side, usually near the mats\. Ab Wheel Rollout needs it\. If it isn’t there, do .+ instead\. Not here Found it$/);
    });
    it('Found it: remembered on the gym, and the question is gone', async () => {
        await draft();
        tap('Found it');
        await says('Got it. Main Street Gym has an ab wheel');
        expect(gymNow().gearFinds).toEqual({ 'ab wheel': 'yes' });
        expect(gymNow().equipmentLevel).toBe('full');
        expect(inDay()).toContain('Ab Wheel Rollout');
        expect(words(note() || document.createElement('i'))).not.toContain('ab wheel');
    });
    it('Not here: the other exercise is in, it’s remembered, and Undo takes both back', async () => {
        await draft();
        const other = words(note()).match(/there, do (.+) instead/)[1];
        tap('Not here');
        await says(`${other} is in for Ab Wheel Rollout`);
        expect(inDay()).toEqual(['Leg Press', other]);
        expect(gymNow().gearFinds).toEqual({ 'ab wheel': 'no' });
        await vi.waitFor(() => expect(saved('planDrafts/d1').days[0].exercises[1].name).toBe(other)); // the coach’s plan is kept as changed
        await h.toasts.at(-1)[3].onClick();
        await settle();
        expect(inDay()).toEqual(['Leg Press', 'Ab Wheel Rollout']);
        expect(gymNow().gearFinds).toEqual({});
    });
    it('already known not to be there: just the swap', async () => {
        await draft({ ...GYM, gearFinds: { 'ab wheel': 'no' } });
        expect(words(note())).toMatch(/^There’s no ab wheel at Main Street Gym .+ does the same job\. Change it$/);
        tap('Change it');
        await vi.waitFor(() => expect(inDay()).not.toContain('Ab Wheel Rollout'));
    });
    it('when it couldn’t be saved, it says so and nothing changes', async () => {
        await draft();
        h.store.delete('users/u1/locations/g1');
        tap('Not here');
        await says('Couldn\'t save that — try again');
        expect(inDay()).toContain('Ab Wheel Rollout');
    });
    it('no gym saved: it’s said, with only the swap to tap', async () => {
        h.store.set('users/u1/planDrafts/d1', { name: 'Two days', programId: null, order: ['a', 'rest'], days: [{ key: 'a', name: 'Core', exercises: [row('Ab Wheel Rollout')] }], answers: { days: 3, experience: 'years' }, why: '', gym: { level: 'full' } });
        ui.openPlanDraft('d1');
        await ready();
        expect(words(note())).toMatch(/^Is there an ab wheel at your gym\?/);
        expect(button('Found it')).toBeFalsy();
        tap('Not here');
        await vi.waitFor(() => expect(inDay()).not.toContain('Ab Wheel Rollout'));
    });
    it('a new plan has nothing in doubt, and one day says what’s worth looking for', async () => {
        h.AppState._cachedLocations = [{ ...GYM }];
        h.store.set('users/u1/locations/g1', { ...GYM });
        await open('plan');
        tap('4'); tap('Years');
        tap('Show my plan');
        [...document.querySelectorAll('#plan-cards button')].find(b => /^See/.test(b.textContent.trim())).click();
        const notes = [...document.querySelectorAll('#plan-start .gear-note')];
        expect(notes.length).toBe(1);
        const [, name, was] = words(notes[0]).match(/^Worth looking for: an? .+\. If Main Street Gym has one, try (.+) in place of (.+)\. Not here Found it$/);
        expect(inDay()).toContain(was);
        tap('Found it');
        await says(`${name} is in for ${was}`);
        expect(inDay()).toContain(name);
        expect(Object.values(gymNow().gearFinds)).toEqual(['yes']);
    });
    it('someone new isn’t sent looking', async () => {
        h.AppState._cachedLocations = [{ ...GYM }];
        await open('plan');
        tap('New');
        tap('Show my plan');
        [...document.querySelectorAll('#plan-cards button')].find(b => /^See/.test(b.textContent.trim())).click();
        expect(note()).toBe(null);
    });
    it('the swap list says which one is a guess', async () => {
        await draft(GYM, [{ key: 'a', name: 'Core', exercises: [row('Plank')] }]);
        document.querySelector('#plan-start .plan-day .row-card').click();
        const r = [...document.querySelectorAll('#plan-start-swap .row-card')].find(x => x.textContent.includes('Ab Wheel Rollout'));
        expect(words(r)).toContain('Needs an ab wheel, and we’re not sure there is one');
    });
});

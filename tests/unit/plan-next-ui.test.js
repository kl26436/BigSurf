// @vitest-environment jsdom
// The card that suggests another plan, and adding a focus. When to suggest is
// tested in plan-suggest.test.js; what a focus does in focus.test.js.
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

const ui = await import('../../js/core/ui/plan-next-ui.js');
const start = await import('../../js/core/ui/plan-start-ui.js');
const { clearPlanCache, loadPlan } = await import('../../js/core/features/plan.js');
const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
Element.prototype.scrollIntoView = () => {};
window.scrollTo = () => {};
Object.assign(globalThis.jsdom.window, ui, start);

const TODAY = '2027-01-06';
const push = { id: 'push', name: 'Push', exercises: ['Seated Chest Press', 'Cable Lateral Raise', 'Triceps Pushdown', 'Pec Deck'].map(n => ({ name: n, machine: n, sets: 3, reps: 10 })) };
const weekPlan = { days: { mon: 'push', wed: 'push' }, restDays: [] };
const plan = () => h.store.get('users/u1/plan/current');
const asked = { date: '2027-01-03', answer: null, code: 'fewer', message: 'You train about 3 days a week, and your plan has 5.', why: 'Every muscle, three times a week.', days: 3, programId: 'full-body', name: 'Full body', length: 7 };
const text = (el) => { const d = document.createElement('div'); d.innerHTML = el.innerHTML.replace(/<(?=[a-z/])/g, ' <'); return d.textContent.replace(/\s+/g, ' ').trim(); };
const tap = (label, root = document) => { const b = [...root.querySelectorAll('button')].find(x => x.textContent.replace(/\s+/g, ' ').trim() === label); if (!b) throw new Error(`no button "${label}" in ${text(root === document ? document.body : root)}`); b.click(); return b; };
const says = (msg) => vi.waitFor(() => expect(h.toasts.at(-1)?.[0]).toBe(msg), { timeout: 4000 });
const draw = (p, extra = {}) => { h.store.set('users/u1/plan/current', p); clearPlanCache(); document.getElementById('spot').innerHTML = ui.planNextHTML({ plan: p, weekPlan, workouts: h.log, today: TODAY, ...extra }); return document.getElementById('spot'); };

beforeEach(() => {
    vi.useFakeTimers({ now: new Date(`${TODAY}T15:00:00Z`), toFake: ['Date'] });
    document.body.innerHTML = '<div id="spot"></div>';
    h.store.clear(); h.toasts = []; h.set = []; h.went = [];
    h.log = [{ date: '2027-01-04', completedAt: 'x', templateId: 'push', workoutType: 'Push', exercises: {} }];
    Object.assign(h.AppState, { workoutPlans: [push], settings: { weeklyGoal: 5 }, exerciseDatabase: library, _weekPlan: weekPlan, _activeProgram: null, _cachedEquipment: [], _cachedLocations: [], currentWorkout: null, templates: null });
    clearPlanCache();
});
afterEach(() => vi.useRealTimers());

describe('the suggestion', () => {
    it('says why, what it is and what’s kept, with three ways to answer', () => {
        const el = draw({ suggestion: asked });
        expect(text(el)).toBe('Time for a change? You train about 3 days a week, and your plan has 5. Full body 7 days, then repeat Every muscle, three times a week. Your main lifts and their history carry over either way. See this plan Something else Keep my plan');
    });
    it('someone who has never been asked goes to the questions, not to a plan we guessed', async () => {
        const el = draw({ suggestion: { ...asked, ask: true, why: null, programId: null, name: null, length: null } });
        expect(text(el)).toBe('Time for a change? You train about 3 days a week, and your plan has 5. Answer a few quick questions and see three plans that suit you. Your main lifts and their history carry over either way. Find a plan that fits Keep my plan');
        tap('Find a plan that fits', el);
        await vi.waitFor(() => expect(text(document.getElementById('plan-start'))).toContain('Days you really get to the gym'), { timeout: 6000 });
    });
    it('nothing at all when there’s nothing to say', () => {
        expect(ui.planNextHTML({ plan: {}, weekPlan, workouts: h.log, today: TODAY })).toBe('');
        expect(ui.planNextHTML({ plan: null, weekPlan: null, workouts: [], today: TODAY })).toBe('');
    });
    it('“Keep my plan” is remembered whole, and redraws', async () => {
        const redraw = vi.fn();
        window.addEventListener('bigsurf:data-changed', redraw);
        tap('Keep my plan', draw({ name: 'Mine', suggestion: asked }));
        await says('Keeping your plan. We won’t ask again for eight weeks');
        expect(plan().suggestion).toMatchObject({ code: 'fewer', answer: 'kept', date: TODAY });
        expect(plan().name).toBe('Mine');
        expect(redraw).toHaveBeenCalled();
        window.removeEventListener('bigsurf:data-changed', redraw);
        expect(ui.planNextHTML({ plan: await loadPlan(), weekPlan, workouts: h.log, today: TODAY })).toBe('');
    });
    it('“See this plan” opens it day by day with the reason, and changes nothing yet', async () => {
        tap('See this plan', draw({ suggestion: asked }));
        await vi.waitFor(() => expect(text(document.getElementById('plan-start'))).toContain('Use this plan'), { timeout: 6000 });
        const sheet = document.getElementById('plan-start');
        expect(text(sheet)).toContain('Every muscle, three times a week.');
        expect(sheet.querySelectorAll('.order-day').length).toBeGreaterThan(2);
        expect(plan().programId).toBeUndefined();
        expect(plan().suggestion.answer).toBeNull();
    }, 10000);
    it('using it clears the suggestion and any focus, and sets the days as the weekly goal', async () => {
        tap('See this plan', draw({ suggestion: asked, focus: { muscles: ['calves'], from: '2027-01-01', until: '2027-02-12' } }));
        await vi.waitFor(() => expect(text(document.getElementById('plan-start'))).toContain('Use this plan'), { timeout: 6000 });
        tap('Use this plan', document.getElementById('plan-start'));
        await vi.waitFor(() => expect(plan().programId).toBe('full-body'), { timeout: 6000 });
        expect(plan()).toMatchObject({ suggestion: null, focus: null, startedOn: TODAY });
        expect(h.set).toContainEqual(['weeklyGoal', 3]);
    }, 15000);
    it('“Something else” shows other choices, without the one passed on', async () => {
        tap('Something else', draw({ suggestion: asked }));
        await vi.waitFor(() => expect(document.querySelector('#plan-start .field-label, #plan-start .hero-card')).toBeTruthy(), { timeout: 6000 });
        const words = text(document.getElementById('plan-start'));
        expect(words).not.toMatch(/Full body\b/);
        expect(words).toContain('See');
        expect(h.store.has('users/u1/plan/answers')).toBe(false);
    }, 10000);
    it('after the easy weeks it offers the old plan back', () => {
        const p = { programId: 'ease-back', startedOn: '2026-12-15', beforeId: 'before_1', suggestion: { ...asked, code: 'eased', goBack: 'before_1', programId: null, name: null, length: null, message: 'You’ve done 3 easier weeks.', why: 'Your old plan is still here, just as you left it.' } };
        expect(text(draw(p))).toBe('Ready for full training again? You’ve done 3 easier weeks. Your old plan is still here, just as you left it. Go back to my old plan Something else Keep my plan');
    });
    it('back after a month: an easier plan, and it doesn’t claim the main lifts are in it', () => {
        h.log = [{ date: '2026-11-20', completedAt: 'x', templateId: 'push', workoutType: 'Push', exercises: {} }];
        const words = text(draw({ name: 'Mine' }));
        expect(words).toContain('Welcome back It’s been 6 weeks since your last workout. Ease back in');
        expect(words).toContain('Your plan is kept, so you can go back to it after.');
        expect(words).not.toContain('main lifts');
    });
    it('a name can’t break the page', () => {
        expect(draw({ suggestion: { ...asked, message: '<img src=x>' } }).querySelector('img')).toBeNull();
    });
});

describe('a focus', () => {
    const open = async () => { ui.openFocusSheet(); await vi.waitFor(() => expect(document.getElementById('plan-focus')).toBeTruthy()); return document.getElementById('plan-focus'); };
    it('only muscles the plan can help, and nothing to save until one’s picked', async () => {
        const s = await open();
        const chip = (n) => [...s.querySelectorAll('.chip')].find(b => b.textContent.trim() === n);
        expect(chip('Shoulders').disabled).toBe(false);
        expect(chip('Calves').disabled).toBe(true);
        expect([...s.querySelectorAll('button')].find(b => b.textContent.trim() === 'Pick a muscle').disabled).toBe(true);
        chip('Shoulders').click();
        expect(chip('Shoulders').getAttribute('aria-pressed')).toBe('true');
        expect(text(s)).toContain('Push : one more set of Cable Lateral Raise, one fewer of Pec Deck');
        chip('Shoulders').click();
        expect(chip('Shoulders').getAttribute('aria-pressed')).toBe('false');
    });
    it('saves for six weeks, can be undone, and a new one replaces the old one whole', async () => {
        h.store.set('users/u1/plan/current', { name: 'Mine', focus: { muscles: ['chest', 'triceps'], from: '2026-11-01', until: '2026-12-13' } });
        const s = await open();
        tap('Shoulders', s);
        tap('Focus on shoulders', s);
        await says('Shoulders focus is on, from your next workout');
        expect(plan()).toMatchObject({ name: 'Mine', focus: { muscles: ['shoulders'], from: TODAY, until: '2027-02-17' } });
        h.toasts.at(-1)[3].onClick();
        await vi.waitFor(() => expect(plan().focus).toBeNull());
    });
    it('shows how long is left, and can be stopped and put back', async () => {
        const focus = { muscles: ['shoulders'], from: '2026-12-10', until: '2027-01-21' };
        const el = draw({ focus });
        expect(text(el)).toBe('Shoulders focus 3 weeks left Stop');
        tap('Stop', el);
        await says('Shoulders focus stopped');
        expect(plan().focus).toBeNull();
        h.toasts.at(-1)[3].onClick();
        await vi.waitFor(() => expect(plan().focus).toEqual(focus));
    });
});

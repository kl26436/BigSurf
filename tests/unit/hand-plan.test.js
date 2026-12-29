// @vitest-environment jsdom
// Building a plan by hand beside the running one: what a change does, that the
// running plan is never touched before "Use this plan", and the way back.

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const hp = await import('../../js/core/features/hand-plan.js');
const ui = await import('../../js/core/ui/hand-plan-ui.js');
const page = await import('../../js/core/ui/template-selection.js');
const { goBackToOldPlan } = await import('../../js/core/features/plan-use.js');
const { reflowWeek } = await import('../../js/core/features/week-plan.js');
const { buildBlockModel } = await import('../../js/core/features/block-view.js');
const { clearAllWorkoutsCache } = await import('../../js/core/data/data-manager.js');
const { clearPlanCache } = await import('../../js/core/features/plan.js');
const { closeSheet, sheetById } = await import('../../js/core/ui/sheet.js');

const ex = (name, extra = {}) => ({ name, machine: name, sets: 3, reps: 10, ...extra });
const push = { id: 'push', name: 'Push', category: 'push', isCustom: true, exercises: [ex('Barbell Bench Press', { role: 'primary', atGyms: [{ gym: 'Downtown', equipment: 'Rack' }] })] };
const pull = { id: 'pull', name: 'Pull', category: 'pull', isCustom: true, exercises: [ex('Lat Pulldown')] };
const week = { days: { mon: 'push', tue: null, wed: 'pull', thu: null, fri: 'push', sat: null, sun: null }, restDays: ['sun'], updatedAt: 'x' };
const order = { mode: 'order', order: ['push', 'pull', 'rest', 'push', 'pull', 'rest', 'push', 'rest'], skips: [], restedOn: null, place: { date: '2026-12-01', at: 'x', done: [], last: null }, updatedAt: 'x' };

describe('the draft', () => {
    it('copies a weekday plan, one copy per workout, and keeps everything on its rows', () => {
        const plan = hp.copyPlan(week, [push, pull], { name: 'Winter' });
        expect(plan).toMatchObject({ mode: 'week', from: 'copy', name: 'Winter, my version', days: ['w1', null, 'w2', null, 'w1', null, 'rest'] });
        expect(plan.workouts.w1.exercises).toEqual(push.exercises);
        plan.workouts.w1.exercises[0].atGyms[0].equipment = 'Other';
        expect(push.exercises[0].atGyms[0].equipment).toBe('Rack');
    });

    it('copies a plan in order at its full length, and only seven days fit a week', () => {
        const plan = hp.copyPlan(order, [push, pull]);
        expect(plan.days).toEqual(['w1', 'w2', 'rest', 'w1', 'w2', 'rest', 'w1', 'rest']);
        expect(hp.withMode(plan, 'week')).toBeNull();
        expect(hp.withMode(hp.removeDay(plan, 7), 'week').days).toHaveLength(7);
    });

    it('leaves the day open when its workout is gone, and says what is missing', () => {
        const plan = hp.copyPlan(week, [pull]);
        expect(plan.days).toEqual([null, null, 'w1', null, null, null, 'rest']);
        expect(hp.notReady(hp.emptyPlan())).toMatch(/on a day first/);
        expect(hp.notReady(hp.changeWorkout(plan, 'w1', { exercises: [] }))).toBe('Pull has no exercises yet.');
        expect(hp.notReady(plan)).toBe('');
    });
});

describe('days before a plan began', () => {
    const wed = new Date('2026-12-30T12:00:00');
    it('are not missed workouts, on Home or on the Plan page', () => {
        const plan = { days: { mon: 'push', tue: 'pull', fri: 'legs' }, restDays: [] };
        expect(reflowWeek(plan, new Set(), wed).effective.wed).toBe('push');
        expect(reflowWeek({ ...plan, daysFrom: '2026-12-30' }, new Set(), wed).effective).toMatchObject({ wed: null, thu: null, fri: 'legs' });
        const program = { startDate: '2026-12-28', weeks: 2, split: plan.days };
        const first = (p) => buildBlockModel({ program: p, templates: [push, pull], today: '2026-12-30' }).weeks[0].cells.map(c => c.day);
        expect(first(program)).toEqual(['mon', 'tue', 'fri']);
        expect(first({ ...program, daysFrom: '2026-12-30' })).toEqual(['fri']);
    });
});

describe('the page', () => {
    const U = 'users/u1/';
    const get = (p) => store.get(U + p);
    const $ = (s) => document.querySelector(s);
    const names = () => [...document.querySelectorAll('#hand-plan-content .own-day b')].map(b => b.textContent);
    const soon = (fn) => vi.waitFor(fn, { timeout: 4000 });
    let went;

    const setUp = (weekPlan) => {
        store.clear();
        for (const t of [push, pull]) store.set(`${U}workoutTemplates/${t.id}`, JSON.parse(JSON.stringify(t)));
        store.set(`${U}preferences/weekPlan`, weekPlan);
        store.set(`${U}programs/old`, { id: 'old', active: true, state: 'active', startDate: '2026-12-01', weeks: 8 });
        store.set(`${U}plan/current`, { name: 'Winter', cadence: { buildWeeks: 3, lighterWeek: true }, variety: 'lots', answers: { days: 3, goal: 'muscle' } });
        Object.assign(AppState, {
            currentUser: { uid: 'u1' }, settings: { weeklyGoal: 3 }, workouts: [], currentWorkout: null, _cachedEquipment: [], _templatesStale: false,
            exerciseDatabase: JSON.parse(readFileSync('data/exercises.json', 'utf8')),
            workoutPlans: JSON.parse(JSON.stringify([push, pull])), _weekPlan: weekPlan, _activeProgram: { id: 'old', active: true },
        });
        clearAllWorkoutsCache(); clearPlanCache(); page.clearSelectorCache();
    };
    const running = () => JSON.stringify(['preferences/weekPlan', 'plan/current', 'programs/old', 'workoutTemplates/push', 'workoutTemplates/pull'].map(get));

    beforeEach(() => {
        for (const id of ['hand-plan-start', 'hand-plan-day']) closeSheet(id, { immediate: true });
        $('.app-toast')?.remove();
        const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
        document.body.innerHTML = ['hand-plan-section', 'workout-editor-section'].map(id => html.getElementById(id).outerHTML).join('');
        window.scrollTo = () => {};
        went = [];
        window.navigateTo = (v) => {
            went.push(v);
            if (v === 'hand-plan') { $('#hand-plan-section').classList.remove('hidden'); ui.renderHandPlan(); }
            if (v === 'workout-editor') { $('#workout-editor-section').classList.remove('hidden'); page.renderActiveWorkoutEditor(); }
        };
        setUp(week);
    });

    it('asks how to start, then a workout on Monday leaves the running plan alone', async () => {
        const before = running();
        await ui.openHandPlan();
        expect(sheetById('hand-plan-start').el.textContent).toContain('Start from a copy of my plan');
        window.handPlanStart('empty');
        await soon(() => expect(names()).toEqual(Array(7).fill('Open')));
        expect(get('preferences/handPlan')).toBeUndefined(); // nothing in it yet
        ui.openHandPlanDay(0);
        window.handPlanCopy(0, 'pull');
        expect(names()[0]).toBe('Pull');
        await soon(() => expect(get('preferences/handPlan').days[0]).toBe('w1'));
        expect(running()).toBe(before);
        expect(await ui.unfinishedLine()).toBe('1 workout day so far');
    });

    it('changes a copied workout on the workout page without changing the real one', async () => {
        const before = running();
        await ui.openHandPlan();
        await window.handPlanStart('copy');
        await soon(() => expect(names()[0]).toBe('Push'));
        await window.handPlanOpen('w1');
        await soon(() => expect($('#workout-editor-content .te-row')).toBeTruthy());
        await page.removeTemplateExerciseInline('plan-draft', 0);
        await soon(() => expect(get('preferences/handPlan').workouts.w1.exercises).toEqual([]));
        expect(AppState.workoutPlans.find(t => t.id === 'push').exercises).toHaveLength(1);
        expect(store.has(`${U}workoutTemplates/plan-draft`)).toBe(false);
        expect(running()).toBe(before);
    });

    it('used, it is a weekday plan; going back returns the old one and leaves the new one to go on with', async () => {
        const before = JSON.parse(running());
        await ui.openHandPlan();
        await window.handPlanStart('copy');
        await soon(() => expect(names()[0]).toBe('Push'));
        window.handPlanSet(1, 'w2');
        await window.handPlanUse(null);
        const now = get('preferences/weekPlan');
        expect(now).toMatchObject({ mode: 'week', restDays: ['sun'], days: { mon: expect.stringMatching(/^plan_/), thu: null } });
        expect(now.days.mon).toBe(now.days.fri);
        expect(get('plan/current')).toMatchObject({ name: 'Winter, my version', variety: 'lots', answers: { days: 4, goal: 'muscle' } });
        const program = [...store.values()].find(v => v?.createdVia === 'by-hand' && v.weekTargets);
        expect(program).toMatchObject({ active: true, split: now.days });
        expect(program.order).toBeUndefined();
        expect(get('programs/old').active).toBe(false);
        expect(went.at(-1)).toBe('plan');
        expect(await ui.unfinishedLine()).toBe('');

        expect((await goBackToOldPlan(get('plan/current').beforeId)).ok).toBe(true);
        expect(get('preferences/weekPlan').days).toEqual(before[0].days);
        expect(get('plan/current')).toMatchObject({ name: 'Winter', variety: 'lots' });
        expect(get('programs/old').active).toBe(true);
        expect(get('workoutTemplates/push')).toMatchObject(push);
        expect(await ui.unfinishedLine()).toBe('4 workout days so far');
    });

    it('saved for later, the old plan keeps running and the new one can be carried on (Kevin, Dec 29: "hit save and that became my new plan")', async () => {
        const before = running();
        await ui.openHandPlan();
        await window.handPlanStart('copy');
        await soon(() => expect(names()[0]).toBe('Push'));
        expect($('.hand-plan__use').textContent).toBe('Switch to this plan now');
        window.handPlanSet(1, 'w2');
        await window.handPlanLater();
        expect(went.at(-1)).toBe('plan');
        expect(running()).toBe(before);
        expect(await ui.unfinishedLine()).toBe('4 workout days so far');
    });

    it('a plan in order stays in order, at any length', async () => {
        setUp(order);
        await ui.openHandPlan();
        await window.handPlanStart('copy');
        await soon(() => expect(names()).toHaveLength(8));
        window.handPlanMode('week');
        expect(names()).toHaveLength(8);
        expect($('.app-toast').textContent).toContain('A week has seven days');
        window.handPlanAddDay();
        await window.handPlanUse(null);
        expect(get('preferences/weekPlan')).toMatchObject({ mode: 'order' });
        expect(get('preferences/weekPlan').order).toHaveLength(9);
    });

    it('goes to their week instead when no plan is running', async () => {
        AppState._weekPlan = null;
        AppState._activeProgram = null;
        await ui.openHandPlan();
        expect(went).toEqual(['own-week']);
    });
});

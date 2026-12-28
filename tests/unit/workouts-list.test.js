// @vitest-environment jsdom
// The Workouts page: today's workout first, then the plan's others by day, then
// the rest. It named a different workout from Home after a missed day, and
// clearing the search gave back a different list.

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { workoutsList, comingLabel, lastSessionOf } = await import('../../js/core/features/workouts-list.js');
const { satisfiedDays, todayCard } = await import('../../js/core/features/week-plan.js');
const { startOrder, weekViewOf } = await import('../../js/core/features/plan-days.js');

// Monday, December 28, 2026.
const MON = '2026-12-28';
const T = (id, over = {}) => ({ id, name: id, isCustom: true, createdAt: '2026-12-01', exercises: [{ name: 'Leg Press', sets: 3 }], ...over });
const did = (id, date, over = {}) => ({ id: `${id}-${date}`, workoutType: id, templateId: id, date, completedAt: `${date}T18:00:00Z`, totalDuration: 3300, ...over });
const WEEK = { days: { mon: 'Push', tue: 'Legs', wed: null, thu: 'Pull', fri: null, sat: null, sun: null }, restDays: ['sun'] };
const ALL = ['Push', 'Legs', 'Pull', 'Arms', 'Hotel'].map(id => T(id));
const ids = (list) => ({
    today: list.today?.template.id ?? null,
    comingUp: list.comingUp.map(x => `${x.template.id} ${x.label}`),
    others: list.others.map(t => t.id),
});
const list = (over = {}) => workoutsList({ templates: ALL, workouts: [], weekPlan: WEEK, today: MON, ...over });

describe('with a weekday plan', () => {
    it('today, then the rest of the plan by day, then the others', () => {
        expect(ids(list())).toEqual({ today: 'Push', comingUp: ['Legs Tomorrow', 'Pull Thursday'], others: ['Arms', 'Hotel'] });
    });

    it('names the workout Home names, all week, with days missed and done', () => {
        const logs = [[], [did('Push', MON)], [did('Pull', '2026-12-29')], [did('Push', MON), did('Legs', '2026-12-30')]];
        for (const workouts of logs) {
            for (const today of [MON, '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']) {
                const seen = workouts.filter(w => w.date <= today);
                const home = todayCard(WEEK, satisfiedDays(WEEK, seen, ALL), new Date(`${today}T12:00:00`));
                // On an open day both fall back to habit, which these logs are too short for.
                if (home.kind === 'open') continue;
                expect(ids(list({ workouts: seen, today })).today, `${today} after ${seen.length}`).toBe(home.templateId || null);
            }
        }
    });

    it('a missed Monday shows on the open day it moved to', () => {
        expect(ids(list({ today: '2026-12-30', workouts: [did('Legs', '2026-12-29')] }))).toMatchObject({
            today: 'Push', comingUp: ['Pull Tomorrow', 'Legs Tuesday'],
        });
    });

    it('on Sunday with the week done, next week is coming up', () => {
        const workouts = [did('Push', MON), did('Legs', '2026-12-29'), did('Pull', '2026-12-31')];
        expect(ids(list({ today: '2027-01-03', workouts }))).toMatchObject({
            today: null, comingUp: ['Push Tomorrow', 'Legs Tuesday', 'Pull Thursday'],
        });
    });

    it('today\'s workout, done, comes back as next week\'s', () => {
        expect(ids(list({ workouts: [did('Push', MON)] }))).toMatchObject({
            today: null, comingUp: ['Legs Tomorrow', 'Pull Thursday', 'Push Next Monday'],
        });
    });

    it('passes over a deleted or archived workout', () => {
        expect(ids(list({ templates: [T('Push'), T('Legs', { archived: true })] })).comingUp).toEqual([]);
    });
});

it('a plan that runs in order gives each workout its next day, however long it is', () => {
    const order = ['Push', 'Pull', 'rest', 'Legs', 'rest', 'rest', 'rest', 'rest', 'Arms', 'rest'];
    const plan = startOrder(order, { today: MON, nowIso: `${MON}T00:00:00Z` });
    const weekPlan = weekViewOf(plan, { workouts: [], templates: ALL, today: MON });
    expect(ids(list({ weekPlan }))).toEqual({
        today: 'Push', comingUp: ['Pull Tomorrow', 'Legs Thursday', 'Arms Next Tuesday'], others: ['Hotel'],
    });
});

describe('without a plan', () => {
    it('offers the one done longest ago, as Home does', () => {
        const l = list({ weekPlan: null, workouts: [did('Push', '2026-12-26'), did('Legs', '2026-12-24'), did('Pull', '2026-12-25'), did('Arms', '2026-12-26'), did('Hotel', '2026-12-26')] });
        expect(l.today).toMatchObject({ template: { id: 'Legs' }, next: true });
        expect(l.comingUp).toEqual([]);
    });

    it('offers nothing more once you have trained, and nothing to someone brand new', () => {
        expect(list({ weekPlan: null, workouts: [did('Push', MON)] }).today).toBeNull();
        const starters = [T('A', { isDefault: true, isCustom: false, starterRank: 2 }), T('B', { isDefault: true, isCustom: false, starterRank: 1 })];
        const l = workoutsList({ templates: starters, workouts: [], weekPlan: null, today: MON });
        expect(l.today).toBeNull();
        expect(l.starters.map(t => t.id)).toEqual(['B', 'A']);
    });
});

it('every workout is on the page once', () => {
    const templates = [...ALL, T('Old', { createdAt: '2026-01-01' }), T('Gone', { archived: true }), T('Starter', { isDefault: true, isCustom: false })];
    for (const weekPlan of [WEEK, null, { days: { mon: 'Push', wed: 'Push', fri: 'Starter' }, restDays: [] }]) {
        const l = workoutsList({ templates, workouts: [did('Arms', '2026-12-20')], weekPlan, today: MON });
        const seen = [l.today?.template, ...l.comingUp.map(x => x.template), ...l.others, ...l.starters, ...l.older, ...l.archived].filter(Boolean).map(t => t.id);
        expect(seen.sort()).toEqual(templates.map(t => t.id).sort());
    }
});

it('labels', () => {
    expect(['2026-12-29', '2027-01-03', '2027-01-04', '2027-01-10', '2027-01-11'].map(d => comingLabel(d, MON)))
        .toEqual(['Tomorrow', 'Sunday', 'Next Monday', 'Next Sunday', 'Jan 11']);
    expect(lastSessionOf(T('Push'), [did('Push', '2026-12-01'), did('x', '2026-12-05', { templateId: 'Push' }), did('Push', '2026-12-09', { cancelledAt: 'x' })]).date).toBe('2026-12-05');
});

describe('the page', () => {
    let page;
    beforeEach(async () => {
        vi.useFakeTimers({ toFake: ['Date'], now: new Date(`${MON}T11:00:00`) });
        const { AppState } = await import('../../js/core/utils/app-state.js');
        const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
        document.body.innerHTML = html.getElementById('workout-selector').outerHTML;
        Object.assign(AppState, { currentUser: { uid: 'u1' }, settings: {}, savedData: {}, _cachedEquipment: [], _weekPlan: WEEK, _activeProgram: null, _templatesStale: false });
        store.clear();
        const templates = [...ALL, T('Gone', { archived: true })];
        for (const t of templates) store.set(`users/u1/workoutTemplates/${t.id}`, t);
        AppState.workoutPlans = templates;
        page = await import('../../js/core/ui/template-selection.js');
        page.showWorkoutSelector();
        await vi.waitFor(() => expect(document.querySelector('.ws-today')).not.toBeNull());
    });
    const text = () => document.getElementById('template-list').textContent.replace(/\s+/g, ' ');

    it('shows one Start, and a play button that says which saved workout it is', () => {
        expect(document.querySelectorAll('.ws-today .btn-primary')).toHaveLength(1);
        for (const b of document.querySelectorAll('[data-action="startTemplateRow"]')) expect(b.dataset.templateId).toBeTruthy();
    });

    it('closing search gives back the same page', () => {
        const before = text();
        page.toggleWorkoutSearch();
        page.searchWorkoutTemplates('pull');
        expect([...document.querySelectorAll('.template-row .row-card__title')].map(e => e.textContent)).toEqual(['Pull']);
        expect(text()).not.toContain('Quick start');
        page.searchWorkoutTemplates('');
        expect(text()).toBe(before);
        page.searchWorkoutTemplates('zzz');
        expect(text()).toContain('No workouts match');
        page.toggleWorkoutSearch();
        expect(text()).toBe(before);
        expect(document.getElementById('template-search-input').value).toBe('');
    });

    it('an archived match can only be restored', () => {
        page.searchWorkoutTemplates('gone');
        expect(document.querySelector('.archived-row__restore')).not.toBeNull();
        expect(document.querySelector('[data-action="startTemplateRow"]')).toBeNull();
        page.searchWorkoutTemplates('');
    });
});

// @vitest-environment jsdom
// "Your week": the page, a day's sheet, the day buttons on a workout, a
// ready-made one for a day, and "Do this every Monday?" after a workout.

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const own = await import('../../js/core/ui/own-week-ui.js');
const page = await import('../../js/core/ui/template-selection.js');
const { openWeekPlanSheet } = await import('../../js/core/ui/settings-ui.js');
const { askForDay, asksForDay } = await import('../../js/core/workout/completion-week.js');
const { clearAllWorkoutsCache } = await import('../../js/core/data/data-manager.js');
const { closeSheet, sheetById } = await import('../../js/core/ui/sheet.js');

const ex = (name, bodyPart) => ({ name, bodyPart, sets: 3, reps: 10 });
const saved = () => store.get('users/u1/preferences/weekPlan');
const $ = (sel) => document.querySelector(sel);
const rows = () => [...document.querySelectorAll('.own-day')].map(r => r.querySelector('b').textContent);
const button = (text, root = document) => [...root.querySelectorAll('button')].find(b => b.textContent.trim().startsWith(text));
const soon = (fn) => vi.waitFor(fn, { timeout: 4000 });
const toast = () => $('.app-toast');
let went;

beforeEach(async () => {
    closeSheet('own-day-sheet', { immediate: true });
    own.stopPicking();
    toast()?.remove();
    store.clear();
    const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
    document.body.innerHTML = ['own-week-section', 'workout-editor-section'].map(id => html.getElementById(id).outerHTML).join('');
    went = [];
    window.navigateTo = (v, opts) => { went.push([v, opts]); if (v === 'workout-editor') { $('#workout-editor-section').classList.remove('hidden'); page.renderActiveWorkoutEditor(); } };
    const templates = [
        { id: 'push', name: 'Push', isCustom: true, exercises: [ex('Barbell Bench Press', 'Chest')] },
        { id: 'pull', name: 'Pull', isCustom: true, exercises: [ex('Lat Pulldown', 'Back')] },
    ];
    for (const t of templates) store.set(`users/u1/workoutTemplates/${t.id}`, t);
    Object.assign(AppState, {
        currentUser: { uid: 'u1' }, settings: {}, savedData: {}, workouts: [], _cachedEquipment: [], _templatesStale: false, exerciseDatabase: JSON.parse(readFileSync('data/exercises.json', 'utf8')),
        workoutPlans: templates, _weekPlan: null, _activeProgram: null,
    });
    clearAllWorkoutsCache();
    page.clearSelectorCache();
});
const show = async () => { $('#own-week-section').classList.remove('hidden'); await own.renderOwnWeek(); };

describe('the page', () => {
    it('says when the workouts are different for a while, with the way back', async () => {
        const today = AppState.getTodayDateString();
        AppState.settings = { forNow: { why: 'trip', from: today, until: today, has: ['dumbbells'], days: [{ templateId: 'push', was: [], rows: [] }] } };
        await show();
        expect($('.plan-moved').textContent).toContain('Dumbbells only, through');
        const { endForNow } = await import('../../js/core/ui/for-now-ui.js');
        await endForNow('trip');
        await soon(() => expect($('.plan-moved')).toBeNull());
    });
    it('is seven days, saved as they are filled, with Undo', async () => {
        await show();
        expect(rows()).toEqual(Array(7).fill('Open'));
        window.openOwnDay('mon');
        window.ownDayUse('mon', 'push');
        expect(rows()[0]).toBe('Push');
        expect($('#own-week-sub').textContent).toBe('1 workout day, repeats every week');
        await soon(() => expect(saved().days.mon).toBe('push'));
        expect(toast().textContent).toContain('Push, every Monday');
        window.ownDaySet('sun', 'rest');
        button('Undo').click();
        await soon(() => expect(saved()).toMatchObject({ days: { mon: null }, restDays: ['sun'] }));
        expect(rows()[0]).toBe('Open');
    });

    it('keeps every tap when they come quickly', async () => {
        await show();
        window.ownDayUse('mon', 'push');
        window.ownDaySet('sun', 'rest');
        window.ownDayUse('wed', 'pull');
        await soon(() => expect(saved()).toMatchObject({ days: { mon: 'push', wed: 'pull' }, restDays: ['sun'] }));
        expect(rows()).toEqual(['Push', 'Open', 'Pull', 'Open', 'Open', 'Open', 'Rest']);
        expect(saved().byHand).toBeUndefined();
    });

    it('a day offers their own, a ready-made one, building it, and rest', async () => {
        await show();
        window.openOwnDay('tue');
        const text = [...sheetById('own-day-sheet').body.querySelectorAll('.order-choice__title')].map(e => e.textContent);
        expect(text.slice(-3)).toEqual(['Pick a ready-made workout', 'Build it myself', 'Rest day']);
        expect(text).toEqual(expect.arrayContaining(['Push', 'Pull']));
        window.ownWeekReady('tue', 'Legs');
        expect(own.pickingFor()).toMatchObject({ label: 'Tuesday', part: 'Legs', page: 'own-week' });
        expect(went.at(-1)[0]).toBe('ready-workouts');
    });

    it('is never for a plan the app runs or one in order', async () => {
        AppState._activeProgram = { id: 'p1' };
        AppState._weekPlan = { days: { mon: 'push' }, restDays: [] };
        await show();
        expect(went).toEqual([['plan', { replace: true }]]);
        expect(rows()).toEqual([]);
        went = [];
        await openWeekPlanSheet();
        expect(went).toEqual([]);
        expect($('#week-plan-sheet select')).not.toBeNull();
        closeSheet('week-plan-sheet', { immediate: true });
        AppState._activeProgram = null;
        AppState._weekPlan = { mode: 'order', order: ['push', 'rest', 'pull'] };
        expect(own.weekIsTheirs()).toBe(false);
        expect(asksForDay({ date: '2026-12-28' })).toBe(false);
    });

    it('opens from every old way into the week plan', async () => {
        // settings-ui goes through the real navigateTo.
        await openWeekPlanSheet();
        expect($('#own-week-section').classList.contains('hidden')).toBe(false);
        expect($('#week-plan-sheet')).toBeNull();
    });
});

describe('a workout', () => {
    const openOne = async (id) => { page.showWorkoutEditor(id); await soon(() => expect($('.we-days')).not.toBeNull()); };

    it('has its days on top, and says whose place it took', async () => {
        AppState._weekPlan = { days: { tue: 'pull' }, restDays: [] };
        await openOne('push');
        expect($('.we-days__line').textContent).toBe('Not on a day yet');
        $('.we-days [data-day="mon"]').click();
        await soon(() => expect($('.we-days__line').textContent).toBe('Every Monday'));
        $('.we-days [data-day="tue"]').click();
        await soon(() => expect($('.we-days__line').textContent).toBe('Every Monday and Tuesday'));
        expect(toast().textContent).toContain('Tuesday was Pull. Now it’s Push.');
        $('.we-days [data-day="mon"]').click();
        await soon(() => expect(saved().days).toMatchObject({ mon: null, tue: 'push' }));
    });

    it('a ready-made one goes on the day it was picked for', async () => {
        window.ownWeekReady('mon');
        page.showReadyWorkout({ id: 'chest', name: 'Chest', level: 'easy', gear: 'gym', levels: [], rowsAt: () => null, rows: [ex('Barbell Bench Press', 'Chest')] });
        await soon(() => expect(button('Put it on Monday')).toBeTruthy());
        expect(button('Start workout')).toBeUndefined();
        button('Put it on Monday').click();
        await soon(() => expect(went.at(-1)).toEqual(['own-week', { replace: true }]));
        await soon(() => expect(saved()?.days.mon).toMatch(/^workout_/));
        expect(store.get(`users/u1/workoutTemplates/${saved().days.mon}`).name).toBe('Easy chest');
    });

    it('built from picked exercises gets a name and an id of its own', async () => {
        const id = await page.saveNewWorkout([{ name: 'Lat Pulldown', bodyPart: 'Back' }], (r) => `Named ${r.length}`);
        expect(store.get(`users/u1/workoutTemplates/${id}`)).toMatchObject({ name: 'Named 1', category: 'pull', exercises: [{ name: 'Lat Pulldown', sets: 3, reps: 10 }] });
    });
});

describe('after a workout', () => {
    const el = () => document.getElementById('ask');
    const ask = (workout, how = {}) => { document.body.insertAdjacentHTML('beforeend', '<div id="ask"></div>'); askForDay(el(), workout, { name: 'Chest', save: async () => null, ...how }); };

    it('asks, saves it, and offers the way back', async () => {
        const save = vi.fn(async () => { AppState.workoutPlans.push({ id: 'chest', name: 'Chest', exercises: [ex('Barbell Bench Press', 'Chest')] }); return 'chest'; });
        ask({ date: '2026-12-28', templateId: null }, { save });
        expect(el().textContent).toContain('Do this every Monday?');
        button('Yes, every Monday', el()).click();
        await soon(() => expect(saved()?.days.mon).toBe('chest'));
        expect(save).toHaveBeenCalledWith({ name: 'Chest' });
        await soon(() => expect(el().textContent).toContain('Chest, every Monday.'));
        button('Undo', el()).click();
        await soon(() => expect(saved().days.mon).toBeNull());
    });

    it('says whose place it takes', () => {
        AppState._weekPlan = { days: { mon: 'pull' }, restDays: [] };
        ask({ date: '2026-12-28', templateId: 'push' });
        expect(el().textContent).toContain('It takes the place of Pull, which stays in your workouts.');
    });

    it('stays quiet when it has a day, after three times no, and for a one-off', () => {
        AppState._weekPlan = { days: { wed: 'push' }, restDays: [] };
        expect(asksForDay({ date: '2026-12-28', templateId: 'push' })).toBe(false);
        expect(asksForDay({ date: '2026-12-28', templateId: 'pull' })).toBe(true);
        AppState.workoutPlans[1].kind = 'oneOff';
        expect(asksForDay({ date: '2026-12-28', templateId: 'pull' })).toBe(false);
        AppState.settings = { freestyleSaveDismissals: 3 };
        expect(asksForDay({ date: '2026-12-28', templateId: null })).toBe(false);
    });

    it('nothing is put on a day when the workout wasn’t saved', async () => {
        ask({ date: '2026-12-28', templateId: null });
        button('Yes', el()).click();
        await soon(() => expect(button('Yes', el()).disabled).toBe(false));
        expect(saved()).toBeUndefined();
    });
});

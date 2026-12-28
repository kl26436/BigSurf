// @vitest-environment jsdom
// The report card page: one week in pictures, one idea with an Undo, and a way
// in from Home. It has to work with no saved card (most people never have one)
// and cope with an idea it doesn't know (the server can be newer than the app).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
    store: new Map(), data: {}, goals: [],
    makeWaitingChanges: vi.fn(), skipWaitingChanges: vi.fn(async () => true), updateSetting: null,
    AppState: { currentUser: { uid: 'u1' }, getTodayDateString: () => h.today, exerciseDatabase: [] }, today: '2027-01-11',
}));
h.updateSetting = vi.fn((k, v) => { h.AppState.settings[k] = v; });
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/features/goals.js', () => ({ loadGoalData: async () => h.data, loadGoals: async () => h.goals, loadEvents: async () => [] }));
vi.mock('../../js/core/features/plan-changes.js', () => ({ makeWaitingChanges: h.makeWaitingChanges, skipWaitingChanges: h.skipWaitingChanges, loadWeekChanges: async () => null }));
vi.mock('../../js/core/features/exercise-guides.js', () => ({ loadGuideIndex: async () => true, guideFor: (n) => (n === 'Mystery' ? null : { thumb: `https://pics.test/${encodeURIComponent(n)}.webp` }) }));
vi.mock('../../js/core/data/data-manager.js', () => ({ loadAllWorkouts: async () => h.data.workouts }));
vi.mock('../../js/core/ui/settings-ui.js', () => ({ updateSetting: h.updateSetting }));
vi.mock('../../js/core/ui/navigation.js', () => ({ navigateTo: vi.fn() }));
vi.mock('../../js/core/ui/ui-helpers.js', async (importOriginal) => ({ ...(await importOriginal()), showNotification: vi.fn() }));

const page = await import('../../js/core/ui/report-card-ui.js');
const { showNotification } = await import('../../js/core/ui/ui-helpers.js');

const KEY = '2027-01-04';
const workout = (date, lifts) => ({
    id: date, date, workoutType: 'Push', completedAt: `${date}T18:00:00Z`,
    exerciseNames: Object.fromEntries(Object.keys(lifts).map((k, i) => [`exercise_${i}`, k])),
    exercises: Object.fromEntries(Object.entries(lifts).map(([name, [weight, reps]], i) => [`exercise_${i}`, { name, sets: [{ weight, reps, originalUnit: 'lbs', type: 'working', completed: true }] }])),
});
const setNow = (iso) => { vi.setSystemTime(new Date(iso)); h.today = iso.slice(0, 10); h.data.today = h.today; };
const show = async (week = null) => { page.openReportCard(week); await page.renderReportCardPage(); return document.getElementById('reportcard-content'); };
const savedCard = (chosenOption, more = {}) => {
    h.store.set(`users/u1/reportCards/${KEY}`, { weekKey: KEY, builtAt: '2027-01-10T23:30:00Z', narrative: 'x', chosenOption, applied: null, card: { showedUp: { planned: 3 }, options: [chosenOption] }, ...more });
};
const saved = () => h.store.get(`users/u1/reportCards/${KEY}`);
const swap = { kind: 'swap', label: 'Rotate Pec Deck', payload: { templateId: 't1', index: 0, from: 'Pec Deck', to: 'Cable Fly', equipment: null, reason: 'stuck for 6 sessions; never used' } };
const waiting = { kind: 'week-changes', label: 'Change one exercise', payload: { week: '2027-01-11', swaps: [{ from: 'Pec Deck', to: 'Cable Fly', equipment: null, workout: 'Push', why: 'you’ve done it for 9 weeks' }] } };
const title = (el) => el.querySelector('#rc-idea .rc-card__title')?.textContent.trim();

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    document.body.innerHTML = '<div id="reportcard-content"></div>';
    h.store.clear();
    h.goals = [];
    h.AppState.settings = {};
    h.AppState._weekPlan = { days: { mon: 't1', wed: 't1', fri: 't1' }, updatedAt: '2026-12-01T00:00:00Z' };
    h.AppState._activeProgram = null;
    h.AppState.workoutPlans = [{ id: 't1', name: 'Push', exercises: [{ machine: 'Pec Deck', sets: 3, reps: 10 }, { machine: 'Squat' }] }];
    h.data = {
        templates: h.AppState.workoutPlans, measurements: [], dexa: [], unit: 'lbs',
        workouts: [workout('2026-12-21', { Squat: [95, 5] }), workout('2026-12-30', { Squat: [100, 5] }), workout('2027-01-04', { Squat: [110, 5], Mystery: [20, 10] }), workout('2027-01-06', { Squat: [105, 5] })],
    };
    setNow('2027-01-11T09:00:00');
    vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe('the week', () => {
    it('Monday shows the week that just ended, with no saved card needed', async () => {
        const el = await show();
        expect(el.querySelector('.rc-count').textContent.replace(/\s+/g, ' ')).toContain('2 of 3 workouts');
        expect(el.querySelectorAll('.rc-day--done')).toHaveLength(2);
        expect(el.querySelector('.rc-lift').textContent).toContain('Up 10 lb');
        expect(el.textContent).toContain('3 workouts to go, starting with Push today.');
        expect(el.textContent).not.toMatch(/undefined|NaN|null/);
        expect(h.store.size).toBe(0);
    });

    it('the arrows step through weeks with a workout and stop at both ends', async () => {
        const el = await show();
        const arrows = () => [...el.querySelectorAll('.rc-week button')];
        expect(arrows().map(b => b.disabled)).toEqual([false, true]);
        page.reportCardWeek('2026-12-21');
        await vi.waitFor(() => expect(el.textContent).toContain('Off to a good start'));
        expect(arrows().map(b => b.disabled)).toEqual([true, false]);
        // An old week isn't the place to plan the next one.
        expect(el.textContent).not.toContain('Next week');
        expect(el.querySelector('#rc-idea')).toBeNull();
    });

    it('someone who has just started sees their own week, not the empty one before it', async () => {
        h.data.workouts = [workout('2027-01-11', { Squat: [45, 8] })];
        h.AppState._weekPlan = null;
        const el = await show();
        expect(el.textContent).toContain('Off to a good start');
        expect(el.textContent).toContain('What you tried');
        expect(el.textContent).toContain('Make me a plan');
    });

    it('nobody has trained yet: says what will be here', async () => {
        h.data.workouts = [];
        expect((await show()).textContent).toContain('Your first week shows up here');
    });

    it('a goal shows where they are, and there’s no goal part without one', async () => {
        expect((await show()).textContent).not.toContain('Your goal');
        h.goals = [{ id: 'g', type: 'lift', status: 'active', key: { exercise: 'Squat' }, target: 150, unit: 'lbs', direction: 'up', baseline: { value: 100, date: '2026-12-21' } }];
        const el = await show();
        expect(el.textContent).toContain('Your goal');
        expect(el.querySelector('.rc-goal__now').textContent).toMatch(/^About \d+(\.\d)? lb for one rep$/);
    });
});

describe('the idea for next week', () => {
    it('a swap: one tap, the workout changes, the answer is saved, and Undo puts it back', async () => {
        savedCard(swap);
        const el = await show();
        expect(title(el)).toBe('Swap Pec Deck for Cable Fly?');
        expect(el.textContent).toContain('It hasn’t gone up in 6 workouts');
        await page.reportCardApply();
        expect(h.AppState.workoutPlans[0].exercises[0].machine).toBe('Cable Fly');
        expect(title(el)).toBe('Cable Fly is in');
        expect(saved().applied.kind).toBe('swap');
        await page.reportCardUndo();
        expect(h.AppState.workoutPlans[0].exercises[0]).toEqual({ machine: 'Pec Deck', sets: 3, reps: 10 });
        expect(saved().applied).toBeNull();
        expect(title(el)).toBe('Swap Pec Deck for Cable Fly?');
    });

    it('Undo keeps an edit made to the rest of the workout since', async () => {
        savedCard(swap);
        await show();
        await page.reportCardApply();
        h.AppState.workoutPlans[0].exercises = [...h.AppState.workoutPlans[0].exercises, { machine: 'Curl' }];
        await page.reportCardUndo();
        expect(h.AppState.workoutPlans[0].exercises.map(e => e.machine)).toEqual(['Pec Deck', 'Squat', 'Curl']);
    });

    it('a swap whose exercise is already gone isn’t offered', async () => {
        savedCard(swap);
        h.AppState.workoutPlans[0].exercises[0] = { machine: 'Dips' };
        expect((await show()).textContent).not.toContain('Cable Fly');
    });

    it('an answer is still there next time, without the buttons', async () => {
        savedCard(swap, { applied: { kind: 'stay', at: 'x' } });
        const el = await show();
        expect(title(el)).toBe('Pec Deck stays');
        expect(el.querySelector('#rc-idea button')).toBeNull();
    });

    it('“keep going” from the coach is no idea at all, answered or not', async () => {
        savedCard({ kind: 'stay', label: 'Keep going as planned' });
        expect((await show()).querySelector('#rc-idea').textContent.trim()).toBe('');
        savedCard({ kind: 'stay', label: 'Keep going as planned' }, { applied: { kind: 'stay' } });
        expect((await show()).querySelector('#rc-idea').textContent.trim()).toBe('');
    });

    it('a lighter week goes in the settings, and Undo restores what was there', async () => {
        const mine = { from: '2026-11-02', weeks: 1, label: 'Mine' };
        h.AppState.settings.weekOverride = mine;
        savedCard({ kind: 'lighter-week', label: 'Make next week lighter', payload: { from: '2027-01-11', weeks: 1, weightPct: -10, label: 'Lighter week', reason: 'readiness has been low' } });
        const el = await show();
        expect(el.textContent).toContain('run down before your workouts lately. About 10% less weight');
        await page.reportCardApply();
        expect(h.AppState.settings.weekOverride).toMatchObject({ from: '2027-01-11', weightPct: -10, setBy: 'report-card' });
        await page.reportCardUndo();
        expect(h.AppState.settings.weekOverride).toEqual(mine);
    });

    it('waiting changes: yes makes them', async () => {
        savedCard(waiting);
        const el = await show();
        expect(el.textContent).toContain('You’ve done it for 9 weeks.');
        h.makeWaitingChanges.mockResolvedValue({ made: 1, missed: 0 });
        await page.reportCardApply();
        expect(h.makeWaitingChanges).toHaveBeenCalledWith('2027-01-11', waiting.payload.swaps);
        expect(title(el)).toBe('Cable Fly is in');
    });

    it('waiting changes: no is no on the Plan page too', async () => {
        savedCard(waiting);
        const el = await show();
        await page.reportCardKeep();
        expect(h.skipWaitingChanges).toHaveBeenCalledWith('2027-01-11');
        expect(title(el)).toBe('Pec Deck stays');
        expect(saved().applied.kind).toBe('stay');
    });

    it('nothing left to change: says why and doesn’t claim it was done', async () => {
        savedCard(waiting);
        const el = await show();
        h.makeWaitingChanges.mockResolvedValue({ made: 0, missed: 0 });
        await page.reportCardApply();
        expect(showNotification.mock.calls[0][0]).toContain('already taken care of');
        expect(title(el)).toBe('Swap Pec Deck for Cable Fly?');
        expect(saved().applied).toBeNull();
    });

    it('an idea this version doesn’t know shows its label and no button', async () => {
        savedCard({ kind: 'something-new', label: 'Try something new' });
        const el = await show();
        expect(title(el)).toBe('Try something new');
        expect(el.querySelector('#rc-idea button')).toBeNull();
    });

    it('answering with no saved card writes a whole one, because the coach reads it', async () => {
        h.data.workouts = ['2026-12-07', '2026-12-10', '2026-12-14', '2026-12-17', '2026-12-21', '2026-12-24', '2026-12-28', '2026-12-31', '2027-01-04', '2027-01-07']
            .map(d => workout(d, { Squat: [100, 5], 'Pec Deck': [90, 10] }));
        h.AppState.workoutPlans[0].exercises = [{ machine: 'Squat', sets: 3, reps: 5 }, { machine: 'Curl' }, { machine: 'Row' }, { machine: 'Pec Deck', sets: 3, reps: 10 }];
        const lib = [{ name: 'Pec Deck', machine: 'Pec Deck', bodyPart: 'Chest', movementPattern: 'chest-fly' }, { name: 'Cable Chest Fly', machine: 'Cable Chest Fly', bodyPart: 'Chest', movementPattern: 'chest-fly' }];
        h.AppState.exerciseDatabase = lib;
        h.AppState._cachedEquipment = [{ id: 'e1', name: 'Cable station', exerciseTypes: ['Cable Chest Fly'], locations: [] }];
        const el = await show();
        expect(title(el)).toBeTruthy();
        await page.reportCardKeep();
        expect(saved()).toMatchObject({ weekKey: KEY, applied: { kind: 'stay' }, card: { weekKey: KEY } });
        expect(saved().createdAt && saved().builtAt && saved().narrative).toBeTruthy();
    });
});

describe('changes already made', () => {
    it('are listed with their reason and a way to undo them', async () => {
        savedCard(waiting);
        const doc = saved();
        doc.card.changes = { done: [{ from: 'Pec Deck', to: 'Cable Fly', equipment: null, workout: 'Push', why: 'you’ve done it for 9 weeks' }] };
        const el = await show();
        expect(el.textContent).toContain('One new exercise');
        expect(el.textContent).toContain('Cable Fly, in for Pec Deck. You’ve done it for 9 weeks.');
        expect(el.querySelector('[onclick="openStays()"]')).toBeTruthy();
    });
});

describe('Home', () => {
    it('Monday: the pictures until it’s opened, then a row', async () => {
        const first = await page.reportCardEntryHTML();
        expect(first.fresh).toContain('Your report card');
        expect(first.fresh).toContain('2 of 3 workouts');
        expect(first.seen).toBe('');
        await show();
        await vi.waitFor(() => expect(h.AppState.settings.reportCardSeen).toBe(KEY));
        const after = await page.reportCardEntryHTML();
        expect(after.fresh).toBe('');
        expect(after.seen).toContain('row-card');
    });

    it('looking at an older week doesn’t count as opening this one', async () => {
        await show('2026-12-21');
        expect(h.updateSetting).not.toHaveBeenCalled();
    });

    it('Sunday: once the day’s workout is done, or from the evening', async () => {
        setNow('2027-01-10T10:00:00');
        expect((await page.reportCardEntryHTML()).fresh).toBe('');
        setNow('2027-01-10T18:00:00');
        expect((await page.reportCardEntryHTML()).fresh).not.toBe('');
        setNow('2027-01-10T10:00:00');
        h.data.workouts.push(workout('2027-01-10', { Squat: [100, 5] }));
        expect((await page.reportCardEntryHTML()).fresh).not.toBe('');
    });

    it('not midweek, and not for a week without a workout', async () => {
        setNow('2027-01-13T09:00:00');
        expect(await page.reportCardEntryHTML()).toEqual({ fresh: '', seen: '' });
        setNow('2027-01-18T09:00:00');
        expect(await page.reportCardEntryHTML()).toEqual({ fresh: '', seen: '' });
    });
});

it('the Sunday message switch also saves whose Sunday it is', async () => {
    await page.reportCardRemind(true);
    expect(h.AppState.settings.reportCard).toBe(true);
    expect(h.AppState.settings.timeZone).toBeTruthy();
});

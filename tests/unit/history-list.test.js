// @vitest-environment jsdom
// History (Dec 2026): green days you can tap, the list by week with one picture
// per type of workout, and no fist or hand icons.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(new Map());
});

const { getWorkoutHistory } = await import('../../js/core/workout/workout-history.js');
const { workoutCategory } = await import('../../js/core/utils/workout-helpers.js');
await import('../../js/core/ui/workout-history-ui.js');

const done = (id, date = '2026-01-05', over = {}) => ({
    id, docId: id, workoutType: id, date, completedAt: `${date}T13:00:00.000Z`, totalDuration: 3540,
    exercises: { exercise_0: { name: 'Bench Press', sets: [{ reps: 10, weight: 100 }] } }, ...over,
});

let history;
const show = async (...workouts) => {
    history.currentHistory = workouts;
    await history.loadCalendarWorkouts();
    history.updateCalendarDisplay();
};
const day = (n) => [...document.querySelectorAll('.cal-day')].find((d) => d.textContent === String(n));
const rows = () => [...document.querySelectorAll('.history-workout')];

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 14, 12));
    document.body.innerHTML = '<div id="currentMonth"></div><div id="calendar-grid"></div><div id="history-log-check"></div><div id="recent-workouts-list"></div>';
    history = getWorkoutHistory({ workoutPlans: [{ id: 'back', name: 'Back and shoulders', category: 'pull' }], currentUser: { uid: 'u1' } });
    window.workoutHistory = history;
});
afterEach(() => vi.useRealTimers());

describe('a workout has one category', () => {
    it('the saved one wins over the name, then the saved workout it came from, then the name', () => {
        expect(workoutCategory({ workoutType: 'Chest and tris', category: 'Pull' })).toBe('pull');
        expect(workoutCategory({ workoutType: 'Back and shoulders' }, { category: 'pull' })).toBe('pull');
        expect(workoutCategory({ workoutType: 'Glutes', category: 'other' })).toBe('legs');
        expect(workoutCategory(null)).toBe('other');
    });
});

describe('cardio from Apple Health', () => {
    const at = (d, h, m = 0) => new Date(2026, 0, d, h, m).getTime();
    const walk = (id, d, h) => ({ id, kind: 'outdoorWalk', startsAt: at(d, h), endsAt: at(d, h, 30), minutes: 30, meters: 2414, average: 104, watch: true, from: 'Watch' });
    it('is one line a day with a dot, and not a workout', async () => {
        history.cardio = [walk('a', 5, 7), walk('b', 5, 18), walk('c', 12, 7)];
        await show(done('Push'));
        expect(rows().map((r) => r.querySelector('.row-card__title').textContent)).toEqual(['Outdoor walk', '2 outdoor walks', 'Push']);
        expect(rows()[1].querySelector('.row-card__subtitle').textContent).toBe('Monday 5, 1 h, 3.0 mi');
        expect(document.querySelectorAll('.cal-day__cardio').length).toBe(2);
        expect(day(12).className).toBe('cal-day');
        expect(document.getElementById('currentMonth').textContent).toMatch(/1 workout, 2 days with cardio/);
        expect(document.querySelector('.history-week__cardio').textContent).toBe('30 min cardio');
    });
    it('opens each walk on its own, and a day with only cardio can still get a workout', async () => {
        history.cardio = [walk('a', 5, 7), walk('b', 5, 18)];
        await show();
        window.openHistoryDay('2026-01-05');
        const sheet = document.getElementById('cardio-sheet');
        expect(sheet.querySelectorAll('.cardio-part').length).toBe(2);
        expect(sheet.textContent).toContain('From your Apple Watch.');
        window.showAddManualWorkoutModal = vi.fn();
        expect([...sheet.querySelectorAll('button')].find((b) => b.textContent === 'Add a workout').getAttribute('onclick')).toBe("addWorkoutToDay('2026-01-05')");
        window.addWorkoutToDay('2026-01-05');
        expect(window.showAddManualWorkoutModal).toHaveBeenCalledWith('2026-01-05');
    });
});

describe('the calendar', () => {
    it('marks the days you trained and counts them', async () => {
        await show(done('Push'), done('Pull', '2026-01-07'), done('Legs', '2025-12-30'));
        expect(document.querySelectorAll('.cal-day').length).toBe(31);
        expect([...document.querySelectorAll('.cal-day.is-done')].map((d) => d.textContent)).toEqual(['5', '7']);
        expect(document.getElementById('currentMonth').textContent).toMatch(/January 2026\s*2 workouts/);
        expect(day(5).getAttribute('aria-label')).toBe('Monday, January 5, Push');
        expect(day(14).classList.contains('is-today')).toBe(true);
    });

    it('a workout that was not finished is not a green day', async () => {
        await show(done('Push', '2026-01-05', { completedAt: null }));
        expect(day(5).className).toBe('cal-day is-open');
    });

    it('a day opens its workout, an empty one adds one, and a day to come does nothing', async () => {
        await show(done('Push'));
        const open = vi.spyOn(history, 'showFixedWorkoutModal').mockImplementation(() => {});
        window.showAddManualWorkoutModal = vi.fn();
        window.openHistoryDay('2026-01-05');
        expect(open).toHaveBeenCalledWith(expect.objectContaining({ id: 'Push' }));
        window.openHistoryDay('2026-01-06');
        expect(window.showAddManualWorkoutModal).toHaveBeenCalledWith('2026-01-06');
        expect(day(20).disabled).toBe(true);
    });

    it('goes back a month from the 31st without skipping one, and reads nothing', async () => {
        await show(done('Push', '2025-11-05'));
        const load = vi.spyOn(history, 'loadHistory');
        history.currentCalendarDate = new Date(2025, 11, 31);
        await history.changeMonth(-1);
        expect(document.getElementById('currentMonth').textContent).toMatch(/November 2025\s*1 workout$/m);
        expect(load).not.toHaveBeenCalled();
    });
});

describe('the list', () => {
    it('is by week, and this month reaches into the last one', async () => {
        await show(done('A', '2026-01-13'), done('B', '2026-01-05'), done('C', '2025-12-29'), done('D', '2025-11-05'));
        expect([...document.querySelectorAll('.history-week')].map((h) => h.textContent)).toEqual(['This week', 'Last week', 'December 29 to January 4']);
        expect(rows().length).toBe(3);
        window.showEarlierHistory();
        window.showEarlierHistory();
        expect(rows().length).toBe(4);
        expect(document.getElementById('recent-workouts-list').textContent).not.toMatch(/Show earlier/);
    });

    it('says the day and how long, or that it was not finished', async () => {
        const said = async (over) => { await show(done('Leg Day', '2026-01-05', over)); return rows()[0].querySelector('.row-card__subtitle').textContent; };
        expect(await said({})).toBe('Monday 5, 59 min');
        expect(await said({ cancelledAt: '2026-01-05T13:00:00.000Z' })).toBe('Monday 5, Cancelled');
        expect(await said({ completedAt: null })).toBe('Monday 5, Not finished');
    });

    it('has a picture per row and no hand or fist', async () => {
        await show(done('Push'));
        expect(rows()[0].querySelector('.workout-pic')).not.toBeNull();
        expect(document.body.innerHTML).not.toMatch(/fa-hand/);
    });

    it('offers to check the log only when something looks off', async () => {
        await show(done('Push'));
        expect(document.getElementById('history-log-check').innerHTML).toBe('');
        history.logTitle = '2 weights look off';
        history.renderLogCheck();
        expect(document.querySelector('[onclick="openLogCheck()"]').textContent).toMatch(/2 weights look off/);
    });
});

describe('a workout found outside the month on screen', () => {
    it('can still be done again', async () => {
        await show(done('Push', '2025-10-05'));
        expect(history.getWorkoutDetails('Push')).toMatchObject({ name: 'Push', status: 'completed' });
        expect(history.getWorkoutDetails('nope')).toBeNull();
    });
});

it('keeps what is on screen when the read comes back empty', async () => {
    const state = { currentUser: { uid: 'u1' }, workouts: [done('Push')], workoutPlans: [] };
    history = getWorkoutHistory(state);
    await history.initializeCalendar();
    expect(history.currentHistory.map((w) => w.id)).toEqual(['Push']);
});

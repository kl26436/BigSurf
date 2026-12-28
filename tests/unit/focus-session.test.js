// A focus when a workout starts: a set more on the chosen muscle and one
// fewer at the end, on top of the week's own change, however it's started.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ plan: null, wait: 0, toasts: [], log: [] }));
vi.mock('../../js/core/data/data-manager.js', () => ({ debouncedSaveWorkoutData: vi.fn(), loadAllWorkouts: vi.fn(async () => h.log) }));
vi.mock('../../js/core/ui/ui-helpers.js', () => ({ showNotification: (...a) => h.toasts.push(a[0]), escapeHtml: s => s, convertWeight: w => w }));
vi.mock('../../js/core/workout/workout-core.js', () => ({ renderActiveWorkout: vi.fn() }));
vi.mock('../../js/core/features/plan.js', () => ({ loadPlanSummary: async () => { if (h.wait) await new Promise(r => setTimeout(r, h.wait)); return { plan: h.plan }; } }));
vi.stubGlobal('window', {});

import { applyProgramWeekAndStart, applyPlanWeekToNewSession } from '../../js/core/features/program-session.js';
import { AppState } from '../../js/core/utils/app-state.js';

const TODAY = '2026-09-29'; // week 2
const program = {
    id: 'p2', name: 'Mine', weeks: 6, startDate: '2026-09-21', trustLevel: 'propose',
    weekTargets: [{ week: 2, label: 'accumulate', setDelta: 1 }], split: {},
};
const NAMES = ['Seated Chest Press', 'Cable Lateral Raise', 'Triceps Pushdown', 'Pec Deck'];
const focus = { muscles: ['shoulders'], from: '2026-09-28', until: '2026-11-09' };

function start({ intent = { mode: 'normal', source: 'none' }, templateId = 'push' } = {}) {
    AppState.currentWorkout = { exercises: NAMES.map(n => ({ machine: n, sets: 3, reps: 10, weight: 50 })) };
    AppState.savedData = {
        date: TODAY, templateId, sessionIntent: intent,
        exercises: Object.fromEntries(NAMES.map((n, i) => [`exercise_${i}`, { sets: [1, 2, 3].map(() => ({ weight: 50, reps: 10, completed: false, originalUnit: 'lbs' })) }])),
    };
    return true;
}
const sets = () => AppState.currentWorkout.exercises.map(e => e.sets);
const rows = () => NAMES.map((n, i) => AppState.savedData.exercises[`exercise_${i}`].sets.length);

beforeEach(() => {
    h.toasts = []; h.log = []; h.wait = 0;
    h.plan = { focus };
    AppState.getTodayDateString = () => TODAY;
    AppState._activeProgram = null;
    AppState._weekPlan = { days: { tue: 'push' }, restDays: [] };
    AppState.workoutPlans = [{ id: 'push', name: 'Push', exercises: [] }];
    window.startWorkout = async () => start();
});

describe('a focus when a workout starts', () => {
    it('one more on the muscle, one fewer at the end, the same number altogether, and says so', async () => {
        start();
        expect(await applyPlanWeekToNewSession()).toBe(true);
        expect(sets()).toEqual([3, 4, 3, 2]);
        expect(rows()).toEqual([3, 4, 3, 2]);
        expect(h.toasts).toEqual(['Shoulders focus: one more set of Cable Lateral Raise']);
        expect(AppState.savedData.focus).toEqual(['shoulders']);
    });
    it('is the same from Home as from the Workouts page', async () => {
        await applyProgramWeekAndStart('Push');
        expect(sets()).toEqual([3, 4, 3, 2]);
        expect(h.toasts).toHaveLength(1);
    });
    it('goes on top of the week’s own extra set, with one message for both', async () => {
        AppState._activeProgram = program;
        const intent = { mode: 'build', setDelta: 1, source: 'program' };
        start({ intent });
        await applyPlanWeekToNewSession();
        const fromList = sets();
        expect(fromList).toEqual([4, 5, 4, 3]);
        expect(AppState.currentWorkout.exercises.map(e => e._weekSetDelta)).toEqual([1, 2, 1, 0]);
        expect(h.toasts).toHaveLength(1);
        expect(h.toasts[0]).toContain('. Shoulders focus: one more set of Cable Lateral Raise');
        window.startWorkout = async () => start({ intent });
        await applyProgramWeekAndStart('Push');
        expect(sets()).toEqual(fromList);
    });
    it('leaves a lighter week, a finished focus, a paused plan and other workouts alone', async () => {
        const same = async (o) => { start(o); expect(await applyPlanWeekToNewSession()).toBe(false); expect(sets()).toEqual([3, 3, 3, 3]); };
        await same({ intent: { mode: 'deload', source: 'manual' } });
        await same({ templateId: 'something-else' });
        h.plan = { focus: { ...focus, until: TODAY } }; await same();
        h.plan = { focus, paused: true }; await same();
        h.plan = { focus: null }; await same();
        h.plan = null; await same();
        expect(h.toasts).toEqual([]);
    });
    it('a slow connection doesn’t hold up the start', async () => {
        h.wait = 4000;
        start();
        const t = Date.now();
        expect(await applyPlanWeekToNewSession()).toBe(false);
        expect(Date.now() - t).toBeLessThan(2500);
        expect(sets()).toEqual([3, 3, 3, 3]);
    });
    it('never takes away a set that’s been done', async () => {
        start();
        AppState.savedData.exercises.exercise_3.sets.forEach(s => { s.completed = true; });
        await applyPlanWeekToNewSession();
        expect(rows()[3]).toBe(3);
    });
});

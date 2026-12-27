// AP-7 — the dashboard hero's program start must not scale a deload twice.
// Autofill already seeds the week's −35% from savedData.sessionIntent; the
// hero's applyAdjustmentToCurrentSession keeps the set delta / reps / RPE but
// skips its own weight scaling. Real program-session.js; edges mocked.

import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../js/core/data/data-manager.js', () => ({
    debouncedSaveWorkoutData: vi.fn(),
    loadAllWorkouts: vi.fn(async () => []),
}));
vi.mock('../../js/core/ui/ui-helpers.js', () => ({
    showNotification: vi.fn(),
    escapeHtml: (s) => s,
    convertWeight: (w) => w,
}));
vi.mock('../../js/core/workout/workout-core.js', () => ({
    renderActiveWorkout: vi.fn(),
}));

// program-session self-wires handlers onto window and the start path calls
// window.startWorkout — a bare object is all the node env needs.
vi.stubGlobal('window', {});

import { applyProgramWeekAndStart, applyPlanWeekToNewSession } from '../../js/core/features/program-session.js';
import { AppState } from '../../js/core/utils/app-state.js';

const program = {
    id: 'program_1', name: 'Fall block', weeks: 6, startDate: '2026-09-21', trustLevel: 'propose',
    weekTargets: [{ week: 6, label: 'Deload', weightPct: -35, repRange: [12, 15] }],
    split: {},
};

function fakeStart(intent) {
    return async () => {
        AppState.currentWorkout = { exercises: [{ machine: 'Bench Press', sets: 2, reps: 10, weight: 0 }] };
        AppState.savedData = {
            date: '2026-10-26',
            sessionIntent: intent,
            exercises: { exercise_0: { sets: [
                { weight: 125, reps: 12, completed: false, originalUnit: 'lbs', _adjusted: 'deload' },
                { weight: 125, reps: 12, completed: false, originalUnit: 'lbs', _adjusted: 'deload' },
            ] } },
        };
        return true; // a new session started (startWorkout's contract)
    };
}

beforeEach(() => {
    AppState.globalUnit = 'lbs';
    AppState.settings = { plateLbs: [45, 25, 10, 5] };
    AppState.getTodayDateString = () => '2026-10-26';
    AppState._activeProgram = program;
});

describe('hero start in a deload week', () => {
    it('does not re-scale rows the seeder already deloaded', async () => {
        window.startWorkout = fakeStart({ mode: 'deload', weightPct: -35, repRange: [12, 15], source: 'program' });
        await applyProgramWeekAndStart('Push');
        const rows = AppState.savedData.exercises.exercise_0.sets;
        expect(rows.map(r => r.weight)).toEqual([125, 125]);
        expect(AppState.savedData.sessionLabel).toBe('Lighter week');
    });

    it('still scales when the session has no deload intent (legacy path)', async () => {
        window.startWorkout = fakeStart(null);
        await applyProgramWeekAndStart('Push');
        const rows = AppState.savedData.exercises.exercise_0.sets;
        expect(rows[0].weight).toBeLessThan(125);
    });
});

// Dec 2026 (open issues, bug 2): a plan week's extra or fewer sets, rep range
// and effort target only landed when the workout was started from Home. Every
// other start (Workouts tab, Plan page, history repeat) stamped the week's
// intent but never applied its levers. startWorkoutNow now applies them via
// applyPlanWeekToNewSession; Home and the coach pass { planWeek: false }
// because they apply their own.
describe('plan week from any start path', () => {
    const buildProgram = {
        id: 'program_2', name: 'Shaped block', weeks: 6, startDate: '2026-09-21', trustLevel: 'propose',
        weekTargets: [{ week: 2, label: 'accumulate', setDelta: 1, repRange: [8, 10] }],
    };
    const TODAY = '2026-09-29'; // week 2

    function freshSession(intent) {
        AppState.currentWorkout = { exercises: [{ machine: 'Leg Press', sets: 3, reps: 12, weight: 200 }] };
        AppState.savedData = {
            date: TODAY,
            sessionIntent: intent,
            exercises: { exercise_0: { sets: [1, 2, 3].map(() => ({ weight: 200, reps: 12, completed: false, originalUnit: 'lbs' })) } },
        };
    }

    beforeEach(() => {
        AppState.getTodayDateString = () => TODAY;
        AppState._activeProgram = buildProgram;
    });

    it('adds the week\'s set and clamps reps once', async () => {
        freshSession({ mode: 'build', setDelta: 1, repRange: [8, 10], source: 'program' });
        const applied = await applyPlanWeekToNewSession();
        expect(applied).toBe(true);
        const ex = AppState.currentWorkout.exercises[0];
        expect(ex.sets).toBe(4);
        expect(ex._weekSetDelta).toBe(1);
        const rows = AppState.savedData.exercises.exercise_0.sets;
        expect(rows).toHaveLength(4);
        expect(rows.every(r => r.reps === 10)).toBe(true);
        expect(AppState.savedData.basedOn).toBe('program_2');
        // A second call (resume, double tap) never adds another set.
        await applyPlanWeekToNewSession();
        expect(ex.sets).toBe(4);
        expect(rows).toHaveLength(4);
    });

    it('does nothing when the week override, not the plan, decides the session', async () => {
        freshSession({ mode: 'build', setDelta: 2, source: 'manual' });
        expect(await applyPlanWeekToNewSession()).toBe(false);
        expect(AppState.currentWorkout.exercises[0].sets).toBe(3);
    });

    it('does nothing with no active plan', async () => {
        AppState._activeProgram = null;
        freshSession({ mode: 'build', setDelta: 1, source: 'program' });
        expect(await applyPlanWeekToNewSession()).toBe(false);
        expect(AppState.currentWorkout.exercises[0].sets).toBe(3);
    });

    it('Home\'s start tells startWorkout not to apply the week a second time', async () => {
        const calls = [];
        window.startWorkout = async (name, opts) => { calls.push(opts); freshSession({ mode: 'build', setDelta: 1, source: 'program' }); return true; };
        await applyProgramWeekAndStart('Push');
        expect(calls).toEqual([{ planWeek: false }]);
        expect(AppState.currentWorkout.exercises[0].sets).toBe(4);
    });
});

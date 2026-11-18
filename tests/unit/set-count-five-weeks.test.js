// The set count across five build weeks (11/06, 11/11, 11/12 reports: "the
// sets in all these workouts continue to grow every time I open it").
//
// One loop through the real functions, the way a week actually goes: start
// from the saved workout → prefill from last session → the week's set change
// → log every row → write the session back to the workout. Before the fixes a
// 4-set workout on a "+1 set" week read 5, 6, 7, 8, 9 rows, and the saved
// workout grew with it.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../js/core/data/data-manager.js', () => ({
    debouncedSaveWorkoutData: vi.fn(),
    loadAllWorkouts: vi.fn(async () => []),
}));
vi.mock('../../js/core/ui/ui-helpers.js', () => ({
    showNotification: vi.fn(),
    convertWeight: (w) => w,
}));

const { seedSetsFromLastSession, mergeSeededSets, weekDeltaAfterSetTap, setCountLabel } = await import('../../js/core/workout/set-seeding.js');
const { applySetDeltaToExercise } = await import('../../js/core/features/program-session.js');
const { templateSetCount, stripSessionFields } = await import('../../js/core/utils/template-helpers.js');

const SAVED_SETS = 4;
const row = (weight = 100, reps = 10) => ({ weight, reps, completed: true, originalUnit: 'lbs' });

/**
 * One session. `saved` is the workout row as stored; `lastLogged` is what the
 * last session saved for this lift. Returns the rows on screen, the session
 * exercise, and the row the workout would be updated to.
 */
function runWeek(saved, lastLogged, { weekDelta = 1, applyTimes = 1, resumeBetween = false } = {}) {
    // startWorkout: a clone of the saved row with no session fields.
    let ex = stripSessionFields(JSON.parse(JSON.stringify(saved)));
    // Autofill: last session's numbers, the plan's count (active-workout-ui#plannedSetCount).
    const savedEx = { sets: mergeSeededSets([], seedSetsFromLastSession(lastLogged, null, null, 'lbs', 5, { targetSets: ex.sets })) };
    for (let i = 0; i < applyTimes; i++) {
        // A reload between the two: the session row comes back from the doc
        // (data-manager keeps `_weekSetDelta` on originalWorkout).
        if (resumeBetween && i > 0) ex = JSON.parse(JSON.stringify(ex));
        applySetDeltaToExercise(ex, savedEx, weekDelta);
    }
    const shown = savedEx.sets.length;
    // The user does every row that's on the screen.
    const logged = savedEx.sets.map(s => ({ ...s, completed: true }));
    const writeBack = { ...stripSessionFields(ex), sets: templateSetCount(ex, { sets: logged }) };
    return { shown, ex, logged, writeBack };
}

describe('five build weeks on a 4-set workout', () => {
    it('reads 5 rows every week, and the saved workout stays at 4', () => {
        let saved = { machine: 'Lat Pulldown', sets: SAVED_SETS, reps: 10 };
        let last = Array.from({ length: SAVED_SETS }, () => row());
        const shownPerWeek = [];
        for (let week = 1; week <= 5; week++) {
            const out = runWeek(saved, last);
            shownPerWeek.push(out.shown);
            expect(out.ex.sets).toBe(SAVED_SETS + 1);
            // "Update workout" / "Save changes" after every session.
            saved = out.writeBack;
            last = out.logged;
        }
        expect(shownPerWeek).toEqual([5, 5, 5, 5, 5]);
        expect(saved.sets).toBe(SAVED_SETS);
        expect(Object.keys(saved).some(k => k.startsWith('_'))).toBe(false);
    });

    it('the week\'s change landing twice (coach change + plan week, or a second start) still reads 5', () => {
        let saved = { machine: 'Lat Pulldown', sets: SAVED_SETS, reps: 10 };
        let last = Array.from({ length: SAVED_SETS }, () => row());
        for (let week = 1; week <= 5; week++) {
            const out = runWeek(saved, last, { applyTimes: 2, resumeBetween: week % 2 === 0 });
            expect(out.shown).toBe(5);
            saved = out.writeBack;
            last = out.logged;
        }
        expect(saved.sets).toBe(SAVED_SETS);
    });

    it('history that already grew to 9 rows is trimmed back to the plan (the "trim them" decision)', () => {
        const saved = { machine: 'Lat Pulldown', sets: SAVED_SETS, reps: 10 };
        const grown = Array.from({ length: 9 }, () => row());
        expect(runWeek(saved, grown).shown).toBe(5);
        expect(runWeek(saved, grown, { weekDelta: 0 }).shown).toBe(4);
    });

    it('warm-ups ride along and never count toward the plan or the write-back', () => {
        const saved = { machine: 'Smith Machine Bench Press', sets: SAVED_SETS, reps: 8 };
        const last = [{ ...row(45, 10), type: 'warmup' }, { ...row(95, 5), type: 'warmup' }, ...Array.from({ length: 6 }, () => row(185, 8))];
        const out = runWeek(saved, last);
        expect(out.shown).toBe(2 + 5); // two warm-ups + 4 planned + this week's one
        expect(out.writeBack.sets).toBe(SAVED_SETS);
    });

    it('swiping away the week\'s extra set, then "Update workout", keeps the plan (11/16: it would have saved 4 as 3)', () => {
        // What awRemoveSet / awAddSet do to the session exercise on each tap.
        const tap = (ex, n) => { ex.sets += n; ex._weekSetDelta = weekDeltaAfterSetTap(ex._weekSetDelta, n); };

        const out = runWeek({ machine: 'Smith Machine Bench Press', sets: SAVED_SETS, reps: 5 }, Array.from({ length: SAVED_SETS }, () => row()));
        tap(out.ex, -1); // "I don't want the fifth set"
        expect(out.ex.sets).toBe(4);
        expect(templateSetCount(out.ex)).toBe(SAVED_SETS);
        // A second removal is the user's own change to the plan, and it stays.
        tap(out.ex, -1);
        expect(templateSetCount(out.ex)).toBe(3);

        // A lighter week: 4 − 2 = 2 rows; adding both back is not a 6-set plan.
        const light = runWeek({ machine: 'Hack Squat', sets: SAVED_SETS, reps: 6 }, Array.from({ length: SAVED_SETS }, () => row()), { weekDelta: -2 });
        expect(light.shown).toBe(2);
        tap(light.ex, 1);
        tap(light.ex, 1);
        expect(templateSetCount(light.ex)).toBe(SAVED_SETS);
        // A third added set is a deliberate change.
        tap(light.ex, 1);
        expect(templateSetCount(light.ex)).toBe(5);

        // Taps with the week: no effect on the week's change.
        expect(weekDeltaAfterSetTap(1, 1)).toBe(1);
        expect(weekDeltaAfterSetTap(-1, -1)).toBe(-1);
        expect(weekDeltaAfterSetTap(undefined, -1)).toBe(0);
    });

    it('the lift screen says where a changed count came from', () => {
        expect(setCountLabel(4, 0)).toBe('4 sets');
        expect(setCountLabel(5, 1)).toBe('5 sets (4 + 1 this week)');
        expect(setCountLabel(5, 2)).toBe('5 sets (3 + 2 this week)');
        expect(setCountLabel(2, -2)).toBe('2 sets (4 − 2 this week)');
        expect(setCountLabel(1, -1)).toBe('1 set (2 − 1 this week)');
        // Swiped the week's extra away: the week's change is gone, and so is the note.
        expect(setCountLabel(4, weekDeltaAfterSetTap(1, -1))).toBe('4 sets');
        expect(setCountLabel(undefined, undefined)).toBe('3 sets');
    });

    it('a lighter week takes one off, and the week after is back at the plan plus one — never below or above', () => {
        const saved = { machine: 'Machine Crunch', sets: 3, reps: 12 };
        const lighter = runWeek(saved, Array.from({ length: 3 }, () => row()), { weekDelta: -1 });
        expect(lighter.shown).toBe(2);
        const build = runWeek(lighter.writeBack, lighter.logged, { weekDelta: 1 });
        expect(lighter.writeBack.sets).toBe(3);
        expect(build.shown).toBe(4);
    });
});

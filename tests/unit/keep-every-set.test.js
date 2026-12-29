// @vitest-environment jsdom
// The ways a logged set, a finished workout or a record gets lost or comes out
// wrong, played out on the real screens and the real saving code. `phone` is
// what Firestore keeps on the device, `server` what the server has when the
// app goes past the device. (Signal, two devices: workout-sync.test.js.)
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ phone: new Map(), server: new Map(), toasts: [], full: false, signal: true, refuse: false }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const { attempt, commitWrite } = await import('../../js/core/data/offline.js');
    const mock = createFirestoreMock(h.phone);
    const onPhone = (write) => (...args) => commitWrite(attempt(() => {
        if (h.dead) throw new Error('FIRESTORE (10.7.1) INTERNAL ASSERTION FAILED: Unexpected state');
        if (h.refuse) throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' });
        if (h.full) throw new Error("Failed to persist write: IndexedDbTransactionError: IndexedDB transaction 'Locally write mutations' failed: QuotaExceededError");
        return write(...args);
    }));
    const past = createFirestoreMock(h.server);
    const online = (fn) => async (...args) => { if (!h.signal) throw new Error('Failed to fetch'); return fn(...args); };
    return {
        ...mock, setDoc: onPhone(mock.setDoc), updateDoc: onPhone(mock.updateDoc),
        onSnapshot: () => () => {},
        openStraightToServer: async () => ({ db: {}, lite: { doc: past.doc, getDoc: online(past.getDoc), setDoc: online(past.setDoc) } }),
    };
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (msg, type, _d, action) => h.toasts.push({ msg, type, action }) }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const dm = await import('../../js/core/data/data-manager.js');
const { copyOf, copiesFor, dropAllCopies, keepCopy, markSent, onlyOnThisPage, setPhoneIsFull, setsDone } = await import('../../js/core/data/workout-copies.js');
const { putBackLostSets, sendFinished, sendStraight, hurryUp } = await import('../../js/core/data/workout-sync.js');
const { safeToReload } = await import('../../js/core/utils/app-update.js');
const { unfinishedWorkout } = await import('../../js/core/features/next-workout.js');
const { getSetTotalWeight } = await import('../../js/core/utils/weight-calculations.js');
const { createPendingEdit } = await import('../../js/core/ui/pending-edit.js');
const history = await import('../../js/core/workout/edit-history-inline.js');
const lift = await import('../../js/core/workout/active-workout-ui.js');
const session = await import('../../js/core/workout/workout-session.js');

window.Element.prototype.scrollIntoView = () => {};
window.HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
window.HTMLDialogElement.prototype.close ||= function () { this.open = false; this.dispatchEvent(new window.Event('close')); };

globalThis.jsdom.window.awUpdateSet = lift.awUpdateSet; // main.js does this

const PATH = 'users/me/workouts/w1';
const settle = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const set = (reps, weight, more = {}) => ({ reps, weight, originalUnit: 'lbs', completed: true, ...more });
const workout = (more = {}) => ({
    workoutId: 'w1', workoutType: 'Push', date: '2026-12-29', startedAt: '2026-12-29T17:00:00Z', lastUpdated: '2026-12-29T18:00:00Z', savesBy: { old: 3 },
    exercises: { exercise_0: { name: 'Bench', sets: [set(8, 100), set(8, 100)] } }, exerciseNames: { exercise_0: 'Bench' },
    originalWorkout: { exercises: [{ machine: 'Bench', name: 'Bench', sets: 2, reps: 8 }] }, ...more,
});
/** A lift screen with these exercises on it. */
function lifting(exercises, { unit = 'lbs' } = {}) {
    AppState.currentWorkout = { name: 'Push', exercises: exercises.map((e) => ({ sets: 3, reps: 8, ...e, machine: e.name })) };
    AppState.savedData = { workoutId: 'w1', workoutType: 'Push', date: AppState.getTodayDateString(), startedAt: new Date().toISOString(),
        exercises: Object.fromEntries(exercises.map((e, i) => [`exercise_${i}`, { name: e.name, sets: [1, 2, 3].map(() => ({ reps: null, weight: null, completed: false })) }])) };
    AppState.exerciseUnits = {};
    AppState.globalUnit = unit;
    AppState.workoutStartTime = new Date();
    lift.setCurrentExerciseIdx(0);
    lift.renderAll();
}
const boxes = (i) => document.querySelectorAll('.aw-sets .aw-set-row')[i].querySelectorAll('input');
const log = (i, reps, weight) => { const [r, w] = boxes(i); r.value = reps; w.value = weight; lift.awToggleSet(0, i); };
const hide = (hidden) => { Object.defineProperty(document, 'hidden', { value: hidden, configurable: true }); document.dispatchEvent(new window.Event('visibilitychange')); };
const sets = (i = 0) => AppState.savedData.exercises[`exercise_${i}`].sets;

beforeEach(() => {
    dropAllCopies('me'); localStorage.clear(); h.phone.clear(); h.server.clear(); h.toasts.length = 0;
    Object.assign(h, { full: false, dead: false, signal: true, refuse: false }); setPhoneIsFull(false);
    window.inProgressWorkout = null; window.editingHistoricalWorkout = false;
    document.body.innerHTML = '<section id="dashboard"></section><div id="active-workout"></div><section id="workout-detail-section"></section><dialog id="workout-completion-modal"><div id="workout-completion-content"></div></dialog>';
    AppState.reset(); AppState.currentUser = { uid: 'me' }; AppState._cachedEquipment = []; AppState.settings = {};
    dm.clearAllWorkoutsCache();
});
afterEach(async () => { await settle(5); AppState.clearTimers?.(); lift.clearDurationTimer?.(); AppState.reset(); AppState.currentUser = null; vi.useRealTimers(); });

describe('the phone is full', () => {
    it('with signal, every set still reaches the server, and nobody is told it failed', async () => {
        lifting([{ name: 'Bench' }]);
        log(0, 8, 100);
        await settle();
        h.full = true;
        log(1, 8, 100); log(2, 7, 100);
        await settle();
        expect(setsDone(h.server.get(PATH))).toBe(3);
        expect(copyOf('me', 'w1').sent).toBe(true);
        expect(h.toasts.map((t) => t.msg)).not.toContain("Couldn't save workout");
    });
    it('without signal it says so by staying put, and goes out when the signal is back', async () => {
        h.full = true; h.signal = false;
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
        lifting([{ name: 'Bench' }]);
        log(0, 8, 100);
        await settle();
        expect(onlyOnThisPage('me')).toBe(true);
        AppState.reset(); AppState.currentUser = { uid: 'me' }; window.inProgressWorkout = null;
        expect(safeToReload()).toBe(false);      // a new version must not reload it away
        h.signal = true;
        expect(await hurryUp('me')).toBe(true);  // the 15-second look
        expect(setsDone(h.server.get(PATH))).toBe(1);
        expect(onlyOnThisPage('me')).toBe(false);
        expect(safeToReload()).toBe(true);
        quiet.mockRestore();
    });
    it('keeps the sets another phone put on the server', async () => {
        h.server.set(PATH, workout({ savesBy: { old: 3, other: 2 }, exercises: { exercise_0: { name: 'Bench', sets: [set(8, 100), set(8, 100), set(6, 110)] } } }));
        keepCopy('me', workout({ savesBy: { old: 3, here: 4 }, exercises: { exercise_0: { name: 'Bench', sets: [set(8, 100), set(8, 100)] }, exercise_1: { name: 'Dip', sets: [set(12, 0)] } }, exerciseNames: { exercise_0: 'Bench', exercise_1: 'Dip' } }));
        expect(await sendStraight('me')).toBe(true);
        expect(setsDone(h.server.get(PATH))).toBe(4);
    });
    it('Firestore stopped altogether: the same', async () => {
        const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
        lifting([{ name: 'Bench' }]);
        h.dead = true;
        log(0, 8, 100); log(1, 8, 100);
        await settle();
        expect(setsDone(h.server.get(PATH))).toBe(2);
        expect(copyOf('me', 'w1').sent).toBe(true);
        quiet.mockRestore();
    });
    it('a workout that stays stuck for any other reason goes around Firestore', async () => {
        keepCopy('me', workout());
        const now = Date.now();
        const sdk = { disableNetwork: vi.fn(), enableNetwork: vi.fn() };
        const look = (ms, more) => hurryUp('me', { now: now + ms, ask: async () => true, loadSdk: async () => sdk, ...more });
        await look(15000);
        expect(h.server.has(PATH)).toBe(false);  // first the ordinary way
        expect(sdk.enableNetwork).toHaveBeenCalledTimes(1);
        await look(30000);
        expect(setsDone(h.server.get(PATH))).toBe(2);
    });
    it('a finished workout does not wait for that', async () => {
        keepCopy('me', workout({ completedAt: '2026-12-29T18:00:00Z' }));
        expect(await sendFinished('me', { ask: async () => false })).toBe(false); // no signal: later
        expect(h.server.has(PATH)).toBe(false);
        expect(await sendFinished('me', { ask: async () => true })).toBe(true);
        expect(h.server.get(PATH).completedAt).toBeTruthy();
    });
    it('a connection that never answers does not block the next try', async () => {
        keepCopy('me', workout());
        const never = async () => ({ db: {}, lite: { doc: () => ({}), getDoc: () => new Promise(() => {}) } });
        await expect(sendStraight('me', { open: never, most: 20 })).rejects.toThrow('timed out');
        expect(await sendStraight('me')).toBe(true);
    });
    it('a workout the phone will not even keep a copy of is still sent', async () => {
        const full = vi.spyOn(window.Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
        expect(keepCopy('me', workout())).toBe(false);
        expect(copiesFor('me')).toHaveLength(1);
        expect(await sendStraight('me')).toBe(true);
        expect(h.server.has(PATH)).toBe(true);
        full.mockRestore();
    });
});

describe('midnight and time zones', () => {
    const at = (iso) => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date(iso)); };
    const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    const agoH = (n) => new Date(Date.now() - n * 3600e3).toISOString();

    it.each([[-1, 'started before midnight'], [1, 'after flying west, dated tomorrow']])('a workout still going on (%i day: %s) is the one to resume', async (n) => {
        at('2026-12-30T12:10:00');
        h.phone.set(PATH, workout({ date: day(n), lastUpdated: agoH(0.3) }));
        expect((await dm.loadTodaysWorkout(AppState))?.workoutId).toBe('w1');
        expect(unfinishedWorkout([h.phone.get(PATH)], day(0), { live: 'w1' })).toBeNull(); // not also "wasn't finished"
    });
    it('one left yesterday morning is not resumed, but Home still offers to save it', async () => {
        at('2026-12-30T12:10:00');
        h.phone.set(PATH, workout({ date: day(-1), lastUpdated: agoH(20) }));
        expect(await dm.loadTodaysWorkout(AppState)).toBeNull();
        expect(unfinishedWorkout([h.phone.get(PATH)], day(0)).workoutId).toBe('w1');
        expect(unfinishedWorkout([{ ...h.phone.get(PATH), date: day(1) }], day(0)).workoutId).toBe('w1');
    });
    it("today's own workout goes before yesterday's late one", async () => {
        at('2026-12-30T12:10:00');
        h.phone.set(PATH, workout({ date: day(-1), lastUpdated: agoH(0.1) }));
        h.phone.set('users/me/workouts/w2', workout({ workoutId: 'w2', date: day(0), lastUpdated: agoH(1) }));
        expect((await dm.loadTodaysWorkout(AppState)).workoutId).toBe('w2');
    });
    it('a set ticked past midnight stays in the workout of the day it started', async () => {
        lifting([{ name: 'Bench' }]);
        AppState.savedData.date = day(-1);
        log(0, 8, 100);
        await settle();
        expect(h.phone.get(PATH).date).toBe(day(-1));
    });
});

describe('leaving with something half typed', () => {
    afterEach(() => hide(false));
    it('a weight still in the box counts when the phone is locked', async () => {
        lifting([{ name: 'Bench' }]);
        const [, w] = boxes(0);
        w.focus(); w.value = '105';
        hide(true);
        expect(copyOf('me', 'w1').doc.exercises.exercise_0.sets[0].weight).toBe(105);
    });
    it('a change to a saved workout that was waiting goes now', () => {
        const run = vi.fn(async () => {});
        createPendingEdit(run, 800).schedule({ kind: 'reps', templateId: 't', index: 0 });
        hide(true);
        expect(run).toHaveBeenCalledTimes(1);
    });
    it('"How did it feel?" is saved however the finish screen closes, once', async () => {
        h.phone.set(PATH, workout({ completedAt: '2026-12-29T18:00:00Z' }));
        session.showWorkoutSummary(h.phone.get(PATH));
        document.getElementById('workout-notes').value = 'Left shoulder tight';
        document.getElementById('workout-completion-modal').dispatchEvent(new window.Event('close'));
        await settle();
        expect(h.phone.get(PATH).workoutNotes).toBe('Left shoulder tight');
        expect(copyOf('me', 'w1').doc.workoutNotes).toBe('Left shoulder tight');
    });
    it('and when the phone is locked with the words still there', async () => {
        h.phone.set(PATH, workout({ completedAt: '2026-12-29T18:00:00Z' }));
        session.showWorkoutSummary(h.phone.get(PATH));
        document.getElementById('workout-notes').value = 'Good day';
        hide(true);
        await settle();
        expect(h.phone.get(PATH).workoutNotes).toBe('Good day');
    });
});

describe('cancelling', () => {
    it('can be undone, with every set', async () => {
        lifting([{ name: 'Bench' }]);
        log(0, 8, 100); log(1, 8, 100);
        await session.cancelWorkout(true);
        await settle();
        expect(h.phone.get(PATH).cancelledAt).toBeTruthy();
        h.toasts.find((t) => t.msg === 'Workout cancelled').action.onClick();
        await settle();
        expect(h.phone.get(PATH).cancelledAt).toBeNull();
        expect(setsDone(AppState.savedData)).toBe(2);
        log(2, 6, 100);
        await settle();
        expect(setsDone(h.phone.get(PATH))).toBe(3);
    });
    it('with nothing logged there is nothing to undo', async () => {
        lifting([{ name: 'Bench' }]);
        await session.cancelWorkout(true);
        expect(h.toasts).toEqual([]);
    });
});

describe('editing an old workout', () => {
    const pull = [set(8, 190, { isBodyweight: true, bodyWeight: 180, bodyWeightUnit: 'lbs', addedWeight: 10, rpe: 8, _userEdited: true }), set(8, 190, { isBodyweight: true, bodyWeight: 180, bodyWeightUnit: 'lbs', addedWeight: 10 })];
    const old = () => workout({
        completedAt: '2026-12-29T18:00:00Z', exerciseUnits: { 2: 'kg' },
        // The plan had a second exercise that was skipped: a row, nothing logged.
        exercises: { exercise_0: { name: 'Bench', group: 'A', sets: [set(8, 100, { rpe: 9 })] }, exercise_2: { name: 'Pull-Up', sets: pull } },
        exerciseNames: { exercise_0: 'Bench', exercise_2: 'Pull-Up' },
        originalWorkout: { exercises: [{ machine: 'Bench', sets: 3, reps: 8, bodyPart: 'Chest', category: 'push' }, { machine: 'Row', sets: 4, reps: 12 }, { machine: 'Pull-Up', sets: 2, reps: 8, bodyPart: 'Back' }] },
    });
    const edit = async (key, i, field, value) => {
        await history.enterHistoricalEditMode('w1');
        history.wehTapSetField(key, i); history.wehUpdateSetDraft(field, value); history.wehCommitSet(key, i);
        await history.saveHistoricalEdits(); await settle();
        return h.phone.get(PATH);
    };
    it('changes that number and nothing else', async () => {
        h.phone.set(PATH, old());
        const w = await edit('exercise_1', 1, 'reps', '7');
        expect(w.exercises.exercise_0).toMatchObject({ group: 'A', sets: [{ rpe: 9, weight: 100 }] });
        expect(w.exercises.exercise_1.sets[0]).toEqual({ ...pull[0], type: 'working' });
        expect(w.exercises.exercise_1.sets[1]).toEqual({ ...pull[1], reps: 7, type: 'working' });
        expect(w.exerciseUnits).toEqual({ 1: 'kg' });
        // Each exercise keeps its own row of the plan, past the skipped one.
        expect(w.originalWorkout.exercises).toMatchObject([{ machine: 'Bench', sets: 3, bodyPart: 'Chest', category: 'push' }, { machine: 'Pull-Up', sets: 2, reps: 8, bodyPart: 'Back' }]);
    });
    it.each([['200', 20, 200], ['25', 25, 205], ['180', 0, 180], ['', 0, 180]])('a pull-up total changed to "%s" is %i added', async (typed, added, total) => {
        h.phone.set(PATH, old());
        const w = await edit('exercise_1', 0, 'weight', typed);
        expect(w.exercises.exercise_1.sets[0]).toMatchObject({ bodyWeight: 180, addedWeight: added, weight: total, rpe: 8 });
    });
    it('counts as a save, so an older copy on another phone cannot undo it', async () => {
        h.phone.set(PATH, old());
        keepCopy('me', old(), { sent: true });
        const w = await edit('exercise_0', 0, 'weight', '95');
        const mine = copyOf('me', 'w1').doc;
        expect(mine.exercises.exercise_0.sets[0].weight).toBe(95);
        expect(w.savesBy).toEqual(mine.savesBy);
        expect(w.savesBy.old).toBe(3);
        expect(Object.keys(w.savesBy)).toHaveLength(2);
        await putBackLostSets('me');
        expect(h.phone.get(PATH).exercises.exercise_0.sets[0].weight).toBe(95);
    });
    it('brings along sets only this phone had', async () => {
        h.phone.set(PATH, workout({ exercises: { exercise_0: { name: 'Bench', sets: [set(8, 100)] } } }));
        keepCopy('me', workout({ savesBy: { old: 4 } }));
        await dm.patchWorkout(AppState, 'w1', { workoutNotes: 'x' });
        expect(h.phone.get(PATH)).toMatchObject({ workoutNotes: 'x' });
        expect(setsDone(h.phone.get(PATH))).toBe(2);
    });
    it('refused by the server: it says so and the copy is what it was', async () => {
        h.phone.set(PATH, old());
        keepCopy('me', old(), { sent: true });
        h.refuse = true;
        await expect(dm.patchWorkout(AppState, 'w1', { workoutNotes: 'x' })).rejects.toThrow('permissions');
        expect(copyOf('me', 'w1')).toMatchObject({ sent: true });
        expect(copyOf('me', 'w1').doc.workoutNotes).toBeUndefined();
    });
});

describe('lifts with your own weight', () => {
    const lastWeek = (more) => h.phone.set('users/me/workouts/w0', workout({
        workoutId: 'w0', date: '2026-12-22', completedAt: '2026-12-22T18:00:00Z',
        exercises: { exercise_0: { name: 'Pull-Up', sets: [1, 2, 3].map(() => set(8, 190, { isBodyweight: true, bodyWeight: 180, bodyWeightUnit: 'lbs', addedWeight: 10, ...more })) } },
        exerciseNames: { exercise_0: 'Pull-Up' }, originalWorkout: { exercises: [{ machine: 'Pull-Up', sets: 3, reps: 8 }] },
    }));
    beforeEach(() => { AppState.currentSessionBodyWeightLbs = 180; });

    it('next week suggests what you added, and ticking it logs your weight once', async () => {
        lastWeek();
        lifting([{ name: 'Pull-Up' }]);
        await lift.loadAutofillForAllExercises({ trigger: 'start' });
        lift.renderAll();
        const suggested = Number(boxes(0)[1].placeholder);
        expect(suggested).toBeGreaterThanOrEqual(10);
        expect(suggested).toBeLessThanOrEqual(15);
        lift.awToggleSet(0, 0);
        expect(sets()[0]).toMatchObject({ addedWeight: suggested, weight: 180 + suggested });
        expect(Number(boxes(0)[1].value)).toBe(suggested); // the box says "Added"
    });
    it('nothing added stays nothing added', async () => {
        lastWeek({ weight: 180, addedWeight: 0 });
        lifting([{ name: 'Pull-Up' }]);
        await lift.loadAutofillForAllExercises({ trigger: 'start' });
        lift.awToggleSet(0, 0);
        expect(sets()[0]).toMatchObject({ addedWeight: 0, weight: 180 });
    });
    it('in kg, your weight is added in kg', () => {
        AppState.currentSessionBodyWeightLbs = 176.4;
        lifting([{ name: 'Pull-Up' }], { unit: 'kg' });
        log(0, 8, 10);
        expect(sets()[0]).toMatchObject({ weight: 90, bodyWeight: 80, bodyWeightUnit: 'kg', addedWeight: 10, originalUnit: 'kg' });
    });
    it('switching a ticked set to kg and back keeps its parts together', () => {
        lifting([{ name: 'Pull-Up' }]);
        log(0, 8, 10);
        lift.awSetUnit(0, 'kg');
        const s = sets()[0];
        expect(s.bodyWeight + s.addedWeight).toBeCloseTo(s.weight, 0);
        lift.awToggleSet(0, 0); // take the tick off: the box holds what was added
        expect(sets()[0].weight).toBeCloseTo(4.5, 1);
    });
    it('a kg set saved the old way still counts right in the records', () => {
        expect(getSetTotalWeight({ isBodyweight: true, bodyWeight: 176.4, bodyWeightUnit: 'lbs', addedWeight: 10, originalUnit: 'kg', weight: 186.4 })).toBe(90);
    });
});

describe('a very long history', () => {
    it('1,500 workouts: the running one is found, saved and finished', async () => {
        for (let i = 0; i < 1500; i++) {
            const d = new Date(Date.UTC(2022, 0, 1 + i)).toISOString().slice(0, 10);
            h.phone.set(`users/me/workouts/h${i}`, workout({ workoutId: `h${i}`, date: d, completedAt: `${d}T18:00:00Z` }));
        }
        lifting([{ name: 'Bench' }]);
        await lift.loadAutofillForAllExercises({ trigger: 'start' });
        log(0, 8, 105);
        await settle();
        expect((await dm.loadTodaysWorkout(AppState)).workoutId).toBe('w1');
        expect(await dm.loadAllWorkouts(AppState)).toHaveLength(1500);
        markSent('me', h.phone.get(PATH));
        expect(copiesFor('me')).toHaveLength(1); // the phone doesn't copy the history
    });
});

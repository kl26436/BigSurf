// @vitest-environment jsdom
// Putting the phone's copy and the server's together (workout-sync.js), and
// that a ticked set is on the phone before the tap is over (data-manager.js).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ cache: new Map(), writes: [], listeners: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', () => ({
    db: {},
    doc: (_db, ...p) => p.join('/'),
    setDoc: vi.fn(async (ref, data) => { h.writes.push(JSON.parse(JSON.stringify(data))); h.cache.set(ref, data); return 'queued'; }),
    getDocFromCache: vi.fn(async (ref) => { if (!h.cache.has(ref)) throw new Error('not cached'); return { exists: () => true, data: () => h.cache.get(ref) }; }),
    onSnapshot: vi.fn((ref, _o, next) => { h.listeners.set(ref, next); return () => h.listeners.delete(ref); }),
    getDocs: vi.fn(async () => ({ empty: true, forEach() {} })), getDocsFromCache: vi.fn(async () => ({ empty: true, forEach() {} })),
    collection: vi.fn(), query: vi.fn(), where: vi.fn(), orderBy: vi.fn(), limit: vi.fn(),
}));
vi.mock('../../js/core/features/pr-tracker.js', () => ({ refreshRecords: vi.fn() }));
const ended = vi.hoisted(() => vi.fn());
vi.mock('../../js/core/workout/workout-session.js', () => ({ closeWorkoutEndedElsewhere: ended }));
const ui = vi.hoisted(() => ({ renderAll: vi.fn(), loadAutofillForAllExercises: vi.fn(async () => {}), getCurrentExerciseIdx: () => 0, setCurrentExerciseIdx: vi.fn() }));
vi.mock('../../js/core/workout/active-workout-ui.js', () => ui);

import { AppState } from '../../js/core/utils/app-state.js';
import { copyOf, keepCopy, setsDone } from '../../js/core/data/workout-copies.js';
import { followCopies, followWorkout, hurryUp, putBackLostSets, stopFollowing } from '../../js/core/data/workout-sync.js';
import { debouncedSaveWorkoutData, saveWaitingWorkout } from '../../js/core/data/data-manager.js';

const REF = 'users/me/workouts/w1';
const set = (completed) => ({ reps: 10, weight: 100, completed });
const doc = (savesBy, ticks, extra = {}) => ({
    workoutId: 'w1', workoutType: 'Push', date: '2026-12-28', savesBy, lastUpdated: '2026-12-28T10:00:00Z',
    exercises: { exercise_0: { name: 'Bench', sets: ticks.map(set) } }, exerciseNames: { exercise_0: 'Bench' },
    originalWorkout: { exercises: [{ machine: 'Bench', sets: ticks.length }] }, ...extra,
});
const serverSays = async (data, metadata = {}) => {
    h.listeners.get(REF)?.({ metadata: { fromCache: false, hasPendingWrites: false, ...metadata }, exists: () => Boolean(data), data: () => data });
    await new Promise((r) => setTimeout(r, 20));
};
const goLive = (d) => {
    AppState.savedData = JSON.parse(JSON.stringify(d));
    AppState.currentWorkout = { name: 'Push', exercises: [{ machine: 'Bench', sets: 3, _lastSessionSets: [1] }] };
    keepCopy('me', d);
};

beforeEach(() => {
    localStorage.clear(); h.cache.clear(); h.writes.length = 0; stopFollowing(); vi.clearAllMocks();
    document.body.innerHTML = '<div id="active-workout"></div>';
    AppState.reset(); AppState.currentUser = { uid: 'me' };
});
afterEach(() => { AppState.reset(); AppState.currentUser = null; });

describe('at launch', () => {
    it('puts back a set Firestore never got, and a workout it never heard of', async () => {
        keepCopy('me', doc({ a: 3 }, [true, true]));
        await putBackLostSets('me');
        expect(setsDone(h.writes[0])).toBe(2);
        h.cache.set(REF, doc({ a: 1 }, [true, false])); h.writes.length = 0;
        await putBackLostSets('me');
        expect(setsDone(h.writes[0])).toBe(2);
    });
    it('leaves alone what is there already, or was deleted after it was sent', async () => {
        keepCopy('me', doc({ a: 3 }, [true])); h.cache.set(REF, doc({ a: 3 }, [true]));
        await putBackLostSets('me');
        localStorage.clear(); h.cache.clear(); keepCopy('me', doc({ a: 3 }, [true]), { sent: true });
        await putBackLostSets('me');
        expect(h.writes).toEqual([]);
    });
    it('a phone that died keeps a copy again of the unfinished workout it finds', () => {
        window.inProgressWorkout = doc({ a: 3 }, [true, true]);
        followCopies('me');
        window.inProgressWorkout = null;
        expect(setsDone(copyOf('me', 'w1').doc)).toBe(2);
        expect(h.listeners.has(REF)).toBe(true);
        AppState.currentUser = null;
    });
});

describe('the server answers', () => {
    it('same version: marked as sent, and done listening', async () => {
        keepCopy('me', doc({ a: 2 }, [true])); followWorkout('me', 'w1');
        await serverSays(doc({ a: 2 }, [true]), { fromCache: true });
        expect(copyOf('me', 'w1').sent).toBe(false); // that was only this phone's cache
        await serverSays(doc({ a: 2 }, [true]));
        expect(copyOf('me', 'w1').sent).toBe(true);
        expect(h.listeners.size).toBe(0);
    });
    it('another device replaced our sets: both are put together and sent', async () => {
        goLive(doc({ a: 4 }, [true, true, false])); followWorkout('me', 'w1');
        await serverSays(doc({ a: 2, b: 1 }, [true, false, true]));
        expect(setsDone(h.writes.at(-1))).toBe(3);
        expect(setsDone(AppState.savedData)).toBe(3);
        expect(ui.renderAll).toHaveBeenCalled();
        expect(AppState.currentWorkout.exercises[0]._lastSessionSets).toEqual([1]);
    });
    it('another device went on from ours: shown here, nothing sent back', async () => {
        goLive(doc({ a: 2 }, [true, false])); followWorkout('me', 'w1');
        await serverSays(doc({ a: 2, b: 1 }, [true, true]));
        expect(setsDone(AppState.savedData)).toBe(2);
        expect(h.writes).toEqual([]);
    });
    it('the same sets on both: agrees without writing, so two devices never answer each other for ever', async () => {
        goLive(doc({ a: 3 }, [true, true])); followWorkout('me', 'w1');
        await serverSays(doc({ a: 2, b: 1 }, [true, true]));
        expect(h.writes).toEqual([]);
        expect(copyOf('me', 'w1').doc.savesBy).toEqual({ a: 3, b: 1 });
    });
    it('finished on the other device: closed here, our extra set kept', async () => {
        goLive(doc({ a: 4 }, [true, true, true])); followWorkout('me', 'w1');
        await serverSays(doc({ a: 2, b: 3 }, [true, true], { completedAt: '2026-12-28T11:00:00Z' }));
        expect(setsDone(h.writes.at(-1))).toBe(3);
        expect(h.writes.at(-1).completedAt).toBeTruthy();
        expect(ended).toHaveBeenCalledWith({ cancelled: false });
    });
    it('finished here, then another phone sends its older copy: put right, with its extra set', async () => {
        const at = { lastUpdated: new Date().toISOString() };
        const mine = doc({ a: 2, b: 3 }, [true, true, false], { ...at, completedAt: at.lastUpdated });
        keepCopy('me', mine); followWorkout('me', 'w1');
        await serverSays(mine);
        expect(copyOf('me', 'w1').sent).toBe(true);
        await serverSays(doc({ a: 4 }, [true, false, true], at));
        expect(setsDone(h.writes.at(-1))).toBe(3);
        expect(h.writes.at(-1).completedAt).toBeTruthy();
    });
});

describe('ticking a set', () => {
    it('is on the phone before the call returns, and the save goes out without waiting', async () => {
        goLive(doc({ a: 1 }, [false])); localStorage.clear();
        AppState.savedData.exercises.exercise_0.sets[0].completed = true;
        debouncedSaveWorkoutData(AppState);
        expect(setsDone(copyOf('me', 'w1').doc)).toBe(1);
        await Promise.resolve();
        expect(h.writes).toHaveLength(1);
    });
    it('quick changes share a save, and leaving the app sends what is waiting', async () => {
        await new Promise((r) => setTimeout(r, 900)); // past the last test's window
        goLive(doc({ a: 1 }, [true])); h.writes.length = 0;
        for (let i = 0; i < 5; i++) { debouncedSaveWorkoutData(AppState); await Promise.resolve(); }
        expect(h.writes).toHaveLength(1);
        saveWaitingWorkout();
        expect(h.writes).toHaveLength(2);
        saveWaitingWorkout();
        expect(h.writes).toHaveLength(2);
    });
});

describe('an older copy, sent late, replaced ours', () => {
    it('ours goes out again, though the server had it once', async () => {
        keepCopy('me', doc({ a: 3 }, [true, true]), { sent: true });
        followWorkout('me', 'w1');
        await serverSays(doc({ a: 2 }, [true]));
        expect(setsDone(h.writes.at(-1))).toBe(2);
        expect(h.writes.at(-1).savesBy.a).toBe(3);
    });
    it('but not while ours is still on its way, or when it has no set to add', async () => {
        keepCopy('me', doc({ a: 3 }, [true, true]));
        followWorkout('me', 'w1');
        await serverSays(doc({ a: 2 }, [true]));
        keepCopy('me', doc({ a: 4 }, [true]), { sent: true });
        await serverSays(doc({ a: 2 }, [true]));
        expect(h.writes).toEqual([]);
    });
});

describe('signal is back but Firestore is still waiting', () => {
    const sdk = () => { const s = { disableNetwork: vi.fn(async () => {}), enableNetwork: vi.fn(async () => {}) }; return [s, async () => s]; };
    it('starts the connection over only when something waits and the server answers', async () => {
        const [s, loadSdk] = sdk();
        const now = Date.now() + 20000;
        expect(await hurryUp('me', { now, ask: async () => true, loadSdk })).toBe(false);
        keepCopy('me', doc({ a: 1 }, [true]));
        expect(await hurryUp('me', { now, ask: async () => false, loadSdk })).toBe(false);
        expect(await hurryUp('me', { ask: async () => true, loadSdk })).toBe(false); // just saved
        expect(s.disableNetwork).not.toHaveBeenCalled();
        expect(await hurryUp('me', { now, ask: async () => true, loadSdk })).toBe(true);
        expect(s.enableNetwork).toHaveBeenCalledTimes(1);
    });
});

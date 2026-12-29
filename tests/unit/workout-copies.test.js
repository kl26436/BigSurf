// The phone's own copy of each workout (workout-copies.js): what's in it, and
// how two copies become one without losing a ticked set.
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
    compareSaves, copiesFor, copyOf, countSave, dropAllCopies, dropCopy, keepCopy, markSent, mergeWorkouts, setsDone, whatWasDone,
} from '../../js/core/data/workout-copies.js';

const set = (weight, completed = true) => ({ reps: 10, weight, completed });
const row = (machine, equipment = null) => ({ machine, equipment, sets: 3 });
function workout(savesBy, lifts, extra = {}) {
    const doc = { workoutId: 'w1', savesBy, lastUpdated: '2026-12-28T10:00:00Z', exercises: {}, exerciseNames: {}, originalWorkout: { exercises: [] }, ...extra };
    lifts.forEach(([name, sets, equipment], i) => {
        doc.exercises[`exercise_${i}`] = { name, sets, equipment };
        doc.exerciseNames[`exercise_${i}`] = name;
        doc.originalWorkout.exercises.push(row(name, equipment));
    });
    return doc;
}

function fakeStorage({ room = Infinity } = {}) {
    const m = new Map();
    return {
        get length() { return m.size; },
        key: (i) => [...m.keys()][i] ?? null,
        getItem: (k) => m.get(k) ?? null,
        setItem: (k, v) => { if (!m.has(k) && m.size >= room) throw new Error('QuotaExceededError'); m.set(k, v); },
        removeItem: (k) => { m.delete(k); },
    };
}

beforeEach(() => vi.stubGlobal('localStorage', fakeStorage()));
afterEach(() => vi.unstubAllGlobals());

describe('which copy is newer', () => {
    it('counts saves per page', () => {
        expect(countSave({ a: 1 }, 'a')).toEqual({ a: 2 });
        expect(countSave(null, 'b')).toEqual({ b: 1 });
        const at = (savesBy) => ({ savesBy });
        expect(compareSaves(at({ a: 2 }), at({ a: 1 }))).toBe('newer');
        expect(compareSaves(at({ a: 2 }), at({ a: 2, b: 1 }))).toBe('older');
        expect(compareSaves(at({ a: 3 }), at({ a: 2, b: 1 }))).toBe('both');
        expect(compareSaves({}, {})).toBe('same'); // workouts from before this
    });
});

describe('two copies of one workout', () => {
    it('keeps every set ticked in either', () => {
        const a = workout({ a: 3 }, [['Bench', [set(100), set(100), set(0, false)]], ['Row', [set(0, false)]]]);
        const b = workout({ a: 1, b: 2 }, [['Bench', [set(100), set(0, false), set(105)]], ['Row', [set(80)]]]);
        for (const m of [mergeWorkouts(a, b), mergeWorkouts(b, a)]) {
            expect(setsDone(m)).toBe(4);
            expect(m.savesBy).toEqual({ a: 3, b: 2 });
        }
    });

    it('matches exercises by name, not place, and adds the one the other lacks', () => {
        const a = workout({ a: 2 }, [['Row', [set(80)]], ['Bench', [set(0, false)]]], { lastUpdated: '2026-12-28T11:00:00Z' });
        const b = workout({ b: 2 }, [['Bench', [set(100)]], ['Curl', [set(30)]]]);
        const m = mergeWorkouts(a, b);
        expect(Object.values(m.exerciseNames)).toEqual(['Row', 'Bench', 'Curl']);
        expect(m.originalWorkout.exercises.map((r) => r.machine)).toEqual(['Row', 'Bench', 'Curl']);
        expect(m.exercises.exercise_1.sets[0].weight).toBe(100);
        expect(m.totalExercises).toBe(3);
    });

    it('the same exercise twice stays twice', () => {
        const a = workout({ a: 1 }, [['Bench', [set(100)]], ['Bench', [set(0, false)]]]);
        const b = workout({ b: 1 }, [['Bench', [set(100)]], ['Bench', [set(60)]]]);
        expect(setsDone(mergeWorkouts(a, b))).toBe(2);
    });

    it('where they disagree, the one saved last decides, whichever side asks', () => {
        const a = workout({ a: 1 }, [['Bench', [set(100)]]]);
        const b = workout({ b: 1 }, [['Bench', [set(110)]]], { lastUpdated: '2026-12-28T11:00:00Z' });
        expect(mergeWorkouts(a, b).exercises.exercise_0.sets).toEqual(mergeWorkouts(b, a).exercises.exercise_0.sets);
        expect(mergeWorkouts(a, b).exercises.exercise_0.sets[0].weight).toBe(110);
        expect(whatWasDone(mergeWorkouts(a, b))).toBe(whatWasDone(b));
    });

    it('a finished workout stays finished when an older copy arrives late, with its sets', () => {
        const done = workout({ a: 1, b: 5 }, [['Bench', [set(100), set(100)]]], { completedAt: '2026-12-28T11:00:00Z', totalDuration: 3000, lastUpdated: '2026-12-28T11:00:00Z' });
        const late = workout({ a: 4 }, [['Bench', [set(100), set(100), set(100)]], ['Row', [set(0, false)]]], { lastUpdated: '2026-12-28T12:00:00Z' });
        const m = mergeWorkouts(late, done);
        expect(m.completedAt).toBe(done.completedAt);
        expect(m.totalDuration).toBe(3000);
        expect(setsDone(m)).toBe(3);
        expect(m.exercises.exercise_1).toBeUndefined(); // nothing done there
    });

    it('cancelled on one device, but lifting went on: not cancelled', () => {
        const off = workout({ a: 1 }, [['Bench', [set(100)]]], { cancelledAt: '2026-12-28T10:30:00Z', lastUpdated: '2026-12-28T10:30:00Z' });
        const on = workout({ b: 1 }, [['Bench', [set(100), set(100)]]], { lastUpdated: '2026-12-28T10:40:00Z' });
        expect(mergeWorkouts(off, on).cancelledAt).toBe(null);
        const before = { ...on, lastUpdated: '2026-12-28T10:20:00Z' };
        const m = mergeWorkouts(off, before);
        expect(m.cancelledAt).toBe(off.cancelledAt);
        expect(setsDone(m)).toBe(2);
    });
});

describe('on the phone', () => {
    const doc = (id, savesBy = { a: 1 }) => ({ ...workout(savesBy, [['Bench', [set(100)]]]), workoutId: id });

    it('is per person, and says what still has to be sent', () => {
        keepCopy('me', doc('w1'));
        keepCopy('friend', doc('w2'));
        expect(copiesFor('me').map((c) => [c.doc.workoutId, c.sent])).toEqual([['w1', false]]);
        markSent('me', doc('w1'));
        expect(copyOf('me', 'w1').sent).toBe(true);
        dropAllCopies('me');
        expect(copiesFor('me')).toEqual([]);
        expect(copiesFor('friend')).toHaveLength(1);
    });

    it('the server having an older version is not "sent"', () => {
        keepCopy('me', doc('w1', { a: 2 }));
        markSent('me', doc('w1', { a: 1 }));
        expect(copyOf('me', 'w1').sent).toBe(false);
    });

    it('a second tab adds to the copy instead of replacing it', () => {
        keepCopy('me', { ...workout({ a: 2 }, [['Bench', [set(100), set(0, false)]]]) });
        keepCopy('me', { ...workout({ b: 2 }, [['Bench', [set(0, false), set(100)]]]) });
        expect(setsDone(copyOf('me', 'w1').doc)).toBe(2);
        expect(copyOf('me', 'w1').sent).toBe(false);
    });

    it('drops old sent copies, never one that is still waiting', () => {
        keepCopy('me', doc('waiting'), { now: 1 });
        for (let i = 0; i < 12; i++) keepCopy('me', doc(`s${i}`), { sent: true, now: 100 + i });
        const ids = copiesFor('me').map((c) => c.doc.workoutId);
        expect(ids).toContain('waiting');
        expect(ids.length).toBeLessThan(9);
        dropCopy('me', 'waiting');
        expect(copyOf('me', 'waiting')).toBe(null);
    });

    it('makes room when the phone is full, and never throws', () => {
        vi.stubGlobal('localStorage', fakeStorage({ room: 1 }));
        keepCopy('me', doc('old'), { sent: true });
        expect(keepCopy('me', doc('new'))).toBe(true);
        expect(keepCopy('me', doc('more'))).toBe(false); // 'new' still has to be sent
        expect(copyOf('me', 'new')).toBeTruthy();
        vi.stubGlobal('localStorage', undefined);
        expect(keepCopy('me', doc('x'))).toBe(false);
        // Not stored, but still there to send while the page is open.
        expect(copiesFor('me').map((c) => c.doc.workoutId).sort()).toEqual(['more', 'x']);
        dropAllCopies('me');
        expect(copiesFor('me')).toEqual([]);
    });
});

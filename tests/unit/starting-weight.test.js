// Changing a starting weight changes the sets logged on it, so older sets that
// hold only plates are never read as totals.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, control } = vi.hoisted(() => ({ store: new Map(), control: {} }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store, control);
});
const rebuild = vi.fn(async () => ({ success: true }));
vi.mock('../../js/core/features/pr-tracker.js', () => ({ rebuildPRsFromHistory: rebuild }));
const saveLive = vi.fn();
vi.mock('../../js/core/data/data-manager.js', () => ({ historyChanged: vi.fn(async () => {}), debouncedSaveWorkoutData: saveLive }));

const { setWithBase, planStartingWeight, planUndo, rebaseLiveWorkout } = await import('../../js/core/data/starting-weight.js');
const { withBase } = await import('../../scripts/lib/machine-facts-plan.mjs');
const { plateRelativeDisplay } = await import('../../js/core/workout/set-seeding.js');
const { AppState } = await import('../../js/core/utils/app-state.js');
const { saveStartingWeight } = await import('../../js/core/data/starting-weight-save.js');

const lb = (weight) => ({ weight, unit: 'lbs' });
const press = { id: 'p1', name: 'Test Press', equipmentType: 'Plate-Loaded', baseWeight: 0, baseWeightUnit: 'lbs' };
const other = { id: 'p2', name: 'Other Press', equipmentType: 'Plate-Loaded' };
const set = (weight, extra = {}) => ({ weight, reps: 8, originalUnit: 'lbs', completed: true, ...extra });
const workout = (id, date, sets, row = {}) => ({
    id, date, completedAt: `${date}T12:00:00Z`, exerciseNames: { exercise_0: 'Bench' },
    exercises: { exercise_0: { equipment: 'Test Press', equipmentId: 'p1', sets, ...row } },
});
const plan = (workouts, base = lb(90), doc = press) => planStartingWeight({ doc, base, workouts, docs: [press, other] });

describe('one set', () => {
    it('plates become a total that still shows the plates', () => {
        const out = setWithBase(set(270), lb(90));
        expect(out).toMatchObject({ weight: 360, _plateWeight: 270, _equipBaseWeight: 90 });
        expect(plateRelativeDisplay(out, 90)).toBe(270);
    });
    it('a corrected starting weight keeps the plates', () => {
        expect(setWithBase(set(315, { _plateWeight: 270, _equipBaseWeight: 45 }), lb(90))).toMatchObject({ weight: 360, _plateWeight: 270 });
    });
    it('0 takes it off again, exactly', () => {
        expect(setWithBase(setWithBase(set(270), lb(90)), lb(0))).toEqual(set(270));
    });
    it('goes by the unit of the set', () => {
        expect(setWithBase(set(40, { originalUnit: 'kg' }), lb(20))).toMatchObject({ weight: 49.1, _equipBaseWeight: 9.1 });
        expect(setWithBase(set(90), { weight: 20, unit: 'kg' })).toMatchObject({ weight: 134.1, _equipBaseWeight: 44.1 });
    });
    it("a bar's bare number may be the total already, so it isn't touched", () => {
        expect(setWithBase(set(75), lb(45), { bar: true })).toBeNull();
        expect(setWithBase(set(75, { _plateWeight: 45, _equipBaseWeight: 30 }), lb(45), { bar: true })).toMatchObject({ weight: 90 });
    });
    it('a total the old History editor saved is not counted twice', () => {
        expect(setWithBase(set(360, { type: 'working' }), lb(95), { hadBase: true })).toBeNull();
    });
    it('blank and bodyweight sets stay as they are', () => {
        for (const s of [set(0), set(null), set(200, { isBodyweight: true })]) expect(setWithBase(s, lb(45))).toBe(s);
    });
    it('gives the same sets as the machine facts script', () => {
        for (const s of [set(270), set(40, { originalUnit: 'kg' }), set(170, { _plateWeight: 140, _equipBaseWeight: 30 })]) {
            expect(setWithBase(s, lb(50))).toEqual(withBase(s, 50));
        }
    });
});

describe('which sets', () => {
    it('only finished workouts on this machine', () => {
        const p = plan([
            workout('a', '2026-01-01', [set(270), set(270)]),
            workout('b', '2026-01-02', [set(100)], { equipment: 'Other Press', equipmentId: 'p2' }),
            { ...workout('c', '2026-01-03', [set(100)]), completedAt: null },
            workout('d', '2026-01-04', [set(180)], { equipmentId: null }),
        ]);
        expect(p.workouts.map((w) => w.id)).toEqual(['a', 'd']);
        expect(p).toMatchObject({ sets: 3, unread: 0 });
    });
    it('a row whose name says another machine is left and counted', () => {
        expect(plan([workout('a', '2026-01-01', [set(270)], { equipment: 'Other Press' })])).toEqual({ workouts: [], sets: 0, unread: 1 });
    });
    it('running it twice changes nothing more', () => {
        const w = workout('a', '2026-01-01', [set(270)]);
        w.exercises.exercise_0.sets = plan([w]).workouts[0].rows[0].after;
        expect(plan([w]).sets).toBe(0);
    });
    it('undo puts back only what has not changed since', () => {
        const a = workout('a', '2026-01-01', [set(270)]);
        const b = workout('b', '2026-01-02', [set(270)]);
        const p = plan([a, b]);
        a.exercises.exercise_0.sets = p.workouts[0].rows[0].after;
        b.exercises.exercise_0.sets = [set(999)];
        const undo = planUndo(p.workouts, [a, b]);
        expect(undo).toHaveLength(1);
        expect(undo[0].rows[0].after).toEqual([set(270)]);
    });
});

describe('the workout you are in', () => {
    it('ticked sets get the total, waiting rows keep showing their plates', () => {
        const live = { exercises: { exercise_0: { equipment: 'Test Press', equipmentId: 'p1', sets: [set(270), set(270, { completed: false }), { weight: null, reps: null, completed: false }] } } };
        expect(rebaseLiveWorkout(live, { doc: press, base: lb(90), docs: [press] })).toBe(2);
        expect(live.exercises.exercise_0.sets.map((s) => plateRelativeDisplay(s, 90))).toEqual([270, 270, null]);
        expect(live.exercises.exercise_0.sets[0].weight).toBe(360);
    });
});

describe('saving', () => {
    const path = 'users/u1/workouts/a';
    const stored = () => store.get(path)['exercises.exercise_0.sets'];
    beforeEach(() => {
        store.clear(); control.serverOffline = false; rebuild.mockClear();
        AppState.currentUser = { uid: 'u1' };
        AppState._cachedEquipment = [{ ...press }];
        AppState.savedData = {};
        store.set('users/u1/equipment/p1', { ...press });
        const { id, ...w } = workout('a', '2026-01-01', [set(270)]);
        store.set(path, w);
    });
    it('writes the sets and the machine, then rebuilds records', async () => {
        const r = await saveStartingWeight({ ...press }, lb(90), [press]);
        expect(r.sets).toBe(1);
        expect(stored()[0]).toMatchObject({ weight: 360, _plateWeight: 270 });
        expect(store.get('users/u1/equipment/p1').baseWeight).toBe(90);
        expect(AppState._cachedEquipment[0].baseWeight).toBe(90);
        expect(rebuild).toHaveBeenCalledTimes(1);
    });
    it('undo puts back the sets and the old number', async () => {
        const r = await saveStartingWeight({ ...press }, lb(90), [press]);
        const w = store.get(path); // the mock keeps dotted paths as they are; Firestore nests them
        w.exercises.exercise_0.sets = stored();
        await r.undo();
        expect(stored()).toEqual([set(270)]);
        expect(store.get('users/u1/equipment/p1').baseWeight).toBe(0);
    });
    it('offline: nothing is written', async () => {
        control.serverOffline = true;
        await expect(saveStartingWeight({ ...press }, lb(90), [press])).rejects.toThrow();
        expect(store.get('users/u1/equipment/p1').baseWeight).toBe(0);
        expect(stored()).toBeUndefined();
    });
});

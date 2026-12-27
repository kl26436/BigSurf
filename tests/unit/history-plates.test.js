// @vitest-environment jsdom
// Dec 2026 History editor fix: on a machine with a starting weight a logged
// set stores the TOTAL in `weight` and what you loaded in `_plateWeight`
// (+ `_equipBaseWeight`). Saving a past workout dropped both, so the app read
// the total as plates and the next prefill added the base again. Real edit
// flow — enter, edit, change machine, save — over the in-memory Firestore.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const weh = await import('../../js/core/workout/edit-history-inline.js');
const { rebaseEditedSet, moveSetsToMachine } = weh;

Element.prototype.scrollIntoView = () => {};

const UID = 'history-plates';
const PATH = `users/${UID}/workouts/w1`;
const LEG_PRESS = { id: 'eq_lp', name: 'Arsenal Linear Leg Press', baseWeight: 110, baseWeightUnit: 'lbs' };
const OLY = { id: 'eq_oly', name: 'Olympic Incline Bench', baseWeight: 20, baseWeightUnit: 'kg' };
const PIN = { id: 'eq_pin', name: 'Panatta Leg Press (stack)' };

// 2 sets on the leg press: 90 + 110 = 200 and 180 + 110 = 290, plus one
// older set from before plates were recorded.
const workout = () => ({
    workoutType: 'Leg day', date: '2026-11-03',
    exerciseNames: { exercise_0: 'Leg Press' },
    exercises: {
        exercise_0: {
            name: 'Leg Press', equipment: LEG_PRESS.name, equipmentId: LEG_PRESS.id,
            sets: [
                { reps: 10, weight: 200, originalUnit: 'lbs', type: 'working', completed: true, _plateWeight: 90, _equipBaseWeight: 110 },
                { reps: 8, weight: 290, originalUnit: 'lbs', type: 'working', completed: true, _plateWeight: 180, _equipBaseWeight: 110 },
                { reps: 8, weight: 300, originalUnit: 'lbs', type: 'working', completed: true },
            ],
        },
    },
});

const savedSets = () => store.get(PATH).exercises.exercise_0.sets;

async function edit() {
    await weh.enterHistoricalEditMode('w1');
}

beforeEach(() => {
    store.clear();
    document.body.innerHTML = '<div id="workout-detail-section"><div id="workout-detail-content"></div></div>';
    AppState.currentUser = { uid: UID };
    AppState.globalUnit = 'lbs';
    AppState._cachedEquipment = [LEG_PRESS, OLY, PIN];
    store.set(PATH, workout());
});

describe('saving a past workout keeps plates and starting weight', () => {
    it('saving with no change to the sets keeps both fields', async () => {
        await edit();
        weh.wehSaveNotes('exercise_0', 'felt heavy'); // any edit, so Save writes
        await weh.saveHistoricalEdits();
        expect(savedSets()[0]).toMatchObject({ weight: 200, _plateWeight: 90, _equipBaseWeight: 110 });
        expect(savedSets()[1]).toMatchObject({ weight: 290, _plateWeight: 180, _equipBaseWeight: 110 });
        expect(savedSets()[2]).not.toHaveProperty('_plateWeight');
    });

    it('editing one weight: plates become the new total minus the starting weight', async () => {
        await edit();
        weh.wehTapSetField('exercise_0', 0);
        weh.wehUpdateSetDraft('weight', '220');
        weh.wehCommitSet('exercise_0', 0);
        await weh.saveHistoricalEdits();
        expect(savedSets()[0]).toMatchObject({ weight: 220, _plateWeight: 110, _equipBaseWeight: 110 });
        expect(savedSets()[1]).toMatchObject({ weight: 290, _plateWeight: 180 }); // untouched
    });

    it('editing only the reps leaves the plates alone', async () => {
        await edit();
        weh.wehTapSetField('exercise_0', 1);
        weh.wehUpdateSetDraft('reps', '9');
        weh.wehCommitSet('exercise_0', 1);
        await weh.saveHistoricalEdits();
        expect(savedSets()[1]).toMatchObject({ reps: 9, weight: 290, _plateWeight: 180, _equipBaseWeight: 110 });
    });

    it('changing the machine: back to the plates, then the new starting weight', async () => {
        await edit();
        weh.wehChangeEquipment('exercise_0');
        await aw.awSharedSelectEquipment(OLY.name, OLY.id); // 20 kg bar = 44.1 lb
        await weh.saveHistoricalEdits();
        const sets = savedSets();
        expect(store.get(PATH).exercises.exercise_0).toMatchObject({ equipment: OLY.name, equipmentId: OLY.id });
        expect(sets[0]).toMatchObject({ weight: 134.1, _plateWeight: 90, _equipBaseWeight: 44.1 });
        expect(sets[1]).toMatchObject({ weight: 224.1, _plateWeight: 180, _equipBaseWeight: 44.1 });
        expect(sets[2]).toMatchObject({ weight: 300 }); // no plate record: left as logged
        expect(sets[2]).not.toHaveProperty('_plateWeight');
    });

    it('changing to a machine with no starting weight leaves the plates as the total', async () => {
        await edit();
        weh.wehChangeEquipment('exercise_0');
        await aw.awSharedSelectEquipment(PIN.name, PIN.id);
        await weh.saveHistoricalEdits();
        const [a, b] = savedSets();
        expect(a.weight).toBe(90);
        expect(b.weight).toBe(180);
        expect(a).not.toHaveProperty('_plateWeight');
        expect(a).not.toHaveProperty('_equipBaseWeight');
    });

    it('re-picking the same machine changes nothing', async () => {
        await edit();
        weh.wehChangeEquipment('exercise_0');
        await aw.awSharedSelectEquipment(LEG_PRESS.name, LEG_PRESS.id);
        weh.wehSaveNotes('exercise_0', 'same machine');
        await weh.saveHistoricalEdits();
        expect(savedSets()[0]).toMatchObject({ weight: 200, _plateWeight: 90, _equipBaseWeight: 110 });
    });
});

describe('rebaseEditedSet', () => {
    const before = { weight: 200, originalUnit: 'lbs', _plateWeight: 90, _equipBaseWeight: 110 };

    it('a unit switch converts the starting weight too', () => {
        const set = { ...before, weight: 100, originalUnit: 'kg' }; // 100 kg total
        rebaseEditedSet(set, before);
        expect(set._equipBaseWeight).toBe(49.9); // 110 lb
        expect(set._plateWeight).toBe(50.1);
    });

    it('a cleared weight drops both fields', () => {
        const set = { ...before, weight: null };
        rebaseEditedSet(set, before);
        expect(set).not.toHaveProperty('_plateWeight');
        expect(set).not.toHaveProperty('_equipBaseWeight');
    });

    it('a total below the starting weight reads as 0 plates, never negative', () => {
        const set = { ...before, weight: 100 };
        expect(rebaseEditedSet(set, before)._plateWeight).toBe(0);
    });

    it('a set with no plate record is left alone', () => {
        const set = { weight: 250, originalUnit: 'lbs' };
        rebaseEditedSet(set, { weight: 300, originalUnit: 'lbs' });
        expect(set).toEqual({ weight: 250, originalUnit: 'lbs' });
    });
});

describe('moveSetsToMachine', () => {
    it('skips bodyweight sets', () => {
        const sets = [{ isBodyweight: true, weight: 200, _plateWeight: 20, _equipBaseWeight: 180 }];
        moveSetsToMachine(sets, () => 45);
        expect(sets[0].weight).toBe(200);
    });
});

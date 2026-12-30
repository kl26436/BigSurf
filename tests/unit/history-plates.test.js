// @vitest-environment jsdom
// Dec 2026 History editor fix: on a machine with a starting weight a logged
// set stores the TOTAL in `weight` and what you loaded in `_plateWeight`
// (+ `_equipBaseWeight`). Saving a past workout dropped both, so the app read
// the total as plates and the next prefill added the base again. Real edit
// flow — open, type, change machine, Done — over the in-memory Firestore.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const { openExercise, openPage, press, done, type, typeSet, $ } = await import('../fixtures/past-workout-page.js');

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

beforeEach(() => {
    store.clear();
    AppState.currentUser = { uid: UID };
    AppState.globalUnit = 'lbs';
    AppState._cachedEquipment = [LEG_PRESS, OLY, PIN];
    store.set(PATH, workout());
    openPage(workout());
    openExercise();
});

describe('saving a past workout keeps plates and starting weight', () => {
    it('saving with no change to the sets keeps both fields', async () => {
        type($('#past-ex-note'), 'felt heavy');
        await done();
        expect(savedSets()[0]).toMatchObject({ weight: 200, _plateWeight: 90, _equipBaseWeight: 110 });
        expect(savedSets()[1]).toMatchObject({ weight: 290, _plateWeight: 180, _equipBaseWeight: 110 });
        expect(savedSets()[2]).not.toHaveProperty('_plateWeight');
    });

    it('editing one weight: plates become the new total minus the starting weight', async () => {
        typeSet(0, 'weight', '220');
        await done();
        expect(savedSets()[0]).toMatchObject({ weight: 220, _plateWeight: 110, _equipBaseWeight: 110 });
        expect(savedSets()[1]).toMatchObject({ weight: 290, _plateWeight: 180 }); // untouched
    });

    it('editing only the reps leaves the plates alone', async () => {
        typeSet(1, 'reps', '9');
        await done();
        expect(savedSets()[1]).toMatchObject({ reps: 9, weight: 290, _plateWeight: 180, _equipBaseWeight: 110 });
    });

    it('changing the machine: back to the plates, then the new starting weight', async () => {
        press('machine');
        await vi.waitFor(() => expect($('#aw-sheet')).not.toBeNull());
        await aw.awSharedSelectEquipment(OLY.name, OLY.id); // 20 kg bar = 44.1 lb
        await done();
        const sets = savedSets();
        expect(store.get(PATH).exercises.exercise_0).toMatchObject({ equipment: OLY.name, equipmentId: OLY.id });
        expect(sets[0]).toMatchObject({ weight: 134.1, _plateWeight: 90, _equipBaseWeight: 44.1 });
        expect(sets[1]).toMatchObject({ weight: 224.1, _plateWeight: 180, _equipBaseWeight: 44.1 });
        expect(sets[2]).toMatchObject({ weight: 300 }); // no plate record: left as logged
        expect(sets[2]).not.toHaveProperty('_plateWeight');
    });

    it('changing to a machine with no starting weight leaves the plates as the total', async () => {
        press('machine');
        await vi.waitFor(() => expect($('#aw-sheet')).not.toBeNull());
        await aw.awSharedSelectEquipment(PIN.name, PIN.id);
        await done();
        const [a, b] = savedSets();
        expect(a.weight).toBe(90);
        expect(b.weight).toBe(180);
        expect(a).not.toHaveProperty('_plateWeight');
        expect(a).not.toHaveProperty('_equipBaseWeight');
    });

    it('re-picking the same machine changes nothing', async () => {
        press('machine');
        await vi.waitFor(() => expect($('#aw-sheet')).not.toBeNull());
        await aw.awSharedSelectEquipment(LEG_PRESS.name, LEG_PRESS.id);
        type($('#past-ex-note'), 'same machine');
        await done();
        expect(savedSets()[0]).toMatchObject({ weight: 200, _plateWeight: 90, _equipBaseWeight: 110 });
    });
});

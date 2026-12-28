// @vitest-environment jsdom
// Dec 27 2026: on gym signal "Create" waited for the server with the sheet
// still open, so each extra tap added the exercise again. Creating is
// local-first now: one tap adds it at once, the library save runs behind it.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, net } = vi.hoisted(() => ({ store: new Map(), net: { stalled: false, refuse: false, reads: [] } }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const fs = createFirestoreMock(store);
    const slow = (fn) => (...a) => (net.stalled ? new Promise(() => {}) : fn(...a));
    return {
        ...fs,
        getDocs: (q) => { net.reads.push(q.__path); return slow(fs.getDocs)(q); },
        setDoc: (...a) => (net.refuse ? Promise.reject(new Error('permission-denied')) : slow(fs.setDoc)(...a)),
        updateDoc: slow(fs.updateDoc),
    };
});
const { toasts } = vi.hoisted(() => ({ toasts: [] }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (m) => toasts.push(m) }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const { resolveFormVideo } = await import('../../js/core/workout/form-video.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');

Element.prototype.scrollIntoView = () => {}; // jsdom has none

// The first dynamic import can take over a second on a cold run.
const soon = (fn) => vi.waitFor(fn, { timeout: 4000 });
const names = () => AppState.currentWorkout.exercises.map(e => e.name || e.machine);
// With the server stalled, let the background save get as far as the server. If it
// is still loading when the test ends, it saves into the next one.
const saveIsWaiting = () => soon(() => expect(net.reads.some(p => /customExercises/.test(p))).toBe(true));
const saved = () => [...store.entries()].filter(([k]) => k.includes('/customExercises/')).map(([, v]) => v.name);

beforeEach(() => {
    closeAllSheets();
    store.clear();
    toasts.length = 0;
    Object.assign(net, { stalled: false, refuse: false, reads: [] });
    document.body.innerHTML = '<div id="active-workout"></div>';
    AppState.currentUser = { uid: 'u1' };
    AppState.exerciseDatabase = [{ name: 'Leg Extension', machine: 'Leg Extension', bodyPart: 'Legs' }];
    AppState._cachedEquipment = [{ id: 'e1', name: 'Fly', locations: ['Gym A'], exerciseTypes: [], video: 'https://v/fly' }];
    AppState.currentWorkout = { name: 'Freestyle', exercises: [{ name: 'Leg Extension', machine: 'Leg Extension', sets: 3 }] };
    AppState.savedData = { startedAt: 't1', location: 'Gym A', exercises: { exercise_0: { sets: [] } } };
});

describe('Create in the Add exercise sheet', () => {
    it('adds the exercise and closes the sheet at once with the server stalled', async () => {
        net.stalled = true;
        aw.awAddExercise();
        aw.awCreateAndInsertExercise('Sled Drag');
        expect(names()).toEqual(['Leg Extension', 'Sled Drag']);
        expect(document.querySelector('#aw-sheet:not(.sheet--closing)')).toBeNull();
        await saveIsWaiting();
    });

    it('saves one library entry, with its id back on the record', async () => {
        aw.awCreateAndInsertExercise('Sled Drag');
        await soon(() => expect(saved()).toEqual(['Sled Drag']));
        await soon(() => expect(AppState.exerciseDatabase.find(e => e.name === 'Sled Drag').id).toMatch(/^custom_/));
    });

    it('uses the exercise you already have when only the capitals differ', () => {
        aw.awCreateAndInsertExercise('leg extension');
        expect(names()).toEqual(['Leg Extension', 'Leg Extension']);
        expect(AppState.exerciseDatabase).toHaveLength(1);
    });

    it('keeps it in the workout and says so when the library save is refused', async () => {
        net.refuse = true;
        vi.spyOn(console, 'error').mockImplementation(() => {});
        aw.awCreateAndInsertExercise('Sled Drag');
        await soon(() => expect(toasts.some(t => /didn't save/.test(t))).toBe(true));
        expect(names()).toContain('Sled Drag');
        expect(AppState.exerciseDatabase).toHaveLength(1);
    });

    it('sits under the matches, so half-typed text is not the first thing to tap', () => {
        aw.awAddExercise();
        aw.awSetAddSearch('Ex');
        const rows = [...document.querySelectorAll('#aw-add-exercise-list .ex-tile, #aw-add-exercise-list .aw-add-ex-row')].map(r => r.textContent);
        expect(rows[0]).toMatch(/Leg Extension/);
        expect(rows.at(-1)).toMatch(/Create "Ex"/);
    });
});

describe('Create in the Replace sheet', () => {
    it('swaps the exercise at once with the server stalled', async () => {
        net.stalled = true;
        aw.awCreateAndReplaceExercise(0, 'Sled Drag');
        expect(names()).toEqual(['Sled Drag']);
        await saveIsWaiting();
    });
});

describe('picking a machine', () => {
    it('closes the sheet without waiting for the server', async () => {
        net.stalled = true;
        const done = vi.fn();
        aw.awSelectEquipment(0, 'Fly', 'e1').then(done);
        await soon(() => expect(done).toHaveBeenCalled());
        expect(AppState.savedData.exercises.exercise_0.equipmentId).toBe('e1');
    });

    it('finds the form video in the machine list the workout already has', async () => {
        expect((await resolveFormVideo('Leg Extension', 'Fly')).url).toBe('https://v/fly');
        expect(net.reads).toEqual([]);
    });
});

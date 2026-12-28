// @vitest-environment jsdom
// Simpler app PR 4: one machine picker in plain words. The same list in a
// workout and everywhere else, one tap to pick, "Don't track a machine" with
// Undo, and a picked machine's name and id both reach the logged workout.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, toasts } = vi.hoisted(() => ({ store: new Map(), toasts: [] }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({
    ...(await orig()),
    showNotification: (message, type, ms, action) => toasts.push({ message, action }),
}));

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const lib = await import('../../js/core/ui/equipment-library-ui.js');
const { saveWorkoutData } = await import('../../js/core/data/data-manager.js');
const { closeAllSheets, sheetDepth } = await import('../../js/core/ui/sheet.js');
const { machineTypeLabel } = await import('../../js/core/features/machine-display.js');

Element.prototype.scrollIntoView = () => {};

const soon = (fn) => vi.waitFor(fn, { timeout: 4000 });
const LP = { id: 'eq_lp', name: 'Arsenal Leg Press', equipmentType: 'Plate-Loaded', locations: ['Gym A'], exerciseTypes: ['Leg Press'] };
const HACK = { id: 'eq_h', name: 'Hoist Hack Squat', equipmentType: 'Selectorized', locations: ['Gym A'], exerciseTypes: [] };
const FAR = { id: 'eq_f', name: 'Cybex Leg Press', equipmentType: 'Plate-Loaded', locations: ['Gym B'], exerciseTypes: [] };
const row = () => AppState.savedData.exercises.exercise_0;
const live = () => AppState.currentWorkout.exercises[0];
const template = () => store.get('users/u1/workoutTemplates/legs');
const list = () => document.getElementById('aw-equip-list');
const titles = () => [...list().querySelectorAll('.aw-equip-section__title')].map(t => t.textContent);
const names = () => [...list().querySelectorAll('.js-row__name')].map(n => n.textContent.trim());
const topTitle = () => document.querySelector('#aw-sheet .sheet__title').textContent;

function start(exercise, saved = {}) {
    AppState.currentWorkout = { name: 'Legs', exercises: [{ sets: 3, reps: 10, ...exercise }] };
    AppState.savedData = {
        workoutId: 'w1', date: '2026-12-28', workoutType: 'Legs', templateId: 'legs', startedAt: 't1', location: 'Gym A',
        exercises: { exercise_0: { name: exercise.machine, sets: [{ reps: 10, weight: 200, completed: true }], ...saved } },
    };
    AppState.workoutPlans = [{ id: 'legs', name: 'Legs', isCustom: true, exercises: [{ name: exercise.machine, sets: 3, reps: 10, equipment: exercise.equipment || null, ...(exercise.equipmentId ? { equipmentId: exercise.equipmentId } : {}) }] }];
}

beforeEach(() => {
    closeAllSheets({ immediate: true });
    store.clear();
    toasts.length = 0;
    document.body.innerHTML = '<div class="app-container"></div><div id="active-workout"></div>';
    window.openQuickAddSheet = lib.openQuickAddSheet;
    AppState.currentUser = { uid: 'u1' };
    AppState.exerciseDatabase = [
        { name: 'Leg Press', machine: 'Leg Press', bodyPart: 'Legs', equipmentType: 'Machine' },
        { name: 'Bench Press', machine: 'Bench Press', bodyPart: 'Chest', equipmentType: 'Barbell' },
    ];
    const docs = [LP, HACK, FAR].map(d => structuredClone(d));
    AppState._cachedEquipment = docs;
    docs.forEach(d => store.set(`users/u1/equipment/${d.id}`, structuredClone(d)));
    start({ machine: 'Leg Press', name: 'Leg Press' });
});

describe('the list', () => {
    it('is titled by what you pick, in plain words, with no empty sections', () => {
        aw.awOpenEquipmentSheet(0);
        expect(topTitle()).toBe('Which machine are you on?');
        expect(titles()).toEqual(['Does Leg Press', 'Also at Gym A']);
        const text = document.getElementById('aw-sheet').textContent;
        expect(text).toContain('You load plates');
        expect(text).toContain('Pin and weight stack');
        expect(text).not.toMatch(/Skip equipment|Selectorized|Plate-Loaded|assigned to this exercise yet|Tap to add|Free weights/);
        expect(names().at(-1)).toBe("Don't track a machine");
    });

    it('reads the same outside a workout', async () => {
        await aw.openSharedEquipmentSheet({ exerciseName: 'Leg Press', onSelect: () => {} });
        expect(topTitle()).toBe('Which machine?');
        expect(titles()).toEqual(['Does Leg Press', 'Also at Gym A', 'Your other machines']);
        expect(document.getElementById('aw-sheet').textContent).not.toMatch(/Skip equipment|Selectorized|Plate-Loaded|assigned to this exercise yet/);
    });

    it('a barbell lift asks which bar and offers one plain Barbell', () => {
        start({ machine: 'Bench Press', name: 'Bench Press' });
        aw.awOpenEquipmentSheet(0);
        expect(topTitle()).toBe('Which bar?');
        expect(names()[0]).toBe('Barbell');
        expect(titles()).not.toContain('Common ones');
        expect(names().at(-1)).toBe("Don't track a bar");
    });

    it('nothing used yet: common ones, in a workout and outside it', async () => {
        AppState._cachedEquipment = [];
        store.clear();
        aw.awOpenEquipmentSheet(0);
        expect(titles()[0]).toBe('Common ones');
        closeAllSheets({ immediate: true });
        const picks = [];
        await aw.openSharedEquipmentSheet({ exerciseName: 'Leg Press', onSelect: (n, id) => picks.push([n, id]) });
        expect(titles()[0]).toBe('Common ones');
        await Promise.all([aw.awSharedPickSuggestedMachine(0), aw.awSharedPickSuggestedMachine(0)]);
        expect(picks).toHaveLength(1);
        expect(picks[0][1]).toBeTruthy();
    });

    it('a search finds a machine at another gym and hides "Don\'t track"', () => {
        aw.awOpenEquipmentSheet(0);
        aw.awEquipSearch(0, 'cybex');
        expect(names()[0]).toBe('Cybex Leg Press');
        expect(names()).not.toContain("Don't track a machine");
    });

    it('the words change, the stored type does not', () => {
        expect(machineTypeLabel('Plate-Loaded')).toBe('You load plates');
        expect(machineTypeLabel('Cable')).toBe('Cable');
        expect(machineTypeLabel(undefined)).toBe('');
        expect(AppState._cachedEquipment[0].equipmentType).toBe('Plate-Loaded');
    });
});

describe('searching while lifting', () => {
    const makers = () => [...list().querySelectorAll('.js-row__info')].map(n => n.textContent.replace(/\s+/g, ' ').trim());

    it("a typo in the maker's name still finds your machine", () => {
        aw.awOpenEquipmentSheet(0);
        aw.awEquipSearch(0, 'aresenal leg press');
        expect(names()).toContain('Arsenal Leg Press');
        expect(names()).not.toContain('Cybex Leg Press');
    });

    it("your Panatta Chest Press doesn't hide the other makers'", () => {
        AppState._cachedEquipment = [];
        aw.awOpenEquipmentSheet(0);
        aw.awEquipSearch(0, 'hoist chest press');
        const before = makers();
        expect(names().some(n => /Hoist.*Chest Press/.test(n))).toBe(true);
        AppState._cachedEquipment = [{ id: 'p', name: 'Panatta — Chest Press', brand: 'Panatta', function: 'Chest Press', equipmentType: 'Machine', locations: [], exerciseTypes: [] }];
        aw.awEquipSearch(0, 'hoist chest press');
        expect(makers()).toEqual(before);
    });
});

describe('a picked machine reaches the logged workout', () => {
    const stored = () => [...store.entries()].find(([k]) => k.startsWith('users/u1/workouts/'))?.[1];
    const bothMatch = (eq) => {
        expect(row()).toMatchObject({ equipment: eq.name, equipmentId: eq.id });
        expect(live()).toMatchObject({ equipment: eq.name, equipmentId: eq.id });
    };

    it('from the list, name and id, with the sets kept', async () => {
        aw.awOpenEquipmentSheet(0);
        const tap = [...list().querySelectorAll('[data-pick]')].find(r => r.textContent.includes(HACK.name)).getAttribute('onclick');
        expect(tap).toContain(HACK.id);
        await aw.awSelectEquipment(0, HACK.name, HACK.id);
        bothMatch(HACK);
        await saveWorkoutData(AppState);
        expect(stored().exercises.exercise_0).toMatchObject({ equipment: HACK.name, equipmentId: HACK.id });
        expect(stored().exercises.exercise_0.sets[0]).toMatchObject({ reps: 10, weight: 200, completed: true });
    });

    it('from a catalog search', async () => {
        row().sets[0].completed = false;
        aw.awOpenEquipmentSheet(0);
        aw.awEquipSearch(0, 'hammer strength leg press');
        await aw.awAddCatalogMachine(0, 0);
        const eq = AppState._cachedEquipment.find(e => e.id === row().equipmentId)
            || store.get(`users/u1/equipment/${row().equipmentId}`);
        expect(eq.name).toBe(row().equipment);
        bothMatch({ name: row().equipment, id: row().equipmentId });
        await saveWorkoutData(AppState);
        expect(stored().exercises.exercise_0).toMatchObject({ equipment: eq.name, equipmentId: row().equipmentId });
    });
});

describe("Don't track a machine", () => {
    beforeEach(() => {
        start({ machine: 'Leg Press', name: 'Leg Press', equipment: LP.name, equipmentId: LP.id }, { equipment: LP.name, equipmentId: LP.id });
    });

    it('clears name and id here and in the saved workout; Undo puts all of it back', async () => {
        await aw.awSkipEquipment(0);
        expect([row().equipment, row().equipmentId, live().equipment, live().equipmentId]).toEqual([null, null, null, null]);
        expect(row().equipmentExplicitNone).toBe(true);
        await soon(() => expect(template().exercises[0].equipment).toBeFalsy());
        expect(template().exercises[0].equipmentId).toBeFalsy();
        expect(toasts.at(-1).message).toBe('Machine off for Leg Press');

        toasts.at(-1).action.onClick();
        expect(row()).toMatchObject({ equipment: LP.name, equipmentId: LP.id });
        expect(row()).not.toHaveProperty('equipmentExplicitNone');
        expect(live()).toMatchObject({ equipment: LP.name, equipmentId: LP.id });
        await soon(() => expect(template().exercises[0]).toMatchObject({ equipment: LP.name, equipmentId: LP.id }));
        expect(row().sets[0]).toMatchObject({ weight: 200, completed: true });
    });

    it('Undo follows the exercise when the list was reordered', async () => {
        await aw.awSkipEquipment(0);
        const { exercises } = AppState.currentWorkout;
        exercises.unshift({ machine: 'Bench Press', name: 'Bench Press' });
        AppState.savedData.exercises = { exercise_0: { sets: [] }, exercise_1: AppState.savedData.exercises.exercise_0 };
        toasts.at(-1).action.onClick();
        expect(AppState.savedData.exercises.exercise_1.equipmentId).toBe(LP.id);
        expect(AppState.savedData.exercises.exercise_0.equipmentId).toBeUndefined();
    });

    it('a machine switched to just for today leaves the saved workout alone', async () => {
        row().sets[0].completed = false; // a set done on the first machine would stay there
        await aw.awSelectEquipment(0, HACK.name, HACK.id);
        await aw.awSkipEquipment(0);
        expect(row().equipmentId).toBeNull();
        await new Promise(r => setTimeout(r, 50));
        expect(template()).toBeUndefined(); // never saved
        expect(AppState.workoutPlans[0].exercises[0]).toMatchObject({ equipment: LP.name, equipmentId: LP.id });
        toasts.find(t => t.action).action.onClick();
        expect(row()).toMatchObject({ equipment: HACK.name, equipmentId: HACK.id });
        expect(AppState.workoutPlans[0].exercises[0].equipmentId).toBe(LP.id);
    });

    it('with nothing picked it says nothing and saves no template', async () => {
        start({ machine: 'Leg Press', name: 'Leg Press' });
        await aw.awSkipEquipment(0);
        expect(toasts).toEqual([]);
        expect(row().equipmentExplicitNone).toBe(true);
        expect(template()).toBeUndefined();
    });
});

describe('Browse by body part', () => {
    // The whole catalog takes over half a second to draw here, so where only the
    // picking matters the list is searched down to a few machines.
    const few = { initialSearch: 'leg press' };
    const rowRef = () => document.querySelector('#qa-sheet .qa-row[onclick]').getAttribute('onclick').match(/'([^']+)'/)[1];

    it('one tap picks; a double tap adds one machine', async () => {
        const onDone = vi.fn();
        await lib.openQuickAddSheet('Gym A', { onDone, ...few });
        expect(document.getElementById('qa-add-btn')).toBeNull();
        const ref = rowRef();
        await Promise.all([lib.toggleQuickAddRow(ref), lib.toggleQuickAddRow(ref)]);
        expect(onDone).toHaveBeenCalledTimes(1);
        expect(onDone.mock.calls[0][0]).toHaveLength(1);
        expect(onDone.mock.calls[0][0][0]).toMatchObject({ catalogRef: ref, id: expect.any(String) });
        expect([...store.values()].filter(d => d.catalogRef === ref)).toHaveLength(1);
    });

    it('in a workout the pick lands on the exercise with its id', async () => {
        row().sets[0].completed = false;
        aw.awOpenEquipmentSheet(0);
        aw.awOpenCatalogQuickAdd(0);
        await soon(() => expect(document.querySelector('#qa-sheet .qa-row')).not.toBeNull());
        await lib.toggleQuickAddRow(rowRef());
        const eq = store.get(`users/u1/equipment/${row().equipmentId}`);
        expect(eq.name).toBe(row().equipment);
        expect(live().equipmentId).toBe(row().equipmentId);
        expect(toasts).toEqual([]);
    });

    it('closing it goes back to the picker; leaving the screen does not', async () => {
        const onDone = vi.fn();
        await lib.openQuickAddSheet('Gym A', { onDone, ...few });
        lib.closeQuickAddSheet();
        expect(onDone).toHaveBeenCalledWith([]);
        onDone.mockClear();
        await lib.openQuickAddSheet('Gym A', { onDone, ...few });
        closeAllSheets();
        expect(onDone).not.toHaveBeenCalled();
        expect(sheetDepth()).toBe(0);
    });

    it('going back while it saves does not pick it', async () => {
        const onDone = vi.fn();
        await lib.openQuickAddSheet('Gym A', { onDone, ...few });
        const saving = lib.toggleQuickAddRow(rowRef());
        lib.closeQuickAddSheet();
        await saving;
        expect(onDone.mock.calls).toEqual([[[]]]);
    });

    it('a machine you renamed is picked, not added again', async () => {
        await lib.openQuickAddSheet('Gym A', { onDone: () => {}, ...few });
        const ref = rowRef();
        closeAllSheets({ immediate: true });
        const mine = (id, name, gym) => ({ id, name, catalogRef: ref, equipmentType: 'Machine', locations: [gym], exerciseTypes: [] });
        const docs = [mine('eq_b', 'Old one at B', 'Gym B'), mine('eq_mine', 'The red one', 'Gym A')];
        docs.forEach(d => store.set(`users/u1/equipment/${d.id}`, d));
        AppState._cachedEquipment = docs;
        const count = () => [...store.values()].filter(d => d.catalogRef === ref).length;
        const onDone = vi.fn();
        await lib.openQuickAddSheet('Gym A', { onDone, ...few });
        await lib.toggleQuickAddRow(ref);
        expect(onDone.mock.calls[0][0][0]).toMatchObject({ id: 'eq_mine', name: 'The red one' });
        expect(count()).toBe(2);
        // At a gym that has none, it's yours from elsewhere, now tagged here too.
        await lib.openQuickAddSheet('Gym C', { onDone, ...few });
        await lib.toggleQuickAddRow(ref);
        expect(count()).toBe(2);
    });

    it('from the Equipment page a tap still only ticks', async () => {
        await lib.openQuickAddSheet('Gym A');
        lib.toggleQuickAddRow(rowRef());
        expect(document.getElementById('qa-counter').textContent).toBe('1');
        expect([...store.keys()].filter(k => k.includes('/equipment/'))).toHaveLength(3);
    });
});

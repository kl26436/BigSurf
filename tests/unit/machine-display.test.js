// @vitest-environment jsdom
// A machine shows only where one was picked, unless the setting is on (simpler
// app, PR 3). Everything else stays quiet, with a way in from the ⚙ menu.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { machineLineState, machinePrompt, needsNoMachine, startsWithMachinesShown } = await import('../../js/core/features/machine-display.js');
const { decideShowMachines, loadUserSettings } = await import('../../js/core/ui/settings-ui.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');

Element.prototype.scrollIntoView = () => {};

const press = { id: 'e1', name: 'Chest Press', equipmentType: 'Selectorized', locations: ['Planet Fitness'] };
const bar = { id: 'e2', name: 'Barbell', equipmentType: 'Barbell', locations: ['Planet Fitness'] };

function show(exercise, { gym = null, always = null } = {}) {
    AppState.currentWorkout = { name: 'Push', exercises: [{ sets: 1, reps: 8, ...exercise }] };
    AppState.savedData = {
        workoutType: 'Push', location: gym,
        exercises: { exercise_0: { sets: [{ reps: 8, weight: 100, originalUnit: 'lbs', completed: false }] } },
    };
    AppState.settings = { showMachineAlways: always, seenTips: ['exercise-sets'], autofillHintSeen: true };
    aw.renderAll();
    return document.querySelector('.aw-equip-line')?.textContent.replace(/\s+/g, ' ').trim() ?? null;
}
function menu() {
    aw.awToggleExerciseMenu(0);
    const items = [...document.querySelectorAll('.aw-ex-menu__item')].map((b) => b.textContent.trim());
    aw.awCloseMenus();
    return items;
}

beforeEach(() => {
    document.body.innerHTML = '<div id="active-workout"></div>';
    AppState.exerciseUnits = {};
    AppState.globalUnit = 'lbs';
    AppState.workoutStartTime = new Date();
    AppState.currentSessionBodyWeightLbs = 180;
    AppState._cachedEquipment = [press, bar];
    AppState.exerciseDatabase = [
        { name: 'Bench Press', equipmentType: 'Barbell' }, { name: 'Hammer Curls', equipmentType: 'Dumbbell' },
    ];
});

describe('the line on the lift screen', () => {
    const picked = { name: 'Seated Chest Press', equipment: 'Chest Press', equipmentId: 'e1' };
    const none = { name: 'Seated Chest Press' };

    it('setting off: only where a machine was picked', () => {
        expect(show(none)).toBeNull();
        expect(show({ name: 'Pull-up' })).toBeNull();
        expect(show(picked)).toBe('Chest Press');
        expect(show(picked, { gym: 'Planet Fitness' })).toBe('Chest Press');
    });

    it('setting on: asks on the rest', () => {
        expect(show(none, { always: true })).toBe('Which machine?');
        expect(show({ name: 'Bench Press' }, { always: true })).toBe('Which bar?');
        expect(show(picked, { always: true })).toBe('Chest Press');
    });

    it('at another gym: says where it is from and asks', () => {
        const text = 'Chest Press at Planet Fitness. Which one here?';
        expect(show(picked, { gym: 'Marriott' })).toBe(text);
        expect(show(picked, { gym: 'Marriott', always: true })).toBe(text);
        expect(show({ name: 'Bench Press', equipment: 'Barbell', equipmentId: 'e2' }, { gym: 'Marriott' })).toBe('Barbell');
    });

    it('an unknown machine or no gym never claims it is elsewhere', () => {
        expect(machineLineState({ equipmentName: 'X', gym: 'Marriott' }).kind).toBe('machine');
        expect(machineLineState({ equipmentName: 'X', equipDoc: press }).kind).toBe('machine');
    });
});

describe('the ⚙ menu', () => {
    it('offers a way in when nothing is picked', () => {
        show({ name: 'Seated Chest Press' });
        expect(menu()).toContain('Track which machine I use');
        show({ name: 'Bench Press' });
        expect(menu()).toContain('Choose a bar');
    });
    it('says nothing for dumbbells, or once one is picked', () => {
        show({ name: 'Hammer Curls' });
        expect(menu().join()).not.toMatch(/Track|Choose/);
        show({ name: 'Seated Chest Press', equipment: 'Chest Press', equipmentId: 'e1' });
        expect(menu().join()).not.toMatch(/Track|Choose/);
    });
    it('does not ask which machine for bodyweight and band exercises', () => {
        const lib = [{ name: 'Bird Dog', equipmentType: 'Bodyweight' }, { name: 'Band Row', equipmentType: 'Band' }, { name: 'Leg Press', equipmentType: 'Machine' }];
        expect(lib.map(e => needsNoMachine({ name: e.name }, lib))).toEqual([true, true, false]);
        expect(needsNoMachine({ name: 'My thing' }, lib)).toBe(false);
    });
    it('offers it for an exercise that is not in the library', () => {
        expect(machinePrompt({ name: 'My thing' }, []).link).toBe('Track which machine I use');
    });
});

describe('starting the setting from history', () => {
    const w = (n, equipment) => Array.from({ length: n }, (_, i) => ({
        date: `2026-01-0${i + 1}`, completedAt: 'x', exercises: { exercise_0: { sets: [{}], equipment } },
    }));

    it('needs five finished workouts, and half with a machine', () => {
        expect(startsWithMachinesShown(undefined)).toBeNull();
        expect(startsWithMachinesShown(w(4, 'a'))).toBeNull();
        expect(startsWithMachinesShown(w(5, 'a'))).toBe(true);
        expect(startsWithMachinesShown(w(5, null))).toBe(false);
    });

    it('decides once; a choice, an empty history or unread settings are left alone', async () => {
        AppState.currentUser = null;
        AppState.settings = { showMachineAlways: null };
        decideShowMachines(w(5, 'a')); // settings never read
        expect(AppState.settings.showMachineAlways).toBeNull();

        AppState.currentUser = { uid: 'u1' };
        store.set('users/u1/preferences/settings', { weightUnit: 'lbs' });
        await loadUserSettings();
        decideShowMachines([]);
        expect(AppState.settings.showMachineAlways).toBeNull();
        decideShowMachines(w(5, 'a'));
        expect(AppState.settings.showMachineAlways).toBe(true);
        AppState.settings.showMachineAlways = false;
        decideShowMachines(w(5, 'a'));
        expect(AppState.settings.showMachineAlways).toBe(false);
    });
});

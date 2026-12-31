// @vitest-environment jsdom
// "I'm on a different machine": the exercise follows the machine, sets already
// done stay where they were done, and the plan only changes when asked, for
// that gym only. Real modules over the in-memory Firestore.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, toasts } = vi.hoisted(() => ({ store: new Map(), toasts: [] }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (message) => toasts.push(message) }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { exerciseFor, switchesIn, rowAtGym, gymLines } = await import('../../js/core/features/machine-switch.js');
const { showSwitches } = await import('../../js/core/workout/completion-switches.js');
const { swapForToday } = await import('../../js/core/workout/something-else-ui.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const { clearAllWorkoutsCache } = await import('../../js/core/data/data-manager.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');

Element.prototype.scrollIntoView = () => {};
const soon = (fn) => vi.waitFor(fn, { timeout: 4000 });

const lib = [
    { name: 'Seated Chest Press', bodyPart: 'Chest', equipmentType: 'Machine' },
    { name: 'Incline Chest Press (Machine)', bodyPart: 'Chest', equipmentType: 'Machine' },
    { name: 'Pec Deck', bodyPart: 'Chest', equipmentType: 'Machine' },
    { name: 'Leg Press', bodyPart: 'Legs', equipmentType: 'Machine' },
    { name: 'Lat Pulldown', bodyPart: 'Back', equipmentType: 'Machine' },
    { name: 'Bench Press', bodyPart: 'Chest', equipmentType: 'Barbell' },
];
const m = (id, name, exerciseTypes, extra = {}) => ({ id, name, equipmentType: 'Plate-Loaded', locations: ['Home Gym'], exerciseTypes, ...extra });
const FLAT = m('flat', 'Acme Chest Press', ['Seated Chest Press']);
const FLAT2 = m('flat2', 'Zenith Chest Press', ['Seated Chest Press']);
const INC = m('inc', 'Acme Incline Press', ['Incline Chest Press (Machine)'], { locations: ['Home Gym', 'Away Gym'] });
const MULTI = m('multi', 'Acme Multi Press', ['Incline Chest Press (Machine)', 'Pec Deck']);
const docs = [FLAT, FLAT2, INC, MULTI];
const ask = (exercise, doc, isNew) => exerciseFor({ exercise, doc, library: lib, isNew });

describe('which exercise a machine is for', () => {
    it('stays when it does this one, follows to its only one, asks when it does several', () => {
        expect(ask('Seated Chest Press', FLAT2)).toEqual({ do: 'stay' });
        expect(ask('Seated Chest Press', INC)).toEqual({ do: 'follow', to: 'Incline Chest Press (Machine)' });
        expect(ask('Seated Chest Press', MULTI)).toEqual({ do: 'choose', options: ['Incline Chest Press (Machine)', 'Pec Deck'], guess: false });
    });
    it('one leg at a time, and calf raises on a leg press, are not another machine', () => {
        const press = m('lp', 'Acme Leg Press', ['Leg Press']);
        expect(ask('Single-Leg Leg Press', press).do).toBe('stay');
        expect(ask('Leg Press Calf Raise', press).do).toBe('stay');
    });
    it('free weights and benches never change the exercise', () => {
        expect(ask('Seated Chest Press', m('b', 'Barbell', ['Bench Press'], { equipmentType: 'Barbell' })).do).toBe('stay');
        expect(ask('Seated Chest Press', m('r', 'Flat Bench', ['Bench Press'], { equipmentType: 'Bench' })).do).toBe('stay');
    });
    it('a machine nothing is known about is a guess from its name, never a silent change', () => {
        expect(ask('Seated Chest Press', m('n', 'Acme Lat Pulldown', []))).toMatchObject({ do: 'choose', guess: true, options: expect.arrayContaining(['Lat Pulldown']) });
        expect(ask('Lat Pulldown', m('n', 'Precor Chest Press', []))).toEqual({ do: 'choose', options: ['Seated Chest Press', 'Incline Chest Press (Machine)'], guess: true });
        expect(ask('Seated Chest Press', m('n', 'Precor Chest Press', []), true).do).toBe('stay');
        expect(ask('Seated Chest Press', m('n', 'Acme X200', [])).do).toBe('stay');
        expect(ask('Seated Chest Press', m('n', 'Acme X200', []), true)).toEqual({ do: 'choose', options: [], guess: true });
    });
});

const tpl = (rows) => ({ id: 'push', name: 'Push', exercises: rows });
const planRow = (extra = {}) => ({ name: 'Seated Chest Press', machine: 'Seated Chest Press', equipment: FLAT.name, equipmentId: FLAT.id, sets: 3, reps: 10, ...extra });
const live = (i = 0) => AppState.currentWorkout.exercises[i];
const saved = (i = 0) => AppState.savedData.exercises[`exercise_${i}`];
const names = () => AppState.currentWorkout.exercises.map(e => e.name);
const note = () => document.querySelector('.aw-switch-note');

function start(done = 0) {
    const row = planRow();
    AppState.currentWorkout = { name: 'Push', exercises: [structuredClone(row), { name: 'Lat Pulldown', machine: 'Lat Pulldown', sets: 3, reps: 10 }] };
    AppState.savedData = {
        workoutId: 'now', date: '2026-12-28', workoutType: 'Push', templateId: 'push', startedAt: '2026-12-28T17:00:00Z', location: 'Home Gym',
        exercises: { exercise_0: { equipment: FLAT.name, equipmentId: FLAT.id, sets: [0, 1, 2].map(i => ({ reps: 10, weight: 100, completed: i < done })) } },
    };
    aw.renderActiveWorkout();
}

beforeEach(() => {
    closeAllSheets({ immediate: true });
    store.clear();
    toasts.length = 0;
    document.body.innerHTML = '<div class="app-container"></div><div id="active-workout"></div>';
    AppState.currentUser = { uid: 'u1' };
    AppState.exerciseDatabase = lib;
    AppState.exerciseUnits = {};
    AppState._cachedEquipment = docs.map(d => structuredClone(d));
    AppState._cachedLocations = [{ id: 'g1', name: 'Home Gym' }, { id: 'g2', name: 'Away Gym' }];
    AppState._cachedEquipment.forEach(d => store.set(`users/u1/equipment/${d.id}`, structuredClone(d)));
    const t = tpl([planRow(), { name: 'Lat Pulldown', machine: 'Lat Pulldown', sets: 3, reps: 10 }]);
    AppState.workoutPlans = [structuredClone(t)];
    store.set('users/u1/workoutTemplates/push', structuredClone(t));
    clearAllWorkoutsCache();
});

describe('changing machines while lifting', () => {
    it('the exercise follows, the old one is not linked to the machine, and it says so', async () => {
        start();
        await aw.awSelectEquipment(0, INC.name, INC.id);
        expect(names()).toEqual(['Incline Chest Press (Machine)', 'Lat Pulldown']);
        expect(saved()).toMatchObject({ equipment: INC.name, equipmentId: INC.id });
        expect(live()).toMatchObject({ _inPlanAs: 'Seated Chest Press', _switch: { planned: 'Seated Chest Press', from: FLAT.name, fromId: 'flat' } });
        expect(AppState._cachedEquipment.find(e => e.id === 'inc').exerciseTypes).toEqual(INC.exerciseTypes);
        expect(note().textContent).toContain('Exercise changed');
        expect(note().textContent).toContain('Now Incline Chest Press (Machine)');
        expect(note().textContent).toContain('Was Seated Chest Press');
        expect(note().textContent).toContain('I’m doing Seated Chest Press on this machine');
    });

    it('Got it closes the card and keeps the change, before any set is logged', async () => {
        start();
        await aw.awSelectEquipment(0, INC.name, INC.id);
        await aw.awSwitchOk();
        expect(note()).toBeNull();
        expect(names()[0]).toBe('Incline Chest Press (Machine)');
        expect(saved(0).equipmentId).toBe('inc');
    });

    it('sets already done stay on the first machine and exercise', async () => {
        start(2);
        await aw.awSelectEquipment(0, INC.name, INC.id);
        expect(names()).toEqual(['Seated Chest Press', 'Incline Chest Press (Machine)', 'Lat Pulldown']);
        expect(saved(0)).toMatchObject({ equipmentId: 'flat' });
        expect(saved(0).sets.map(s => s.weight)).toEqual([100, 100]);
        expect(live(1).sets).toBe(1);
        expect(saved(1).equipmentId).toBe('inc');
    });

    it('another machine for the same exercise: only the machine changes, and done sets stay too', async () => {
        start();
        await aw.awSelectEquipment(0, FLAT2.name, FLAT2.id);
        expect(names()).toEqual(['Seated Chest Press', 'Lat Pulldown']);
        expect(note()).toBeNull();
        start(1);
        await aw.awSelectEquipment(0, FLAT2.name, FLAT2.id);
        expect([saved(0).equipmentId, saved(1).equipmentId]).toEqual(['flat', 'flat2']);
        expect(note().textContent).toContain('stays on the other machine');
        expect(note().textContent).not.toContain('on this machine');
        expect(note().textContent).toContain(`Was ${FLAT.name}`);
        expect(note().textContent).toContain('Machine changed');
    });

    it('Undo puts everything back', async () => {
        start(2);
        await aw.awSelectEquipment(0, INC.name, INC.id);
        await aw.awSwitchUndo();
        expect(names()).toEqual(['Seated Chest Press', 'Lat Pulldown']);
        expect(saved(0)).toMatchObject({ equipmentId: 'flat' });
        expect(saved(0).sets).toHaveLength(3);
        expect(note()).toBeNull();
    });

    it('Keep has the old exercise on the new machine, and it is right from then on', async () => {
        start();
        await aw.awSelectEquipment(0, INC.name, INC.id);
        await aw.awSwitchKeep();
        expect(names()).toEqual(['Seated Chest Press', 'Lat Pulldown']);
        expect(saved(0).equipmentId).toBe('inc');
        await soon(() => expect(ask('Seated Chest Press', AppState._cachedEquipment.find(e => e.id === 'inc')).do).toBe('stay'));
    });

    it('sets that were on the new machine all along can come along', async () => {
        start(2);
        await aw.awSelectEquipment(0, INC.name, INC.id);
        await aw.awSwitchMoveSets();
        expect(names()).toEqual(['Incline Chest Press (Machine)', 'Lat Pulldown']);
        expect(saved(0).equipmentId).toBe('inc');
        expect(saved(0).sets.filter(s => s.completed)).toHaveLength(2);
        await aw.awSwitchUndo();
        expect(names()).toEqual(['Seated Chest Press', 'Lat Pulldown']);
        expect(saved(0).equipmentId).toBe('flat');
    });

    it('a machine with several exercises asks, and closing it changes nothing', async () => {
        start();
        await aw.awSelectEquipment(0, MULTI.name, MULTI.id);
        const picks = () => [...document.querySelectorAll('#machine-switch-sheet [data-pick]')];
        expect(picks().map(b => b.dataset.pick)).toEqual(['0', '1', 'other', 'keep']);
        expect(names()[0]).toBe('Seated Chest Press');
        expect(saved(0).equipmentId).toBe('flat');
        picks()[1].click();
        await soon(() => expect(names()[0]).toBe('Pec Deck'));
        await soon(() => expect(saved(0)?.equipmentId).toBe('multi'));
    });

    it('back to the planned machine is no switch at all', async () => {
        start();
        await aw.awSelectEquipment(0, INC.name, INC.id);
        await aw.awSelectEquipment(0, FLAT.name, FLAT.id);
        expect(live()).toMatchObject({ name: 'Seated Chest Press' });
        expect(live()._inPlanAs).toBeUndefined();
    });

    it('the coach saying the machine is taken goes the same way', async () => {
        start(1);
        const done = await swapForToday(0, { name: 'Seated Chest Press', equipment: INC.name });
        expect(done).toEqual({ name: `Incline Chest Press (Machine) on ${INC.name}`, kept: 1 });
        expect(names().slice(0, 2)).toEqual(['Seated Chest Press', 'Incline Chest Press (Machine)']);
        start();
        expect(await swapForToday(0, { name: 'Seated Chest Press', equipment: MULTI.name })).toMatchObject({ asking: true });
    });
});

describe('when the workout is done', () => {
    const TO = { name: 'Incline Chest Press (Machine)', equipment: INC.name, equipmentId: INC.id };
    const workout = (date, gym, to = TO) => ({
        id: `w${date}`, workoutId: `w${date}`, date, startedAt: `${date}T17:00:00Z`, completedAt: `${date}T18:00:00Z`, templateId: 'push', workoutType: 'Push', location: gym,
        exerciseNames: { exercise_0: to ? to.name : 'Seated Chest Press' },
        exercises: { exercise_0: { ...(to ? { equipment: to.equipment, equipmentId: to.equipmentId } : { equipment: FLAT.name, equipmentId: FLAT.id }), sets: [{ reps: 10, weight: 80, completed: true }] } },
        originalWorkout: { exercises: [to ? { name: to.name, _inPlanAs: 'Seated Chest Press', _switch: { planned: 'Seated Chest Press', from: FLAT.name, fromId: FLAT.id } } : planRow()] },
    });
    const rows = () => store.get('users/u1/workoutTemplates/push').exercises;
    const show = async (w, before = []) => {
        before.forEach(b => store.set(`users/u1/workouts/${b.id}`, b));
        clearAllWorkoutsCache();
        document.body.innerHTML += '<div id="sw"></div>';
        await showSwitches(document.getElementById('sw'), w);
        return document.getElementById('sw');
    };

    it('is one quiet line the first time, and the workout is not changed', async () => {
        const el = await show(workout('2026-12-28', 'Home Gym'));
        expect(el.textContent).toContain('Incline Chest Press (Machine) was just for today. Next time you’ll be back on Seated Chest Press.');
        expect(el.querySelector('.completion-switch--ask')).toBeNull();
        expect(rows()[0].name).toBe('Seated Chest Press');
    });

    it('nothing switched, a built-in workout, or no sets done on it: nothing shown', async () => {
        expect((await show(workout('2026-12-28', 'Home Gym', null))).innerHTML).toBe('');
        document.getElementById('sw').remove();
        expect((await show({ ...workout('2026-12-28', 'Home Gym'), templateIsDefault: true })).innerHTML).toBe('');
        const w = workout('2026-12-28', 'Home Gym');
        w.exercises.exercise_0.sets[0].completed = false;
        expect(switchesIn(w, tpl([planRow()]), { docs })).toEqual([]);
    });

    it('asks when the same switch was made last time there; not after another gym or another machine', () => {
        const why = (before) => switchesIn(workout('2026-12-28', 'Home Gym'), tpl([planRow()]), { docs, workouts: before })[0].why;
        expect(why([workout('2026-12-21', 'Home Gym')])).toBe('again');
        expect(why([workout('2026-12-14', 'Home Gym'), workout('2026-12-21', 'Home Gym', null)])).toBeNull();
        expect(why([workout('2026-12-21', 'Away Gym')])).toBeNull();
    });

    it('asks at a gym without the planned machine; From now on counts there only, and Undo takes it back', async () => {
        const home = ['2026-12-01', '2026-12-08', '2026-12-15'].map(d => workout(d, 'Home Gym', null));
        const el = await show(workout('2026-12-28', 'Away Gym'), home);
        expect(el.textContent).toContain('Do Incline Chest Press (Machine) here from now on?');
        expect(el.textContent).toContain('Acme Chest Press isn’t saved at Away Gym. At Home Gym, your plan stays on Seated Chest Press.');
        el.querySelector('[data-from-now-on]').click();
        await soon(() => expect(el.textContent).toContain('at Away Gym from now on.'));
        const row = rows()[0];
        expect(row).toMatchObject({ name: 'Seated Chest Press', equipmentId: 'flat' });
        expect(gymLines(row)).toEqual([{ gym: 'Away Gym', gymId: 'g2', what: TO.name }]);
        expect(rowAtGym(row, 'Home Gym', 'g1', lib).name).toBe('Seated Chest Press');
        expect(rowAtGym(row, 'Away Gym', 'g2', lib)).toMatchObject({ name: TO.name, equipmentId: 'inc', sets: 3, _inPlanAs: 'Seated Chest Press' });
        expect(switchesIn(workout('2026-12-29', 'Away Gym'), tpl([row]), { docs, gymId: 'g2' })).toEqual([]);
        await soon(() => expect(el.querySelector('[data-undo]')).not.toBeNull());
        el.querySelector('[data-undo]').click();
        await soon(() => expect(rows()[0].atGyms).toBeUndefined());
    });

    it('at the usual gym the plan itself changes, and the other gym keeps the old exercise', async () => {
        const before = [workout('2026-12-01', 'Away Gym', null), workout('2026-12-14', 'Home Gym', null), workout('2026-12-21', 'Home Gym')];
        const el = await show(workout('2026-12-28', 'Home Gym'), before);
        expect(el.textContent).toContain('You switched to it last time too.');
        el.querySelector('[data-from-now-on]').click();
        await soon(() => expect(el.querySelector('[data-undo]')).not.toBeNull());
        expect(rows()[0]).toMatchObject({ name: TO.name, equipmentId: 'inc' });
        expect(rowAtGym(rows()[0], 'Away Gym', 'g2', lib)).toMatchObject({ name: 'Seated Chest Press', equipmentId: 'flat' });
        el.querySelector('[data-undo]').click();
        await soon(() => expect(rows()[0]).toMatchObject({ name: 'Seated Chest Press', equipmentId: 'flat' }));
        expect(rows()[0].atGyms).toBeUndefined();
    });

    it('Just today is remembered, so the same switch is not asked about again', async () => {
        const last = workout('2026-12-21', 'Home Gym');
        const el = await show(workout('2026-12-28', 'Home Gym'), [last]);
        el.querySelector('[data-just-today]').click();
        await soon(() => expect(rows()[0].atGyms).toHaveLength(1));
        const next = switchesIn(workout('2026-12-29', 'Home Gym'), tpl(rows()), { docs, workouts: [workout('2026-12-28', 'Home Gym')], gymId: 'g1' });
        expect(next[0].why).toBeNull();
        expect(rowAtGym(rows()[0], 'Home Gym', 'g1', lib).name).toBe('Seated Chest Press');
        expect(gymLines(rows()[0])).toEqual([]);
    });

    it('a pick for a gym stops counting when the workout gets another exercise there', () => {
        const row = { ...planRow({ name: 'Pec Deck', machine: 'Pec Deck' }), atGyms: [{ gym: 'Away Gym', gymId: 'g2', inPlaceOf: 'Seated Chest Press', ...TO }] };
        expect(rowAtGym(row, 'Away Gym', 'g2', lib)).toBe(row);
    });
});

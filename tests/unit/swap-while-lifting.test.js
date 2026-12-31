// @vitest-environment jsdom
// "Use something else today": the three reasons, what happens to the saved
// workout, sets already done, Undo, and an exercise that hurts. Runs the real
// sheet, lift screen and plan writes against an in-memory Firestore.
import { describe, it, expect, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map(), toasts: [] }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const mock = createFirestoreMock(h.store);
    const hasUndefined = (v) => v === undefined || (v && typeof v === 'object' && Object.values(v).some(hasUndefined));
    return {
        ...mock,
        setDoc: async (ref, data, opts) => {
            if (h.fail?.test(ref.__path)) throw new Error('offline');
            if (hasUndefined(data)) throw new Error(`undefined in ${ref.__path}`);
            return mock.setDoc(ref, opts?.merge ? { ...(h.store.get(ref.__path) || {}), ...data } : data);
        },
    };
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (msg, type, _d, action) => h.toasts.push({ msg, type, action }) }));
vi.mock('../../js/core/ui/navigation.js', async (orig) => ({ ...(await orig()), navigateTo: () => {}, enterSection: () => {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
await import('../../js/core/workout/active-workout-ui.js');
const ui = await import('../../js/core/workout/something-else-ui.js');
const pain = await import('../../js/core/features/pain-notes.js');
const { clearWeekChanges } = await import('../../js/core/features/plan-changes.js');
const { clearAllWorkoutsCache, saveWorkoutData } = await import('../../js/core/data/data-manager.js');
const { namesAsPlanned } = await import('../../js/core/features/session-swap.js');
const { completedTemplateRows, machineChanges } = await import('../../js/core/data/equipment-row.js');

const TODAY = '2027-01-13';
const T = 'users/u1/workoutTemplates/pull';
const NOTES = 'users/u1/plan/notes';
const LIB = [
    { name: 'Preacher Curl', bodyPart: 'Arms', equipmentType: 'Machine', pattern: 'biceps', learn: 1 },
    { name: 'Cable Curl', bodyPart: 'Arms', equipmentType: 'Cable', pattern: 'biceps', learn: 1 },
    { name: 'Hammer Curl', bodyPart: 'Arms', equipmentType: 'Dumbbell', pattern: 'biceps', learn: 1 },
    { name: 'Dumbbell Curl', bodyPart: 'Arms', equipmentType: 'Dumbbell', pattern: 'biceps', learn: 1 },
    { name: 'Barbell Curl', bodyPart: 'Arms', equipmentType: 'Barbell', pattern: 'biceps', learn: 1 },
    { name: 'Lat Pulldown', bodyPart: 'Back', equipmentType: 'Machine', pattern: 'vertical-pull', learn: 1 },
];
const row = (name, more = {}) => ({ name, machine: name, sets: 3, reps: 10, ...more });
const plan = () => [row('Lat Pulldown', { role: 'primary' }), row('Preacher Curl', { sets: 4, keep: true }), row('Hammer Curl')];
const flush = async () => { for (let i = 0; i < 30; i++) await new Promise(r => setTimeout(r, 0)); };
const saved = () => h.store.get(T).exercises;
const names = () => AppState.currentWorkout.exercises.map(e => e.name);
const session = () => AppState.currentWorkout.exercises;
const tap = async (text) => {
    const b = [...document.querySelectorAll('#aw-swap-sheet button')].find(x => x.textContent.includes(text) || x.getAttribute('aria-labelledby') === text);
    if (!b) throw new Error(`no button "${text}" in: ${document.querySelector('#aw-swap-sheet')?.textContent}`);
    window.eval(b.getAttribute('onclick'));
    await flush();
};
const picks = () => [...document.querySelectorAll('#aw-swap-sheet .aw-swap-pick .js-row__name')].map(x => x.textContent);
const sheetText = () => document.querySelector('#aw-swap-sheet')?.textContent || '';
const openAt = async (i, opts) => { await ui.openSomethingElse(i, opts); await flush(); };
const undo = async () => { await h.toasts.at(-1).action.onClick(); await flush(); };

/** What "Update workout" would write. */
function updateWorkout() {
    const w = {
        templateId: 'pull', exercises: {}, exerciseNames: {},
        originalWorkout: { exercises: session().map(e => ({ machine: e.machine || e.name, sets: e.sets, reps: e.reps, equipment: e.equipment || null, equipmentId: e.equipmentId || null, ...(e._inPlanAs !== undefined ? { _inPlanAs: e._inPlanAs } : {}), ...(e.variantOf ? { variantOf: e.variantOf } : {}) })) },
    };
    session().forEach((e, i) => {
        w.exercises[`exercise_${i}`] = { name: e.name, ...(AppState.savedData.exercises[`exercise_${i}`] || { sets: [] }) };
        w.exerciseNames[`exercise_${i}`] = e.name;
    });
    return { w, rows: completedTemplateRows(w, [], { stored: saved() }) };
}

function start(rows = plan(), logged = {}) {
    h.store.set(T, { name: 'Pull', exercises: rows });
    AppState.workoutPlans = [{ id: 'pull', name: 'Pull', exercises: rows }];
    const today = rows.map(r => ({ ...r }));
    AppState.currentWorkout = { id: 'pull', name: 'Pull', exercises: today };
    AppState.savedData = {
        workoutType: 'Pull', templateId: 'pull', date: TODAY, exercises: logged,
        initialTemplateSnapshot: { exercises: today.map(r => ({ name: r.name, machine: r.name })) },
    };
    AppState.exerciseUnits = {};
}

Element.prototype.scrollIntoView = () => {};

beforeEach(() => {
    h.store.clear(); h.toasts.length = 0; h.fail = null;
    document.body.innerHTML = '<div id="active-workout"></div>';
    Object.assign(AppState, {
        currentUser: { uid: 'u1' }, exerciseDatabase: LIB, globalUnit: 'lbs', settings: {}, _cachedEquipment: [], _cachedLocations: [],
        _weekPlan: { days: { monday: 'pull' } }, workoutStartTime: new Date(), getTodayDateString: () => TODAY,
    });
    pain.clearPainNotes(); clearWeekChanges(); clearAllWorkoutsCache();
    start();
});

describe('what it offers', () => {
    it('up to three that do the same job, and never one already in the workout', async () => {
        await openAt(1);
        expect(picks().length).toBeGreaterThan(1);
        expect(picks().length).toBeLessThanOrEqual(3);
        for (const n of names()) expect(picks()).not.toContain(n);
        expect(sheetText()).toContain('Next time you’ll be back on Preacher Curl');
    });
    it('the other half of a pair comes first', async () => {
        start([row('Lat Pulldown'), row('Preacher Curl', { alternates: [{ name: 'Dumbbell Curl' }] })]);
        await openAt(1);
        expect(picks()[0]).toBe('Dumbbell Curl');
        await tap('Dumbbell Curl');
        expect(session()[1]).toMatchObject({ name: 'Dumbbell Curl', variantOf: 'Preacher Curl' });
        expect(namesAsPlanned(session())).toEqual(AppState.savedData.initialTemplateSnapshot.exercises.map(e => e.name));
        const { rows } = updateWorkout();
        expect(rows[1]).toMatchObject({ name: 'Preacher Curl', alternates: [{ name: 'Dumbbell Curl' }] });
    });
    it('has a search that takes the place of the suggestions, and picks like they do', async () => {
        await openAt(1);
        const box = document.querySelector('#aw-swap-sheet input[type=search]');
        const type = (q) => { box.value = q; box.dispatchEvent(new window.Event('input')); };
        type('barbell');
        expect(picks()).toEqual([]);
        expect(sheetText()).toContain('Just today');
        const tiles = () => [...document.querySelectorAll('#aw-swap-sheet .ex-tile__name')].map(x => x.textContent);
        expect(tiles()).toContain('Barbell Curl');
        type('');
        expect(picks().length).toBeGreaterThan(1);
        type('barbell curl');
        await tap('Barbell Curl');
        expect(session()[1]).toMatchObject({ name: 'Barbell Curl', sets: 4, _inPlanAs: 'Preacher Curl' });
        expect(saved()).toEqual(plan());
    });
    it('can make the exercise when nobody has it, and hides the search while it asks about pain', async () => {
        await openAt(1);
        await tap('It hurts');
        expect(document.querySelector('#aw-swap-sheet .sheet__search').classList.contains('hidden')).toBe(true);
        await tap('It hurts');
        const box = document.querySelector('#aw-swap-sheet input[type=search]');
        box.value = 'Zottman Thing'; box.dispatchEvent(new window.Event('input'));
        await tap('Create');
        expect(session()[1].name).toBe('Zottman Thing');
    });
    it('one that hurt is never offered again', async () => {
        h.store.set(NOTES, { avoid: { names: ['cable curl'] }, hurts: [] });
        await openAt(1);
        expect(picks()).not.toContain('Cable Curl');
    });
});

describe('today only', () => {
    it('the saved workout doesn’t change, not even through Update workout', async () => {
        await openAt(1);
        await tap('on it');
        expect(document.querySelector('#aw-swap-sheet .toggle').getAttribute('aria-pressed')).toBe('false');
        const to = picks()[0];
        await tap(to);
        expect(session()[1]).toMatchObject({ name: to, sets: 4, reps: 10, _inPlanAs: 'Preacher Curl' });
        expect(names()).toHaveLength(3);
        expect(saved()).toEqual(plan());
        expect(namesAsPlanned(session())).toEqual(plan().map(r => r.name)); // no "Workout modified" at the end
        const { w, rows } = updateWorkout();
        expect(rows.map(r => r.name)).toEqual(plan().map(r => r.name));
        expect(rows[1]).toEqual(plan()[1]);
        expect(rows[0].role).toBe('primary');
        expect(machineChanges(w, { exercises: saved() }).filter(c => c.name === to)).toEqual([]);
    });
    it('sets already done stay, and the new one is extra today', async () => {
        const set = { reps: 10, weight: 50, completed: true, originalUnit: 'lbs' };
        start(plan(), { exercise_1: { sets: [set, { reps: 10, weight: 50, completed: false }] }, exercise_2: { sets: [set] } });
        await openAt(1);
        await tap('on it');
        const to = picks()[0];
        await tap(to);
        expect(names()).toEqual(['Lat Pulldown', 'Preacher Curl', to, 'Hammer Curl']);
        expect(AppState.savedData.exercises.exercise_1.sets).toEqual([set]);
        expect(AppState.savedData.exercises.exercise_3.sets).toEqual([set]);
        const { rows } = updateWorkout();
        expect(rows.map(r => r.name)).toEqual(plan().map(r => r.name));
        expect(rows[1].sets).toBe(4);
        await undo();
        expect(names()).toEqual(plan().map(r => r.name));
        expect(AppState.savedData.exercises.exercise_1.sets.filter(x => x.completed)).toEqual([set]);
        expect(AppState.savedData.exercises.exercise_2.sets).toEqual([set]);
    });
    it('undo puts it back, but not over a set you’ve done since', async () => {
        await openAt(1);
        const to = picks()[0];
        await tap(to);
        AppState.savedData.exercises.exercise_1 = { sets: [{ reps: 8, weight: 20, completed: true }] };
        await undo();
        expect(names()[1]).toBe(to);
        AppState.savedData.exercises.exercise_1 = { sets: [] };
        await h.toasts.find(t => t.action).action.onClick(); await flush();
        expect(session()[1].name).toBe('Preacher Curl');
        expect(session()[1]._inPlanAs).toBeUndefined();
    });
    it('swap again: the first line is the way back', async () => {
        await openAt(1);
        await tap(picks()[0]);
        await openAt(1);
        expect(picks()[0]).toBe('Preacher Curl');
        await tap('Preacher Curl');
        expect(session()[1].name).toBe('Preacher Curl');
        expect(session()[1]._inPlanAs).toBeUndefined();
        expect(saved()).toEqual(plan());
    });
});

describe('in the plan too', () => {
    it('bored of it changes the saved workout, and undo puts both back', async () => {
        await openAt(1);
        await tap('Bored');
        expect(sheetText()).toContain('takes the place of Preacher Curl from now on');
        const to = picks()[0];
        await tap(to);
        expect(saved()[1]).toMatchObject({ name: to, rotatedFrom: 'Preacher Curl', sets: 4 });
        expect(session()[1]._inPlanAs).toBeUndefined();
        expect(namesAsPlanned(session())).toEqual(AppState.savedData.initialTemplateSnapshot.exercises.map(e => e.name));
        const week = [...h.store.entries()].find(([k]) => k.includes('/planChanges/'))[1];
        expect(week.changes[0]).toMatchObject({ from: 'Preacher Curl', to, state: 'done', why: 'you were bored of it' });
        await undo();
        expect(saved()[1]).toMatchObject({ name: 'Preacher Curl', keep: true });
        expect(names()[1]).toBe('Preacher Curl');
        expect(namesAsPlanned(session())).toEqual(AppState.savedData.initialTemplateSnapshot.exercises.map(e => e.name));
    });
    it('the switch turns it off', async () => {
        await openAt(1);
        await tap('Bored');
        await tap('aw-swap-switch-label');
        await tap(picks()[0]);
        expect(saved()).toEqual(plan());
        expect(session()[1]._inPlanAs).toBe('Preacher Curl');
    });
    it('a plan that can’t be saved: today works, and it says so', async () => {
        h.fail = /workoutTemplates/;
        await openAt(1);
        await tap('Bored');
        await tap(picks()[0]);
        expect(session()[1]._inPlanAs).toBe('Preacher Curl');
        expect(h.toasts.at(-1).type).toBe('warning');
        expect(AppState.savedData.initialTemplateSnapshot.exercises[1].name).toBe('Preacher Curl');
    });
    it('no saved workout behind it: no switch, just the swap', async () => {
        AppState.savedData.templateId = null;
        AppState.savedData.isFreestyle = true;
        await openAt(1);
        await tap('Bored');
        expect(document.querySelector('#aw-swap-sheet .toggle')).toBeNull();
        await tap(picks()[0]);
        expect(session()[1]._inPlanAs).toBeUndefined();
        expect(saved()).toEqual(plan());
    });
});

describe('it hurts', () => {
    it('mild: carry on, and nothing is written down', async () => {
        await openAt(1);
        await tap('It hurts');
        expect(picks()).toEqual([]);
        await tap('2');
        expect(sheetText()).toContain('That’s mild');
        await tap('Keep going');
        expect(h.store.has(NOTES)).toBe(false);
    });
    it('4 or 5: lighter, written down, and asked about once next time', async () => {
        await openAt(1);
        await tap('It hurts');
        await tap('5');
        expect(sheetText()).toContain('Go lighter');
        await tap('Keep going, lighter');
        expect(h.store.get(NOTES)).toMatchObject({ avoid: { names: [] }, hurts: [{ name: 'Preacher Curl', score: 5, date: TODAY }] });
        expect(pain.toAskAbout(pain.painNotesNow(), 'preacher curl', TODAY)).toBeNull();
        AppState.getTodayDateString = () => '2027-01-20';
        expect(pain.toAskAbout(pain.painNotesNow(), 'Preacher Curl', '2027-01-20')).toBeTruthy();
        ui.awNextMorning(1, true);
        await flush();
        expect(h.store.get(NOTES).hurts).toEqual([{ name: 'Preacher Curl', score: 5, date: TODAY, nextDay: true }]);
        expect(sheetText()).toContain('Go lighter');
        expect(pain.toAskAbout(pain.painNotesNow(), 'Preacher Curl', '2027-01-20')).toBeNull();
    });
    it('over 5: out of the plan and never suggested; undo takes both back', async () => {
        await openAt(1);
        await tap('It hurts');
        await tap('7');
        const to = picks()[0];
        await tap(to);
        expect(saved()[1]).toMatchObject({ name: to, rotatedFrom: 'Preacher Curl' });
        expect(h.store.get(NOTES)).toMatchObject({ avoid: { names: ['Preacher Curl'] }, hurts: [{ name: 'Preacher Curl', score: 7 }] });
        await openAt(1);
        expect(picks()).not.toContain('Preacher Curl');
        ui.awSwapClose();
        await undo();
        expect(saved()[1].name).toBe('Preacher Curl');
        expect(h.store.get(NOTES)).toMatchObject({ avoid: { names: [] }, hurts: [] });
    });
    it('swollen or numb: stop, whatever the number; leaving it out marks the plan', async () => {
        await openAt(1);
        await tap('It hurts');
        await tap('1');
        await tap('Swollen');
        expect(sheetText()).toContain('doctor or physical therapist');
        expect(picks()).toEqual([]);
        await tap('Leave it out');
        expect(h.store.get(NOTES)).toMatchObject({ avoid: { names: ['Preacher Curl'] }, hurts: [{ warning: true }] });
        expect(saved()[1]).toMatchObject({ name: 'Preacher Curl', change: 'hurts' });
        await undo();
        expect(saved()[1]).toMatchObject({ keep: true });
        expect(saved()[1].change).toBeUndefined();
        expect(h.store.get(NOTES).avoid.names).toEqual([]);
    });
    it('half of a pair hurts: the pair ends, the other half stays in the plan', async () => {
        start([row('Lat Pulldown'), row('Preacher Curl', { alternates: [{ name: 'Dumbbell Curl' }] })]);
        Object.assign(session()[1], { name: 'Dumbbell Curl', machine: 'Dumbbell Curl', variantOf: 'Preacher Curl' });
        Object.assign(AppState.savedData.initialTemplateSnapshot.exercises[1], { name: 'Dumbbell Curl', machine: 'Dumbbell Curl' });
        await openAt(1);
        await tap('It hurts');
        await tap('8');
        expect(picks()[0]).toBe('Preacher Curl');
        await tap('Preacher Curl');
        expect(saved()[1].name).toBe('Preacher Curl');
        expect(saved()[1].alternates).toBeUndefined();
        expect(session()[1].variantOf).toBeUndefined();
        await undo();
        expect(saved()[1].alternates).toEqual([{ name: 'Dumbbell Curl' }]);
        expect(session()[1]).toMatchObject({ name: 'Dumbbell Curl', variantOf: 'Preacher Curl' });
    });
});

it('what a row stands in for is saved with the workout, so a reload still knows', async () => {
    Object.assign(session()[1], { _inPlanAs: false });
    Object.assign(session()[2], { _inPlanAs: 'Hammer Curl', variantOf: 'Dumbbell Curl' });
    await saveWorkoutData(AppState);
    const doc = [...h.store.entries()].find(([k]) => k.includes('/workouts/'))[1];
    expect(doc.originalWorkout.exercises.map(e => [e._inPlanAs, e.variantOf])).toEqual([[undefined, undefined], [false, undefined], ['Hammer Curl', 'Dumbbell Curl']]);
});

it('keep this in my plan, and stop keeping it', async () => {
    start([row('Lat Pulldown')]);
    ui.awKeepInPlan(0); await flush();
    expect(saved()[0].keep).toBe(true);
    ui.awKeepInPlan(0); await flush();
    expect(saved()[0].keep).toBeUndefined();
});

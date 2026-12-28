// @vitest-environment jsdom
// The page for one workout: its exercises, each opening into one sheet, and the
// day, type, copy, archive and delete in another. A ready-made one is the same
// page with nothing saved.

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const page = await import('../../js/core/ui/template-selection.js');
const ready = await import('../../js/core/ui/ready-workouts-ui.js');
const { clearAllWorkoutsCache } = await import('../../js/core/data/data-manager.js');
const { closeSheet } = await import('../../js/core/ui/sheet.js');

const EX = [
    { name: 'Leg Press', bodyPart: 'Legs', sets: 3, reps: 10, weight: 200, rotatedFrom: 'Hack Squat Machine' },
    { name: 'Leg Extension', bodyPart: 'Legs', sets: 1, reps: 12, weight: 0, alternates: [{ name: 'Sissy Squat' }] },
    { name: 'Calf Raise Machine', bodyPart: 'Legs', sets: 4, reps: 15 },
];
const library = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
const saved = (id) => store.get(`users/u1/workoutTemplates/${id}`);
const $ = (sel) => document.querySelector(sel);
const act = (name, root = document) => root.querySelector(`[data-action="${name}"]`);
const names = () => [...document.querySelectorAll('.te-row__name')].map(e => e.textContent);
const soon = (fn) => vi.waitFor(fn, { timeout: 4000 });

async function open(id) {
    page.showWorkoutEditor(id);
    await soon(() => expect($('.we-title-input')?.dataset.templateId).toBe(id));
}

beforeEach(() => {
    for (const id of ['workout-settings-sheet', 'workout-exercise-sheet', 'ready-made-sheet']) closeSheet(id, { immediate: true });
    document.querySelector('.app-toast')?.remove();
    store.clear();
    const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
    document.body.innerHTML = html.getElementById('workout-editor-section').outerHTML;
    $('#workout-editor-section').classList.remove('hidden');
    window.navigateTo = (v) => { if (v === 'workout-editor') page.renderActiveWorkoutEditor(); };
    const templates = [
        { id: 'legs', name: 'Legs', category: 'legs', isCustom: true, suggestedDays: ['friday'], exercises: EX.map(e => ({ ...e })) },
        { id: 'arms', name: 'Arms', category: 'push', isCustom: true, suggestedDays: ['friday'], exercises: EX.slice(0, 1).map(e => ({ ...e })) },
        { id: 'new', name: 'New one', isCustom: true, exercises: [] },
        { id: 'built', name: 'Built', isCustom: true, planOwned: true, exercises: EX.slice(0, 1).map(e => ({ ...e })) },
    ];
    for (const t of templates) store.set(`users/u1/workoutTemplates/${t.id}`, t);
    Object.assign(AppState, {
        currentUser: { uid: 'u1' }, settings: {}, savedData: {}, _cachedEquipment: [], _templatesStale: false, _activeProgram: { id: 'p1', active: true }, exerciseDatabase: library,
        workoutPlans: templates, _weekPlan: { days: { tue: 'legs' }, restDays: [] },
    });
    clearAllWorkoutsCache();
    page.clearSelectorCache();
});

const sheet = () => document.getElementById('workout-exercise-sheet');
const toast = () => document.querySelector('.app-toast');
async function openRow(i) {
    document.querySelectorAll('.te-row')[i].click();
    await soon(() => expect(sheet()?.querySelector('.te-stepper')).not.toBeNull());
}

describe('the exercises', () => {
    it('are a picture and one plain line each, with no buttons of their own', async () => {
        await open('legs');
        expect(names()).toEqual(EX.map(e => e.name));
        expect($('.te-row__meta').textContent).toBe('3 sets of 10, 200 lb');
        expect(document.querySelectorAll('.te-row__meta')[1].textContent).toBe('1 set of 12');
        expect(document.querySelectorAll('.te-row .ex-row__pic')).toHaveLength(3);
        expect($('.te-row button')).toBeNull();
        expect($('.we-muscles').textContent).toContain('ront of legs 4 sets');
        expect(document.querySelector('.day-chip, .we-body .chip.cat-legs')).toBeNull();
    });

    it('say the heaviest weight from last time', async () => {
        store.set('users/u1/workouts/w1', {
            version: '3.0', workoutType: 'Legs', templateId: 'legs', date: '2026-01-05', completedAt: '2026-01-05T13:00:00Z', totalDuration: 2400,
            exerciseNames: { exercise_0: 'Leg Press' },
            exercises: { exercise_0: { name: 'Leg Press', sets: [{ reps: 10, weight: 250, originalUnit: 'lbs', completed: true }, { reps: 8, weight: 300, originalUnit: 'lbs', completed: true }] } },
        });
        clearAllWorkoutsCache();
        await open('legs');
        await soon(() => expect($('.te-row__meta').textContent).toBe('3 sets of 10, last time 300 lb'));
        expect($('.we-subtitle').textContent).toBe('Tuesday, 3 exercises, about 40 min');
    });

    it('a held one has no reps and no weight', async () => {
        AppState.workoutPlans.push({ id: 'core', name: 'Core', isCustom: true, exercises: [{ name: 'Plank', sets: 3, reps: 1, progression: 'hold' }] });
        await open('core');
        expect($('.te-row__meta').textContent).toBe('3 sets, hold');
        await openRow(0);
        expect([...sheet().querySelectorAll('.te-stepper input')].map(i => i.dataset.field)).toEqual(['sets']);
    });

    it('a new workout has one thing to do', async () => {
        await open('new');
        expect(act('addTemplateExercise').classList.contains('btn-primary')).toBe(true);
        expect($('.te-row')).toBeNull();
    });
});

describe('one exercise, in its sheet', () => {
    it('plays its animation, and keeps playing when a number changes', async () => {
        const { clearGuideCache, loadGuideIndex } = await import('../../js/core/features/exercise-guides.js');
        HTMLMediaElement.prototype.play = () => Promise.resolve();
        store.set('exerciseGuides/_index', { guides: [{ id: 'press', name: 'Leg Press', still: null, thumb: 'https://x.test/pm.webp', clip: 'https://x.test/p.mp4', names: [] }] });
        clearGuideCache();
        await loadGuideIndex();
        await open('legs');
        expect($('.te-row img').getAttribute('src')).toBe('https://x.test/pm.webp');
        expect($('.we-body video')).toBeNull();
        await openRow(0);
        const video = sheet().querySelector('video');
        expect(video.getAttribute('src')).toBe('https://x.test/p.mp4');
        act('moveExerciseDown', sheet()).click();
        await soon(() => expect(names()[1]).toBe('Leg Press'));
        expect(sheet().querySelector('video')).toBe(video);
        clearGuideCache();
    });

    it('saves a number just changed when it closes, and the row shows it', async () => {
        await open('legs');
        await openRow(0);
        sheet().querySelector('[data-field="weight"][data-delta="5"]').click();
        sheet().querySelector('[data-field="sets"][data-delta="1"]').click();
        window.closeExerciseSheet();
        await soon(() => expect($('.te-row__meta').textContent).toBe('4 sets of 10, 205 lb'));
        expect(saved('legs').exercises[0]).toMatchObject({ sets: 4, weight: 205 });
    });

    it('moves it, and its buttons move with it', async () => {
        await open('legs');
        await openRow(1);
        act('moveExerciseUp', sheet()).click();
        await soon(() => expect(names()[0]).toBe('Leg Extension'));
        expect(act('moveExerciseUp', sheet()).disabled).toBe(true);
        expect(act('removeTemplateExercise', sheet()).dataset.index).toBe('0');
        expect(saved('legs').exercises.map(e => e.name)).toEqual(['Leg Extension', 'Leg Press', 'Calf Raise Machine']);
    });

    it('removes it, with an Undo', async () => {
        await open('legs');
        await openRow(1);
        act('removeTemplateExercise', sheet()).click();
        await soon(() => expect(names()).toEqual(['Leg Press', 'Calf Raise Machine']));
        await soon(() => expect(sheet()).toBeNull());
        toast().querySelector('.app-toast__undo').click();
        await soon(() => expect(names()).toEqual(EX.map(e => e.name)));
        expect(saved('legs').exercises).toHaveLength(3);
    });

    it('keeps the way back from a swap and the way to stop alternating', async () => {
        await open('legs');
        expect([...document.querySelectorAll('.te-row__history')].map(e => e.textContent)).toEqual(['Was Hack Squat Machine', 'Alternates with Sissy Squat']);
        await openRow(0);
        expect(act('putBackExercise', sheet())).not.toBeNull();
        window.closeExerciseSheet();
        await openRow(1);
        act('removeTemplateAlternate', sheet()).click();
        await soon(() => expect(saved('legs').exercises[1].alternates).toBeUndefined());
    });

    it('offers similar exercises; one tap swaps it, and Undo brings it back', async () => {
        for (const [id, inPlan] of [['arms', false], ['legs', true]]) {
            await open(id);
            await openRow(0);
            await soon(() => expect(sheet().querySelectorAll('.te-similar .chip').length).toBeGreaterThan(0));
            const chip = sheet().querySelector('.te-similar .chip');
            const to = chip.textContent;
            expect(names()).not.toContain(to);
            chip.click();
            await soon(() => expect(names()[0]).toBe(to));
            expect(saved(id).exercises[0]).toMatchObject({ name: to, sets: 3, reps: 10, rotatedFrom: 'Leg Press' });
            expect(saved(id).exercises[0].weight).toBeUndefined();
            const log = [...store.keys()].filter(k => k.includes('/planChanges/'));
            expect(log.length > 0).toBe(inPlan);
            toast().querySelector('.app-toast__undo').click();
            await soon(() => expect(names()[0]).toBe('Leg Press'));
            expect(saved(id).exercises[0].weight).toBe(200);
        }
    });
});

describe('a ready-made workout', () => {
    const openLegs = async () => {
        await ready.openReady('legs', 'easy', 45, 'gym');
        await soon(() => expect($('.we-title')?.textContent).toBe('Legs'));
    };
    const templates = () => [...store.keys()].filter(k => k.includes('/workoutTemplates/')).length;

    it('opens on the same page, says the plan still has its own, and saves nothing', async () => {
        const before = templates();
        vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-29T11:00:00') }); // Tuesday
        AppState._weekPlan = { days: { tue: 'arms' }, restDays: [] };
        await openLegs();
        expect($('.we-plan-line').textContent).toBe('Your plan has Arms today');
        expect($('.we-title-input')).toBeNull();
        const easy = names();
        document.querySelector('[data-action="setReadyLevel"][data-level="hard"]').click();
        await soon(() => expect(names()).not.toEqual(easy));
        expect(names()[0]).toBe('Barbell Back Squat');
        await openRow(0);
        act('removeTemplateExercise', sheet()).click();
        await soon(() => expect(names()[0]).not.toBe('Barbell Back Squat'));
        expect(templates()).toBe(before);
        vi.useRealTimers();
    });

    it('starts under a name no saved workout has, without the plan week', async () => {
        window.startWorkout = vi.fn();
        await openLegs();
        act('startReadyMade').click();
        const [name, opts] = window.startWorkout.mock.calls[0];
        expect(name).toBe('Easy legs');
        expect(opts).toMatchObject({ planWeek: false, workout: { name: 'Easy legs', category: 'legs' } });
        expect(opts.workout.exercises.map(e => e.name)).toEqual(names());
    });

    it('is saved as their own only when asked, once', async () => {
        await openLegs();
        const rows = names();
        act('openReadyMenu').click();
        act('saveReadyMade', document.getElementById('ready-made-sheet')).click();
        await soon(() => expect($('.we-title-input')?.value).toBe('Easy legs'));
        const mine = [...store.entries()].filter(([k, v]) => k.includes('/workoutTemplates/') && v.name === 'Easy legs');
        expect(mine).toHaveLength(1);
        expect(mine[0][1].exercises.map(e => e.name)).toEqual(rows);
        expect(saved('legs').exercises[0].name).toBe('Leg Press');
    });

    it('starts someone new on Easy, and someone who trains on Medium', async () => {
        const level = async () => {
            document.body.insertAdjacentHTML('beforeend', '<div id="ready-workouts-content"></div>');
            await ready.renderReadyWorkouts();
            const on = document.querySelector('.ready-level .active').textContent.trim();
            document.getElementById('ready-workouts-content').remove();
            return on;
        };
        expect(await level()).toBe('Easy');
        store.set('users/u1/workouts/w1', { version: '3.0', workoutType: 'Legs', date: '2026-01-05', completedAt: '2026-01-05T13:00:00Z', exerciseNames: {}, exercises: {} });
        clearAllWorkoutsCache();
        expect(await level()).toBe('Medium');
    });

    it('gives Home two to start with', async () => {
        const two = await ready.firstWorkouts();
        expect(two.map(w => w.name)).toEqual(['Full body', 'Full body, dumbbells only']);
        for (const w of two) {
            expect(w.open).toMatch(/^openReadyWorkout\('full', 'easy', \d+, '(gym|dumbbells)'\)$/);
            expect(w.minutes).toBeGreaterThan(15);
            expect(w.line).toMatch(/ and \d more$/);
        }
    });
});

describe('day, type, copy or delete', () => {
    const sheet = () => document.getElementById('workout-settings-sheet');
    const openSettings = async (id) => {
        await open(id);
        act('openWorkoutSettings').click();
        return sheet();
    };

    it('a planned workout names its day and leads to the plan', async () => {
        const el = await openSettings('legs');
        expect(el.textContent).toContain('Tuesday, from your plan');
        expect(el.querySelector('.day-chip')).toBeNull();
        window.openBlockPage = vi.fn();
        act('openPlanFromSettings', el).click();
        expect(window.openBlockPage).toHaveBeenCalled();
    });

    it('any other one can have days picked, and the page says so', async () => {
        const el = await openSettings('arms');
        expect([...el.querySelectorAll('.day-chip.active')].map(b => b.dataset.day)).toEqual(['friday']);
        el.querySelector('[data-day="monday"]').click();
        expect([...sheet().querySelectorAll('.day-chip.active')].map(b => b.dataset.day)).toEqual(['monday', 'friday']);
        await soon(() => expect($('.we-subtitle').textContent).toBe('Monday and Friday, 1 exercise, about 8 min'));
        expect(saved('arms').suggestedDays.sort()).toEqual(['friday', 'monday']);
    });

    it('type, archive and delete work from the sheet', async () => {
        let el = await openSettings('arms');
        el.querySelector('[data-cat="pull"]').click();
        await soon(() => expect(saved('arms').category).toBe('pull'));
        window.deleteTemplate = vi.fn();
        act('deleteTemplateInline', sheet()).click();
        expect(window.deleteTemplate).toHaveBeenCalledWith('arms', false);
        el = await openSettings('arms');
        act('archiveTemplate', el).click();
        await soon(() => expect(saved('arms').archived).toBe(true));
    });

    it('only a workout the plan made can be saved to your own', async () => {
        expect(act('savePlanSession', await openSettings('arms'))).toBeNull();
        window.saveSessionToMyWorkouts = vi.fn();
        act('savePlanSession', await openSettings('built')).click();
        expect(window.saveSessionToMyWorkouts).toHaveBeenCalledWith('built');
    });
});

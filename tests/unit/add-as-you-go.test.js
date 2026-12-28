// @vitest-environment jsdom
// Adding exercises as you go (simpler app, PR 5): the footer, the Push/Pull
// list, starting without a sheet, and the "Pre-filled" hint.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';

const { store, history } = vi.hoisted(() => ({ store: new Map(), history: { workouts: [] } }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/data/data-manager.js', async (orig) => ({
    ...(await orig()),
    loadAllWorkouts: vi.fn(async () => history.workouts),
}));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { footerMode, matchesFocus } = await import('../../js/core/features/add-as-you-go.js');
const { muscleKey } = await import('../../js/core/features/muscle-map.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');
const { openQuickStartSheet } = await import('../../js/core/ui/template-selection.js');
const library = JSON.parse(fs.readFileSync('data/exercises.json', 'utf8'));

Element.prototype.scrollIntoView = () => {};

const set = (completed) => ({ reps: 8, weight: 100, originalUnit: 'lbs', completed });
function workout(done, { isFreestyle = true, type = 'Freestyle' } = {}) {
    AppState.currentWorkout = {
        name: type,
        exercises: done.map((_, i) => ({ name: `Lift ${i + 1}`, sets: 1, reps: 8, weight: 100 })),
    };
    AppState.savedData = {
        workoutType: type, isFreestyle, startedAt: `s-${Math.random()}`,
        exercises: Object.fromEntries(done.map((d, i) => [`exercise_${i}`, { sets: [set(d)] }])),
    };
    AppState.workoutStartTime = new Date();
    AppState._freestyleRecent = [];
}
const footer = () => [...document.querySelectorAll('.aw-footer button')].map((b) => b.textContent.trim());

beforeEach(() => {
    document.body.innerHTML = '<div id="active-workout"></div>';
    AppState.exerciseUnits = {};
    AppState.globalUnit = 'lbs';
    AppState.settings = {};
    AppState.exerciseDatabase = library;
    AppState.workoutPlans = [];
    AppState.workouts = [];
    history.workouts = [];
});

describe('footer', () => {
    it('picks the mode', () => {
        expect(footerMode({ isFreestyle: false, setsDone: [true, false], currentIdx: 0 })).toBe('next');
        expect(footerMode({ isFreestyle: false, setsDone: [true, true], currentIdx: 0 })).toBe('finish');
        expect(footerMode({ isFreestyle: true, setsDone: [true, false], currentIdx: 0 })).toBe('next-or-finish');
        expect(footerMode({ isFreestyle: true, setsDone: [false], currentIdx: 0 })).toBe('add-or-finish');
        expect(footerMode({ isFreestyle: true, setsDone: [true, true], currentIdx: 1 })).toBe('add-or-finish');
    });

    it('saved workouts keep All with Next, then Finish workout', () => {
        workout([false, false], { isFreestyle: false, type: 'Push A' });
        aw.renderAll();
        expect(footer()).toEqual(['All', 'Next exercise']);
        workout([true, true], { isFreestyle: false, type: 'Push A' });
        aw.renderAll();
        expect(footer()).toEqual(['All', 'Finish workout']);
    });

    it('as you go: Finish beside Add next exercise', () => {
        workout([true]);
        aw.renderAll();
        expect(footer()).toEqual(['Finish', 'Add next exercise']);
        expect(document.querySelector('.aw-footer__next').getAttribute('onclick')).toBe('awAddExercise()');
    });

    it('"Start from last" with several exercises goes through them first', () => {
        workout([false, false, false]);
        aw.renderAll();
        expect(footer()).toEqual(['Finish', 'Next exercise']);
    });
});

describe('stopping early', () => {
    it('an exercise left at 1 of 2 sets does not pull you back', () => {
        workout([false, false]);
        AppState.savedData.exercises.exercise_0.sets = [set(true), set(false)];
        AppState.savedData.exercises.exercise_1.sets = [set(true), set(false)];
        aw.renderAll();
        expect(footer()).toEqual(['Finish', 'Add next exercise']);
    });
});

describe('first-use tip', () => {
    it('goes away on the first tap anywhere else', async () => {
        const { showFirstUseTip } = await import('../../js/core/features/first-use-tips.js');
        workout([false]);
        aw.renderAll();
        AppState.settings = {};
        showFirstUseTip('exercise-sets');
        await vi.waitFor(() => expect(document.querySelector('.first-use-tip')).not.toBeNull());
        document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        expect(AppState.settings.seenTips).toContain('exercise-sets');
    });
});

describe('Push and Pull', () => {
    it('cover upper-body exercises and never legs', () => {
        const names = (f) => library.filter((e) => matchesFocus(e, f));
        expect(names('Push').length).toBeGreaterThan(20);
        expect(names('Pull').length).toBeGreaterThan(15);
        for (const e of [...names('Push'), ...names('Pull')]) expect(e.bodyPart).not.toMatch(/leg/i);
        expect(matchesFocus({ name: 'Bench Press' }, null)).toBe(false);
        expect(matchesFocus({ name: 'Bench Press' }, 'constructor')).toBe(false);
    });

    it('has its own picture in front, picked, and searching still covers every body part', () => {
        workout([true], { type: 'Freestyle — Push' });
        aw.awAddExercise('Push');
        const chips = [...document.querySelectorAll('.aw-add-muscles .muscle-pick')];
        expect(chips[0].textContent).toBe('Push');
        expect(chips[0].classList.contains('active')).toBe(true);
        const names = () => [...document.querySelectorAll('.ex-tile__name')].map((n) => n.textContent);
        expect(names()).toHaveLength(library.filter((e) => matchesFocus(e, 'Push') && !e.extra).length);
        aw.awSetAddSearch('leg curl');
        expect(names().some((n) => /leg curl/i.test(n))).toBe(true);
    });

    it('filters Recent too', () => {
        workout([true], { type: 'Freestyle — Pull' });
        AppState._freestyleRecent = [{ name: 'Lat Pulldown', bodyPart: 'Back' }, { name: 'Leg Press', bodyPart: 'Legs' }];
        aw.awAddExercise('Pull');
        const html = document.querySelector('#aw-add-exercise-list').innerHTML;
        const recent = html.slice(0, html.indexOf('All exercises'));
        expect(recent).toContain('Lat Pulldown');
        expect(recent).not.toContain('Leg Press');
    });

    it('is not offered in a workout that was not started with it', () => {
        workout([true]);
        aw.awAddExercise();
        expect(document.querySelector('.aw-add-muscles .muscle-pick').textContent).toBe('Chest');
    });
});

describe('the muscle pictures in Add exercise', () => {
    const tiles = () => [...document.querySelectorAll('.aw-add-muscles .muscle-pick')].map((t) => t.textContent.trim());
    const names = () => [...document.querySelectorAll('.ex-tile__name')].map((n) => n.textContent);

    it('Back opens into its muscles, a muscle narrows it, and the first picture goes back to all', () => {
        workout([true]);
        aw.awAddExercise();
        aw.awSetAddFilter('Back');
        expect(tiles().slice(0, 2)).toEqual(['All', 'Back']);
        expect(tiles()).toContain('Lats');
        const back = names();
        aw.awSetAddMuscle('lower-back');
        const low = names();
        expect(low.length).toBeGreaterThan(0);
        expect(low.length).toBeLessThan(back.length);
        for (const n of low) expect(muscleKey(n, 'Back')).toBe('lower-back');
        aw.awSetAddMuscle('lower-back');
        expect(names()).toEqual(back);
        aw.awSetAddFilter('');
        expect(tiles()).toContain('Glutes');
        expect(tiles()).not.toContain('All');
    });

    it('a new exercise made with a muscle picked goes under its body part', () => {
        workout([true]);
        aw.awAddExercise();
        aw.awSetAddFilter('Glutes');
        aw.awSetAddMuscle('glutes');
        AppState.currentUser = { uid: 'u1' };
        aw.awCreateAndInsertExercise('Zorp machine thing', { sure: true });
        expect(AppState.exerciseDatabase.find((e) => e.name === 'Zorp machine thing').bodyPart).toBe('Glutes');
    });

    it('the shared sheet has them too', () => {
        workout([true]);
        aw.openSharedAddExerciseSheet({ onSelect: () => {} });
        aw.awSharedAddSetFilter('Arms');
        expect(tiles()).toEqual(['All', 'Arms', 'Biceps', 'Triceps', 'Forearms']);
        aw.awSharedAddSetMuscle('triceps');
        expect(names().length).toBeGreaterThan(0);
        for (const n of names()) expect(muscleKey(n, 'Arms')).toBe('triceps');
    });
});

describe('Quick start', () => {
    beforeEach(() => { window.startFreestyleWorkout = vi.fn(async () => {}); });

    it('starts straight away with no past session, once per tap', async () => {
        await Promise.all([openQuickStartSheet(), openQuickStartSheet()]);
        expect(window.startFreestyleWorkout).toHaveBeenCalledTimes(1);
        expect(document.getElementById('qs-sheet')).toBeNull();
    });

    it('shows the sheet when there is a last session to start from', async () => {
        history.workouts = [{
            workoutType: 'Freestyle', isFreestyle: true, date: '2026-12-01', completedAt: 'x',
            originalWorkout: { exercises: [{ name: 'Leg Press' }] },
        }];
        await openQuickStartSheet();
        expect(window.startFreestyleWorkout).not.toHaveBeenCalled();
        expect(document.getElementById('qs-sheet')).not.toBeNull();
    });
});

describe('"Pre-filled from last session"', () => {
    const render = (last) => {
        workout([false]);
        AppState.currentWorkout.exercises[0]._lastSessionSets = last;
        AppState.savedData.exercises.exercise_0.sets = [{ ...set(false), isAutofill: true, autofill: true }];
        aw.renderAll();
        return document.querySelector('.aw-autofill-hint');
    };
    it('is hidden, and not used up, when there was no last session', () => {
        expect(render(undefined)).toBeNull();
        expect(render([])).toBeNull();
        expect(AppState.settings.autofillHintSeen).toBeUndefined();
    });
});

describe('Home with no workouts', () => {
    const src = fs.readFileSync('js/core/ui/home-ui.js', 'utf8');
    it('has every way to start', () => {
        expect(src).toMatch(/Start empty, add as I go', call: 'startFreestyleWorkout\(\)'/);
        expect(src).toMatch(/Make me a plan', call: "openPlanStart\('home'\)"/);
        expect(src).toMatch(/See all ready-made workouts/);
    });
});

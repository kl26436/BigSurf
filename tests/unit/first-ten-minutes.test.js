// @vitest-environment jsdom
// What a brand-new person met in their first ten minutes (Dec 28, 2026).
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', async () => ({
    ...(await import('../fixtures/firestore-mock.js')).createFirestoreMock(new Map()),
    arrayUnion: () => 0, arrayRemove: () => 0, deleteField: () => 0,
}));
const { AppState } = await import('../../js/core/utils/app-state.js');
const { filterAddExerciseList, whereInWorkout } = await import('../../js/core/workout/active-workout-ui.js');
const { sameName } = await import('../../js/core/features/short-names.js');
const { resultRows } = await import('../../js/core/features/home-day.js');
const { showFirstUseTip } = await import('../../js/core/features/first-use-tips.js');

const names = (l) => l.map(e => e.name);

describe('the short name finds the exercise people mean', () => {
    const lib = ['Close-Grip Bench Press', 'Dumbbell Bench Press', 'Flat Barbell Bench Press', 'Assisted Pull-Up Machine', 'Pull-Up'].map(name => ({ name }));
    it('puts it first, whatever the alphabet says', () => {
        expect(names(filterAddExerciseList(lib, 'All', 'bench press'))[0]).toBe('Flat Barbell Bench Press');
        expect(names(filterAddExerciseList(lib, 'All', 'pull ups'))[0]).toBe('Pull-Up');
    });
    it('"pull up" is Pull-Up, so nobody is offered to make a second one', () => {
        expect(sameName({ name: 'Pull-Up' }, 'pull up')).toBe(true);
        expect(sameName({ name: 'Pull-Up' }, '')).toBe(false);
        expect(sameName({ name: 'Assisted Pull-Up Machine' }, 'pull up')).toBe(false);
    });
});

it('Home names the exercise they were on after a restart, not the first one', () => {
    const exercises = [{ name: 'Leg Press', sets: 1 }, { name: 'Lat Pulldown', sets: 3 }];
    const saved = { exercise_0: { sets: [{ completed: true }] } };
    AppState.savedData = {};
    window.inProgressWorkout = { currentExerciseIdx: 1, exercises: saved };
    expect(whereInWorkout(exercises, saved)).toMatchObject({ name: 'Lat Pulldown', done: 1, next: 'set 1 of 3' });
    window.inProgressWorkout = null;
});

it('the first numbers on an exercise are not called a new best', () => {
    const w = (id, date, weight) => ({ id, date, completedAt: date, exerciseNames: { exercise_0: 'Leg Press' }, exercises: { exercise_0: { sets: [{ reps: 10, weight, completed: true }] } } });
    const records = new Set(['leg press']);
    const first = w('a', '2026-12-28', 90);
    expect(resultRows(first, { workouts: [first], records })[0]).toMatchObject({ line: '90 lb, first time', tone: '' });
    const second = w('b', '2026-12-30', 100);
    expect(resultRows(second, { workouts: [first, second], records })[0]).toMatchObject({ line: '100 lb, new best', tone: 'best' });
});

describe('tips', () => {
    beforeEach(() => { document.body.innerHTML = '<button data-tab="more"></button>'; AppState.settings = {}; vi.stubGlobal('requestAnimationFrame', (f) => f()); });
    it('wait until setup is out of the way', () => {
        document.body.insertAdjacentHTML('beforeend', '<div id="onboarding-overlay"></div>');
        showFirstUseTip('more-menu');
        expect(document.querySelector('.first-use-tip')).toBeNull();
        document.getElementById('onboarding-overlay').remove();
        showFirstUseTip('more-menu');
        showFirstUseTip('more-menu');
        expect(document.querySelectorAll('.first-use-tip')).toHaveLength(1);
    });
});

describe('an iPhone in a browser tab', () => {
    const iphone = (standalone) => {
        vi.stubGlobal('navigator', { userAgent: 'iPhone', platform: 'iPhone', maxTouchPoints: 5, standalone });
        AppState.settings = {};
    };
    it('is offered the Home Screen until it’s there or they say no', async () => {
        const { homeScreenRowHtml, offerHomeScreen } = await import('../../js/core/ui/home-screen.js');
        iphone(false);
        expect(homeScreenRowHtml()).toContain('openHomeScreenSteps()');
        AppState.settings.homeScreenDismissed = true;
        expect(offerHomeScreen()).toBe(false);
        iphone(true);
        expect(homeScreenRowHtml()).toBe('');
        vi.stubGlobal('navigator', { userAgent: 'Android', platform: 'Linux', maxTouchPoints: 5 });
        expect(homeScreenRowHtml()).toBe('');
    });
});

it('a full body workout yesterday means rest today, a chest workout doesn’t', async () => {
    const { trainsEverything } = await import('../../js/core/features/ready-workouts.js');
    const library = (await import('../../data/exercises.json')).default;
    const did = (...list) => list.map(name => ({ name, sets: 2 }));
    expect(trainsEverything(did('Leg Press', 'Seated Chest Press', 'Seated Row Machine'), library)).toBe(true);
    expect(trainsEverything(did('Seated Chest Press', 'Flat Barbell Bench Press'), library)).toBe(false);
    expect(trainsEverything([], library)).toBe(false);
});

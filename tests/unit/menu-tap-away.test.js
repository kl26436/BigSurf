// @vitest-environment jsdom
// Run sheet step 4 (annoying-taps 2.4): open ⋮ on the lift screen and tap over
// "Next exercise" to close it. The menu closed AND the tap moved to the next
// exercise. Tapping away now only closes the menu.
// Real active-workout module rendered into jsdom.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const aw = await import('../../js/core/workout/active-workout-ui.js');

Element.prototype.scrollIntoView = () => {};

const root = () => document.getElementById('active-workout');
const menuOpen = () => !!root().querySelector('.aw-workout-menu, .aw-ex-menu');

beforeEach(() => {
    document.body.innerHTML = '<div id="active-workout"></div><div id="elsewhere"><button id="in-sheet"></button></div>';
    AppState.currentWorkout = { name: 'Push A', exercises: [{ name: 'Bench Press', sets: 3, reps: 8 }, { name: 'Fly', sets: 3, reps: 12 }] };
    AppState.savedData = { workoutType: 'Push A', exercises: { exercise_0: { sets: [] }, exercise_1: { sets: [] } } };
    AppState.exerciseUnits = {};
    AppState.globalUnit = 'lbs';
    AppState.workoutStartTime = new Date();
    aw.renderAll();
});

/** A button on the lift screen with its own handler, standing in for Next exercise. */
function underneath() {
    const pressed = vi.fn();
    const btn = document.createElement('button');
    btn.addEventListener('click', pressed);
    btn.addEventListener('pointerdown', (e) => { if (!e.defaultPrevented) pressed('pointerdown'); });
    root().appendChild(btn);
    return { btn, pressed };
}

describe('tapping away from the ⋮ menu', () => {
    it('closes the menu and presses nothing underneath', () => {
        aw.awToggleWorkoutMenu();
        expect(menuOpen()).toBe(true);
        const { btn, pressed } = underneath();
        btn.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }));
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(pressed).not.toHaveBeenCalled();
        expect(menuOpen()).toBe(false);
    });

    it('works the same for the exercise menu', () => {
        aw.awToggleExerciseMenu(0);
        expect(menuOpen()).toBe(true);
        const { btn, pressed } = underneath();
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(pressed).not.toHaveBeenCalled();
        expect(menuOpen()).toBe(false);
    });

    it('lets a tap through when no menu is open', () => {
        const { btn, pressed } = underneath();
        btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(pressed).toHaveBeenCalled();
    });

    it('lets taps inside the menu through', () => {
        aw.awToggleWorkoutMenu();
        const item = root().querySelector('.aw-workout-menu .aw-ex-menu__item');
        item.removeAttribute('onclick'); // its real handler isn't wired in this test
        const pressed = vi.fn();
        item.addEventListener('click', pressed);
        item.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(pressed).toHaveBeenCalled();
    });

    it('never swallows a tap in a sheet above the lift screen', () => {
        aw.awToggleWorkoutMenu();
        const pressed = vi.fn();
        const inSheet = document.getElementById('in-sheet');
        inSheet.addEventListener('click', pressed);
        inSheet.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        expect(pressed).toHaveBeenCalled();
    });
});

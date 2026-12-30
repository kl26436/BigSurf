// @vitest-environment jsdom
// Which exercise is it? The one picker, and moving a machine's workouts.
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(new Map());
});
vi.mock('../../js/core/data/data-manager.js', async (orig) => ({
    ...(await orig()),
    countReassignmentImpact: vi.fn(async () => ({ workouts: 4, templates: 0 })),
    reassignEquipment: vi.fn(async () => ({ workouts: 4, templates: 0 })),
}));
const { countReassignmentImpact, reassignEquipment } = await import('../../js/core/data/data-manager.js');
const { AppState } = await import('../../js/core/utils/app-state.js');
const { FirebaseWorkoutManager } = await import('../../js/core/data/firebase-workout-manager.js');
const { likelyExercises, moveMachineWorkouts, moveSentence, pickExerciseFor } = await import('../../js/core/ui/move-exercise-sheet.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');

const ex = (name, bodyPart, equipmentType = 'Machine') => ({ name, bodyPart, equipmentType });
const LIBRARY = [
    ex('Ab Wheel Rollout', 'Core', 'Other'), ex('Seated Chest Press', 'Chest'), ex('Incline Chest Press (Machine)', 'Chest'),
    ex('Incline Dumbbell Press', 'Chest', 'Dumbbell'), ex('Leg Press', 'Legs'), ex('Lat Pulldown', 'Back'),
];
const MACHINE = { id: 'm1', name: 'Newtech Incline Chest Press', function: 'Incline Chest Press', exerciseTypes: ['Seated Chest Press'] };
const tiles = () => [...document.getElementById('exercise-pick-sheet').querySelectorAll('[data-pick-exercise]')];
const tick = () => new Promise((r) => { setTimeout(r, 0); });

beforeEach(() => {
    closeAllSheets?.();
    document.body.innerHTML = '';
    vi.clearAllMocks();
    AppState.exerciseDatabase = LIBRARY;
    AppState.workouts = [];
    vi.spyOn(FirebaseWorkoutManager.prototype, 'getExerciseLibrary').mockResolvedValue(LIBRARY);
});

describe('picking', () => {
    it('puts what the machine\'s name says first, and never the one it is on', () => {
        const names = likelyExercises({ from: 'Seated Chest Press', machine: MACHINE, library: LIBRARY }).map((e) => e.name);
        expect(names[0]).toBe('Incline Chest Press (Machine)');
        expect(names).not.toContain('Seated Chest Press');
        expect(names).not.toContain('Leg Press');
    });

    it('one tap picks and closes', () => {
        const onPick = vi.fn(); const onClose = vi.fn();
        pickExerciseFor({ title: 'Which?', from: 'Leg Press', onPick, onClose });
        const tile = tiles().find((t) => t.dataset.pickExercise === 'Lat Pulldown');
        tile.click(); tile.click();
        expect(onPick).toHaveBeenCalledTimes(1);
        expect(onPick).toHaveBeenCalledWith('Lat Pulldown');
        expect(onClose).not.toHaveBeenCalled();
    });

    it('stays open when onPick says no, and hears taps on what is above the search', () => {
        const onPick = vi.fn(() => false); const onTop = vi.fn();
        pickExerciseFor({ title: 'Which?', from: 'Leg Press', topHTML: '<button id="chip">Set 1</button>', onTop, onPick });
        document.getElementById('chip').click();
        expect(onTop).toHaveBeenCalledTimes(1);
        tiles()[0].click(); tiles()[0].click();
        expect(onPick).toHaveBeenCalledTimes(2);
        expect(tiles().length).toBeGreaterThan(0);
    });
});

describe('moving', () => {
    it('says what moves before it does, and only Move moves it', async () => {
        const onDone = vi.fn();
        await moveMachineWorkouts({ equipment: MACHINE, onDone });
        tiles().find((t) => t.dataset.pickExercise === 'Incline Chest Press (Machine)').click();
        await tick();
        expect(countReassignmentImpact).toHaveBeenCalledWith(MACHINE.name, 'Seated Chest Press');
        expect(document.querySelector('.move-says').textContent).toBe('4 logged workouts will say Incline Chest Press (Machine). The sets, weights and machine stay the same.');
        expect(reassignEquipment).not.toHaveBeenCalled();
        await window.moveExerciseNow();
        expect(reassignEquipment.mock.calls[0].slice(0, 4)).toEqual(['m1', MACHINE.name, 'Seated Chest Press', 'Incline Chest Press (Machine)']);
        expect(onDone).toHaveBeenCalledWith('Incline Chest Press (Machine)');
    });

    it('asks which one when the machine has two', async () => {
        await moveMachineWorkouts({ equipment: { ...MACHINE, exerciseTypes: ['Seated Chest Press', 'Leg Press'] } });
        expect([...document.querySelectorAll('[data-from]')].map((r) => r.dataset.from)).toEqual(['Seated Chest Press', 'Leg Press']);
    });

    it('is plain about one, and about none', () => {
        expect(moveSentence({ workouts: 1, templates: 2 }, 'Row')).toContain('1 logged workout and 2 saved workouts will say Row');
        expect(moveSentence({ workouts: 0, templates: 0 }, 'Row')).toContain('Nothing is logged on it yet');
    });
});

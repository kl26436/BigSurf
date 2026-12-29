import { describe, it, expect, vi } from 'vitest';
import { exerciseTwin, machineNamed } from '../../js/core/features/same-exercise.js';
import builtIn from '../../data/exercises.json';

vi.mock('../../js/core/data/firebase-config.js', () => ({}));
const { sameExerciseQuestion } = await import('../../js/core/ui/same-exercise-ui.js');

const twin = (name, library = builtIn) => exerciseTwin(name, library)?.name || null;

describe('a second name for an exercise', () => {
    it.each([
        ['Calf Raises', 'Calf Raise Machine'], ['Dumbell Bicep Curls', 'Dumbbell Bicep Curls'],
        ['db lateral raise', 'Dumbbell Lateral Raise'], ['hack squat machine', 'Hack Squat Machine'],
    ])('%s is %s', (typed, has) => expect(twin(typed)).toBe(has));

    it.each(['Decline Dumbbell Press', 'Hip Abduction Machine', 'Front Squat', 'Cable row wide', 'Hip Press'])('%s is its own exercise', (name) => {
        expect(twin(name)).toBeNull();
    });
    it('a bare squat or shrug isn’t the machine one: most people mean a bar or dumbbells', () => {
        for (const name of ['Squat', 'squats', 'Shrug', 'Shrugs']) expect(twin(name), name).toBeNull();
        expect(twin('Squat Machine')).toBe('Machine Squat');
        expect(twin('Machine Shrugs')).toBe('Shrug Machine');
        expect(twin('Hip Press Machine')).toBe('Hip Press');
        for (const name of ['V-Squat', 'V Squat', 'Power Squat']) expect(twin(name), name).toBe('Machine Squat');
    });
    it('no built-in exercise is taken for another', () => {
        expect(builtIn.filter((ex) => exerciseTwin(ex.name, builtIn))).toEqual([]);
    });
    it('finds the built-in one behind an exercise added by hand, not another added one', () => {
        const added = [{ name: 'Hack Squat', isCustom: true }, { name: 'Row Thing', isCustom: true }, { name: 'Row Things', isCustom: true }];
        expect(twin('Hack Squat', [...builtIn, ...added])).toBe('Hack Squat Machine');
        expect(twin('Row Thing', [...builtIn, ...added])).toBeNull();
    });
});

describe('an exercise named after a machine', () => {
    const equipment = [
        { name: 'MegaMass — Seated Linear Row', brand: 'MegaMass' }, { name: 'Panatta — Standing Multi Flight', brand: 'Panatta' },
        { name: 'Panatta — Hip Press', brand: 'Panatta' },
    ];
    it('knows a maker in front, spaced or not', () => {
        expect(machineNamed('Mega Mass Seated Row', equipment)?.brand).toBe('MegaMass');
        expect(machineNamed('Hammer Curl', [{ name: 'X', brand: 'Hammer Strength' }])).toBeNull();
    });
    it('asks about a long machine name only while it is typed', () => {
        expect(machineNamed('Standing Multi Flight', equipment)).toBeNull();
        expect(machineNamed('Standing Multi Flight', equipment, { asking: true })?.brand).toBe('Panatta');
        expect(machineNamed('Hip Press', equipment, { asking: true })).toBeNull();
    });
});

describe('the question for a new name', () => {
    const ask = (name, equipment = []) => sameExerciseQuestion(name, { library: builtIn, equipment });
    it('offers the exercise that is there', () => {
        expect(ask('Calf Raises')).toMatchObject({ use: 'Use Calf Raise Machine', twin: { name: 'Calf Raise Machine' } });
    });
    it('is silent for a new exercise, and for one typed in small letters', () => {
        expect(ask('Hip Press')).toBeNull();
        expect(ask('calf raise machine')).toBeNull();
    });
});

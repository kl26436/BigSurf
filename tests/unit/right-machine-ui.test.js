import { describe, it, expect, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', () => ({}));
const { machineQuestion, weightQuestion } = await import('../../js/core/workout/right-machine-ui.js');

const row = { name: 'Row Machine', equipmentType: 'Plate-Loaded', uses: [{ exercise: 'Seated Row', pattern: 'horizontal-pull' }] };
const library = [{ name: 'Seated Chest Press', pattern: 'horizontal-push' }];

describe('the right machine question', () => {
    it('says what the machine is saved for', () => {
        expect(machineQuestion({ exercise: 'Seated Chest Press', doc: row, library })).toEqual({
            title: 'Is this the right machine?', message: 'Row Machine is saved for Seated Row, not Seated Chest Press.',
        });
    });
    it('says what kind of gear it should be', () => {
        const bar = { name: 'Barbell', equipmentType: 'Barbell' };
        expect(machineQuestion({ exercise: 'Incline Dumbbell Press', doc: bar, library }).message)
            .toBe('Incline Dumbbell Press is usually done with dumbbells, and Barbell is saved as a barbell.');
    });
    it('is silent when the pair fits', () => {
        expect(machineQuestion({ exercise: 'Seated Row', doc: row, library })).toBeNull();
    });
});

describe('the weight question', () => {
    it('compares with your best, or your usual', () => {
        expect(weightQuestion({ why: 'heavy', weight: 285, usual: 200, unit: 'lbs' }, { onMachine: true }))
            .toBe('285 lb is well above your best of 200 on this machine. Is that right?');
        expect(weightQuestion({ why: 'light', weight: 20.04, usual: 100, unit: 'kg' }, { inTotal: true }))
            .toBe('20 kg in total is well below your usual 100. Is that right?');
    });
    it('asks about reps', () => {
        expect(weightQuestion({ why: 'reps', reps: 70, usual: 10 })).toBe('70 reps is far more than your most, 10. Is that right?');
    });
});

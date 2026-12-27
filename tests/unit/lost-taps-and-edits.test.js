// @vitest-environment jsdom
// Dec 2026 four-fixes PR 2 (c, d): edits that were silently lost, and a
// search that hid exercises you already have. Real modules; Firebase is the
// shared in-memory fake. (2a is CSS — sheet.css; 2b is pending-edit.test.js.)

import { describe, it, expect, vi } from 'vitest';
import fs from 'fs';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: () => {} }));

const { pendingExerciseLink } = await import('../../js/core/ui/equipment-quick-edit.js');
const { cascadeClearedFields } = await import('../../js/core/ui/equipment-library-ui.js');
const { filterAddExerciseList } = await import('../../js/core/workout/active-workout-ui.js');

const library = [
    { name: 'Leg Press', bodyPart: 'Legs' },
    { name: 'Leg Extension', bodyPart: 'Legs' },
    { name: 'Seated Chest Press', bodyPart: 'Chest' },
    { name: 'Chest Press', bodyPart: 'Chest' },
    { name: 'Leg Press Calf Raise', bodyPart: 'Calves' },
];

describe('2c — Save keeps the exercise still in the box', () => {
    it('an exact library name (any case) is linked with the library spelling', () => {
        expect(pendingExerciseLink('  leg press ', library, [])).toEqual({ name: 'Leg Press' });
    });
    it('an empty box or an already-linked name adds nothing', () => {
        expect(pendingExerciseLink('', library, [])).toBeNull();
        expect(pendingExerciseLink('Leg Press', library, ['leg press'])).toBeNull();
    });
    it('text that matches nothing is reported, never dropped', () => {
        expect(pendingExerciseLink('Leg Prs', library, [])).toEqual({ unmatched: 'Leg Prs' });
    });
    it('Save is single-flight', () => {
        const src = fs.readFileSync('js/core/ui/equipment-quick-edit.js', 'utf8');
        expect(src).toMatch(/once\('qe-save'/);
    });
});

describe('2c — changing Brand says what it cleared', () => {
    it('names the line and function that had values', () => {
        expect(cascadeClearedFields({ brand: 'A', line: 'L', function: 'F' }, { brand: 'B', line: null, function: null }))
            .toEqual(['line', 'function']);
    });
    it('says nothing for fields that were already empty', () => {
        expect(cascadeClearedFields({ brand: 'A', line: null, function: 'F' }, { brand: 'B', line: null, function: null }))
            .toEqual(['function']);
        expect(cascadeClearedFields({ brand: 'A' }, { brand: 'B', line: null, function: null })).toEqual([]);
    });
    it('a function pick clears nothing', () => {
        expect(cascadeClearedFields({ line: 'L', function: 'F' }, { function: 'G' })).toEqual([]);
    });
    it('each machine + field has its own save timer', () => {
        const src = fs.readFileSync('js/core/ui/equipment-library-ui.js', 'utf8');
        expect(src).not.toMatch(/let fieldSaveTimeout\b/);
        expect(src).toMatch(/fieldSaveTimeouts\.set\(key/);
    });
});

describe('2d — search looks through every body part', () => {
    const names = (list) => list.map(e => e.name);

    it('with Legs still selected, "chest press" finds the chest presses', () => {
        expect(names(filterAddExerciseList(library, 'Legs', 'chest press')))
            .toEqual(['Chest Press', 'Seated Chest Press']); // exact name first
    });
    it('the selected body part is listed first, then the rest', () => {
        expect(names(filterAddExerciseList(library, 'Chest', 'press')))
            .toEqual(['Seated Chest Press', 'Chest Press', 'Leg Press', 'Leg Press Calf Raise']);
    });
    it('with no search the chip still filters', () => {
        expect(names(filterAddExerciseList(library, 'Chest', ''))).toEqual(['Seated Chest Press', 'Chest Press']);
        expect(filterAddExerciseList(library, 'All', '')).toHaveLength(library.length);
    });
});

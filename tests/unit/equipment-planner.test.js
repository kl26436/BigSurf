// Tests for Equipment Planner (Phase 16)
// Pure functions — can import directly (no Firebase/DOM dependencies)

import { describe, it, expect } from 'vitest';
import {
    getEquipmentAtLocation,
    getExercisesAtLocation,
    rankExercisesForLocation,
} from '../../js/core/features/equipment-planner.js';

// ===================================================================
// TEST DATA
// ===================================================================

const mockEquipment = [
    {
        id: 'eq1',
        name: 'Flat Bench',
        locations: ['Downtown Gym', 'Home Gym'],
        exerciseTypes: ['Bench Press', 'Dumbbell Fly'],
    },
    {
        id: 'eq2',
        name: 'Lat Pulldown Machine',
        locations: ['Downtown Gym'],
        exerciseTypes: ['Lat Pulldown', 'Straight Arm Pulldown'],
    },
    {
        id: 'eq3',
        name: 'Squat Rack',
        locations: ['Home Gym'],
        exerciseTypes: ['Squat', 'Overhead Press'],
    },
    {
        id: 'eq4',
        name: 'Cable Machine',
        locations: ['Downtown Gym'],
        exerciseTypes: ['Cable Curl', 'Tricep Pushdown'],
    },
    {
        id: 'eq5',
        name: 'Dumbbells',
        locations: ['Downtown Gym', 'Home Gym'],
        exerciseTypes: ['Dumbbell Curl', 'Lateral Raise'],
    },
    {
        // Equipment with no exerciseTypes
        id: 'eq6',
        name: 'Foam Roller',
        locations: ['Downtown Gym'],
    },
];

const mockExerciseLibrary = [
    { name: 'Bench Press', bodyPart: 'Chest', equipmentType: 'Barbell' },
    { name: 'Dumbbell Fly', bodyPart: 'Chest', equipmentType: 'Dumbbell' },
    { name: 'Lat Pulldown', bodyPart: 'Back', equipmentType: 'Cable' },
    { name: 'Straight Arm Pulldown', bodyPart: 'Back', equipmentType: 'Cable' },
    { name: 'Squat', bodyPart: 'Legs', equipmentType: 'Barbell' },
    { name: 'Overhead Press', bodyPart: 'Shoulders', equipmentType: 'Barbell' },
    { name: 'Cable Curl', bodyPart: 'Arms', equipmentType: 'Cable' },
    { name: 'Tricep Pushdown', bodyPart: 'Arms', equipmentType: 'Cable' },
    { name: 'Dumbbell Curl', bodyPart: 'Arms', equipmentType: 'Dumbbell' },
    { name: 'Lateral Raise', bodyPart: 'Shoulders', equipmentType: 'Dumbbell' },
    { name: 'Push-Up', bodyPart: 'Chest', equipmentType: 'Bodyweight' },
    { name: 'Pull-Up', bodyPart: 'Back', equipmentType: 'Bodyweight' },
];

// ===================================================================
// getEquipmentAtLocation
// ===================================================================

describe('getEquipmentAtLocation', () => {
    it('returns equipment matching the location name via locations array', () => {
        const result = getEquipmentAtLocation(mockEquipment, 'Downtown Gym');
        const names = result.map(eq => eq.name);
        expect(names).toContain('Flat Bench');
        expect(names).toContain('Lat Pulldown Machine');
        expect(names).toContain('Dumbbells');
        expect(names).toContain('Foam Roller');
    });

    it('ignores the retired legacy location field (normalized upstream by getUserEquipment)', () => {
        const legacyOnly = [
            { id: 'x', name: 'Old Machine', location: 'Downtown Gym', exerciseTypes: ['Cable Curl'] },
        ];
        expect(getEquipmentAtLocation(legacyOnly, 'Downtown Gym')).toEqual([]);
    });

    it('filters to correct location', () => {
        const result = getEquipmentAtLocation(mockEquipment, 'Home Gym');
        const names = result.map(eq => eq.name);
        expect(names).toContain('Flat Bench');
        expect(names).toContain('Squat Rack');
        expect(names).toContain('Dumbbells');
        expect(names).not.toContain('Lat Pulldown Machine');
        expect(names).not.toContain('Cable Machine');
    });

    it('returns empty array when no equipment at location', () => {
        const result = getEquipmentAtLocation(mockEquipment, 'Unknown Gym');
        expect(result).toEqual([]);
    });

    it('returns empty array for null/undefined inputs', () => {
        expect(getEquipmentAtLocation(null, 'Downtown Gym')).toEqual([]);
        expect(getEquipmentAtLocation(mockEquipment, null)).toEqual([]);
        expect(getEquipmentAtLocation(null, null)).toEqual([]);
    });

    // Phase 8b step 4 — id-first with name-fallback union.
    it('matches by locationId when provided (survives a gym rename)', () => {
        const idEquip = [
            { id: 'a', name: 'Bench', locations: ['Old Name'], locationIds: ['loc_1'] },
            { id: 'b', name: 'Rack', locations: ['Somewhere Else'], locationIds: ['loc_2'] },
        ];
        // The gym was renamed, so the passed NAME no longer matches — but the id does.
        const result = getEquipmentAtLocation(idEquip, 'New Name', 'loc_1');
        expect(result.map(e => e.id)).toEqual(['a']);
    });

    it('unions id and name so a partially-backfilled set misses nothing', () => {
        const mixed = [
            { id: 'a', name: 'Bench', locations: ['Downtown Gym'], locationIds: ['loc_dt'] }, // id-stamped
            { id: 'b', name: 'Rack', locations: ['Downtown Gym'] },                            // name-only (not backfilled)
        ];
        const result = getEquipmentAtLocation(mixed, 'Downtown Gym', 'loc_dt');
        expect(result.map(e => e.id).sort()).toEqual(['a', 'b']);
    });

    it('falls back to name-only matching when no id is passed (unchanged behavior)', () => {
        const result = getEquipmentAtLocation(mockEquipment, 'Downtown Gym');
        expect(result.length).toBeGreaterThan(0);
    });
});

// ===================================================================
// getExercisesAtLocation
// ===================================================================

describe('getExercisesAtLocation', () => {
    it('flattens exerciseTypes from multiple equipment items', () => {
        const equipment = getEquipmentAtLocation(mockEquipment, 'Downtown Gym');
        const exercises = getExercisesAtLocation(equipment);
        expect(exercises.has('Bench Press')).toBe(true);
        expect(exercises.has('Lat Pulldown')).toBe(true);
        expect(exercises.has('Cable Curl')).toBe(true);
        expect(exercises.has('Dumbbell Curl')).toBe(true);
    });

    it('deduplicates exercise names', () => {
        const duped = [
            { exerciseTypes: ['Bench Press', 'Squat'] },
            { exerciseTypes: ['Bench Press', 'Deadlift'] },
        ];
        const exercises = getExercisesAtLocation(duped);
        expect(exercises.size).toBe(3);
    });

    it('handles equipment with no exerciseTypes', () => {
        const equipment = [{ name: 'Foam Roller' }];
        const exercises = getExercisesAtLocation(equipment);
        expect(exercises.size).toBe(0);
    });

    it('returns empty set for empty/null input', () => {
        expect(getExercisesAtLocation([])).toEqual(new Set());
        expect(getExercisesAtLocation(null)).toEqual(new Set());
    });
});

// ===================================================================
// rankExercisesForLocation
// ===================================================================

describe('rankExercisesForLocation', () => {
    const available = new Set(['Bench Press', 'Lat Pulldown', 'Cable Curl', 'Dumbbell Curl']);

    it('ranks previously-used exercises first', () => {
        const recent = [{ name: 'Cable Curl' }, { name: 'Lat Pulldown' }];
        const result = rankExercisesForLocation(available, recent, mockExerciseLibrary);

        // First two should be the used ones
        const usedNames = result.filter(r => r.usedBefore).map(r => r.name);
        const notUsedNames = result.filter(r => !r.usedBefore).map(r => r.name);
        expect(usedNames).toContain('Cable Curl');
        expect(usedNames).toContain('Lat Pulldown');
        expect(notUsedNames).toContain('Bench Press');
        expect(notUsedNames).toContain('Dumbbell Curl');

        // Used exercises come before unused
        const firstUnusedIndex = result.findIndex(r => !r.usedBefore);
        const lastUsedIndex = result.length - 1 - [...result].reverse().findIndex(r => r.usedBefore);
        if (firstUnusedIndex >= 0 && lastUsedIndex >= 0) {
            expect(lastUsedIndex).toBeLessThan(firstUnusedIndex);
        }
    });

    it('excludes exercises not available at location', () => {
        const result = rankExercisesForLocation(available, [], mockExerciseLibrary);
        const names = result.map(r => r.name);
        expect(names).not.toContain('Squat');
        expect(names).not.toContain('Push-Up');
        expect(names).not.toContain('Pull-Up');
    });

    it('handles empty recent exercises list', () => {
        const result = rankExercisesForLocation(available, [], mockExerciseLibrary);
        expect(result.every(r => !r.usedBefore)).toBe(true);
        expect(result.length).toBe(4);
    });

    it('handles empty available exercises', () => {
        const result = rankExercisesForLocation(new Set(), [{ name: 'Bench Press' }], mockExerciseLibrary);
        expect(result).toEqual([]);
    });

    it('handles null/undefined inputs gracefully', () => {
        expect(rankExercisesForLocation(null, [], mockExerciseLibrary)).toEqual([]);
        expect(rankExercisesForLocation(available, null, mockExerciseLibrary).length).toBe(4);
    });

    it('sorts each group alphabetically', () => {
        const result = rankExercisesForLocation(available, [], mockExerciseLibrary);
        const names = result.map(r => r.name);
        const sorted = [...names].sort();
        expect(names).toEqual(sorted);
    });
});

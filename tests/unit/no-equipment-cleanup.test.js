// @vitest-environment jsdom
// "Equipment cleanup ready" (April 2026) was offered again in Dec 2026. It
// wrote each machine back with a fixed old list of fields, so gym ids, catalog
// links, seat settings and units were lost, sometimes without asking. It's
// gone. What still runs at sign-in may add to a machine, never take away.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(store));

const { DEFAULT_SETTINGS } = await import('../../js/core/ui/settings-ui.js');
const { checkAndMigrateOnLogin, migrateEquipmentBaseWeight } = await import('../../js/core/data/schema-migration.js');

const MACHINE = {
    name: 'My Row', brand: 'Hammer Strength', function: 'Row', equipmentType: 'Plate-Loaded',
    locations: ['Test Gym'], locationIds: ['g1'], catalogRef: 'a/b/c', pattern: 'row', preferredUnit: 'kg',
    exerciseTypes: ['Row'], exerciseSettings: { Row: [{ label: 'Seat', value: '4' }] }, createdVia: 'photo', aFieldAddedLater: 1,
};

describe('the old equipment cleanup', () => {
    beforeEach(() => store.clear());

    it('is not in the app any more, asked or silent', () => {
        const files = readdirSync('js', { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => join('js', f));
        expect(files.length).toBeGreaterThan(100);
        const text = [...files, 'index.html'].filter((f) => /EquipmentMigration\b|EquipmentMigrationV\d|equipment-migration/.test(readFileSync(f, 'utf8')));
        expect(text).toEqual([]);
        expect(existsSync('js/core/data/equipment-migration.js')).toBe(false);
    });

    it('leaves no "not done yet" flag for a settings save to write', () => {
        // Any setting saves the whole list, so a false default undid the real flag.
        expect(Object.keys(DEFAULT_SETTINGS).filter((k) => /migration/i.test(k))).toEqual([]);
    });

    it('the upkeep that still runs at sign-in keeps every field, name and machine', async () => {
        store.set('users/u/equipment/m1', { ...MACHINE });
        store.set('users/u/equipment/m2', { ...MACHINE, baseWeight: 20, baseWeightUnit: 'kg' });
        store.set('users/u/workouts/w1', { date: '2026-12-01', exercises: { exercise_0: { equipment: 'My Row', equipmentId: 'm1' } } });
        const before = structuredClone([...store]);

        await checkAndMigrateOnLogin('u');
        await migrateEquipmentBaseWeight('u');

        expect(store.size).toBe(before.length);
        for (const [path, data] of before) expect(store.get(path)).toMatchObject(data);
    });
});

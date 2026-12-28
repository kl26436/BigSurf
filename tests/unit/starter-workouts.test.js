// Dec 2026 new-user walkthrough (four-fixes PR 7): starting a starter workout
// saved a use count under the starter's id in the user's own workouts — a
// doc with no name or exercises — and any doc of their own hid ALL starters.
// Next launch: six starters gone, one nameless "Mixed · 0 exercises" row.
// Real FirebaseWorkoutManager over the in-memory Firestore fake.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});
vi.mock('../../js/core/ui/ui-helpers.js', () => ({
    showNotification: vi.fn(), convertWeight: vi.fn((w) => w), escapeHtml: vi.fn((s) => s),
    openModal: vi.fn(), closeModal: vi.fn(),
}));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { FirebaseWorkoutManager } = await import('../../js/core/data/firebase-workout-manager.js');

const UID = 'u1';
const { STARTER_WORKOUTS } = await import('../../js/core/data/starter-workouts.js');
const STARTERS = STARTER_WORKOUTS.map(t => t.name);
const OLD = ['Monday - Upper Body Push', 'DFriday - Lower Body'];
const own = (id, data) => store.set(`users/${UID}/workoutTemplates/${id}`, data);
const load = async () => (await new FirebaseWorkoutManager(AppState).getUserWorkoutTemplates()).map(t => t.name);

beforeEach(() => {
    store.clear();
    AppState.currentUser = { uid: UID };
    AppState._weekPlan = null;
    OLD.forEach((day, i) => store.set(`workouts/starter_${i}`, {
        day, exercises: [{ name: 'Leg Press', sets: 3, reps: 10, weight: 100 }],
    }));
});

const { workoutsList } = await import('../../js/core/features/workouts-list.js');

describe('starter workouts on day two', () => {
    it('a new user sees all six', async () => {
        expect(await load()).toEqual(STARTERS);
    });

    it('a nameless usage-count entry (from starting a starter) still shows all six', async () => {
        own('starter-full-a', { usageCount: 1, lastUsedDate: '2026-12-01' });
        const names = await load();
        expect(names).toEqual(STARTERS);
    });

    it('editing one starter keeps the other five, and replaces only its own', async () => {
        own('custom_1', { name: 'Push', overridesDefault: 'starter-push', exercises: [{ name: 'Bench Press' }] });
        const templates = await new FirebaseWorkoutManager(AppState).getUserWorkoutTemplates();
        expect(templates.map(t => t.name).sort()).toEqual([...STARTERS].sort());
        expect(templates.find(t => t.name === 'Push').isCustom).toBe(true);
    });

    it('a starter edited twice and renamed shows once, under its new name', async () => {
        // The second edit saves under the starter's own id and drops overridesDefault.
        own('starter-pull', { name: 'My pull', exercises: [{ name: 'Lat Pulldown' }] });
        const names = await load();
        expect(names).toContain('My pull');
        expect(names).not.toContain('Pull');
        expect(names).toHaveLength(6);
    });

    it('one workout of your own hides the starters', async () => {
        own('mine', { name: 'Push day', exercises: [{ name: 'Bench Press' }] });
        expect(await load()).toEqual(['Push day']);
    });
});

describe('starting a starter writes nothing to your own workouts', () => {
    it('bumpTemplateUsage stops for built-in starters', () => {
        const src = fs.readFileSync('js/core/workout/workout-session.js', 'utf8');
        const fn = src.slice(src.indexOf('async function bumpTemplateUsage'), src.indexOf('async function bumpTemplateUsage') + 600);
        expect(fn).toMatch(/if \(!t\?\.id \|\| t\.isDefault\) return;/);
    });
});

describe('the Workouts page files starters under their own heading', () => {
    it('never folds starters under "Older"', () => {
        const list = workoutsList({ templates: STARTER_WORKOUTS.map(t => ({ ...t, isDefault: true })), workouts: [], weekPlan: null, today: '2026-12-28' });
        expect(list.starters).toHaveLength(STARTER_WORKOUTS.length);
        expect(list.older).toEqual([]);
        expect(fs.readFileSync('js/core/ui/template-selection.js', 'utf8')).toMatch(/groupHTML\('Starter workouts', starters/);
    });
});

describe('the starters in the app', () => {
    it('use only exercises in the library, with its body part and equipment, and no weights', () => {
        const lib = new Map(JSON.parse(fs.readFileSync('data/exercises.json', 'utf8')).map(e => [e.name, e]));
        for (const t of STARTER_WORKOUTS) {
            for (const e of t.exercises) {
                expect(lib.get(e.name), `${t.name}: ${e.name}`).toMatchObject({ bodyPart: e.bodyPart, equipmentType: e.equipmentType });
                expect(e.weight).toBeUndefined();
            }
        }
    });

    it('hands out copies, so marking one up never changes the next', async () => {
        const manager = new FirebaseWorkoutManager(AppState);
        (await manager.getUserWorkoutTemplates())[0].exercises[0].weight = 500;
        expect((await manager.getUserWorkoutTemplates())[0].exercises[0].weight).toBeUndefined();
    });
});

describe('the old starters', () => {
    it('are gone, unless the week plan still uses one', async () => {
        expect(await load()).toEqual(STARTERS);
        AppState._weekPlan = { days: { mon: 'starter_0' } };
        expect(await load()).toEqual([...STARTERS, OLD[0]]);
        AppState._weekPlan = { mode: 'order', order: ['starter_1', 'rest'], place: null };
        expect(await load()).toEqual([...STARTERS, OLD[1]]);
    });

    it('an edited one stays, and still is not a workout of your own', async () => {
        own('custom_1', { name: 'My Monday', overridesDefault: 'starter_0', exercises: [{ name: 'Bench Press' }] });
        expect(await load()).toEqual([...STARTERS, 'My Monday']);
    });

    it('a planned one still shows a kg user kilos', async () => {
        AppState._weekPlan = { days: { mon: 'starter_0' } };
        AppState.globalUnit = 'kg';
        try {
            const row = (await new FirebaseWorkoutManager(AppState).getUserWorkoutTemplates()).at(-1).exercises[0];
            expect(row).toMatchObject({ weight: 45, _builtInLbs: 100 });
        } finally {
            AppState.globalUnit = 'lbs';
        }
    });
});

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
const STARTERS = ['Chest – Push', 'Back – Pull', 'Legs – Lower', 'Shoulders', 'Arms', 'Core'];
const own = (id, data) => store.set(`users/${UID}/workoutTemplates/${id}`, data);
const load = async () => (await new FirebaseWorkoutManager(AppState).getUserWorkoutTemplates()).map(t => t.name);

beforeEach(() => {
    store.clear();
    AppState.currentUser = { uid: UID };
    STARTERS.forEach((day, i) => store.set(`workouts/starter_${i}`, {
        day, exercises: [{ name: 'Leg Press', sets: 3, reps: 10, weight: 100 }],
    }));
});

describe('starter workouts on day two', () => {
    it('a new user sees all six', async () => {
        expect(await load()).toEqual(STARTERS);
    });

    it('a nameless usage-count entry (from starting a starter) still shows all six', async () => {
        own('starter_0', { usageCount: 1, lastUsedDate: '2026-12-01' });
        const names = await load();
        expect(names).toEqual(STARTERS);
    });

    it('editing one starter keeps the other five, and replaces only its own', async () => {
        own('custom_1', { name: 'Chest – Push', overridesDefault: 'starter_0', exercises: [{ name: 'Bench Press' }] });
        const templates = await new FirebaseWorkoutManager(AppState).getUserWorkoutTemplates();
        expect(templates.map(t => t.name).sort()).toEqual([...STARTERS].sort());
        expect(templates.find(t => t.name === 'Chest – Push').isCustom).toBe(true);
    });

    it('a starter edited twice and renamed shows once, under its new name', async () => {
        // The second edit saves under the starter's own id and drops overridesDefault.
        own('starter_1', { name: 'My pull', exercises: [{ name: 'Lat Pulldown' }] });
        const names = await load();
        expect(names).toContain('My pull');
        expect(names).not.toContain('Back – Pull');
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
        const src = fs.readFileSync('js/core/ui/template-selection.js', 'utf8');
        expect(src).toMatch(/starters = filtered\.filter\(t => t\._isDefault\)/);
        expect(src).toMatch(/<h3>Starter workouts<\/h3>/);
    });
});

describe('starter weights follow the unit (PR 8)', () => {
    it('a kg user sees the starters in kg, converted from the original pounds', async () => {
        AppState.globalUnit = 'kg';
        try {
            const templates = await new FirebaseWorkoutManager(AppState).getUserWorkoutTemplates();
            const row = templates[0].exercises[0];
            expect(row.weight).toBe(45); // 100 lb
            expect(row._builtInLbs).toBe(100);
        } finally {
            AppState.globalUnit = 'lbs';
        }
    });
});

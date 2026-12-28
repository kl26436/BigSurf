// @vitest-environment jsdom
// One page per exercise: how to do it, its progress, its equipment.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => ({
    ...(await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store),
    arrayUnion: (...v) => ({ __arrayUnion: v }), arrayRemove: (...v) => ({ __arrayRemove: v }), deleteField: () => ({ __delete: true }),
}));
const { AppState } = await import('../../js/core/utils/app-state.js');
const { renderExerciseDetail, setExerciseTab } = await import('../../js/core/ui/exercise-detail-ui.js');
const { similarExercises } = await import('../../js/core/features/similar-exercises.js');

const ex = (name, bodyPart, o = {}) => ({ name, machine: name, bodyPart, equipmentType: 'Machine', ...o });
const LIBRARY = [
    ex('Bench Press', 'Chest', { pattern: 'horizontal-push' }), ex('Cable Chest Fly', 'Chest', { pattern: 'vertical-push' }),
    ex('Seated Chest Press', 'Chest', { pattern: 'horizontal-push' }), ex('Archer Push-Up', 'Chest', { pattern: 'horizontal-push', extra: true, like: 'Push-Up' }),
    ex('Leg Press', 'Legs'), ex('Leg Extension', 'Legs'), ex('Leg Press Calf Raise', 'Legs'), ex('Triceps Pushdown', 'Arms'),
];
const LOG = [{ date: '2026-12-26', completedAt: 'x', location: 'Iron House', exerciseNames: { exercise_0: 'Bench Press' },
    exercises: { exercise_0: { equipment: 'Rack 2', sets: [{ reps: 8, weight: 185, originalUnit: 'lbs', completed: true }, { reps: 6, weight: 195, originalUnit: 'lbs', completed: true }] } } }];
const page = () => document.getElementById('exercise-detail-content');
const text = () => page().textContent.replace(/\s+/g, ' ');
const open = (name, tab) => { AppState.activeExercise = name; AppState.activeExerciseTab = tab; renderExerciseDetail(name); };

beforeEach(() => {
    document.body.innerHTML = '<div id="exercise-detail-content"></div>';
    Object.assign(AppState, { currentUser: { uid: 'u1' }, exerciseDatabase: LIBRARY, workouts: LOG, workoutPlans: [], globalUnit: 'lbs', dashboardRange: 'All', _cachedEquipment: [] });
});

describe('the page', () => {
    it('opens on how to do it: the last time, then similar exercises', () => {
        open('Bench Press', 'how');
        expect(text()).toContain('8 × 185 lb 6 × 195 lb');
        expect(text()).toContain('Similar exercises');
        expect([...page().querySelectorAll('.ex-tile__name')].map(e => e.textContent)).toEqual(['Seated Chest Press', 'Archer Push-Up', 'Cable Chest Fly']);
        expect(page().querySelector('.ex-tile__open').getAttribute('onclick')).toBe("showExerciseDetail('Seated Chest Press', 'how')");
    });
    it('numbers link to Progress, and the tabs switch in place', async () => {
        open('Bench Press');
        expect(page().querySelector('.exd-tabs .active').textContent).toBe('Progress');
        expect(text()).toContain('Best sets');
        setExerciseTab('gear');
        await vi.waitFor(() => expect(text()).toContain('Iron House'));
        expect(text()).not.toContain('Best sets');
    });
    it('one you’ve never done, and one that isn’t in the list', async () => {
        open('Leg Press', 'how');
        expect(text()).not.toContain('Last time');
        expect(text()).toContain('Edit');
        open('My made-up lift', 'how');
        expect(text()).not.toContain('Edit');
        setExerciseTab('gear');
        await vi.waitFor(() => expect(text()).toContain('Nothing here yet'));
    });
});

describe('similar exercises', () => {
    const names = (...a) => similarExercises(...a).map(e => e.name);
    it('train the same muscle, not just the same body part', () => {
        expect(names('Leg Press', LIBRARY)).toEqual(['Leg Extension']);
        expect(names('Triceps Pushdown', LIBRARY)).toEqual([]);
    });
    it('puts the same movement first, then ones you do, and stops at the limit', () => {
        expect(names('Bench Press', LIBRARY, { limit: 2 })).toEqual(['Seated Chest Press', 'Archer Push-Up']);
        expect(names('Bench Press', LIBRARY, { done: new Set(['archer push-up']) })[0]).toBe('Archer Push-Up');
        expect(names('Nobody knows', LIBRARY)).toEqual([]);
    });
});

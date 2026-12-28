// @vitest-environment jsdom
// Dec 2026: History's list drew push red and pull blue, the opposite of the
// calendar above it, and guessed a workout's type from its name even when the
// workout says what it is.

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(new Map());
});

const { getWorkoutHistory } = await import('../../js/core/workout/workout-history.js');
const { workoutCategory } = await import('../../js/core/utils/workout-helpers.js');

const done = (id, over = {}) => ({
    docId: id, workoutType: id, date: '2026-01-05', completedAt: '2026-01-05T13:00:00.000Z',
    exercises: { exercise_0: { name: 'Bench Press', sets: [{ reps: 10, weight: 100 }] } }, ...over,
});

describe('a workout has one type', () => {
    it('the saved type wins over the name', () => {
        expect(workoutCategory({ workoutType: 'Chest and tris', category: 'Pull' })).toBe('pull');
    });

    it('then the type of the saved workout it came from', () => {
        expect(workoutCategory({ workoutType: 'Back and shoulders' }, { category: 'pull' })).toBe('pull');
    });

    it('without either it goes by its name', () => {
        expect(workoutCategory({ workoutType: 'Back day' })).toBe('pull');
        expect(workoutCategory({ workoutType: 'Glutes', category: 'other' })).toBe('legs');
        expect(workoutCategory({ workoutType: 'Tuesday' })).toBe('other');
        expect(workoutCategory(null)).toBe('other');
    });
});

describe('the History list', () => {
    let history;
    const rows = (...workouts) => {
        history.currentHistory.splice(0, history.currentHistory.length, ...workouts);
        history.currentCalendarDate = new Date(2026, 0, 15);
        history.renderRecentWorkoutsList();
        return [...document.querySelectorAll('.recent-workout-item')];
    };
    beforeEach(() => {
        document.body.innerHTML = '<div id="recent-workouts-list"></div>';
        history = getWorkoutHistory({ workoutPlans: [{ id: 'back', name: 'Back and shoulders', category: 'pull' }], currentUser: { uid: 'u1' } });
    });

    it('gives a workout the type the calendar gives it', () => {
        for (const w of [done('Chest and tris', { category: 'pull' }), done('Back and shoulders', { templateId: 'back' }), done('Tuesday')]) {
            const [row] = rows(w);
            const inCalendar = history.formatWorkoutForCalendar(w).category;
            expect(row.querySelector('.workout-picker-icon').classList.contains(inCalendar)).toBe(true);
        }
        expect(history.formatWorkoutForCalendar(done('Back and shoulders', { templateId: 'back' })).category).toBe('pull');
    });

    it('marks only workouts that were not finished', () => {
        const mark = (w) => rows(w)[0].querySelector('.history-workout-status')?.getAttribute('aria-label');
        expect(mark(done('Leg Day'))).toBeUndefined();
        expect(mark(done('Leg Day', { cancelledAt: '2026-01-05T13:00:00.000Z' }))).toBe('Cancelled');
        expect(mark(done('Leg Day', { completedAt: null }))).toBe('Incomplete');
    });

    it('uses the calendar\'s colors', () => {
        const css = readFileSync('styles/pages/history.css', 'utf8');
        for (const cat of ['push', 'pull', 'legs', 'cardio']) {
            expect(css).toMatch(new RegExp(`\\.workout-picker-icon\\.${cat} \\{[^}]*color: var\\(--cat-${cat}\\)`));
        }
    });
});

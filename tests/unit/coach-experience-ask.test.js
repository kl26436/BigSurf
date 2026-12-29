// @vitest-environment jsdom
// PR 0 (Dec 2026): the coach is told nothing about how long someone has been
// lifting when they skipped it at setup. Once they've done 20 workouts, the
// coach asks once: "How long have you been lifting?", three choices.
// Real panel, in-memory Firestore.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { sayYesToCoach } from '../fixtures/coach-yes.js';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const { shouldAskExperience, EXPERIENCE_ASK_MIN_WORKOUTS } = await import('../../js/core/features/coach-context.js');
await import('../../js/core/features/ai-coach-ui.js');
const panel = await import('../../js/core/ui/coach-panel.js');
const { clearAllWorkoutsCache } = await import('../../js/core/data/data-manager.js');

const done = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({
    date: `2026-10-${String((i % 28) + 1).padStart(2, '0')}`, completedAt: '2026-10-01T18:00:00Z', cancelledAt: null, ...extra,
}));

describe('when the coach asks how long they have been lifting', () => {
    it('asks once experience is blank and there are 20 finished workouts', () => {
        expect(EXPERIENCE_ASK_MIN_WORKOUTS).toBe(20);
        expect(shouldAskExperience({}, done(20))).toBe(true);
        expect(shouldAskExperience({ profileExperience: null }, done(25))).toBe(true);
    });

    it('does not ask under 20, or count cancelled and unfinished ones', () => {
        expect(shouldAskExperience({}, done(19))).toBe(false);
        expect(shouldAskExperience({}, [...done(19), ...done(5, { cancelledAt: 'x' }), ...done(5, { completedAt: null })])).toBe(false);
    });

    it('does not ask when it is already known, from either setting', () => {
        expect(shouldAskExperience({ profileExperience: 'advanced' }, done(40))).toBe(false);
        expect(shouldAskExperience({ experienceLevel: 'beginner' }, done(40))).toBe(false);
    });
});

describe('the line above the suggestions', () => {
    beforeEach(async () => {
        panel.forgetTalk();
        store.clear();
        clearAllWorkoutsCache();
        AppState.currentUser = { uid: 'u1' };
        AppState.settings = { profileExperience: null };
        AppState.workouts = [];
        document.body.innerHTML = '';
        await sayYesToCoach(store);
    });
    const seed = (n) => done(n).forEach((w, i) => store.set(`users/u1/workouts/w${i}`, { ...w, exercises: {} }));
    const line = () => document.getElementById('coach-experience-ask');

    it('shows three choices, saves the one tapped, and goes away', async () => {
        seed(20);
        await panel.openCoach();
        await vi.waitFor(() => expect(line().classList.contains('hidden')).toBe(false));
        expect(line().textContent).toMatch(/How long have you been lifting\?/);
        const choices = [...line().querySelectorAll('button')];
        expect(choices.map(b => b.textContent.trim())).toEqual(['Under a year', '1–3 years', '3 years or more']);

        await window.answerCoachExperience('intermediate');
        expect(AppState.settings.profileExperience).toBe('intermediate');
        expect(line().classList.contains('hidden')).toBe(true);
    });

    it('stays hidden with fewer than 20 workouts', async () => {
        seed(19);
        await panel.openCoach();
        await new Promise(r => setTimeout(r, 50));
        expect(line().classList.contains('hidden')).toBe(true);
    });
});

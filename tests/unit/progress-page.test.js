// @vitest-environment jsdom
// The Progress tab and one muscle's page, drawn from a log.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => ({
    ...(await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store),
    arrayUnion: (...v) => ({ __arrayUnion: v }), arrayRemove: (...v) => ({ __arrayRemove: v }), deleteField: () => ({ __delete: true }),
}));
const { AppState } = await import('../../js/core/utils/app-state.js');
const { renderProgressPage, renderMusclePage, showWholeList } = await import('../../js/core/ui/progress-ui.js');

const LIBRARY = [['Bench Press', 'Chest'], ['Lat Pulldown', 'Back'], ['Pullover Machine', 'Back']].map(([name, bodyPart]) => ({ name, machine: name, bodyPart }));
const day = (date, weight) => ({ date, completedAt: 'x', exerciseNames: { exercise_0: 'Bench Press' }, exercises: { exercise_0: { sets: [{ reps: 8, weight, originalUnit: 'lbs', completed: true }] } } });
const text = (id) => document.getElementById(id).textContent.replace(/\s+/g, ' ');

beforeEach(() => {
    h.store.clear();
    document.body.innerHTML = '<div id="progress-content"></div><div id="muscle-group-detail-content"></div>';
    Object.assign(AppState, {
        currentUser: { uid: 'u1' }, exerciseDatabase: LIBRARY, globalUnit: 'lbs', settings: {}, workoutPlans: [],
        workouts: [day('2026-12-26', 180), day('2026-11-20', 150)], getTodayDateString: () => '2026-12-28',
    });
});

describe('Progress', () => {
    it('shows this week’s sets per muscle, and what is going up', async () => {
        await renderProgressPage();
        const chest = document.querySelector('.muscle-board__one');
        expect(chest.getAttribute('aria-label')).toBe('Chest, 1 set');
        expect(chest.getAttribute('onclick')).toBe("showMuscleGroupDetail('chest')");
        expect(text('progress-content')).toContain('14 muscles had no sets');
        expect(text('progress-content')).toMatch(/Going up 1 Bench Press ?Estimated max up 38 lb in 4 weeks/);
        expect(text('progress-content')).toMatch(/Goals ?Set one/);
    });
    it('is friendly before the first workout', async () => {
        AppState.workouts = [];
        await renderProgressPage();
        expect(text('progress-content')).toContain('Each muscle lights up here as you train it.');
        expect(text('progress-content')).not.toMatch(/Going up|Stuck|Records/);
    });
    it('cuts a long list short until asked', async () => {
        const names = ['A', 'B', 'C', 'D', 'E', 'F'].map(l => `Chest Press ${l}`);
        AppState.workouts = names.flatMap(n => [day('2026-12-26', 180), day('2026-11-20', 150)].map(w => ({ ...w, exerciseNames: { exercise_0: n } })));
        await renderProgressPage();
        const rows = () => document.querySelectorAll('.ex-row').length;
        expect(rows()).toBe(4);
        showWholeList('all:up');
        expect(rows()).toBe(6);
    });
});

describe('one muscle', () => {
    it('shows its weeks, its exercises and others to try', async () => {
        await renderMusclePage('lats');
        const page = text('muscle-group-detail-content');
        expect(page).toContain('Lats');
        expect(page).toContain('No sets in the last 8 weeks.');
        expect(page).toMatch(/More to try .*Lat Pulldown/);
        expect(page).not.toContain('Bench Press');
        await renderMusclePage('chest');
        expect(document.querySelector('.week-bars').getAttribute('aria-label')).toContain('0, 0, 1, 0, 0, 0, 0, 1');
        expect(text('muscle-group-detail-content')).toContain('Going up');
    });
});

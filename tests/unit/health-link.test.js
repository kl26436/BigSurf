// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const confirmSheet = vi.fn();
const patchWorkout = vi.fn(async () => {});
const server = vi.hoisted(() => ({ snap: null }));
vi.mock('../../js/core/ui/confirm-sheet.js', () => ({ confirmSheet: (...a) => confirmSheet(...a) }));
vi.mock('../../js/core/ui/settings-ui.js', async () => {
    const { AppState } = await import('../../js/core/utils/app-state.js');
    return { updateSetting: async (k, v) => { AppState.settings[k] = v; } };
});
vi.mock('../../js/core/data/data-manager.js', () => ({ patchWorkout: (...a) => patchWorkout(...a), loadAllWorkouts: async () => [] }));
vi.mock('../../js/core/data/workout-copies.js', () => ({ copyOf: () => null }));
vi.mock('../../js/core/data/firebase-config.js', () => ({ db: {}, doc: () => ({}), getDoc: async () => server.snap }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const link = await import('../../js/core/workout/health-link.js');

let health;
const workout = () => ({ workoutId: 'w1', startedAt: '2027-01-05T12:00:00Z', exercises: { exercise_0: { sets: [{ completed: true }] } } });
beforeEach(() => {
    vi.clearAllMocks();
    health = {
        state: vi.fn(async () => ({ available: true, write: 'on' })), ask: vi.fn(async () => ({ available: true, write: 'on' })),
        heart: vi.fn(async () => ({ bpm: 121, at: Date.now() })), start: vi.fn(async () => ({ live: true })), discard: vi.fn(async () => ({})),
        finish: vi.fn(async () => ({ saved: true })), numbers: vi.fn(async () => ({ average: 118, highest: 156, calories: 300 })),
        weighIns: vi.fn(async () => ({ samples: [], gone: [], anchor: 'x' })), remove: vi.fn(async () => ({})),
        cardio: vi.fn(async () => ({ workouts: [] })),
        saved: vi.fn(async () => ({ workouts: [{ id: 'gone', version: 1, startsAt: 1, endsAt: 2 }] })),
    };
    window.phoneApp = { health };
    AppState.currentUser = { uid: 'u1' };
    AppState.settings = { appleHealth: null };
    AppState.savedData = workout();
    document.body.innerHTML = link.heartHtml();
});

describe('starting a workout', () => {
    it('asks once, and after "Not now" never again', async () => {
        confirmSheet.mockResolvedValue(false);
        await link.healthStarted();
        await link.healthStarted();
        expect(confirmSheet).toHaveBeenCalledTimes(1);
        expect(health.start).not.toHaveBeenCalled();
        expect(AppState.savedData.health).toBeUndefined();
    });
    it('after yes, starts it and shows the heart rate', async () => {
        confirmSheet.mockResolvedValue(true);
        await link.healthStarted();
        expect(health.start).toHaveBeenCalledWith({ id: 'w1', uid: 'u1', startsAt: Date.parse('2027-01-05T12:00:00Z') });
        await vi.waitFor(() => expect(document.querySelector('.aw-title__heart').textContent.trim()).toBe('121'));
        await link.healthStopped();
    });
    it('keeps the last number up when the next one is late', async () => {
        AppState.settings.appleHealth = { workouts: true, weight: true };
        vi.useFakeTimers();
        try {
            await link.healthStarted();
            await vi.advanceTimersByTimeAsync(0);
            health.heart.mockResolvedValue({});
            await vi.advanceTimersByTimeAsync(20_000);
            const el = () => document.querySelector('.aw-title__heart');
            expect(el().className).toBe('aw-title__heart');
            await vi.advanceTimersByTimeAsync(65_000);
            expect(el().classList.contains('is-old')).toBe(true);
            expect(el().textContent.trim()).toBe('121 1m ago');
            await vi.advanceTimersByTimeAsync(4 * 60_000);
            expect(el().hidden).toBe(true);
        } finally { await link.healthStopped(); vi.useRealTimers(); }
    });
    it('starts nothing when Apple said no, or the workout was cancelled meanwhile', async () => {
        AppState.settings.appleHealth = { workouts: true, weight: true };
        health.state.mockResolvedValue({ available: true, write: 'off' });
        await link.healthStarted();
        health.state.mockResolvedValue({ available: true, write: 'on' });
        AppState.savedData.cancelledAt = 'x';
        await link.healthStarted();
        expect(health.start).not.toHaveBeenCalled();
    });
    it('does nothing in a browser', async () => {
        window.phoneApp = null;
        await link.healthStarted();
        expect(confirmSheet).not.toHaveBeenCalled();
        expect(link.healthSettingsRow()).toBe('');
    });
});

describe('finishing', () => {
    const finish = async (over) => {
        document.body.innerHTML = '<div id="t"></div><p id="l" class="hidden"></p>';
        const [tiles, line] = [document.getElementById('t'), document.getElementById('l')];
        await link.healthFinished({ ...workout(), completedAt: '2027-01-05T13:00:00Z', health: 'on', ...over }, { tiles, line });
        return { tiles, line };
    };
    it('saves it and adds heart rate and calories', async () => {
        const { tiles, line } = await finish();
        expect(line.textContent).toBe('Saved to Apple Health');
        expect(tiles.textContent).toBe('118Avg heart300Calories');
        await vi.waitFor(() => expect(patchWorkout).toHaveBeenCalledWith(AppState, 'w1', { health: 'saved' }));
    });
    it('shows calories without a heart rate, and the heart rate when it comes in late', async () => {
        vi.useFakeTimers();
        try {
            health.numbers.mockResolvedValueOnce({ calories: 4 });
            document.body.innerHTML = '<div id="t"></div>';
            const tiles = document.getElementById('t');
            const done = link.healthFinished({ ...workout(), completedAt: '2027-01-05T13:00:00Z', health: 'on' }, { tiles });
            await vi.advanceTimersByTimeAsync(100);
            expect(tiles.textContent).toBe('4Calories');
            await vi.advanceTimersByTimeAsync(5000);
            await done;
            expect(tiles.textContent).toBe('118Avg heart300Calories');
            expect(health.numbers).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'w1' }));
        } finally { vi.useRealTimers(); }
    });
    it('says so when it failed, and leaves it to be tried again', async () => {
        health.finish.mockRejectedValue(new Error('no'));
        expect((await finish()).line.textContent).toMatch(/not in apple health yet/i);
        expect(patchWorkout).not.toHaveBeenCalled();
    });
    it('saves nothing for a workout that was never connected', async () => {
        expect((await finish({ health: undefined })).line.classList.contains('hidden')).toBe(true);
        expect(health.finish).not.toHaveBeenCalled();
    });
});

describe('cardio from other apps', () => {
    it('comes in for whoever connected before it, after Apple asked for the distance', async () => {
        AppState.settings.appleHealth = { workouts: true, weight: true };
        health.state.mockResolvedValue({ available: true, write: 'on', more: true });
        expect(await link.cardioFromHealth(1, 2)).toEqual([]);
        expect(health.ask).toHaveBeenCalledTimes(1);
    });
    it('is not read when it was never connected or turned off', async () => {
        for (const c of [null, false, { workouts: true, weight: true, cardio: false }]) {
            AppState.settings.appleHealth = c;
            expect(await link.cardioFromHealth(1, 2)).toBeNull();
        }
        expect(health.cardio).not.toHaveBeenCalled();
    });
    it('ends our workout where the stairs began', async () => {
        const stairs = Date.parse('2027-01-05T12:40:00Z');
        health.cardio.mockResolvedValue({ workouts: [{ kind: 'stairs', startsAt: stairs }] });
        const w = { ...workout(), completedAt: '2027-01-05T13:00:00Z', health: 'on', exercises: { exercise_0: { sets: [{ completed: true, doneAt: '2027-01-05T12:38:00Z' }] } } };
        await link.healthFinished(w, { tiles: null, line: null });
        expect(health.finish).toHaveBeenCalledWith(expect.objectContaining({ endsAt: stairs }));
    });
});

describe('a workout that is not in the history', () => {
    beforeEach(() => { AppState.settings.appleHealth = { workouts: true, weight: true }; });
    it('goes from Health when the server says it is gone', async () => {
        server.snap = { exists: () => false, metadata: { fromCache: false } };
        await link.tidyHealth();
        expect(health.remove).toHaveBeenCalledWith({ id: 'gone' });
    });
    it('stays when only the phone says so', async () => {
        server.snap = { exists: () => false, metadata: { fromCache: true } };
        health.covered = vi.fn(async () => ({ covered: false }));
        await link.tidyHealth();
        expect(health.remove).not.toHaveBeenCalled();
    });
});

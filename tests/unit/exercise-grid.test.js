// @vitest-environment jsdom
// The picture grid: a tap opens, press and hold plays the clip in place, and
// letting go neither opens the exercise nor leaves a clip running.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({ updateSetting: vi.fn(), guides: {
    'Bench Press': { thumb: 'https://x.test/a.webp', clip: 'https://x.test/a.mp4' }, 'Leg Press': { still: 'https://x.test/b.webp', clip: null },
} }));
vi.mock('../../js/core/features/exercise-guides.js', () => ({ guideFor: (n) => h.guides[n] || null }));
vi.mock('../../js/core/ui/settings-ui.js', () => ({ updateSetting: h.updateSetting }));
const { AppState } = await import('../../js/core/utils/app-state.js');
const { exerciseTileHtml, exerciseGridHtml, holdHintHtml } = await import('../../js/core/ui/exercise-grid.js');

const NAMES = ['Bench Press', 'Leg Press', 'My "own" <b>'];
const opened = vi.fn();
const pic = (i) => document.querySelectorAll('.ex-tile__pic')[i];
const fire = (type, el, o = {}) => el.dispatchEvent(Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: 10, ...o }), { isPrimary: true }));
const clips = () => document.querySelectorAll('video').length;

beforeEach(() => {
    vi.useFakeTimers();
    opened.mockClear(); h.updateSetting.mockClear();
    HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve());
    HTMLMediaElement.prototype.pause = vi.fn();
    AppState.settings = {};
    document.body.innerHTML = holdHintHtml(NAMES) + exerciseGridHtml(NAMES.map(n => exerciseTileHtml(n, { line: 'Chest' })));
    document.querySelectorAll('.ex-tile__open').forEach(b => b.addEventListener('click', opened));
});
afterEach(() => { fire('pointerup', document.body); vi.useRealTimers(); });

describe('exercise pictures', () => {
    it('shows the small picture, the still without one, and a dumbbell without either', () => {
        expect(pic(0).querySelector('img').src).toContain('a.webp');
        expect(pic(1).querySelector('img').src).toContain('b.webp');
        expect(pic(2).querySelector('.fa-dumbbell')).toBeTruthy();
        expect(document.querySelectorAll('.ex-tile__name')[2].textContent).toBe('My "own" <b>');
    });

    it('a tap opens and plays nothing', () => {
        fire('pointerdown', pic(0)); vi.advanceTimersByTime(120); fire('pointerup', pic(0)); fire('click', pic(0));
        expect(opened).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(1000);
        expect(clips()).toBe(0);
    });

    it('holding plays the clip; letting go stops it and does not open the exercise', () => {
        fire('pointerdown', pic(0)); vi.advanceTimersByTime(300);
        expect(clips()).toBe(1);
        expect(document.querySelector('video').controls).toBe(false);
        fire('pointerup', pic(0)); fire('click', pic(0));
        expect(clips()).toBe(0);
        expect(opened).not.toHaveBeenCalled();
        // The next tap is an ordinary one.
        fire('pointerdown', pic(0)); fire('pointerup', pic(0)); fire('click', pic(0));
        expect(opened).toHaveBeenCalledTimes(1);
    });

    it('scrolling is not holding, and a scroll that starts mid-hold stops the clip', () => {
        fire('pointerdown', pic(0)); fire('pointermove', pic(0), { clientY: 40 }); vi.advanceTimersByTime(500);
        expect(clips()).toBe(0);
        fire('pointerdown', pic(0)); vi.advanceTimersByTime(300); fire('pointercancel', pic(0));
        expect(clips()).toBe(0);
        fire('click', pic(1));
        expect(opened).toHaveBeenCalledTimes(1);
    });

    it('one with no clip just opens', () => {
        fire('pointerdown', pic(1)); vi.advanceTimersByTime(600); fire('pointerup', pic(1)); fire('click', pic(1));
        expect(clips()).toBe(0);
        expect(opened).toHaveBeenCalledTimes(1);
    });

    it('says you can hold a picture until you have', () => {
        expect(document.querySelector('.ex-hold-hint')).toBeTruthy();
        fire('pointerdown', pic(0)); vi.advanceTimersByTime(300);
        expect(h.updateSetting).toHaveBeenCalledWith('holdHintSeen', true);
        AppState.settings = { holdHintSeen: true };
        expect(holdHintHtml(NAMES)).toBe('');
        AppState.settings = {};
        expect(holdHintHtml(['Leg Press'])).toBe(''); // nothing to see move
    });
});

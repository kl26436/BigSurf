// @vitest-environment jsdom
// 10/26 bug-log: the logo bar (#main-header) stayed up on the Plan page and
// every drill-down, so the status-bar inset was paid twice (logo bar +
// .page-header). One rule now decides it on every route change: the logo
// bar belongs to views that have no .page-header of their own.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// The route handlers lazy-import the page modules; the header rule runs
// before any of them. Firebase is mocked the way every other UI test does it,
// and the page renderers are stubbed so no page actually boots.
vi.mock('../../js/core/data/firebase-config.js', () => ({
    db: {}, auth: {}, doc: vi.fn(), setDoc: vi.fn(), getDoc: vi.fn(), getDocs: vi.fn(),
    deleteDoc: vi.fn(), collection: vi.fn(), query: vi.fn(), orderBy: vi.fn(),
    where: vi.fn(), limit: vi.fn(), onSnapshot: vi.fn(), serverTimestamp: vi.fn(),
}));
vi.mock('../../js/core/ui/dashboard-ui.js', () => ({ showDashboard: vi.fn(), renderProgressPage: vi.fn() }));
vi.mock('../../js/core/ui/block-ui.js', () => ({ backToThisWeek: vi.fn(), renderBlockPage: vi.fn() }));
vi.mock('../../js/core/ui/exercise-detail-ui.js', () => ({ renderExerciseDetail: vi.fn() }));
vi.mock('../../js/core/ui/equipment-library-ui.js', () => ({ openEquipmentLibrary: vi.fn() }));
vi.mock('../../js/core/ui/settings-ui.js', () => ({ renderSettings: vi.fn() }));
vi.mock('../../js/core/ui/template-selection.js', () => ({ flushPendingTemplateEdits: vi.fn() }));
vi.mock('../../js/core/ui/exercise-manager-ui.js', () => ({ resumeEditExerciseSection: vi.fn() }));
vi.mock('../../js/core/features/plate-calculator.js', () => ({ initPlateCalculatorPage: vi.fn() }));
vi.mock('../../js/core/features/ai-coach-ui.js', () => ({ renderAICoachSection: vi.fn() }));
vi.mock('../../js/core/workout/active-workout-ui.js', () => ({ resumeRestTimerIfActive: vi.fn() }));

const SECTIONS = [
    'dashboard', 'active-workout', 'block-section', 'exercise-detail-section',
    'equipment-library-section', 'settings-section', 'exercise-manager-section',
    'history-section',
];

let nav;
const logo = () => document.getElementById('main-header').style.display;
const go = (view) => { nav.navigateTo(view); vi.runAllTimers(); };

beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers(); // navigateTo fades the visible section out on a timer
    document.body.innerHTML =
        '<header id="main-header" class="header"></header>' +
        SECTIONS.map(id => `<section id="${id}" class="${id === 'dashboard' ? '' : 'hidden'}"></section>`).join('');
    const helpers = await import('../../js/core/ui/ui-helpers.js');
    window.setHeaderMode = helpers.setHeaderMode;
    nav = await import('../../js/core/ui/navigation.js');
});

afterEach(async () => {
    // Let the route handlers' lazy imports settle before jsdom is torn down.
    await vi.dynamicImportSettled();
    vi.useRealTimers();
});

describe('logo bar visibility (one rule in navigation)', () => {
    it('hides the logo on every view that has its own page header', () => {
        for (const view of ['plan', 'block', 'exercise-detail', 'equipment', 'settings', 'plate-calculator', 'ai-coach']) {
            go('dashboard');
            expect(logo()).toBe('flex');
            go(view);
            expect(logo(), view).toBe('none');
        }
    });

    it('shows the logo again on dashboard and history', () => {
        go('plan');
        expect(logo()).toBe('none');
        go('history');
        expect(logo()).toBe('flex');
        go('plan');
        go('dashboard');
        expect(logo()).toBe('flex');
    });

    it('enterSection applies the same rule (flows that paint their own page)', () => {
        nav.enterSection('exercise-manager-section');
        expect(logo()).toBe('none');
        nav.enterSection('active-workout');
        expect(logo()).toBe('none');
    });

    it('only `true` shows the logo — a truthy string does not', () => {
        window.setHeaderMode('equipment');
        expect(logo()).toBe('none');
        window.setHeaderMode(true);
        expect(logo()).toBe('flex');
    });
});

// 11/17: "the logo moves after a workout". Home's bar (logo left, avatar
// right) is a class on the same element, and only route changes set it — a
// cold launch paints Home without one, so the bar was centered until the first
// trip away and back.
describe('Home header layout (logo left, avatar right)', () => {
    const isHome = () => document.getElementById('main-header').classList.contains('header--home');

    it('is on for Home and off for every other view, logo views included', () => {
        go('dashboard');
        expect(isHome()).toBe(true);
        go('history');
        expect(isHome()).toBe(false);
        expect(logo()).toBe('flex');
        go('plan');
        expect(isHome()).toBe(false);
        go('dashboard');
        expect(isHome()).toBe(true);
    });

    it('the launch path sets it too — showDashboard is not a route change', async () => {
        // dashboard-ui.js can't boot here (it is mocked above so no page does);
        // this pins the one line launch depends on.
        const { readFileSync } = await import('node:fs');
        const src = readFileSync('js/core/ui/dashboard-ui.js', 'utf8'); // vitest runs from the repo root
        const body = src.slice(src.indexOf('export async function showDashboard()'), src.indexOf('await renderDashboard();'));
        expect(body).toMatch(/setHeaderMode\(true\)/);
        expect(body).toMatch(/classList\.add\('header--home'\)/);
    });
});

describe('an exercise opened from another exercise’s page', () => {
    it('Back goes to the first one, on the tab it was on, then to where that came from', () => {
        window.AppState = {};
        window.scrollTo = vi.fn();
        const at = () => [window.AppState.activeExercise, window.AppState.activeExerciseTab];
        const back = () => { nav.navigateBack(); vi.runAllTimers(); };
        go('settings');
        nav.showExerciseDetail('Bench Press', 'how'); vi.runAllTimers();
        // The page shows itself after its module loads; stand in for that here.
        document.getElementById('exercise-detail-section').classList.remove('hidden');
        nav.showExerciseDetail('Chest Dip', 'how');
        expect(at()).toEqual(['Chest Dip', 'how']);
        document.getElementById('exercise-detail-section').classList.remove('hidden');
        back();
        expect(at()).toEqual(['Bench Press', 'how']);
        document.getElementById('exercise-detail-section').classList.remove('hidden');
        back();
        expect(document.getElementById('settings-section').classList.contains('hidden')).toBe(false);
        delete window.AppState;
    });
});

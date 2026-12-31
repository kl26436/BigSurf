// @vitest-environment jsdom
// UD-1 (docs/ux-deep-dive-2026-10.md) — the More menu is an openSheet rendered
// from one model: the map of the app. Real module, real sheet primitive.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';

vi.mock('../../js/core/data/firebase-config.js', () => ({ db: {} }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const more = await import('../../js/core/ui/more-menu.js');
const { sheetById, closeAllSheets } = await import('../../js/core/ui/sheet.js');

const ids = (groups) => groups.flatMap((g) => g.rows.map((r) => r.id));

beforeEach(() => {
    closeAllSheets();
    document.body.innerHTML = '<nav><button data-tab="more"></button></nav>';
    AppState._cachedLocations = [];
    AppState._lastBodyWeight = null;
    AppState.currentUser = null;
});

describe('More menu model', () => {
    it('is seven pages; the rest open from the page they belong to', () => {
        const all = ids(more.moreMenuGroups());
        expect(all.slice(0, 7)).toEqual(['plan', 'progress', 'body', 'exercises', 'machines', 'gyms', 'settings']);
        for (const id of ['goals', 'reportcard', 'log-weight', 'log-check', 'plate-calculator']) expect(all, id).not.toContain(id);
    });

    it("doesn't repeat the tab bar or Settings (coach, workouts, sign out, error log)", () => {
        const all = ids(more.moreMenuGroups());
        for (const id of ['ai-coach', 'templates', 'workouts', 'sign-out', 'error-log']) expect(all).not.toContain(id);
    });

    it('has a row for each library tab, gyms marked optional until there is a gym', () => {
        const rows = (facts) => more.moreMenuGroups(facts).flatMap((g) => g.rows).filter((r) => r.id === 'gyms');
        expect(rows({ gymCount: 0 })).toMatchObject([{ id: 'gyms', title: 'Gyms', status: 'Optional' }]);
        expect(rows()).toMatchObject([{ status: 'Optional' }]);
        expect(rows({ gymCount: 1 })).toMatchObject([{ status: '1 gym' }]);
        expect(rows({ gymCount: 2 })).toMatchObject([{ status: '2 gyms' }]);
    });

    it('carries the last weigh-in as a quiet status', () => {
        const row = more.moreMenuGroups({ lastWeight: { weight: 184, unit: 'lbs' } })
            .flatMap((g) => g.rows).find((r) => r.id === 'body');
        expect(row.status).toBe('184 lb, and your scans');
    });

    it('"Needs you" is first, only for who approves, with how much waits', () => {
        expect(ids(more.moreMenuGroups())).not.toContain('needs');
        const row = (needs) => more.moreMenuGroups({ approves: true, needs })[0].rows[0];
        expect(row(null)).toMatchObject({ id: 'needs', status: '', count: 0 });
        expect(row({ people: 0, reports: 0 })).toMatchObject({ status: 'Nothing right now', count: 0 });
        expect(row({ people: 1, photos: 0, machines: 1, reports: 2 })).toMatchObject({ status: '1 person, 1 machine question, 2 reports', count: 4 });
        expect(ids(more.moreMenuGroups({ approves: true }))).toHaveLength(9);
    });

    it('every row opens something', () => {
        const src = fs.readFileSync(path.resolve(__dirname, '../../js/core/ui/more-menu.js'), 'utf8');
        for (const id of ids(more.moreMenuGroups({ approves: true }))) {
            expect(src, id).toMatch(new RegExp(`['"]?${id}['"]?:\\s*\\(\\)\\s*=>`));
        }
    });
});

describe('More menu sheet', () => {
    it('toggles an openSheet and marks the tab expanded', () => {
        more.toggleMoreMenu();
        const sheet = document.getElementById(more.MORE_MENU_ID);
        expect(sheet).not.toBeNull();
        expect(sheet.classList.contains('sheet')).toBe(true);
        expect(sheet.querySelectorAll('button.srow').length).toBe(ids(more.moreMenuGroups()).length);
        expect(document.querySelector('[data-tab="more"]').getAttribute('aria-expanded')).toBe('true');
        more.toggleMoreMenu();
        expect(sheetById(more.MORE_MENU_ID)).toBeNull();
    });

    it('a row closes the menu, then opens its page', () => {
        window.showProgressPage = vi.fn();
        more.toggleMoreMenu();
        more.moreMenuGo('progress');
        expect(sheetById(more.MORE_MENU_ID)).toBeNull();
        expect(window.showProgressPage).toHaveBeenCalled();
    });

    it('the static #more-menu and its CSS are gone', () => {
        const root = path.resolve(__dirname, '../..');
        expect(fs.readFileSync(path.join(root, 'index.html'), 'utf8')).not.toMatch(/id="more-menu/);
        expect(fs.readFileSync(path.join(root, 'styles/components/nav.css'), 'utf8')).not.toMatch(/\.more-menu/);
    });
});

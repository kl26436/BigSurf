// More menu — core/ui/more-menu.js
//
// UD-1 (docs/ux-deep-dive-2026-10.md §2): the More tab opens an openSheet()
// rendered from one model, so it gets what every sheet gets (Escape, system
// back, swipe-down, focus, page lock, stacking under toasts) and the static
// #more-menu with its own drag handler and z-index above the toasts is gone.
// Seven rows, one for each library tab. Goals and the report card open from Progress, logging a weight from
// Body, checking the log from History, the plate calculator from a workout.
// Nothing here duplicates the tab bar (Coach, Workouts) or Settings' rows.

import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { escapeHtml } from './ui-helpers.js';
import { needsLine, needsTotal } from '../features/needs-line.js';
import { canApprove } from '../data/needs-you.js';
import { lastNeeds, refreshNeeds } from './needs-count.js';
import { openSheet, closeSheet, sheetById } from './sheet.js';

export const MORE_MENU_ID = 'more-menu';

// What each row opens. Handlers are window functions (main.js / page modules)
// so this module stays free of page imports.
const ROW_ACTIONS = {
    plan: () => window.navigateTo?.('plan'),
    progress: () => window.showProgressPage?.(),
    body: () => window.showCompositionDetail?.(),
    exercises: () => window.navigateTo?.('exercises'),
    machines: () => window.openMachinesPage?.(),
    gyms: () => window.navigateTo?.('gyms'),
    settings: () => window.navigateTo?.('settings'),
    report: () => window.openProblemReport?.(),
    needs: () => import('./needs-you-ui.js').then((m) => m.openNeedsYou()).catch((e) => console.error('❌ Opening what needs you failed:', e)),
};

/**
 * The menu as data: groups of rows. Pure — the status lines come from what
 * the caller already knows (nothing here reads Firestore).
 * @param {{gymCount?: number|null, lastWeight?: {weight:number, unit:string}|null, approves?: boolean, needs?: object|null}} facts
 */
export function moreMenuGroups({ gymCount = null, lastWeight = null, approves = false, needs = null } = {}) {
    // Nothing here has to be set up to log a workout, so it says so.
    const gymsStatus = gymCount > 0 ? `${gymCount} gym${gymCount === 1 ? '' : 's'}` : 'Optional';
    const weight = lastWeight?.weight != null ? `${lastWeight.weight} ${lastWeight.unit === 'kg' ? 'kg' : 'lb'}, and your scans` : 'Weight and scans';
    return [
        // One place to answer what waits, for the owner and approvers (needs-you-ui.js).
        ...(approves ? [{ rows: [{ id: 'needs', title: 'Needs you', status: needs ? needsLine(needs) || 'Nothing right now' : '', count: needsTotal(needs) }] }] : []),
        {
            rows: [
                { id: 'plan', title: 'Your plan', status: "This week and what's coming" },
                { id: 'progress', title: 'Progress', status: 'Goals, report card and records' },
                { id: 'body', title: 'Body', status: weight },
                { id: 'exercises', title: 'Exercises', status: 'How to do them, and your numbers' },
                { id: 'machines', title: 'Machines', status: "What's at your gym" },
                { id: 'gyms', title: 'Gyms', status: gymsStatus },
                // Sign out and the error log live in Settings.
                { id: 'settings', title: 'Settings', status: 'Rest timer, units, account' },
            ],
        },
        ...(Config.PROBLEM_REPORTS_ENABLED ? [{
            rows: [
                { id: 'report', title: 'Report a problem or idea' },
            ],
        }] : []),
    ];
}

function rowHtml(row) {
    return `
        <button type="button" class="srow srow--clickable srow--button" onclick="moreMenuGo('${row.id}')">
            <span class="srow-info">
                <span class="srow-name">${escapeHtml(row.title)}</span>
                ${row.status ? `<span class="srow-desc">${escapeHtml(row.status)}</span>` : ''}
            </span>
            ${row.count ? `<span class="needs-count">${row.count}</span>` : ''}
            <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i>
        </button>`;
}

export function renderMoreMenu(groups) {
    return groups.map((g) => `
        <div class="group">${g.rows.map(rowHtml).join('')}</div>
    `).join('');
}

function moreTab() {
    return document.querySelector('[data-tab="more"]');
}

const groupsNow = () => moreMenuGroups({
    gymCount: Array.isArray(AppState._cachedLocations) ? AppState._cachedLocations.length : null,
    lastWeight: AppState._lastBodyWeight || null,
    approves: canApprove(),
    needs: lastNeeds(),
});
const repaint = () => sheetById(MORE_MENU_ID)?.setBody(renderMoreMenu(groupsNow()));

export function openMoreMenu() {
    const gyms = AppState._cachedLocations;
    openSheet({
        id: MORE_MENU_ID,
        title: 'More',
        bodyHTML: renderMoreMenu(groupsNow()),
        bodyClass: 'more-sheet',
        onClose: () => moreTab()?.setAttribute('aria-expanded', 'false'),
    });
    moreTab()?.setAttribute('aria-expanded', 'true');

    // Gyms' status is the one fact that may not be loaded yet; fill it in
    // place when it lands (PF-2: read once per session, never on Home's path).
    if (!Array.isArray(gyms) && AppState.currentUser) {
        import('../data/firebase-workout-manager.js')
            .then(({ FirebaseWorkoutManager }) => new FirebaseWorkoutManager(AppState).getUserLocations())
            .then((locations) => {
                AppState._cachedLocations = locations || [];
                repaint();
            })
            .catch(() => { /* status line is a bonus */ });
    }
    refreshNeeds().then(repaint);
}

export function closeMoreMenu() {
    if (sheetById(MORE_MENU_ID)) closeSheet(MORE_MENU_ID);
}

export function toggleMoreMenu() {
    if (sheetById(MORE_MENU_ID)) closeMoreMenu();
    else openMoreMenu();
}

/** Row tap: close the menu, then open the page. */
export function moreMenuGo(id) {
    closeMoreMenu();
    ROW_ACTIONS[id]?.();
}

if (typeof window !== 'undefined') {
    window.moreMenuGo = moreMenuGo;
}

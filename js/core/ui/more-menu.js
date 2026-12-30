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
    reports: () => window.openProblemReports?.(),
    requests: () => import('./access-list-ui.js').then((m) => m.openAccessList()).catch((e) => console.error('❌ Opening the requests failed:', e)),
    shared: () => window.openSharedLists?.(),
};

/**
 * The menu as data: groups of rows. Pure — the status lines come from what
 * the caller already knows (nothing here reads Firestore).
 * @param {{gymCount?: number|null, lastWeight?: {weight:number, unit:string}|null, readsReports?: boolean, waiting?: number|null, admin?: boolean, seesShared?: boolean}} facts
 */
export function moreMenuGroups({ gymCount = null, lastWeight = null, readsReports = false, admin = false, waiting = null, seesShared = false } = {}) {
    // Nothing here has to be set up to log a workout, so it says so.
    const gymsStatus = gymCount > 0 ? `${gymCount} gym${gymCount === 1 ? '' : 's'}` : 'Optional';
    const weight = lastWeight?.weight != null ? `${lastWeight.weight} ${lastWeight.unit === 'kg' ? 'kg' : 'lb'}, and your scans` : 'Weight and scans';
    return [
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
                ...(readsReports ? [{ id: 'reports', title: 'Reports people sent' }] : []),
            ],
        }] : []),
        ...(admin ? [{
            rows: [
                { id: 'requests', title: 'Requests to join', status: waiting == null ? '' : waiting ? `${waiting} waiting` : 'Nobody’s waiting' },
                ...(seesShared ? [{ id: 'shared', title: 'Shared lists', status: 'Gyms and machines people added' }] : []),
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

const isAdmin = () => AppState.currentUser?.uid === Config.ADMIN_UID;
let _waiting = null;

const groupsNow = () => moreMenuGroups({
    gymCount: Array.isArray(AppState._cachedLocations) ? AppState._cachedLocations.length : null,
    lastWeight: AppState._lastBodyWeight || null,
    readsReports: Config.PROBLEM_REPORTS_ENABLED && isAdmin(),
    admin: isAdmin(),
    seesShared: Config.SHARED_GYMS_ENABLED && isAdmin(),
    waiting: _waiting,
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
    if (isAdmin()) {
        import('../data/access.js').then((m) => m.countWaiting()).then((n) => { _waiting = n; repaint(); }).catch(() => {});
    }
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

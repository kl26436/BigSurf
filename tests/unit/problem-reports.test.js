// @vitest-environment jsdom
// Report a problem or idea (Dec 2026): what a report holds, that nothing typed
// or attached is lost, and that only the admin account sees the list.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'fs';

const { store, writes } = vi.hoisted(() => ({ store: new Map(), writes: { result: undefined, fail: null } }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const fake = createFirestoreMock(store);
    return {
        ...fake,
        setDoc: async (...a) => {
            if (writes.fail) throw writes.fail;
            await fake.setDoc(...a);
            return writes.result;
        },
    };
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const { Config } = await import('../../js/core/utils/config.js');
const data = await import('../../js/core/features/problem-reports.js');
const ui = await import('../../js/core/ui/problem-report-ui.js');
const errors = await import('../../js/core/utils/error-handler.js');
const { moreMenuGroups } = await import('../../js/core/ui/more-menu.js');
const { closeAllSheets } = await import('../../js/core/ui/sheet.js');
const { filesFor } = await import('../../scripts/lib/report-files.mjs');

const SHOT = 'data:image/jpeg;base64,/9j/4AAQ';
const reports = () => [...store].filter(([k]) => k.startsWith('errorLogs/report_')).map(([, v]) => v);
const box = () => document.getElementById('problem-report-text');
const type = (t) => { box().value = t; box().dispatchEvent(new Event('input')); };
const toast = () => document.querySelector('.app-toast')?.textContent || '';

beforeEach(async () => {
    closeAllSheets();
    store.clear();
    writes.result = 'synced';
    writes.fail = null;
    AppState.currentUser = { uid: 'friend', email: 'friend@example.test', displayName: 'Sam' };
    AppState.currentWorkout = null;
    document.body.innerHTML = `
        <section id="dashboard" class="hidden"></section>
        <section id="active-workout">Bench Press<input aria-label="Weight" value="185"><button>Next exercise</button></section>`;
    // Nothing left over from the test before.
    ui.openProblemReport();
    type('');
    while (document.querySelector('.problem-report__shot')) ui.removeProblemShot(0);
    closeAllSheets();
});

describe('sending', () => {
    it('sends the words with the page, its numbers, the taps and who it is', async () => {
        data.noteTap(document.querySelector('#active-workout button'));
        ui.openProblemReport();
        type('  Rest timer jumped  ');
        await ui.sendProblemReport();
        const [r] = reports();
        expect(r).toMatchObject({ kind: 'problem-report', userId: 'friend', userName: 'Sam', text: 'Rest timer jumped', screen: 'active-workout' });
        expect(r.screenText).toContain('Bench Press');
        expect(r.screenText).toContain('Weight: 185');
        expect(r.taps.at(-1).label).toBe('Next exercise');
        expect(document.getElementById('problem-report-text')?.closest('.sheet:not(.sheet--closing)') ?? null).toBeNull();
        expect(toast()).toContain('Report sent');
    });

    it('fits the rule that lets anyone create one, and has no timestamp for the error log to trim by', () => {
        const r = data.buildReport({ text: 'x', shots: [SHOT], moment: data.captureMoment('active-workout') });
        expect(Object.keys(r).length).toBeLessThan(20);
        expect(r).not.toHaveProperty('timestamp');
    });

    it('stays under one Firestore document with everything full', () => {
        const shot = 'data:image/jpeg;base64,' + 'A'.repeat(299_900);
        const moment = { screenText: 'é'.repeat(3000), recentErrors: Array(5).fill({ message: 'm'.repeat(500), stack: 's'.repeat(600) }) };
        const r = data.buildReport({ text: 'é'.repeat(9000), shots: [shot, shot, shot, shot], moment });
        expect(r.shots).toHaveLength(3);
        expect(Buffer.byteLength(JSON.stringify(r))).toBeLessThan(1024 * 1024);
    });

    it('asks for something when it is empty, and sends nothing', async () => {
        ui.openProblemReport();
        await ui.sendProblemReport();
        expect(reports()).toHaveLength(0);
        expect(box()).not.toBeNull();
    });

    it('a second tap on Send sends one report', async () => {
        ui.openProblemReport();
        type('Once');
        await Promise.all([ui.sendProblemReport(), ui.sendProblemReport()]);
        expect(reports()).toHaveLength(1);
    });

    it('with no signal it says it is saved', async () => {
        writes.result = 'queued';
        ui.openProblemReport();
        type('No bars');
        await ui.sendProblemReport();
        expect(toast()).toContain("sends when you're back online");
    });

    it('keeps the words after a swipe down and after a failed send', async () => {
        ui.openProblemReport();
        type('Half typed');
        closeAllSheets();
        ui.openProblemReport();
        expect(box().value).toBe('Half typed');
        writes.fail = new Error('permission-denied');
        await ui.sendProblemReport();
        ui.openProblemReport();
        expect(box().value).toBe('Half typed');
    });
});

describe('what stays on the phone', () => {
    it('health pages send no words, and what was said to the coach over a page isn’t sent with it', () => {
        document.body.innerHTML = '<section id="profile-section">203 lbs</section><section id="dashboard">Legs</section><section id="coach-panel"><div class="coach-panel__asks"><button>Why has my Row stalled?</button></div>my shoulder hurts</section>';
        expect(data.captureMoment('profile-section').screenText).toBeNull();
        expect(data.captureMoment('dashboard').screenText).toBe('Legs');
        data.noteTap(document.querySelector('#coach-panel button'));
        expect(data.captureMoment(null).taps.at(-1).label).toBe('Something in the coach');
    });
    it('a tap on a field notes its label, never what was typed', () => {
        document.body.innerHTML = '<input aria-label="Body weight" value="203">';
        data.noteTap(document.querySelector('input'));
        expect(data.captureMoment(null).taps.at(-1).label).toBe('Body weight');
    });
});

describe('reading', () => {
    const forged = { kind: 'problem-report', sentAt: '2026-12-28T10:00:00Z', userName: '<img src=x onerror=1>', text: '<script>1</script>', shots: ['javascript:alert(1)', SHOT], screen: 'dashboard' };

    it('only the admin account gets the row and the list', async () => {
        const ids = (facts) => moreMenuGroups(facts).flatMap((g) => g.rows.map((r) => r.id));
        expect(ids()).toContain('report');
        expect(ids()).not.toContain('reports');
        expect(ids({ readsReports: true })).toContain('reports');
        await ui.openProblemReports();
        expect(document.getElementById('problem-reports-list')).toBeNull();
    });

    it('the id matches the one in the database rules', () => {
        expect(fs.readFileSync('firestore.rules', 'utf8')).toContain(`request.auth.uid == '${Config.ADMIN_UID}'`);
    });

    it('lists newest first and shows nothing a report could inject', async () => {
        store.set('errorLogs/report_a', forged);
        store.set('errorLogs/report_b', { ...forged, sentAt: '2026-12-28T11:00:00Z', text: 'Newer', shots: [] });
        store.set('errorLogs/other', { message: 'an error', timestamp: '2026-12-28T12:00:00Z' });
        AppState.currentUser = { uid: Config.ADMIN_UID };
        await ui.openProblemReports();
        const cards = [...document.querySelectorAll('.problem-report__card')];
        expect(cards).toHaveLength(2);
        expect(cards[0].textContent).toContain('Newer');
        expect(cards[1].querySelectorAll('script, [onerror]')).toHaveLength(0);
        expect([...cards[1].querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual([SHOT]);
    });

    it('clearing the error log keeps the reports', async () => {
        store.set('errorLogs/report_a', forged);
        store.set('errorLogs/other', { message: 'an error', timestamp: '2026-12-28T12:00:00Z' });
        await errors.clearPersistedErrors();
        expect([...store.keys()]).toEqual(['errorLogs/report_a']);
    });

    it('the script writes one text file and the real pictures, with its own file names', () => {
        const files = filesFor([{ ...forged, id: '../../x' }]);
        expect(files.map((f) => f.name)).toEqual(['reports.md', 'report-1-1.jpg']);
        expect(files[0].data).toContain('> <script>');
        expect(files[0].data).not.toContain('/9j/4AAQ');
    });
});

it('switched off, both buttons go', async () => {
    Config.PROBLEM_REPORTS_ENABLED = false;
    try {
        expect(moreMenuGroups().flatMap((g) => g.rows.map((r) => r.id))).not.toContain('report');
        ui.openProblemReport();
        expect(box()).toBeNull();
    } finally {
        Config.PROBLEM_REPORTS_ENABLED = true;
    }
});

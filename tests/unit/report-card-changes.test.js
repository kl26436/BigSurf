// @vitest-environment jsdom
// The Sunday card offers the week's waiting changes, and copes with an offer
// it doesn't know yet (the server can be newer than the app on the phone).
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
    store: new Map(),
    makeWaitingChanges: vi.fn(),
    AppState: { currentUser: { uid: 'u1' }, settings: { reportCard: true }, getTodayDateString: () => '2027-01-10', exerciseDatabase: [], workoutPlans: [] },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/features/goals.js', () => ({ loadGoalData: async () => ({ workouts: [], templates: [], unit: 'lbs', today: '2027-01-10' }), loadGoals: async () => [], loadEvents: async () => [] }));
vi.mock('../../js/core/features/plan-changes.js', () => ({ makeWaitingChanges: h.makeWaitingChanges, loadWeekChanges: async () => null }));
vi.mock('../../js/core/ui/navigation.js', () => ({ navigateTo: vi.fn() }));
vi.mock('../../js/core/ui/ui-helpers.js', async (importOriginal) => ({ ...(await importOriginal()), showNotification: vi.fn() }));

const { renderReportCardPage, reportCardApply } = await import('../../js/core/ui/report-card-ui.js');
const { showNotification } = await import('../../js/core/ui/ui-helpers.js');

const swaps = [{ from: 'Pec Deck', to: 'Cable Fly', equipment: null, workout: 'Push', why: 'you’ve done it for 9 weeks' }];
const card = (chosenOption, changes = null) => ({
    weekKey: '2027-01-04', builtAt: '2027-01-10T23:30:00Z', narrative: 'Good week.', chosenOption,
    card: {
        weekKey: '2027-01-04', from: '2027-01-04', to: '2027-01-10', grade: 'solid', headline: 'Good week.', changes,
        showedUp: { days: [], sentence: 'x' }, strength: [], goals: [], body: { sentence: 'x' }, recovery: { sentence: 'x' }, balance: { sentence: 'x' }, upcoming: { sentence: 'x' }, options: [chosenOption],
    },
});
const show = async (doc) => { h.store.set('users/u1/reportCards/2027-01-04', doc); await renderReportCardPage(); return document.getElementById('reportcard-content'); };
const offer = { kind: 'week-changes', label: 'Change one exercise', payload: { week: '2027-01-11', swaps, reason: 'Cable Fly for Pec Deck' } };

beforeEach(() => { document.body.innerHTML = '<div id="reportcard-content"></div>'; h.store.clear(); vi.clearAllMocks(); });

describe('report card and changed exercises', () => {
    it('waiting changes: one tap makes them, then it says so', async () => {
        const el = await show(card(offer));
        expect(el.textContent).toContain('Pec Deck → Cable Fly');
        expect(el.querySelector('#rc-proposal .btn-primary').textContent).toBe('Make these changes');
        h.makeWaitingChanges.mockResolvedValue({ made: 1, missed: 0 });
        await reportCardApply();
        expect(h.makeWaitingChanges).toHaveBeenCalledWith('2027-01-11', swaps);
        expect(el.querySelector('#rc-proposal').textContent).toContain('Applied');
    });

    it('nothing left to change: says why and doesn’t claim it was applied', async () => {
        const el = await show(card(offer));
        h.makeWaitingChanges.mockResolvedValue({ made: 0, missed: 0 });
        await reportCardApply();
        expect(showNotification.mock.calls[0][0]).toContain('already handled');
        expect(el.querySelector('#rc-proposal').textContent).not.toContain('Applied');
    });

    it('changes already made are listed with their reason', async () => {
        const el = await show(card({ kind: 'stay', label: 'Keep going as planned' }, { week: '2027-01-11', done: swaps, waiting: [] }));
        expect(el.textContent).toContain('New next week');
        expect(el.textContent).toContain('Cable Fly, in for Pec Deck. You’ve done it for 9 weeks.');
    });

    it('an offer this version doesn’t know shows its text and no button', async () => {
        const el = await show(card({ kind: 'something-new', label: 'Try something new' }));
        expect(el.textContent).toContain('Try something new');
        expect(el.querySelector('#rc-proposal .btn-primary')).toBeNull();
    });
});

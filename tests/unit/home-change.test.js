// @vitest-environment jsdom
// "Change" on Home, and the way from any page to talking about the plan.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ openOwnPlan: vi.fn(), tabs: [], toasts: [] }));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: { currentUser: { uid: 'u1' }, workoutPlans: [{ id: 'legs', name: 'Legs' }], settings: {}, getTodayDateString: () => '2027-01-06' } }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(new Map()));
vi.mock('../../js/core/ui/own-plan-ui.js', () => ({ openOwnPlan: h.openOwnPlan }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (...a) => h.toasts.push(a) }));

const { openHomeChange, setCoachCall } = await import('../../js/core/ui/home-ui.js');
const rows = () => [...document.querySelectorAll('#home-change .order-choice')].map(b => [b.querySelector('.order-choice__title').textContent, b.getAttribute('onclick')]);

beforeEach(() => {
    document.body.innerHTML = '';
    h.openOwnPlan.mockReset();
    h.tabs = []; h.toasts = [];
    window.bottomNavTo = (t) => h.tabs.push(t);
    setCoachCall(null);
});

describe('Change on Home', () => {
    it('goes to the trainer with the plan, about today’s workout', () => {
        openHomeChange('legs');
        expect(rows().at(-1)).toEqual(['Talk to your trainer', "closeHomeChange(); talkAboutPlan('legs')"]);
    });
    it('a week that’s been changed keeps its own conversation with the coach', () => {
        setCoachCall('askCoachAboutProgramWeek()');
        openHomeChange('legs');
        expect(rows().at(-1)).toEqual(['Ask your coach', 'closeHomeChange(); askCoachAboutProgramWeek()']);
    });
});

describe('talking about the plan, from anywhere', () => {
    it('opens it on the workout they were looking at', async () => {
        h.openOwnPlan.mockResolvedValue(true);
        await window.talkAboutPlan('legs');
        expect(h.openOwnPlan).toHaveBeenCalledWith({ templateId: 'legs' });
        expect(h.tabs).toEqual([]);
    });
    it('goes to the coach when there’s no plan', async () => {
        h.openOwnPlan.mockResolvedValue(false);
        await window.talkAboutPlan();
        expect(h.tabs).toEqual(['ai-coach']);
    });
    it('says so when it can’t open', async () => {
        h.openOwnPlan.mockRejectedValue(new Error('offline'));
        await window.talkAboutPlan();
        expect(h.toasts[0][0]).toBe('Couldn’t open your plan — try again');
        expect(h.tabs).toEqual([]);
    });
});

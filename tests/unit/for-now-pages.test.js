// @vitest-environment jsdom
// Workouts that are different for a while, on Home and the Plan page: what they
// say, the way back early, and the question once a sore week is over.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ toasts: [], sent: [], AppState: { settings: {}, getTodayDateString: () => h.today }, today: '2027-01-06' }));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(new Map()));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (...a) => h.toasts.push(a) }));
vi.mock('../../js/core/ui/settings-ui.js', () => ({ updateSetting: (k, v) => { h.AppState.settings[k] = v; } }));
vi.mock('../../js/core/ui/coach-panel.js', () => ({ openCoach: async () => {}, send: async (w) => { h.sent.push(w); } }));

const { answerHowIsIt, endForNow, forNowBandsHTML, howIsItHTML } = await import('../../js/core/ui/for-now-ui.js');
const { planRows } = await import('../../js/core/features/home-day.js');
const { forNowOn } = await import('../../js/core/features/for-now.js');

const DAYS = [{ templateId: 'push', was: [], rows: [{ name: 'Dumbbell Floor Press', sets: 3, reps: 10 }] }];
const trip = { why: 'trip', from: '2027-01-06', until: '2027-01-12', has: ['dumbbells'], days: DAYS };
const sore = { why: 'sore', joint: 'shoulder', from: '2027-01-06', until: '2027-01-10', askOn: '2027-01-11', days: DAYS };
const text = (html) => { document.body.innerHTML = html; return document.body.textContent.replace(/\s+/g, ' ').trim(); };
const clicks = () => [...document.querySelectorAll('button')].map(b => b.getAttribute('onclick'));
beforeEach(() => { h.today = '2027-01-06'; h.toasts = []; h.sent = []; h.AppState.settings = {}; });

describe('the Plan page', () => {
    it('says what it is and until when, with a way back', async () => {
        h.AppState.settings.forNow = trip;
        expect(text(forNowBandsHTML())).toBe('Dumbbells only, through Tuesday. I’m back early');
        await endForNow('trip');
        expect(h.AppState.settings.forNow).toBeNull();
        expect(forNowBandsHTML()).toBe('');
        h.toasts[0][3].onClick();
        expect(h.AppState.settings.forNow).toEqual(trip);
    });
    it('both when there are two, and nothing once they’re over', async () => {
        h.AppState.settings.forNow = { ...sore, under: trip };
        expect(text(forNowBandsHTML())).toBe('Easier on your shoulder, through Sunday. It’s fine again Dumbbells only, through Tuesday. I’m back early');
        await endForNow('sore');
        expect(h.AppState.settings.forNow).toEqual(trip);
        h.today = '2027-01-13';
        expect(forNowBandsHTML()).toBe('');
    });
});

describe('Home, on Monday', () => {
    beforeEach(() => { h.AppState.settings.forNow = sore; h.today = '2027-01-11'; });
    it('asks once the week is over, not before', () => {
        expect(text(howIsItHTML())).toContain('How’s your shoulder?');
        expect(clicks()).toEqual(["answerHowIsIt('fine')", "answerHowIsIt('sore')", "answerHowIsIt('worse')"]);
        h.today = '2027-01-10';
        expect(howIsItHTML()).toBe('');
    });
    it('fine: back to usual, and it isn’t asked again', async () => {
        await answerHowIsIt('fine');
        expect([forNowOn(h.AppState.settings, h.today), howIsItHTML()]).toEqual([null, '']);
        h.toasts[0][3].onClick();
        expect(howIsItHTML()).not.toBe('');
    });
    it('still sore: the same for this week, and after two weeks it says to get it looked at', async () => {
        await answerHowIsIt('sore');
        expect(forNowOn(h.AppState.settings, '2027-01-17')).toMatchObject({ why: 'sore', weeks: 2 });
        h.today = '2027-01-18';
        expect(text(howIsItHTML())).toMatch(/two weeks.*doctor or physical therapist/);
    });
    it('worse: it stays easier, and the coach takes over', async () => {
        await answerHowIsIt('worse');
        expect(forNowOn(h.AppState.settings, h.today).why).toBe('sore');
        expect(h.sent).toEqual(['My shoulder is worse than last week']);
    });
});

it('Home’s list doesn’t show the usual weight for one that’s lighter', () => {
    const w = { date: '2027-01-01', completedAt: 'x', exerciseNames: { exercise_0: 'Bench Press' }, exercises: { exercise_0: { name: 'Bench Press', sets: [{ weight: 140, reps: 10, completed: true, originalUnit: 'lbs' }] } } };
    const lines = planRows({ exercises: [{ name: 'Bench Press', sets: 3, reps: 10, lighter: 15 }] }, { workouts: [w], library: [{ name: 'Bench Press' }] }).map(r => r.line);
    expect(lines).toEqual(['3 × 10, 15% lighter']);
});

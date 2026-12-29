// @vitest-environment jsdom
// Before anything goes to Anthropic: the question in the coach, the switch, and
// the app for someone who says no.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const h = vi.hoisted(() => ({
    store: new Map(), toasts: [], sent: [], queued: false, called: [], sure: true,
    AppState: { currentUser: null, getTodayDateString: () => '2027-01-06', workoutPlans: [], settings: {} },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const mock = (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store);
    return {
        ...mock, functions: {},
        setDoc: async (...a) => { await mock.setDoc(...a); return h.queued ? 'queued' : 'synced'; },
        httpsCallable: (_f, name) => async (data) => { h.called.push([name, data]); return { data: { success: true } }; },
    };
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (...a) => h.toasts.push(a[0]) }));
vi.mock('../../js/core/ui/confirm-sheet.js', () => ({ confirmSheet: async () => h.sure }));
vi.mock('../../js/core/ui/coach-here.js', () => ({ coachHere: async () => h.page }));
vi.mock('../../js/core/features/ai-coach-ui.js', () => ({ pickUp: () => {}, planCardFrom: async () => null, forgetThread: () => {} }));

const panel = await import('../../js/core/ui/coach-panel.js');
const { answerCoach, coachAnswer } = await import('../../js/core/data/agreements.js');
const { openCoachAsk } = await import('../../js/core/ui/coach-ask.js');
const { openSheet } = await import('../../js/core/ui/sheet.js');

const box = () => document.getElementById('coach-panel');
const shown = (q) => { const el = box().querySelector(q); return Boolean(el) && !el.closest('[hidden]'); };
const tap = (label, root = document) => { const b = [...root.querySelectorAll('button')].find(x => x.textContent.trim() === label && !x.closest('[hidden]')); if (!b) throw new Error(`no button "${label}"`); b.click(); };
const until = (f) => vi.waitFor(f, { timeout: 3000 });
const question = () => box().querySelector('.coach-panel__turn-on').textContent;

let n = 0;
beforeEach(() => {
    panel.forgetTalk();
    document.body.innerHTML = '';
    h.store.clear(); h.toasts = []; h.sent = []; h.queued = false; h.called = []; h.sure = true;
    h.AppState.currentUser = { uid: `u${++n}`, getIdToken: async () => 't' };
    h.page = { via: 'chat', on: 'on Home', hello: () => 'Ask me anything', asks: () => ['How did my week go?'], send: async (w) => { h.sent.push(w); return true; } };
});
afterEach(() => panel.talkSaved());

describe('opening the coach for the first time', () => {
    beforeEach(async () => { await panel.openCoach(); await until(() => expect(shown('.coach-ask')).toBe(true)); });

    it('says who gets what, and there’s nothing to write in yet', () => {
        expect(question()).toContain('Turn on your coach?');
        expect(question()).toContain('Anthropic');
        expect(question()).toMatch(/workouts, goals, injuries, body numbers and gyms/);
        expect(question()).toMatch(/weekly review.*machine from a photo.*body scan/);
        expect(shown('textarea')).toBe(false);
        expect(shown('.coach-panel__asks .chip')).toBe(false);
    });
    it('nothing is sent, whatever way it’s asked', async () => {
        await panel.send('Hello');
        expect(h.sent).toEqual([]);
    });
    it('a yes opens it, with the line that it’s AI', async () => {
        tap('Turn on coach');
        await until(() => expect(shown('textarea')).toBe(true));
        expect(shown('.coach-ask')).toBe(false);
        expect(box().querySelector('.coach-panel__note').textContent).toBe('Your coach is AI and can be wrong. Not medical advice.');
        await panel.send('Hello');
        expect(h.sent).toEqual(['Hello']);
    });
    it('a yes without signal says so, and it stays off', async () => {
        h.queued = true;
        tap('Turn on coach');
        await until(() => expect(h.toasts.join()).toContain('connection'));
        expect(shown('textarea')).toBe(false);
        expect(shown('.coach-ask')).toBe(true);
    });
    it('a no puts it away, and it’s only there again when they open it', async () => {
        tap('No thanks');
        expect(panel.coachIsOpen()).toBe(false);
        expect(coachAnswer()).toBe(false);
        await panel.openCoach();
        expect(shown('.coach-ask')).toBe(true);
    });
    it('turned off on another phone or in Settings, the question is back', async () => {
        await answerCoach(true);
        expect(shown('textarea')).toBe(true);
        await answerCoach(false);
        expect(shown('.coach-ask')).toBe(true);
        expect(shown('textarea')).toBe(false);
    });
});

describe('under a plan', () => {
    const page = { via: 'plan', on: 'on Plan A', plan: () => page, since: () => [], picked: () => {} };
    const dock = () => panel.dockCoach(openSheet({ id: 'plan-sheet', title: 'Plan', bodyHTML: '<p>Plan</p>' }), page);

    it('never asked: folded, not in their face', async () => {
        await panel.openCoach(); panel.foldCoach();
        dock();
        expect(box().hidden).toBe(false);
        expect(box().classList.contains('coach-panel--folded')).toBe(true);
    });
    it('after a no it isn’t there, but what the app does itself still is, with its Undo', async () => {
        await answerCoach(false);
        dock();
        expect(box().hidden).toBe(true);
        panel.tapped('Not at my gym', { text: '', change: () => ({ after: page, undo: () => {} }) });
        expect(box().hidden).toBe(false);
        box().querySelector('.coach-panel__bar').click();
        expect(shown('[data-do="undo"]')).toBe(true);
        expect(shown('.coach-ask')).toBe(false);
    });
});

describe('before a photo or a scan', () => {
    it('a yes goes on in the same tap, because the camera needs one', () => {
        const onYes = vi.fn();
        openCoachAsk('photo', { onYes });
        tap('Turn on and take a photo');
        expect(onYes).toHaveBeenCalledOnce();
    });
    it('the other way is right there, and it’s no answer about the coach', async () => {
        const onNo = vi.fn();
        openCoachAsk('scan', { onNo });
        expect(document.getElementById('coach-ask').textContent).toContain('anything printed on it');
        tap('Type the numbers in instead');
        expect(onNo).toHaveBeenCalledOnce();
        expect(h.store.size).toBe(0);
    });
});

describe('deleting a talk', () => {
    const id = 'talk_2027-01-04';
    beforeEach(async () => {
        await answerCoach(true);
        h.store.set(`users/${h.AppState.currentUser.uid}/coachHistory/${id}`, { day: '2027-01-04', timestamp: '2027-01-04T15:00:00Z', question: 'My knee', talk: [{ who: 'me', text: 'My knee' }, { who: 'it', text: 'Rest it' }] });
        await panel.openCoach();
        expect(shown('[data-do="delete"]')).toBe(false);
        box().querySelector('[data-do="earlier"]').click();
        await until(() => expect(shown('[data-do="talk"]')).toBe(true));
        box().querySelector('[data-do="talk"]').click();
        expect(shown('[data-do="delete"]')).toBe(true);
    });
    it('asks the server, with the day it was here', async () => {
        box().querySelector('[data-do="delete"]').click();
        await until(() => expect(h.toasts).toContain('Talk deleted'));
        const [name, data] = h.called[0];
        expect(name).toBe('deleteCoachTalk');
        expect(data.id).toBe(id);
        expect(new Date(data.from).getTime()).toBe(new Date('2027-01-04T00:00:00').getTime());
        expect(Date.parse(data.to) - Date.parse(data.from)).toBe(86400000);
    });
    it('not without a second yes', async () => {
        h.sure = false;
        box().querySelector('[data-do="delete"]').click();
        await new Promise(r => setTimeout(r, 20));
        expect(h.called).toEqual([]);
    });
});

describe('every way out of the app', () => {
    const root = path.resolve(__dirname, '../..');
    const files = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(f => (f.isDirectory() ? files(`${dir}/${f.name}`) : f.name.endsWith('.js') ? [`${dir}/${f.name}`] : []));
    it('checks for a yes first', () => {
        const out = /fetch\(Config\.COACH_STREAM_URL|'(?:identifyMachine|extractDexaData|requestWeeklyReview|getTrainingRecommendation|generateWorkoutTemplate)'\)/;
        const senders = files('js').map(f => [f, fs.readFileSync(path.join(root, f), 'utf8')]).filter(([, src]) => out.test(src));
        expect(senders.map(([f]) => f).sort()).toEqual(['js/core/features/ai-coach-ui.js', 'js/core/features/coach-live.js', 'js/core/features/dexa-scan.js', 'js/core/features/machine-id.js', 'js/core/ui/coach-panel.js']);
        for (const [f, src] of senders) expect(src, f).toMatch(/await coachSaidYes\(\)/);
    });
});

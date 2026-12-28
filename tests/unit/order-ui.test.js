// @vitest-environment jsdom
// The screens of a plan that runs in order: what they say, and that the sheet
// saves what was moved.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
    store: new Map(), log: [], toasts: [],
    AppState: { currentUser: { uid: 'u1' }, getTodayDateString: () => '2027-01-06', workoutPlans: [], settings: {} },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store));
vi.mock('../../js/core/data/data-manager.js', () => ({ loadAllWorkouts: async () => h.log }));
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: (...a) => h.toasts.push(a) }));

const ui = await import('../../js/core/ui/order-ui.js');
const { orderView, colorOf } = await import('../../js/core/features/order-view.js');
const { startOrder } = await import('../../js/core/features/plan-days.js');

Element.prototype.scrollIntoView = () => {}; // jsdom has none

const P = 'users/u1/preferences/weekPlan';
const T = [
    { id: 'push', name: 'Push', exercises: [{}, {}] }, { id: 'pull', name: 'Pull', exercises: [{}] },
    { id: 'legs', name: 'Back of legs <b>', exercises: [] }, { id: 'arms', name: 'Shoulders and arms', exercises: [{}] },
];
const did = (id, date) => ({ id: `${id}${date}`, templateId: id, workoutType: id, date, completedAt: `${date}T18:00:00.000Z` });
const view = (over = {}, templates = T) => orderView({ ...h.AppState._weekPlan, ...over }, { workouts: h.log, templates, today: '2027-01-06' });
const text = (html) => { const d = document.createElement('div'); d.innerHTML = html.replace(/<(?=[a-z/])/g, ' <'); return d.textContent.replace(/\s+/g, ' ').trim(); };
const names = () => [...document.querySelectorAll('#order-editor .row-card__title')].map(e => e.textContent);

beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-06T15:00:00Z'), toFake: ['Date'] });
    document.body.innerHTML = '';
    h.store.clear(); h.toasts = []; h.log = [did('push', '2027-01-04'), did('pull', '2027-01-05')];
    h.AppState.workoutPlans = T;
    h.AppState._weekPlan = startOrder(['push', 'pull', 'legs', 'rest', 'arms', 'rest'], { today: '2027-01-04', nowIso: '2027-01-04T05:00:00.000Z' });
    h.store.set(P, h.AppState._weekPlan);
});
afterEach(() => vi.useRealTimers());

describe('Home', () => {
    it('shows where you are and the next three days', () => {
        expect(text(ui.orderStripHTML(view()))).toBe('Day 3 of 6');
        expect(text(ui.orderComingHTML(view()))).toBe('What’s coming All days Rest Tomorrow Shoulders and arms Friday Rest Saturday');
        expect(ui.orderCalmHeroHTML(view(), '', '')).toBe('');
    });
    it('a rest day, a finished day and a deleted workout each say what’s next', () => {
        expect(text(ui.orderCalmHeroHTML(view({ restedOn: '2027-01-06' }), '', 'Rest day'))).toContain('Next up: Back of legs <b>, tomorrow. Feeling good?');
        h.log.push(did('legs', '2027-01-06'));
        const done = text(ui.orderCalmHeroHTML(view(), '', 'Done'));
        expect(done).toContain('Back of legs <b> is done. Next up: Shoulders and arms, Friday.');
        expect(done).toContain('Do another');
        h.log.pop();
        expect(text(ui.orderCalmHeroHTML(view({}, T.filter(t => t.id !== 'legs')), '', 'x'))).toContain('Day 3 was a workout you’ve deleted.');
    });
    it('"Day 1 again" only once the days wrap round, not when day 1 is next', () => {
        h.log = [];
        expect(text(ui.orderComingHTML(view({ restedOn: '2027-01-06' })))).toContain('Push Tomorrow Pull');
        h.log = ['push', 'pull', 'legs'].map((id, i) => did(id, `2027-01-0${i + 1}`)).concat(did('arms', '2027-01-06'));
        h.AppState._weekPlan.place.at = '2027-01-01T00:00:00.000Z'; h.AppState._weekPlan.place.date = '2027-01-01';
        expect(text(ui.orderComingHTML(view()))).toContain('Rest Tomorrow Push Friday Pull');
    });
    it('gives each day a color by what it trains', () => {
        expect(['Back of legs and core', 'Shoulders and arms', 'Chest and back', 'Upper', 'Arms'].map(name => colorOf({ name }))).toEqual(['legs', 'shoulders', 'push', 'other', 'arms']);
        expect(colorOf({ name: 'Monday', category: 'Pull' })).toBe('pull');
        expect(colorOf(null)).toBe('none');
    });
});

describe('Not today', () => {
    it('says what each choice leads to, and skip can be undone', async () => {
        await ui.openOrderMenu();
        const menu = text(document.getElementById('order-menu').innerHTML);
        expect(menu).toContain('Shoulders and arms is next. This comes round again in');
        await ui.orderSkipToday();
        expect(h.store.get(P).skips).toHaveLength(1);
        const [msg, , , undo] = h.toasts.at(-1);
        expect(msg).toBe('Back of legs <b> skipped this time');
        await undo.onClick();
        expect(h.store.get(P).skips).toEqual([]);
    });
    it('training on a rest day they asked for takes the rest back first', async () => {
        await ui.orderRestToday();
        expect(h.store.get(P).restedOn).toBe('2027-01-06');
        window.startWorkout = vi.fn();
        await ui.orderTrainAnyway();
        expect(h.store.get(P).restedOn).toBeNull();
        expect(window.startWorkout).toHaveBeenCalledWith('Back of legs <b>', { templateId: 'legs' });
    });
});

describe('Change the order', () => {
    it('moves, removes and adds days, keeps your place, and saves only on Save', async () => {
        await ui.openOrderEditor();
        expect(names()).toEqual(['Push', 'Pull', 'Back of legs <b>', 'Rest', 'Shoulders and arms', 'Rest']);
        expect(document.querySelector('.order-edit__here').closest('[data-row]').dataset.row).toBe('2');
        ui.orderEdit(2, 'up');
        ui.orderEdit(5, 'remove');
        ui.openOrderPicker();
        ui.orderPick('push');
        expect(names()).toEqual(['Push', 'Back of legs <b>', 'Pull', 'Rest', 'Shoulders and arms', 'Push']);
        expect(h.store.get(P).order).toHaveLength(6);
        expect(h.store.get(P).order[1]).toBe('pull');
        await ui.saveOrderEditor();
        expect(h.store.get(P).order).toEqual(['push', 'legs', 'pull', 'rest', 'arms', 'push']);
        expect(view().next.template.id).toBe('legs');
    });
    it('won’t save an order with nothing to do', async () => {
        await ui.openOrderEditor();
        for (const i of [4, 2, 1, 0]) ui.orderEdit(i, 'remove');
        expect(names()).toEqual(['Rest', 'Rest']);
        expect(document.getElementById('order-save').disabled).toBe(true);
        await ui.saveOrderEditor();
        expect(h.store.get(P).order).toHaveLength(6);
    });
    it('closing by accident offers the moves back; Cancel means it', async () => {
        const { closeSheet } = await import('../../js/core/ui/sheet.js');
        await ui.openOrderEditor();
        ui.orderEdit(0, 'remove');
        closeSheet('order-editor', { immediate: true });
        expect(h.toasts.at(-1)[0]).toBe('Your changes weren’t saved');
        h.toasts.at(-1)[3].onClick();
        expect(names()).toHaveLength(5);
        h.toasts = [];
        ui.closeOrderEditor();
        expect(h.toasts).toEqual([]);
    });
});

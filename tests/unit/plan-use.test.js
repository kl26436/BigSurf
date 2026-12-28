// Using a plan and going back: one save each, nothing lost, History untouched.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const h = vi.hoisted(() => ({
    store: new Map(), commits: 0, failReads: false,
    AppState: { currentUser: { uid: 'u1' }, getTodayDateString: () => '2027-01-13', workoutPlans: [], settings: {} },
}));
vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const m = (await import('../fixtures/firestore-mock.js')).createFirestoreMock(h.store);
    return {
        ...m,
        getDoc: async (ref) => { if (h.failReads) throw Object.assign(new Error('offline'), { code: 'unavailable' }); return m.getDoc(ref); },
        writeBatch: () => { const b = m.writeBatch(); return { ...b, commit: async () => { h.commits += 1; await b.commit(); } }; },
    };
});

const { usePlan, goBackToOldPlan, oldPlan, workoutRunning } = await import('../../js/core/features/plan-use.js');
const { draftOf, rulesFrom, answersToSave } = await import('../../js/core/features/plan-start.js');
const { isOrderPlan, planAhead } = await import('../../js/core/features/plan-days.js');
const library = (await import('../../data/exercises.json')).default;

const U = 'users/u1/';
const get = (p) => h.store.get(U + p);
const gym = { ask: true, location: null, locationId: null };
const answers = { days: 5, minutes: 60, goal: 'muscle', experience: 'years', variety: 'some', bringUp: ['shoulders'], gymLevel: 'full' };
const data = { workouts: [], equipment: [], locations: [], library, plan: null };
const draft = (id = 'eight-workouts') => {
    const p = draftOf(id, answers, rulesFrom(data, answers, gym, { today: '2027-01-13' }));
    return { id: 'd', source: 'questions', name: p.name, programId: id, order: p.order, days: p.days, answers: answersToSave(answers, gym) };
};
const did = (templateId, date, name) => ({ id: `${templateId}${date}`, templateId, workoutType: name, date, completedAt: `${date}T18:00:00.000Z` });

beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2027-01-13T15:00:00Z'), toFake: ['Date'] });
    h.store.clear(); h.commits = 0; h.failReads = false;
    Object.assign(h.AppState, { currentWorkout: null, _weekPlan: { days: { mon: 'push' }, restDays: ['sun'] }, workoutPlans: [{ id: 'push', name: 'Push', exercises: [{ name: 'Dip', sets: 3 }] }], _cachedLocations: [] });
    h.store.set(`${U}preferences/weekPlan`, { days: { mon: 'push' }, restDays: ['sun'], updatedAt: 'x' });
    h.store.set(`${U}plan/current`, { name: 'Mine', cadence: { buildWeeks: 3, lighterWeek: true }, rotationPolicy: 'auto', variety: 'lots', avoid: { names: ['Dip'] } });
    h.store.set(`${U}programs/old`, { active: true, state: 'active', split: { mon: 'push' } });
    h.store.set(`${U}workoutTemplates/push`, h.AppState.workoutPlans[0]);
    globalThis.window = new globalThis.EventTarget();
});
afterEach(() => { vi.useRealTimers(); delete globalThis.window; });

describe('using a plan', () => {
    it('is one save: new workouts, the order, the weeks, and the old plan kept', async () => {
        const told = vi.fn();
        window.addEventListener('bigsurf:data-changed', told);
        const r = await usePlan(draft());
        expect(r).toMatchObject({ ok: true, startsTomorrow: false });
        expect(h.commits).toBe(1);
        expect(isOrderPlan(get('preferences/weekPlan'))).toBe(true);
        expect([...h.store.keys()].filter(k => k.includes('workoutTemplates/plan_'))).toHaveLength(8);
        expect(get('plan/current')).toMatchObject({ name: 'Eight different workouts', programId: 'eight-workouts', rotationPolicy: 'auto', avoid: { names: ['Dip'] }, answers: { days: 5, bringUp: ['shoulders'], gymLevel: 'full' } });
        const programs = [...h.store.entries()].filter(([k]) => k.startsWith(`${U}programs/`)).map(([, v]) => v);
        expect(programs.filter(p => p.active)).toHaveLength(1);
        expect(get('programs/old')).toMatchObject({ active: false, state: 'superseded' });
        expect(get('workoutTemplates/push').archived).toBeUndefined();
        expect(h.AppState._weekPlan).toEqual(get('preferences/weekPlan'));
        expect(h.AppState.workoutPlans).toHaveLength(9);
        expect(told).toHaveBeenCalledTimes(1);
    });
    it('after today’s workout, the first one is tomorrow', async () => {
        const log = [did('push', '2027-01-13', 'Push')];
        expect((await usePlan(draft(), { workouts: log })).startsTomorrow).toBe(true);
        expect(planAhead(get('preferences/weekPlan'), { workouts: log, templates: h.AppState.workoutPlans, today: '2027-01-13' }).next.date).toBe('2027-01-14');
    });
    it('answers for the last plan don’t stay on: no dumbbells then, dumbbells now', async () => {
        h.store.set(`${U}plan/current`, { ...get('plan/current'), answers: { days: 3, noDumbbells: true, gymLevel: 'home' }, avoid: { joints: ['knee'], names: ['Dip'] } });
        await usePlan(draft());
        expect(get('plan/current').answers).toMatchObject({ days: 5, gymLevel: 'full' });
        expect(get('plan/current').answers.noDumbbells).toBeUndefined();
        expect(get('plan/current').avoid).toEqual({ joints: ['knee'], names: ['Dip'] });   // what hurts isn't an answer: it stays
        expect(get('plan/current')).toMatchObject({ rotationPolicy: 'auto', variety: 'some' });
    });
    it('a saved preview is used once, and going back frees it', async () => {
        const saved = { ...draft(), id: 'd1', createdAt: '2027-01-13T14:00:00Z' };
        h.store.set(`${U}planDrafts/d1`, saved);
        const { beforeId } = await usePlan(saved);
        expect(get('planDrafts/d1')).toMatchObject({ beforeId });
        expect(get('planDrafts/d1').usedAt).toBeTruthy();
        const after = JSON.stringify(get('preferences/weekPlan'));
        expect(await usePlan(saved)).toEqual({ ok: false, reason: 'used' });     // a second tap, or the same card on another device
        expect(JSON.stringify(get('preferences/weekPlan'))).toBe(after);
        expect((await goBackToOldPlan(beforeId)).draftId).toBe('d1');
        expect(get('planDrafts/d1').usedAt).toBeNull();
        expect((await usePlan(saved)).ok).toBe(true);
    });
    it('waits while a workout is running', async () => {
        h.AppState.currentWorkout = { name: 'Push' };
        expect(workoutRunning()).toBe(true);
        expect(await usePlan(draft())).toEqual({ ok: false, reason: 'running' });
        expect(h.commits).toBe(0);
    });
    it('saves nothing when the old plan couldn’t be read', async () => {
        h.failReads = true;
        await expect(usePlan(draft())).rejects.toThrow('offline');
        expect(h.commits).toBe(0);
    });
    it('the size of a saved gym goes on that gym', async () => {
        h.store.set(`${U}locations/g1`, { name: 'Gym', latitude: 1 });
        h.AppState._cachedLocations = [{ id: 'g1', name: 'Gym' }];
        await usePlan(draft(), { gym: { locationId: 'g1', level: 'home' } });
        expect(get('locations/g1')).toEqual({ name: 'Gym', latitude: 1, equipmentLevel: 'home' });
        expect(h.AppState._cachedLocations[0].equipmentLevel).toBe('home');
    });
});

describe('going back', () => {
    it('after three workouts: old days and settings return, the three stay in History', async () => {
        const { beforeId } = await usePlan(draft(), { weeklyGoal: 6 });
        const ids = get('preferences/weekPlan').order.filter(x => x !== 'rest').slice(0, 3);
        ids.forEach((id, i) => h.store.set(`${U}workouts/w${i}`, did(id, `2027-01-1${3 + i}`, 'X')));
        expect(await oldPlan(get('plan/current'))).toMatchObject({ name: 'Mine', id: beforeId });
        expect(await goBackToOldPlan(beforeId)).toEqual({ ok: true, name: 'Mine', draftId: null, weeklyGoal: 6 });
        expect(h.commits).toBe(2);
        expect(get('preferences/weekPlan')).toMatchObject({ mode: 'week', days: { mon: 'push' }, restDays: ['sun'] });
        expect(get('plan/current')).toMatchObject({ name: 'Mine', variety: 'lots', programId: null, beforeId: null, avoid: { names: ['Dip'] } });
        expect(get('programs/old')).toMatchObject({ active: true, state: 'active' });
        expect(ids.every(id => get(`workoutTemplates/${id}`).archived)).toBe(true);
        expect([0, 1, 2].every(i => get(`workouts/w${i}`).completedAt)).toBe(true);
        expect(h.AppState.workoutPlans.filter(t => !t.archived).map(t => t.id)).toEqual(['push']);
    });
    it('back to a plan the app made: its workouts come out of the archive, even after a Sunday put them there', async () => {
        await usePlan(draft('body-parts'));
        const first = get('preferences/weekPlan');
        vi.setSystemTime(new Date('2027-01-20T15:00:00Z'));
        const { beforeId } = await usePlan(draft());
        const mine = first.order.filter(x => x !== 'rest');
        for (const id of mine) h.store.set(`${U}workoutTemplates/${id}`, { ...get(`workoutTemplates/${id}`), archived: true });
        // the Sunday job started new weeks on the new plan
        const running = [...h.store.entries()].find(([k, v]) => k.startsWith(`${U}programs/`) && v.active)[0];
        h.store.set(running, { ...h.store.get(running), active: false });
        h.store.set(`${U}programs/wave_next`, { active: true });
        expect((await goBackToOldPlan(beforeId)).ok).toBe(true);
        expect(get('preferences/weekPlan')).toMatchObject({ mode: 'order', order: first.order });
        expect(mine.some(id => get(`workoutTemplates/${id}`).archived)).toBe(false);
        expect(get('programs/wave_next').active).toBe(false);
        expect([...h.store.entries()].filter(([k, v]) => k.startsWith(`${U}programs/`) && v.active)).toHaveLength(1);
    });
    it('a workout they deleted since isn’t written back', async () => {
        const { beforeId } = await usePlan(draft());
        const gone = h.AppState.workoutPlans.at(-1).id;
        h.AppState.workoutPlans = h.AppState.workoutPlans.filter(t => t.id !== gone);
        h.store.delete(`${U}workoutTemplates/${gone}`);
        await goBackToOldPlan(beforeId);
        expect(get(`workoutTemplates/${gone}`)).toBeUndefined();
    });
    it('is offered for thirty days, and never when there was nothing before', async () => {
        await usePlan(draft());
        expect(await oldPlan(get('plan/current'), '2027-02-12')).not.toBeNull();
        expect(await oldPlan(get('plan/current'), '2027-02-13')).toBeNull();
        h.store.clear();
        await usePlan(draft());
        expect(await oldPlan(get('plan/current'))).toBeNull();
        expect(await oldPlan(null)).toBeNull();
    });
    it('undoing a very first plan leaves no plan', async () => {
        h.store.clear();
        const { beforeId } = await usePlan(draft());
        await goBackToOldPlan(beforeId);
        expect(get('preferences/weekPlan')).toMatchObject({ mode: 'week', days: {} });
        expect(get('plan/current')).toMatchObject({ paused: true, programId: null });
        expect([...h.store.entries()].some(([k, v]) => k.startsWith(`${U}programs/`) && v.active)).toBe(false);
    });
});

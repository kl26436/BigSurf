// @vitest-environment jsdom
// Importing a backup used to bring back workouts, saved workouts and machines
// and nothing else (Dec 2026). Now: everything that's missing, never over
// something that's there, and never half a plan. A real export of a made-up
// account goes into another one over an in-memory store.

import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store, control } = vi.hoisted(() => ({ store: new Map(), control: { commits: 0, failAt: 0, answer: undefined } }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    const mock = createFirestoreMock(store, control);
    const { writeBatch } = mock;
    mock.writeBatch = () => {
        const batch = writeBatch();
        const { commit } = batch;
        batch.commit = async () => {
            control.commits++;
            if (control.commits === control.failAt) throw new Error('refused');
            await commit();
            return control.answer;
        };
        return batch;
    };
    return mock;
});
vi.mock('../../js/core/ui/ui-helpers.js', async (orig) => ({ ...(await orig()), showNotification: vi.fn() }));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { buildExportDocument, normalizeImportData, validateImportJSON, EXPORT_COLLECTIONS, showImportModal, handleImportFileSelect, confirmImport } = await import('../../js/core/data/data-export-import.js');
const { RESTORED, NOT_RESTORED } = await import('../../js/core/data/import-plan.js');
const { importBackup } = await import('../../js/core/data/import-run.js');
const { DEFAULT_SETTINGS } = await import('../../js/core/ui/settings-ui.js');

const put = (uid, path, data) => store.set(`users/${uid}/${path}`, data);
const at = (path, uid = 'new') => store.get(`users/${uid}/${path}`);
const all = (uid = 'new') => Object.fromEntries([...store].filter(([p]) => p.startsWith(`users/${uid}/`)).map(([p, d]) => [p.slice(`users/${uid}/`.length), structuredClone(d)]));
const lift = (date, weight) => ({
    workoutType: 'Push', date, completedAt: `${date}T12:00:00.000Z`, exerciseNames: { exercise_0: 'Bench Press' },
    exercises: { exercise_0: { equipment: 'Barbell', sets: [{ reps: 5, weight, originalUnit: 'lbs', completed: true }] } },
});

/** A made-up person with something in every collection. */
function oldAccount() {
    put('old', 'workouts/w1', lift('2026-11-02', 185));
    put('old', 'workouts/w2', lift('2026-11-09', 190));
    put('old', 'workoutTemplates/mine', { name: 'Arms', exercises: [] });
    put('old', 'workoutTemplates/plan_1_a', { name: 'Day A', exercises: [], planOwned: true });
    put('old', 'programs/program_1', { name: 'Block', active: true, order: ['plan_1_a', 'rest'] });
    put('old', 'plan/current', { name: 'Block', beforeId: 'before_1' });
    put('old', 'planBefore/before_1', { name: 'My old plan' });
    put('old', 'planChanges/2026-11-09', { week: '2026-11-09' });
    put('old', 'preferences/weekPlan', { mode: 'order', order: ['plan_1_a', 'rest'] });
    put('old', 'preferences/settings', { ...DEFAULT_SETTINGS, hasCompletedOnboarding: true, weightUnit: 'kg', restTimerDuration: 150, coachInjuries: 'Left knee', bodyWeightGoal: 80, weekOverride: { from: '2026-11-09' }, equipmentMigrationV3: true });
    put('old', 'preferences/favorites', { exercises: ['Bench Press', 'Squat'] });
    put('old', 'preferences/coachMemory', { facts: [{ id: 'f1', text: 'Trains at noon' }] });
    put('old', 'locations/gym_1', { name: 'Test Gym' });
    put('old', 'customExercises/c1', { name: 'Odd Curl' });
    for (const c of ['equipment', 'templates', 'exerciseOverrides', 'hiddenExercises', 'measurements', 'dexa', 'goals', 'events', 'reportCards', 'coachHistory', 'coachAdvice', 'coachOverrides']) put('old', `${c}/${c}_1`, { name: `${c} one` });
    put('old', 'integrations/withings', { accessToken: 'SECRET', refreshToken: 'SECRET' });
    put('old', 'device_tokens/d1', { token: 'SECRET' });
    put('old', 'push_subscriptions/p1', { subscription: 'SECRET' });
    put('old', 'stats/personalRecords', { exercisePRs: { Wrong: {} } });
    put('old', 'planDrafts/x', { name: 'Looked at' });
    put('old', 'meta/sync', { at: 1 });
}
function exported(uid = 'old') {
    const snapshotsByCollection = Object.fromEntries(EXPORT_COLLECTIONS.map(c => [c, Object.entries(all(uid)).filter(([p]) => p.startsWith(`${c}/`)).map(([p, data]) => ({ id: p.slice(c.length + 1), data }))]));
    const file = JSON.parse(JSON.stringify(buildExportDocument({ user: { uid }, snapshotsByCollection })));
    expect(validateImportJSON(file).valid).toBe(true);
    return normalizeImportData(file).collections;
}

let file;
beforeEach(() => {
    store.clear();
    Object.assign(control, { serverOffline: false, commits: 0, failAt: 0, answer: undefined });
    AppState.currentUser = { uid: 'new' };
    AppState.settings = { ...DEFAULT_SETTINGS };
    oldAccount();
    file = exported();
});

it('every exported collection is either restored or has a reason not to be', () => {
    expect([...RESTORED, ...Object.keys(NOT_RESTORED)].sort()).toEqual([...EXPORT_COLLECTIONS].sort());
});

describe('into an empty account', () => {
    it('brings everything back as it was, except what belongs to a phone or a password', async () => {
        const r = await importBackup(file);
        const was = all('old');
        const now = all();
        for (const path of Object.keys(was)) {
            const [name] = path.split('/');
            if (NOT_RESTORED[name]) continue;
            if (path === 'preferences/settings') continue;
            expect(now[path], path).toEqual(was[path]);
        }
        for (const name of ['integrations', 'device_tokens', 'push_subscriptions', 'planDrafts', 'meta']) {
            expect(Object.keys(now).filter(p => p.startsWith(`${name}/`))).toEqual([]);
        }
        expect(JSON.stringify(now)).not.toMatch(/SECRET|redacted/);
        expect(r.words).toMatch(/^2 workouts, 2 saved workouts, .* your plan and your preferences$/);
    });

    it('works the records out from the workouts instead of copying them', async () => {
        await importBackup(file);
        const { exercisePRs } = at('stats/personalRecords');
        expect(exercisePRs['Bench Press'].Barbell.maxWeight.weight).toBe(190);
        expect(exercisePRs.Wrong).toBeUndefined();
    });

    it('brings the settings back, without last month\'s light week or the old upkeep', async () => {
        await importBackup(file);
        expect(at('preferences/settings')).toMatchObject({ weightUnit: 'kg', restTimerDuration: 150, coachInjuries: 'Left knee', bodyWeightGoal: 80 });
        expect(at('preferences/settings').weekOverride).toBeUndefined();
        expect(at('preferences/settings').equipmentMigrationV3).toBeUndefined();
        // A setting changed next saves the whole page's copy.
        expect(AppState.settings.coachInjuries).toBe('Left knee');
    });

    it('after setup: keeps the unit picked there, and a body weight goal in the other unit stays out', async () => {
        put('new', 'preferences/settings', { ...DEFAULT_SETTINGS, hasCompletedOnboarding: true, weeklyGoal: 3 });
        await importBackup(file);
        const s = at('preferences/settings');
        expect(s).toMatchObject({ weightUnit: 'lbs', weeklyGoal: 3, restTimerDuration: 150, coachInjuries: 'Left knee' });
        expect(s.bodyWeightGoal).toBeNull();
    });
});

describe('into an account in use', () => {
    const mine = () => {
        put('new', 'workouts/w1', lift('2026-11-02', 100));
        put('new', 'equipment/equipment_1', { name: 'Mine now' });
        put('new', 'locations/other', { name: 'test gym ' });
        put('new', 'goals/goals_1', { name: 'My goal' });
        put('new', 'preferences/settings', { ...DEFAULT_SETTINGS, hasCompletedOnboarding: true, coachInjuries: 'Right wrist' });
        put('new', 'preferences/favorites', { exercises: ['Deadlift', 'Squat'] });
        put('new', 'preferences/coachMemory', { facts: [{ id: 'z', text: 'trains at noon' }, { id: 'y', text: 'Has a dog' }] });
    };

    it('changes nothing that was there', async () => {
        mine();
        const before = all();
        await importBackup(file);
        const now = all();
        for (const path of Object.keys(before).filter(p => !p.startsWith('preferences/'))) expect(now[path], path).toEqual(before[path]);
        expect(now['preferences/settings']).toEqual(before['preferences/settings']);
        expect(now['locations/gym_1']).toBeUndefined(); // the same gym under another id
        expect(now['workouts/w2'].date).toBe('2026-11-09');
    });

    it('adds to the favorites and to what the coach remembers, once each', async () => {
        mine();
        await importBackup(file);
        expect(at('preferences/favorites').exercises).toEqual(['Deadlift', 'Squat', 'Bench Press']);
        expect(at('preferences/coachMemory').facts.map(f => f.id)).toEqual(['z', 'y']);
    });

    it.each([
        ['days', 'preferences/weekPlan', { days: { monday: 'x' } }],
        ['only rest days', 'preferences/weekPlan', { days: {}, restDays: ['sunday'] }],
        ['an order', 'preferences/weekPlan', { mode: 'order', order: ['x', 'rest'] }],
        ['a plan', 'plan/current', { name: 'Mine' }],
        ['a running program', 'programs/p', { active: true }],
    ])('leaves the plan alone when it has %s', async (_n, path, data) => {
        put('new', path, data);
        const r = await importBackup(file);
        const plans = Object.fromEntries(Object.entries(all()).filter(([p]) => /^(plan|programs|planBefore|planChanges)\/|weekPlan/.test(p)));
        expect(plans).toEqual({ [path]: data });
        expect(r.keptPlan).toBe(true);
        expect(r.words).not.toMatch(/plan/);
        expect(at('workoutTemplates/plan_1_a').archived).toBe(true);
        expect(at('workoutTemplates/mine').archived).toBeUndefined();
    });

    it('a workout the plan here uses comes back in use, not archived', async () => {
        put('new', 'preferences/weekPlan', { mode: 'order', order: ['plan_1_a', 'rest'] });
        await importBackup(file);
        expect(at('workoutTemplates/plan_1_a').archived).toBeUndefined();
    });

    it('a second import adds nothing', async () => {
        await importBackup(file);
        const before = all();
        control.commits = 0;
        expect((await importBackup(file)).words).toBe('');
        expect(control.commits).toBe(0);
        expect(all()).toEqual(before);
    });
});

describe('when something goes wrong', () => {
    it('writes nothing when the account can\'t be read from the server', async () => {
        control.serverOffline = true;
        await expect(importBackup(file)).rejects.toThrow();
        expect(all()).toEqual({});
    });

    it('cut short before the plan: no part of a plan, and the next import finishes it', async () => {
        control.failAt = 2; // the plan's batch
        await expect(importBackup(file)).rejects.toThrow('refused');
        expect(at('plan/current')).toBeUndefined();
        expect(at('programs/program_1')).toBeUndefined();
        expect(at('preferences/weekPlan')).toBeUndefined();
        const r = await importBackup(file);
        expect(r.keptPlan).toBe(false);
        expect(at('preferences/weekPlan').mode).toBe('order');
        expect(at('workoutTemplates/plan_1_a').archived).toBeUndefined();
    });

    it('says when some of it is still waiting for signal', async () => {
        control.answer = 'queued';
        expect((await importBackup(file)).queued).toBe(true);
    });

    it('an id with a slash can\'t write somewhere else', async () => {
        await importBackup({ goals: [{ docId: 'a/b/c', data: {} }, { docId: '..', data: {} }, { docId: '__x__', data: {} }] });
        expect(all()).toEqual({});
    });
});

it('hundreds of workouts go in several batches, all of them', async () => {
    await importBackup({ workouts: Array.from({ length: 450 }, (_, i) => ({ docId: `w${i}`, data: { date: '2026-01-01' } })) });
    expect(control.commits).toBe(3);
    expect(Object.keys(all()).filter(p => p.startsWith('workouts/'))).toHaveLength(450);
});

it('an old three-list file still comes in, with ids made from names', async () => {
    const { collections } = normalizeImportData({ version: '3.0', workouts: [lift('2026-03-30', 95)], templates: [{ name: 'Push day' }], equipment: [{ id: 'e1', name: 'Rack' }] });
    await importBackup(collections);
    expect(at('workoutTemplates/Push_day')).toEqual({ name: 'Push day' });
    expect(at('equipment/e1')).toEqual({ name: 'Rack' });
    expect(Object.keys(all()).filter(p => p.startsWith('workouts/'))).toHaveLength(1);
});

describe('the import screen', () => {
    HTMLDialogElement.prototype.showModal ||= function () { this.open = true; };
    HTMLDialogElement.prototype.close ||= function () { this.open = false; this.dispatchEvent(new Event('close')); };
    const text = (sel) => document.querySelector(sel).textContent.replace(/\s+/g, ' ').trim();
    const choose = async (raw) => {
        document.body.innerHTML = '<dialog id="import-data-modal"><div class="modal-content"></div></dialog>';
        showImportModal();
        await handleImportFileSelect({ target: { files: [{ name: 'b.json', size: 10, text: async () => raw }] } });
    };
    const raw = () => JSON.stringify(buildExportDocument({ snapshotsByCollection: Object.fromEntries(Object.entries(file).map(([c, l]) => [c, l.map(d => ({ id: d.docId, data: d.data }))])) }));
    beforeEach(() => { AppState.currentWorkout = null; });

    it('says what is in the file, then what was added', async () => {
        await choose(raw());
        expect(text('#import-preview')).toContain('Also in this file: 1 gym, 1 exercise you added');
        expect(text('#import-preview')).toContain('connect Withings again');
        await confirmImport();
        expect(text('.modal-body')).toMatch(/^Added 2 workouts, .*Done$/);
        expect(at('goals/goals_1')).toBeTruthy();
    });

    it('waits for a workout in progress', async () => {
        await choose(raw());
        AppState.currentWorkout = { name: 'Push' };
        await confirmImport();
        expect(all()).toEqual({});
        AppState.currentWorkout = null;
    });

    it('a file it can\'t read can\'t be imported', async () => {
        await choose('not json');
        expect(text('#import-preview')).toContain("Couldn't read this JSON file");
        expect(document.getElementById('import-actions').classList.contains('hidden')).toBe(true);
        await confirmImport();
        expect(all()).toEqual({});
    });
});

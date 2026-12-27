// The planner behind scripts/load-machine-facts.mjs: which machines get a
// starting weight, and how the sets already logged on them are rewritten so a
// plates-only set doesn't start reading as a total.

import { describe, it, expect, vi } from 'vitest';

// Only for the test that runs the app's own Rebuild PRs beside the script's.
const { stored, history } = vi.hoisted(() => ({ stored: new Map(), history: [] }));
vi.mock('../../js/core/data/firebase-config.js', () => ({
    db: {},
    doc: (_db, ...segments) => ({ path: segments.join('/') }),
    getDoc: async (ref) => ({ exists: () => stored.has(ref.path), data: () => stored.get(ref.path) }),
    setDoc: async (ref, data) => { stored.set(ref.path, data); },
    collection: () => ({}), query: () => ({}), orderBy: () => ({}),
    getDocs: async () => ({ docs: history.map(w => ({ id: w.id, data: () => w.data })) }),
}));

import {
    withBase, parseWeightStep, recordsFrom, planMachineFacts, planUndo, PR_CUTOFF_DATE,
} from '../../scripts/lib/machine-facts-plan.mjs';
import { plateRelativeWeight } from '../../js/core/utils/weight-calculations.js';
import { Config } from '../../js/core/utils/config.js';
import { AppState } from '../../js/core/utils/app-state.js';
import { rebuildPRsFromHistory } from '../../js/core/features/pr-tracker.js';

describe('withBase: one logged set on a machine whose starting weight is now known', () => {
    it('a plates-only set becomes the total and remembers its plates', () => {
        const out = withBase({ weight: 270, reps: 6, originalUnit: 'lbs', completed: true }, 20);
        expect(out).toEqual({ weight: 290, reps: 6, originalUnit: 'lbs', completed: true, _plateWeight: 270, _equipBaseWeight: 20 });
        expect(plateRelativeWeight(out)).toBe(270);
    });

    it('a kg set gets the starting weight in kg', () => {
        expect(withBase({ weight: 40, reps: 10, originalUnit: 'kg' }, 20)).toMatchObject({ weight: 49.1, _plateWeight: 40, _equipBaseWeight: 9.1 });
    });

    it('a set saved with an older starting weight keeps its plates', () => {
        expect(withBase({ weight: 170, reps: 12, _plateWeight: 140, _equipBaseWeight: 30 }, 50)).toMatchObject({ weight: 190, _plateWeight: 140, _equipBaseWeight: 50 });
    });

    it('plates that no longer add up to the saved number go by the saved number', () => {
        // Before Dec 2026 a set copied from last time could be finished without the machine added.
        expect(withBase({ weight: 270, reps: 6, _plateWeight: 360 }, 44)).toMatchObject({ weight: 314, _plateWeight: 270 });
        expect(withBase({ weight: 140, reps: 12, _plateWeight: 40, _equipBaseWeight: 30 }, 50)).toMatchObject({ weight: 190, _plateWeight: 140 });
    });

    it('leaves a set alone when it is already right, blank or bodyweight', () => {
        for (const s of [
            { weight: 69, reps: 12, _plateWeight: 45, _equipBaseWeight: 24 },
            { weight: 0, reps: 0 }, { weight: null, reps: null },
            { isBodyweight: true, bodyWeight: 200, addedWeight: 25, weight: 25, reps: 8 },
        ]) expect(withBase(s, 24)).toBe(s);
    });
});

describe('parseWeightStep', () => {
    it('reads one fixed step and refuses a stack that changes step part way', () => {
        expect(parseWeightStep({ step: '5 kg' })).toEqual({ value: 5, unit: 'kg' });
        expect(parseWeightStep({ step: '10 lb' })).toEqual({ value: 10, unit: 'lbs' });
        expect(parseWeightStep({ step: '5 kg up to 50 kg, then 7.5 kg' })).toBeNull();
        expect(parseWeightStep(undefined)).toBeNull();
    });
});

// ── The whole plan ──────────────────────────────────────────────────

const fact = (id, name, startingWeight, extra = {}) => ({
    equipmentId: id, name, loading: 'plates', startingWeight: { status: 'published', ...startingWeight },
    uses: [{ exercise: 'Leg Press', pattern: 'knee-dominant', basis: 'logged', inLibrary: 'built-in' }], ...extra,
});
const machine = (id, name, extra = {}) => ({ id, data: { name, baseWeight: 0, baseWeightUnit: 'lbs', exerciseTypes: ['Leg Press'], ...extra } });
const workout = (id, date, rows, extra = {}) => ({
    id,
    data: {
        date, completedAt: `${date}T18:00:00Z`, location: 'Gym',
        exerciseNames: Object.fromEntries(rows.map((r, i) => [`exercise_${i}`, r.exercise || 'Leg Press'])),
        exercises: Object.fromEntries(rows.map((r, i) => [`exercise_${i}`, { equipment: r.equipment, equipmentId: r.equipmentId, sets: r.sets }])),
        ...extra,
    },
});
const LP = { equipment: 'Leg Press A', equipmentId: 'e1' };
const plan = (args) => planMachineFacts({ libraryNames: ['Leg Press', 'Calf Raise Machine'], today: '2026-12-27', ...args });

describe("planMachineFacts: the maker's video of the machine", () => {
    const YT = 'https://www.youtube.com/watch?v=yyC_u0jyTEs';
    const withVideo = (videos) => ({ ...fact('e1', 'Leg Press A', {}), videos });

    it('is added for the exercise it shows, and only where the machine has none', () => {
        const mine = 'https://youtu.be/3ahVv7OD89o';
        const p = plan({
            facts: [withVideo([{ url: YT, exercises: ['Leg Press', 'Calf Raise Machine'] }])],
            equipment: [machine('e1', 'Leg Press A', { exerciseVideos: { 'Calf Raise Machine': mine } })],
        });
        expect(p.equipment[0].set.exerciseVideos).toEqual({ 'Calf Raise Machine': mine, 'Leg Press': YT });
        expect(p.equipment[0].before.exerciseVideos).toEqual({ 'Calf Raise Machine': mine });
    });

    it("leaves out a link the app's player can't show", () => {
        const p = plan({
            facts: [withVideo([{ url: 'https://www.somegym.com/leg-press', exercises: ['Leg Press'] }])],
            equipment: [machine('e1', 'Leg Press A')],
        });
        expect(p.equipment[0]?.set.exerciseVideos).toBeUndefined();
    });

    it.each([
        'https://vimeo.com/1069043385',
        'https://www.instagram.com/reel/DMoqaG4gIFO/',
        'https://cdn.example.com/row.mp4',
    ])('adds a video from another site the app plays: %s', (url) => {
        const p = plan({ facts: [withVideo([{ url, exercises: ['Leg Press'] }])], equipment: [machine('e1', 'Leg Press A')] });
        expect(p.equipment[0].set.exerciseVideos).toEqual({ 'Leg Press': url });
    });

    it('changes nothing the second time', () => {
        const facts = [withVideo([{ url: YT, exercises: ['Leg Press'] }])];
        const p = plan({ facts, equipment: [machine('e1', 'Leg Press A')] });
        const done = machine('e1', 'Leg Press A');
        Object.assign(done.data, p.equipment[0].set);
        expect(plan({ facts, equipment: [done] }).equipment).toEqual([]);
    });
});

describe('planMachineFacts: starting weights', () => {
    it('fills a blank one in whole pounds and records where the number came from', () => {
        const p = plan({
            facts: [fact('e1', 'Leg Press A', { totalLb: 17.6, basis: 'maker', confidence: 'high', sources: [{ url: 'https://maker.example/a', checked: '2026-12-27' }] })],
            equipment: [machine('e1', 'Leg Press A', { baseWeightUnit: 'kg' })],
        });
        expect(p.equipment[0].set).toMatchObject({
            baseWeight: 18, baseWeightUnit: 'lbs',
            startingWeight: { status: 'published', lb: 17.6, basis: 'maker', confidence: 'high', source: 'https://maker.example/a', checked: '2026-12-27' },
        });
    });

    it("never replaces a number typed into the app: that machine's older sets follow the app's number", () => {
        const p = plan({
            facts: [fact('e1', 'Leg Press A', { totalLb: 100 })],
            equipment: [machine('e1', 'Leg Press A', { baseWeight: 110 })],
            workouts: [workout('w1', '2026-08-03', [{ ...LP, sets: [{ weight: 270, reps: 10 }] }])],
        });
        expect(p.equipment[0]?.set.baseWeight).toBeUndefined();
        expect(p.workouts[0].rows[0].after[0]).toMatchObject({ weight: 380, _plateWeight: 270 });
        expect(p.notFilled).toEqual([{ machine: 'Leg Press A', why: 'the app already says 110 lbs' }]);
    });

    it('says so when the number in the app is one that published sources disagree about', () => {
        const p = plan({
            facts: [fact('e1', 'Leg Press A', { status: 'sources-disagree', totalLb: 86 })],
            equipment: [machine('e1', 'Leg Press A', { baseWeight: 110 })],
        });
        expect(p.equipment[0]?.set.startingWeight).toBeUndefined();
        expect(p.notFilled).toEqual([{ machine: 'Leg Press A', why: 'the app already says 110 lbs, and published numbers disagree, so worth weighing' }]);
    });

    it('a weight measured at the gym beats both', () => {
        const p = plan({
            facts: [fact('e1', 'Leg Press A', { status: 'measured', totalLb: 86 })],
            equipment: [machine('e1', 'Leg Press A', { baseWeight: 110 })],
            workouts: [workout('w1', '2026-08-13', [{ ...LP, sets: [{ weight: 380, reps: 10, _plateWeight: 270, _equipBaseWeight: 110 }] }])],
        });
        expect(p.equipment[0].set.baseWeight).toBe(86);
        expect(p.workouts[0].rows[0].after[0]).toMatchObject({ weight: 356, _plateWeight: 270, _equipBaseWeight: 86 });
    });

    it('replaces a typed number only when the fact names that number', () => {
        const typed = (lb) => plan({
            facts: [fact('e1', 'Leg Press A', { totalLb: 16, replaces: 8 })],
            equipment: [machine('e1', 'Leg Press A', { baseWeight: lb })],
            workouts: [workout('w1', '2026-12-21', [{ ...LP, sets: [{ weight: 180 + lb, reps: 6, _plateWeight: 180, _equipBaseWeight: lb }] }])],
        });
        const p = typed(8);
        expect(p.equipment[0].set).toMatchObject({ baseWeight: 16 });
        expect(p.workouts[0].rows[0].after[0]).toMatchObject({ weight: 196, _plateWeight: 180, _equipBaseWeight: 16 });
        expect(typed(12).workouts).toEqual([]); // 12 stands, and its set already agrees with it
        expect(typed(12).notFilled).toMatchObject([{ why: expect.stringContaining('already says 12') }]);
    });

    it('fills nothing when sources disagree or no total is published, but says it is unknown', () => {
        const p = plan({
            facts: [
                fact('e1', 'Leg Press A', { status: 'sources-disagree', totalLb: 110 }),
                fact('e2', 'Leg Press B', { totalLb: null }),
                fact('e3', 'Leg Press C', { status: 'not-published' }),
            ],
            equipment: [machine('e1', 'Leg Press A'), machine('e2', 'Leg Press B'), machine('e3', 'Leg Press C')],
        });
        for (const e of p.equipment) {
            expect(e.set.baseWeight).toBeUndefined();
            expect(e.set.startingWeight).toEqual({ status: 'unknown' });
        }
        expect(p.equipment).toHaveLength(3);
        expect(p.toWeigh).toEqual(['Leg Press A', 'Leg Press B', 'Leg Press C']);
    });

    it('says nothing about starting weight on gear that has none', () => {
        const p = plan({ facts: [fact('e1', 'Leg Press A', { status: 'not-needed' }, { loading: 'stack' })], equipment: [machine('e1', 'Leg Press A')] });
        expect(p.equipment[0].set.startingWeight).toBeUndefined();
    });
});

describe('planMachineFacts: sets already logged', () => {
    const facts = [fact('e1', 'Leg Press A', { totalLb: 100 })];
    const equipment = [machine('e1', 'Leg Press A')];
    const sets = [{ weight: 270, reps: 10 }];

    it('rewrites finished sessions only', () => {
        const p = plan({
            facts, equipment,
            workouts: [
                workout('done', '2026-08-03', [{ ...LP, sets }]),
                workout('open', '2026-08-04', [{ ...LP, sets }], { completedAt: null }),
                workout('dropped', '2026-08-05', [{ ...LP, sets }], { cancelledAt: '2026-08-05T19:00:00Z' }),
            ],
        });
        expect(p.workouts.map(w => w.id)).toEqual(['done']);
        expect(p.workouts[0].rows).toEqual([{
            key: 'exercise_0', machine: 'Leg Press A', exercise: 'Leg Press',
            before: sets, after: [{ weight: 370, reps: 10, _plateWeight: 270, _equipBaseWeight: 100 }],
        }]);
    });

    it('matches by name when the row has no id', () => {
        const p = plan({ facts, equipment, workouts: [workout('w1', '2025-08-03', [{ equipment: 'leg press a', sets }])] });
        expect(p.workouts[0].rows).toHaveLength(1);
    });

    it('leaves a row alone when its name and id point at different machines, and lists it', () => {
        const p = plan({
            facts, equipment: [...equipment, machine('e9', 'Bench')],
            workouts: [workout('w1', '2026-07-11', [{ equipment: 'Leg Press A', equipmentId: 'e9', sets }])],
        });
        expect(p.workouts).toEqual([]);
        expect(p.leftAlone).toEqual([{ date: '2026-07-11', machine: 'Leg Press A', exercise: 'Leg Press', why: 'its name and id point at two different machines' }]);
    });

    it("leaves a row alone when the plan's id points at another machine, and lists it", () => {
        // The one real case (Nov 20, 2026): the name shown was the wrong one, and the id was right.
        const w = workout('w1', '2026-11-20', [{ equipment: 'Leg Press A', sets }], {
            originalWorkout: { exercises: [{ equipment: 'Leg Press A', equipmentId: 'someone-else' }] },
        });
        const p = plan({ facts, equipment, workouts: [w] });
        expect(p.workouts).toEqual([]);
        expect(p.leftAlone).toMatchObject([{ date: '2026-11-20', why: expect.stringContaining('two different machines') }]);
    });

    it("leaves a row alone when the machine doesn't do that exercise, and lists it", () => {
        const p = plan({ facts, equipment, workouts: [workout('w1', '2026-11-05', [{ ...LP, exercise: 'Smith Machine Bench Press', sets }])] });
        expect(p.workouts).toEqual([]);
        expect(p.leftAlone[0]).toMatchObject({ exercise: 'Smith Machine Bench Press', why: "the machine isn't known to do this exercise" });
    });

    it('running it again finds nothing to do, and picks up a set logged as plates only since', () => {
        const w = workout('w1', '2026-08-03', [{ ...LP, sets }]);
        const first = plan({ facts, equipment, workouts: [w] });
        const doc2 = { id: 'e1', data: { ...equipment[0].data, ...first.equipment[0].set } };
        const w2 = structuredClone(w);
        w2.data.exercises.exercise_0.sets = first.workouts[0].rows[0].after;
        const again = plan({ facts, equipment: [doc2], workouts: [w2] });
        expect([again.equipment, again.workouts, again.prs]).toEqual([[], [], []]);
        const late = workout('w2', '2026-08-10', [{ ...LP, sets }]);
        expect(plan({ facts, equipment: [doc2], workouts: [w2, late] }).workouts.map(x => x.id)).toEqual(['w2']);
    });
});

describe("planMachineFacts: sets that may already include the machine", () => {
    // What the History editor saves: the total, `type`, and neither underscore field.
    const fromHistory = (weight) => ({ reps: 8, weight, originalUnit: 'lbs', type: 'working', completed: true });
    const F = [fact('m1', 'Press', { totalLb: 20 })];
    const on = (sets) => ({ equipment: 'Press', equipmentId: 'm1', sets });
    const run = (equipment, workouts) => planMachineFacts({ facts: F, equipment, workouts });
    const loaded = { baseWeight: 20, startingWeight: { status: 'published', lb: 20 } };
    const CANT_TELL = /can't tell/;

    it('a session saved in History after loading is listed, not given the machine a second time', () => {
        const eq = [machine('m1', 'Press')];
        const first = run(eq, [workout('w1', '2026-10-01', [on([{ weight: 90, reps: 8, originalUnit: 'lbs' }])])]);
        expect(first.workouts[0].rows[0].after[0].weight).toBe(110);
        const again = run([machine('m1', 'Press', first.equipment[0].set)],
            [workout('w1', '2026-10-01', [on([fromHistory(110)])])]);
        expect(again.workouts).toEqual([]);
        expect(again.leftAlone).toMatchObject([{ date: '2026-10-01', machine: 'Press', why: expect.stringMatching(CANT_TELL) }]);
    });

    it('so is one on a loaded machine whose plates no longer add up', () => {
        const p = run([machine('m1', 'Press', loaded)],
            [workout('w1', '2026-10-01', [on([{ weight: 130, reps: 8, _plateWeight: 90, _equipBaseWeight: 20 }])])]);
        expect(p.workouts).toEqual([]);
        expect(p.leftAlone).toMatchObject([{ why: expect.stringMatching(CANT_TELL) }]);
    });

    it('before loading, it depends on whether the machine had a number by then', () => {
        const own = [on([{ weight: 170, reps: 8, _plateWeight: 140, _equipBaseWeight: 30 }])];
        const p = run([machine('m1', 'Press')], [
            workout('before', '2026-05-14', [on([fromHistory(180)])]),
            workout('typed', '2026-08-12', own),
            workout('after', '2026-09-02', [on([fromHistory(170)])]),
        ]);
        expect(p.workouts.map(w => [w.id, w.rows[0].after[0].weight])).toEqual([['before', 200], ['typed', 160]]);
        expect(p.leftAlone).toMatchObject([{ date: '2026-09-02', why: expect.stringMatching(CANT_TELL) }]);
    });
});

describe("planMachineFacts: the app's own number, where no published one is used", () => {
    const disagree = (extra) => [fact('e1', 'Leg Press A', { status: 'sources-disagree', totalLb: 110 }, extra)];
    const plates = (...weights) => weights.map(weight => ({ weight, reps: 8, originalUnit: 'lbs' }));
    const withMachine = (plateWeight, base) => ({ weight: plateWeight + base, reps: 8, originalUnit: 'lbs', _plateWeight: plateWeight, _equipBaseWeight: base });

    it('brings sets from before it was typed in line with it, and leaves the number itself alone', () => {
        const equipment = [machine('e1', 'Leg Press A', { baseWeight: 110 })];
        const workouts = [
            workout('old', '2026-07-21', [{ ...LP, sets: plates(360, 450) }]),
            workout('new', '2026-08-11', [{ ...LP, sets: [withMachine(270, 110)] }]),
        ];
        const p = plan({ facts: disagree(), equipment, workouts });
        expect(p.workouts.map(w => [w.id, w.rows[0].after.map(s => s.weight)])).toEqual([['old', [470, 560]]]);
        expect(p.equipment[0].set).not.toHaveProperty('baseWeight');
        expect(p.equipment[0].set).not.toHaveProperty('startingWeight');
    });

    it("never adds a bar to a set that doesn't say what its plates were, and lists it", () => {
        // On bars the number typed is often the total: 60 before the bar was saved, 60 (30 + 30) after.
        const equipment = [machine('e1', 'Leg Press A', { baseWeight: 30, equipmentType: 'Barbell' })];
        const p = plan({
            facts: disagree({ loading: 'bar' }), equipment,
            workouts: [workout('w1', '2026-04-12', [{ ...LP, sets: plates(60, 70) }])],
        });
        expect(p.workouts).toEqual([]);
        expect(p.leftAlone).toMatchObject([{ date: '2026-04-12', why: expect.stringContaining('may already include the bar') }]);
    });

    it('corrects a kg bar that was added to a pound set as if it were pounds', () => {
        const equipment = [machine('e1', 'Leg Press A', { baseWeight: 20, baseWeightUnit: 'kg' })];
        const p = plan({
            facts: disagree({ loading: 'bar' }), equipment,
            workouts: [workout('w1', '2026-12-14', [{ ...LP, sets: [withMachine(90, 20)] }])],
        });
        expect(p.workouts[0].rows[0].after[0]).toMatchObject({ weight: 134.1, _plateWeight: 90, _equipBaseWeight: 44.1 });
    });
});

describe('planMachineFacts: records', () => {
    const facts = [fact('e1', 'Leg Press A', { totalLb: 100 })];
    const rec = (weight, reps, date) => ({ weight, reps, date, location: 'Gym', unit: 'lbs' });

    it('moves the machine\'s records to totals and leaves every other machine\'s alone', () => {
        const other = { maxWeight: rec(500, 5, '2026-08-01') };
        const p = plan({
            facts, equipment: [machine('e1', 'Leg Press A')],
            workouts: [workout('w1', '2026-08-03', [{ ...LP, sets: [{ weight: 50, reps: 20, type: 'warmup' }, { weight: 270, reps: 10 }, { weight: 360, reps: 4 }] }])],
            prs: { 'Leg Press': {
                bodyPart: 'Legs', e2: other,
                e1: { equipmentName: 'Leg Press A', maxWeight: rec(360, 4, '2026-08-03'), maxReps: rec(270, 10, '2026-08-03'), maxVolume: { ...rec(270, 10, '2026-08-03'), volume: 2700 } },
            } },
        });
        expect(p.prs).toHaveLength(1);
        expect(p.prs[0]).toMatchObject({ exercise: 'Leg Press', key: 'e1' });
        expect(p.prs[0].after).toEqual({
            equipmentName: 'Leg Press A',
            maxWeight: rec(460, 4, '2026-08-03'), maxReps: rec(370, 10, '2026-08-03'), maxVolume: { ...rec(370, 10, '2026-08-03'), volume: 3700 },
        });
    });

    it('finds the records kept under the machine name', () => {
        const p = plan({
            facts, equipment: [machine('e1', 'Leg Press A')],
            workouts: [workout('w1', '2026-08-03', [{ ...LP, sets: [{ weight: 270, reps: 10 }] }])],
            prs: { 'Leg Press': { 'Leg Press A': { maxWeight: rec(270, 10, '2026-08-03') } } },
        });
        expect(p.prs[0]).toMatchObject({ key: 'Leg Press A', after: { maxWeight: rec(370, 10, '2026-08-03') } });
    });

    it('counts from the same day the app does, in date order, first one wins a tie', () => {
        const row = (date, weight, reps) => ({ date, location: 'Gym', set: { weight, reps } });
        const r = recordsFrom([row('2026-02-01', 300, 5), row('2025-06-30', 900, 9), row('2026-01-01', 300, 5)]);
        expect(r.maxWeight).toEqual(rec(300, 5, '2026-01-01'));
        expect(r.maxVolume.volume).toBe(1500);
        expect(PR_CUTOFF_DATE).toBe(Config.PR_CUTOFF_DATE);
    });

    it("gives the same records as the app's own Rebuild PRs would on the rewritten sets", async () => {
        const workouts = [
            workout('w1', '2026-08-03', [{ ...LP, sets: [{ weight: 180, reps: 20, type: 'warmup' }, { weight: 270, reps: 10 }, { weight: 360, reps: 4 }] }]),
            workout('w2', '2026-08-10', [{ ...LP, sets: [{ weight: 270, reps: 14 }, { weight: 360, reps: 6 }, { weight: 0, reps: 0 }] }]),
        ];
        const old = { equipmentName: 'Leg Press A', maxWeight: rec(1, 1, '2026-08-03'), maxReps: rec(1, 1, '2026-08-03'), maxVolume: { ...rec(1, 1, '2026-08-03'), volume: 1 } };
        const p = plan({ facts, equipment: [machine('e1', 'Leg Press A')], workouts, prs: { 'Leg Press': { e1: old } } });

        history.push(...structuredClone(workouts));
        for (const w of p.workouts) for (const r of w.rows) history.find(h => h.id === w.id).data.exercises[r.key].sets = r.after;
        AppState.currentUser = { uid: 'u1' };
        expect((await rebuildPRsFromHistory()).success).toBe(true);
        expect(p.prs[0].after).toEqual(stored.get('users/u1/stats/personalRecords').exercisePRs['Leg Press'].e1);
    });
});

describe('planMachineFacts: what each machine does', () => {
    const uses = [
        { exercise: 'Leg Press', pattern: 'knee-dominant', basis: 'logged', inLibrary: 'built-in' },
        { exercise: 'Calf Raise Machine', pattern: 'calf', basis: 'published', inLibrary: 'built-in', how: 'feet low on the plate', source: 'https://x.example' },
        { exercise: 'Hack Squat', pattern: 'knee-dominant', basis: 'name', inLibrary: 'built-in' },
        { exercise: 'Sled Thing', pattern: 'knee-dominant', basis: 'published', inLibrary: 'missing' },
    ];
    const facts = [{ equipmentId: 'e1', name: 'Leg Press A', loading: 'stack', startingWeight: { status: 'not-needed' }, uses, stack: { step: '5 kg' } }];

    it('saves the uses and the weight step', () => {
        const { set } = plan({ facts, equipment: [machine('e1', 'Leg Press A')] }).equipment[0];
        expect(set.uses).toEqual([
            { exercise: 'Leg Press', pattern: 'knee-dominant', basis: 'logged' },
            { exercise: 'Calf Raise Machine', pattern: 'calf', basis: 'published', how: 'feet low on the plate' },
            { exercise: 'Hack Squat', pattern: 'knee-dominant', basis: 'name' },
            { exercise: 'Sled Thing', pattern: 'knee-dominant', basis: 'published' },
        ]);
        expect(set.weightStep).toEqual({ value: 5, unit: 'kg' });
    });

    it('links exercises you own that were logged or published there, after the ones already linked', () => {
        const { set } = plan({ facts, equipment: [machine('e1', 'Leg Press A', { exerciseTypes: ['Seated Row', 'leg press'] })] }).equipment[0];
        expect(set.exerciseTypes).toEqual(['Seated Row', 'leg press', 'Calf Raise Machine']);
    });

    it('skips a machine that is no longer in the library', () => {
        const p = plan({ facts, equipment: [] });
        expect(p.equipment).toEqual([]);
        expect(p.notFilled).toEqual([{ machine: 'Leg Press A', why: "it isn't in your library any more" }]);
    });
});

describe('planUndo', () => {
    it('puts back what the run changed, unless it has been changed again since', () => {
        const record = {
            equipment: [{ id: 'e1', name: 'A', before: { baseWeight: 0, uses: null }, after: { baseWeight: 100, uses: [1] } }],
            workouts: [
                { id: 'w1', date: '2026-08-03', rows: [{ key: 'exercise_0', before: [{ weight: 270 }], after: [{ weight: 370 }] }] },
                { id: 'w2', date: '2026-08-04', rows: [{ key: 'exercise_0', before: [{ weight: 270 }], after: [{ weight: 370 }] }] },
            ],
            prs: [{ exercise: 'Leg Press', key: 'e1', before: { maxWeight: 1 }, after: { maxWeight: 2 } }],
        };
        const current = {
            equipment: [{ id: 'e1', data: { baseWeight: 100, uses: [1], name: 'A' } }],
            workouts: [
                { id: 'w1', data: { exercises: { exercise_0: { sets: [{ weight: 370 }] } } } },
                { id: 'w2', data: { exercises: { exercise_0: { sets: [{ weight: 999 }] } } } },
            ],
            prs: { 'Leg Press': { e1: { maxWeight: 2 } } },
        };
        const u = planUndo(record, current);
        expect(u.equipment).toEqual([{ id: 'e1', name: 'A', set: { baseWeight: 0, uses: null } }]);
        expect(u.workouts.map(w => w.id)).toEqual(['w1']);
        expect(u.workouts[0].rows[0].after).toEqual([{ weight: 270 }]);
        expect(u.prs[0].after).toEqual({ maxWeight: 1 });
        expect(u.changedSince).toEqual(['workout 2026-08-04']);
    });
});

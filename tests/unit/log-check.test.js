import { describe, it, expect } from 'vitest';
import { findLogProblems, sessionsOn } from '../../js/core/features/log-check.js';

const row = { id: 'row', name: 'Row Machine', equipmentType: 'Plate-Loaded', uses: [{ exercise: 'Seated Row', pattern: 'horizontal-pull' }] };
const pulldown = { id: 'pd', name: 'Pulldown Machine', equipmentType: 'Selectorized', uses: [{ exercise: 'Lat Pulldown', pattern: 'vertical-pull' }] };
const library = [{ name: 'Seated Chest Press', pattern: 'horizontal-push' }, { name: 'Lat Pulldown', pattern: 'vertical-pull' }];
const day = (n) => `2026-05-${String(n).padStart(2, '0')}`;
const log = (n, name, doc, weights, extra = {}) => ({
    docId: `w${n}`, date: day(n), completedAt: 'x', exerciseNames: { exercise_0: name },
    exercises: { exercise_0: { equipment: doc?.name || null, equipmentId: doc?.id || null, sets: weights.map((w) => ({ weight: w, reps: 10, originalUnit: 'lbs', completed: true, ...extra })) } },
});
const find = (workouts, more = {}) => findLogProblems({ workouts, equipment: [row, pulldown], library, ...more });
const pulldowns = [1, 2, 3, 4, 5].map((n) => log(n, 'Lat Pulldown', pulldown, [180, 200]));

describe('Check your log', () => {
    it('lists a wrong pair once, with how often and when last', () => {
        const found = find([3, 1, 2].map((n) => log(n, 'Seated Chest Press', row, [100])));
        expect(found).toMatchObject([{ kind: 'pair', count: 3, date: day(3), docId: 'w3', equipmentId: 'row' }]);
    });
    it('finds a weight far above what came before it', () => {
        expect(find([...pulldowns, log(6, 'Lat Pulldown', pulldown, [285])]))
            .toMatchObject([{ kind: 'weight', docId: 'w6', problem: { why: 'heavy', weight: 285, usual: 200 } }]);
    });
    it('judges a workout by the ones before it, not after', () => {
        const later = [7, 8, 9, 10, 11].map((n) => log(n, 'Lat Pulldown', pulldown, [100]));
        expect(find([log(1, 'Lat Pulldown', pulldown, [285]), ...later])).toEqual([]);
    });
    it('an odd weight does not hide the next one, until it is said to be right', () => {
        const two = [...pulldowns, log(6, 'Lat Pulldown', pulldown, [285]), log(7, 'Lat Pulldown', pulldown, [290])];
        expect(find(two).map((p) => p.docId)).toEqual(['w7', 'w6']);
        expect(find(two, { answers: ['weight|w6|exercise_0'] })).toEqual([]);
    });
    it('leaves out what someone said is right', () => {
        expect(find([...pulldowns, log(6, 'Lat Pulldown', pulldown, [285], { weightOk: true })])).toEqual([]);
        expect(findLogProblems({ workouts: [log(1, 'Seated Chest Press', row, [100])], library, equipment: [{ ...row, confirmedFor: ['Seated Chest Press'] }] })).toEqual([]);
    });
    it('skips cancelled and unfinished workouts', () => {
        const w = log(1, 'Seated Chest Press', row, [100]);
        expect(find([{ ...w, cancelledAt: 'x' }, { ...w, completedAt: null }])).toEqual([]);
    });
    it('spots one machine saved twice, but not two makers\' machines', () => {
        const a = { id: 'a', name: 'Leg Curl', brand: 'Gym80', equipmentType: 'Machine' };
        const b = { id: 'b', name: 'Leg Curl Machine', brand: 'gym80', equipmentType: 'Machine' };
        expect(findLogProblems({ equipment: [a, b] })).toMatchObject([{ kind: 'twice', key: 'twice|a|b' }]);
        expect(findLogProblems({ equipment: [a, { ...b, brand: 'Panatta' }] })).toEqual([]);
    });
});

describe('sessionsOn', () => {
    it('keeps one machine apart from another, and from no machine at all', () => {
        const workouts = [log(1, 'Lat Pulldown', pulldown, [200]), log(2, 'Lat Pulldown', row, [90]), log(3, 'Lat Pulldown', null, [50])];
        expect(sessionsOn(workouts, 'Lat Pulldown', { name: pulldown.name, id: 'pd' }).map((s) => s.date)).toEqual([day(1)]);
        expect(sessionsOn(workouts, 'Lat Pulldown').map((s) => s.date)).toEqual([day(3)]);
    });
});

describe('leftovers', () => {
    const rowed = (n, extra = {}) => ({ ...log(n, 'Seated Row', row, [100]), ...extra });
    const lib = [...library, { name: 'Seated Row', pattern: 'horizontal-pull' }];
    const kinds = (workouts, more = {}) => find(workouts, { library: lib, ...more }).map((p) => p.kind);

    it('finds 70 reps after tens, and stops when told it is right', () => {
        const w = rowed(1);
        const slip = (extra) => ({ ...w, exercises: { exercise_0: { ...w.exercises.exercise_0, sets: [10, 10, 70].map((reps, i) => ({ weight: 100, reps, completed: true, ...(i === 2 ? extra : {}) })) } } });
        expect(find([slip({})], { library: lib })).toMatchObject([{ kind: 'weight', problem: { why: 'reps', reps: 70, usual: 10 } }]);
        expect(kinds([slip({ weightOk: true })])).toEqual([]);
    });
    it('finds an exercise logged under a second name, with the right one', () => {
        expect(find([log(1, 'Lat Pulldowns', pulldown, [100])], { library: lib })).toMatchObject([{ kind: 'name', to: 'Lat Pulldown', equipmentId: 'pd', count: 1 }]);
    });
    it('finds a machine that is not on the list, but knows an old name', () => {
        const old = log(1, 'Seated Row', { name: 'Old Row' }, [100]);
        expect(find([old], { library: lib })).toMatchObject([{ kind: 'gone', machine: 'Old Row', docId: 'w1' }]);
        expect(kinds([old], { equipment: [{ ...row, aliases: ['Old Row'] }] })).toEqual([]);
    });
    it('finds a saved workout with an old machine', () => {
        const templates = [{ id: 't', name: 'Pull', exercises: [{ name: 'Seated Row', equipment: 'Old Row' }, { name: 'Seated Row', equipment: 'Row Machine' }] }];
        expect(find([], { library: lib, templates })).toMatchObject([{ kind: 'plan', templateId: 't', machine: 'Old Row' }]);
        expect(kinds([], { templates: [{ ...templates[0], archived: true }] })).toEqual([]);
    });
    it('finds a gym a machine was never used at, once it has been used enough elsewhere', () => {
        const equipment = [{ ...row, locations: ['Big Gym', 'Home'] }];
        const at = (n) => rowed(n, { location: 'Big Gym' });
        expect(find([at(1), at(2), at(3)], { library: lib, equipment })).toMatchObject([{ kind: 'gym', gym: 'Home', usedAt: 'Big Gym', count: 3 }]);
        expect(kinds([at(1), at(2)], { equipment })).toEqual([]);
        expect(kinds([at(1), at(2), at(3), rowed(4, { location: 'Home' })], { equipment })).toEqual([]);
    });
    it('offers to remove only a machine nothing uses', () => {
        const twin = { ...row, id: 'row2' };
        const spareOf = (more) => find([rowed(1)], { library: lib, equipment: [row, twin], ...more }).find((p) => p.kind === 'twice').spare;
        expect(spareOf({})).toBe('row2');
        expect(spareOf({ templates: [{ id: 't', exercises: [{ name: 'Seated Row', equipment: 'Row Machine', equipmentId: 'row2' }] }] })).toBeNull();
        expect(find([], { equipment: [{ id: 'x', name: 'Precor', brand: 'Precor' }] })).toMatchObject([{ kind: 'blank', spare: 'x' }]);
    });
});

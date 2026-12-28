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

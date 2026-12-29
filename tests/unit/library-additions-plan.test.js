import { describe, it, expect } from 'vitest';
import { planLibraryAdditions, planExtrasRemoval, libraryId } from '../../scripts/lib/library-additions-plan.mjs';
import seed from '../../data/exercises.json';

const plan = (live) => planLibraryAdditions({ clientLib: seed, serverLib: seed, live });
describe('adding exercises to the live library', () => {
    it('adds what is missing and never touches a value that is there', () => {
        const p = plan([{ id: 'x1', name: 'leg press', learn: 3, joints: ['hip'], pattern: 'knee-dominant', video: 'mine' }, { id: 'x2', machine: 'Lat Pulldown' }]);
        expect(p.create.map(e => e.name)).not.toContain('Leg Press');
        expect(p.create).toHaveLength(seed.length - 2);
        expect(p.label.map(l => l.id)).toEqual(['x2']);
        expect(Object.keys(p.label[0].patch)).toEqual(expect.arrayContaining(['learn', 'pattern']));
        expect(p.label[0].patch.video).toBeUndefined();
    });
    it('labels every copy of a name the library has twice', () => {
        const p = plan([{ id: 'a', name: 'Calf Raise Machine' }, { id: 'b', name: 'calf raise machine' }]);
        expect(p.label.map(l => [l.id, l.patch.aka])).toEqual([['a', ['Standing Calf Raise Machine']], ['b', ['Standing Calf Raise Machine']]]);
    });
    it('a second run has nothing to do', () => {
        const p = plan(seed.map(e => ({ id: libraryId(e.name), ...e })));
        expect([p.create.length, p.label.length, p.same]).toEqual([0, 0, seed.length]);
    });
    it('marks a folded exercise once, and only when the kept one is there', () => {
        const old = { id: 'c1', name: 'Converging Chest Press' };
        expect(plan([old, { id: 's1', name: 'Seated Chest Press' }]).retire).toEqual([{ id: 'c1', name: 'Converging Chest Press', into: 'Seated Chest Press' }]);
        expect(plan([old]).retire).toEqual([]);
        expect(plan([{ ...old, retiredInto: 'Seated Chest Press' }, { id: 's1', name: 'Seated Chest Press' }]).retire).toEqual([]);
    });
    it('takes out only the less common ones it added, and puts them back the same', () => {
        const live = seed.map(e => ({ id: libraryId(e.name), ...e, isDefault: true }));
        const own = { id: 'mine', name: 'Zottman Curl', extra: true, isDefault: true };
        const gone = planExtrasRemoval({ clientLib: seed, live: [...live, own] });
        expect(gone).toHaveLength(98);
        expect(gone.map(g => g.id)).not.toContain('mine');
        expect(gone.map(g => g.name)).not.toContain('Leg Press');
        expect(planExtrasRemoval({ clientLib: seed, live: [...live, own], only: ['machine squat', 'Zottman Curl', 'Leg Press'] }).map(g => g.name)).toEqual(['Zottman Curl', 'Machine Squat']);
        const left = live.filter(d => !gone.some(g => g.id === d.id));
        expect(plan(left).create.map(e => e.name).sort()).toEqual(gone.map(g => g.name).sort());
    });
    it('refuses when the two library files disagree, and ids are unique', () => {
        expect(planLibraryAdditions({ clientLib: seed, serverLib: seed.slice(1), live: [] }).refused).toBeTruthy();
        expect(new Set(seed.map(e => libraryId(e.name))).size).toBe(seed.length);
    });
});

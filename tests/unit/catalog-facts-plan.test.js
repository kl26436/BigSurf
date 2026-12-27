// scripts/lib/catalog-facts-plan.mjs — what loading maker facts into the shared
// catalog may change. The catalog is read by every account, so the rule under
// test is: only ever fill blanks and add machines, and be able to take it back.

import { describe, it, expect } from 'vitest';
import { planCatalogFacts, planCatalogUndo } from '../../scripts/lib/catalog-facts-plan.mjs';

const fact = (over = {}) => ({
    ref: 'acme/plate-loaded/hack-squat', brand: 'Acme', line: 'Plate-Loaded', name: 'Hack Squat',
    type: 'Plate-Loaded', bodyPart: 'Legs', pattern: 'knee-dominant',
    exercises: [{ exercise: 'Hack Squat Machine', basis: 'maker', pattern: 'knee-dominant', how: 'feet high for glutes' }],
    startingWeight: { status: 'published', totalLb: 90, sources: [{ url: 'https://acme.example/hack', checked: '2026-12-27' }] },
    videos: ['https://vimeo.com/1'], page: 'https://acme.example/hack', ...over,
});
const machine = (over = {}) => ({
    id: 'acme/plate-loaded/hack-squat', slug: 'hack-squat', name: 'Hack Squat', bodyPart: 'Legs', pattern: 'knee-dominant',
    variants: [], imageUrl: null, exercises: { primary: [], secondary: [] }, ...over,
});
const brand = (machines = [machine()], over = {}) => ({
    id: 'acme',
    data: { slug: 'acme', name: 'Acme', version: 1, machineCount: machines.length, updatedAt: 'then',
        lines: [{ name: 'Plate-Loaded', slug: 'plate-loaded', type: 'Plate-Loaded', machines }], ...over },
});
const FILLED = {
    uses: [{ exercise: 'Hack Squat Machine', pattern: 'knee-dominant', basis: 'maker', how: 'feet high for glutes' }],
    startingWeight: { status: 'published', lb: 90, source: 'https://acme.example/hack', checked: '2026-12-27' },
    videos: ['https://vimeo.com/1'], page: 'https://acme.example/hack',
};
const machinesOf = (plan, i = 0) => plan.brands[i].after.lines.flatMap(l => l.machines);
const asLive = (plan) => plan.brands.map(b => ({ id: b.id, data: b.after }));

describe('planCatalogFacts', () => {
    it('fills in a machine the catalog has, and touches nothing else about it', () => {
        const other = machine({ id: 'acme/plate-loaded/row', slug: 'row', name: 'Row' });
        const live = brand([machine({ nickname: 'typed by hand' }), other]);
        const plan = planCatalogFacts({ facts: [fact()], brands: [live] });
        expect(machinesOf(plan)).toEqual([{ ...machine({ nickname: 'typed by hand' }), ...FILLED }, other]);
        expect(plan.filled).toEqual([{ ref: fact().ref, set: FILLED }]);
        expect(plan.brands[0].after).toMatchObject({ slug: 'acme', name: 'Acme', version: 1, machineCount: 2 });
        expect(live.data.lines[0].machines[0]).toEqual(machine({ nickname: 'typed by hand' })); // input not mutated
    });

    it('never replaces what is already there', () => {
        const mine = { startingWeight: { status: 'measured', lb: 75 }, uses: [{ exercise: 'Mine', pattern: 'calf' }], videos: ['https://youtu.be/mine'], page: 'https://mine.example' };
        const plan = planCatalogFacts({ facts: [fact()], brands: [brand([machine(mine)])] });
        expect(plan.brands).toEqual([]);
        const partly = planCatalogFacts({ facts: [fact()], brands: [brand([machine({ startingWeight: mine.startingWeight })])] });
        expect(machinesOf(partly)[0]).toMatchObject({ startingWeight: mine.startingWeight, videos: FILLED.videos });
        expect(partly.filled[0].set).not.toHaveProperty('startingWeight');
    });

    it("replaces a use guessed from the machine's name when the file now says something else, and can put it back", () => {
        const guess = [{ exercise: 'Leg Press', pattern: 'knee-dominant', basis: 'name' }];
        const live = brand([machine({ ...FILLED, uses: guess })]);
        const plan = planCatalogFacts({ facts: [fact()], brands: [live] });
        expect(machinesOf(plan)).toEqual([{ ...machine(), ...FILLED }]);
        expect(plan.filled).toEqual([{ ref: fact().ref, set: { uses: FILLED.uses }, was: { uses: guess } }]);
        expect(planCatalogUndo(plan.undo, asLive(plan)).brands).toEqual([{ id: 'acme', after: live.data }]);
        // A file with nothing to say, or the same guess, leaves it alone.
        expect(planCatalogFacts({ facts: [fact({ exercises: [] })], brands: [live] }).brands).toEqual([]);
        expect(planCatalogFacts({ facts: [fact({ exercises: guess })], brands: [live] }).brands).toEqual([]);
    });

    it('keeps uses when even one of them is more than a guess', () => {
        const uses = [{ exercise: 'Leg Press', pattern: 'knee-dominant', basis: 'name' }, { exercise: 'Mine', pattern: 'calf', basis: 'confirmed' }];
        expect(planCatalogFacts({ facts: [fact()], brands: [brand([machine({ ...FILLED, uses })])] }).brands).toEqual([]);
    });

    it('running it again finds nothing to do', () => {
        const facts = [fact(), fact({ ref: 'acme/new-line/row', line: 'New Line', name: 'Row' }), fact({ ref: 'other/a/b', brand: 'Other', line: 'A', name: 'B' })];
        const once = planCatalogFacts({ facts, brands: [brand()] });
        expect(planCatalogFacts({ facts, brands: asLive(once) }).brands).toEqual([]);
    });

    it('adds a machine to a line that exists, to a new line, and to a new brand', () => {
        const plan = planCatalogFacts({
            facts: [
                fact({ ref: 'acme/plate-loaded/belt-squat', name: 'Belt Squat' }),
                fact({ ref: 'acme/cables/tower', line: 'Cables', name: 'Tower', type: 'Cable', startingWeight: { status: 'not-needed' } }),
                fact({ ref: 'zeta/machines/row', brand: 'Zeta', line: 'Machines', name: 'Row' }),
            ],
            brands: [brand()],
        });
        const acme = plan.brands.find(b => b.id === 'acme').after;
        expect(acme.lines.map(l => [l.slug, l.type, l.machines.map(m => m.id)])).toEqual([
            ['plate-loaded', 'Plate-Loaded', ['acme/plate-loaded/hack-squat', 'acme/plate-loaded/belt-squat']],
            ['cables', 'Cable', ['acme/cables/tower']],
        ]);
        expect(acme.machineCount).toBe(3);
        expect(acme.lines[0].machines[1]).toEqual({
            id: 'acme/plate-loaded/belt-squat', slug: 'belt-squat', name: 'Belt Squat', bodyPart: 'Legs', pattern: 'knee-dominant',
            type: 'Plate-Loaded', variants: [], imageUrl: null, exercises: { primary: [], secondary: [] }, ...FILLED,
        });
        expect(plan.brands.find(b => b.id === 'zeta')).toMatchObject({ isNew: true, after: { slug: 'zeta', name: 'Zeta', version: 1, machineCount: 1 } });
        expect(plan.added).toEqual(['acme/plate-loaded/belt-squat', 'acme/cables/tower', 'zeta/machines/row']);
    });

    it.each([['unclear'], ['sources-disagree'], ['not-published'], ['not-needed']])('leaves out a starting weight that is %s', (status) => {
        const plan = planCatalogFacts({ facts: [fact({ startingWeight: { status, totalLb: 90 } })], brands: [brand()] });
        expect(plan.filled[0].set).not.toHaveProperty('startingWeight');
    });

    it('finds a machine in the second of two lines that share a name', () => {
        // Gymleco has two lines called General: plate-loaded, then pin-loaded.
        const live = brand([machine({ id: 'acme/plate-loaded/row', slug: 'row', name: 'Row' })]);
        live.data.lines.push({ name: 'Plate-Loaded', slug: 'plate-loaded', type: 'Selectorized', machines: [machine()] });
        const plan = planCatalogFacts({ facts: [fact()], brands: [live] });
        expect(plan.added).toEqual([]);
        expect(plan.brands[0].after.lines[1].machines[0]).toMatchObject(FILLED);
    });

    it('skips an id used twice in the catalog, and one that does not match its own name', () => {
        const plan = planCatalogFacts({
            facts: [fact(), fact({ ref: 'acme/plate-loaded/typo', name: 'Row' }), fact({ ref: 'acme/plate-loaded' })],
            brands: [brand([machine(), machine()])],
        });
        expect(plan.brands).toEqual([]);
        expect(plan.skipped.map(s => s.ref)).toEqual(['acme/plate-loaded/hack-squat', 'acme/plate-loaded/typo', 'acme/plate-loaded']);
    });
});

describe('planCatalogUndo', () => {
    const facts = [
        fact(), fact({ ref: 'acme/plate-loaded/belt-squat', name: 'Belt Squat' }),
        fact({ ref: 'acme/cables/tower', line: 'Cables', name: 'Tower' }), fact({ ref: 'zeta/machines/row', brand: 'Zeta', line: 'Machines', name: 'Row' }),
    ];
    const run = () => { const plan = planCatalogFacts({ facts, brands: [brand()] }); return { plan, saved: JSON.parse(JSON.stringify(plan.undo)) }; };

    it('takes everything back out, including the lines and brands it made', () => {
        const { plan, saved } = run();
        const undo = planCatalogUndo(saved, asLive(plan));
        expect(undo.brands.find(b => b.id === 'zeta')).toMatchObject({ remove: true });
        const { updatedAt: _a, ...after } = undo.brands.find(b => b.id === 'acme').after;
        const { updatedAt: _b, ...before } = brand().data;
        expect(after).toEqual(before);
        expect(undo.changedSince).toEqual([]);
    });

    it('keeps anything edited or added since, and says so', () => {
        const { plan, saved } = run();
        const live = structuredClone(asLive(plan));
        const acme = live.find(b => b.id === 'acme').data;
        acme.lines[0].machines[0].startingWeight = { status: 'measured', lb: 75 };
        acme.lines[0].machines[1].name = 'Belt Squat Pro';
        live.find(b => b.id === 'zeta').data.lines[0].machines.push(machine({ id: 'zeta/machines/mine' }));
        const undo = planCatalogUndo(saved, live);
        const back = undo.brands.find(b => b.id === 'acme').after.lines[0].machines;
        expect(back[0].startingWeight).toEqual({ status: 'measured', lb: 75 });
        expect(back[0]).not.toHaveProperty('videos');
        expect(back[1].name).toBe('Belt Squat Pro');
        expect(undo.brands.find(b => b.id === 'zeta').after.lines[0].machines.map(m => m.id)).toEqual(['zeta/machines/mine']);
        expect(undo.changedSince).toEqual(['acme/plate-loaded/hack-squat: startingWeight', 'acme/plate-loaded/belt-squat']);
    });

    it('does nothing the second time', () => {
        const { plan, saved } = run();
        const once = planCatalogUndo(saved, asLive(plan));
        const live = once.brands.filter(b => !b.remove).map(b => ({ id: b.id, data: b.after }));
        expect(planCatalogUndo(saved, live).brands).toEqual([]);
    });
});

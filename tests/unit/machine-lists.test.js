// @vitest-environment jsdom
// All machines listed exercises, with the machines hidden under them, so one
// machine showed up several times. Now each is in the list once.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(store));

const { AppState } = await import('../../js/core/utils/app-state.js');
const { groupMachines, machinesAtGym, searchMachines } = await import('../../js/core/features/machines-list.js');
const lib = await import('../../js/core/ui/equipment-library-ui.js');

const MUSCLE = { 'Chest Press': 'Chest', 'Pec Deck': 'Chest', 'Lat Pulldown': 'Back', 'Cable Rows': 'Back' };
const opts = { muscleOf: (n) => MUSCLE[n], order: ['Chest', 'Back'] };
const PRESS = { id: 'a', name: 'Hoist Chest Press', function: 'Chest Press', brand: 'Hoist', exerciseTypes: ['Chest Press', 'Pec Deck'], locations: ['Westside'] };
const PRESS2 = { id: 'b', name: 'Precor Chest Press', function: 'Chest Press', brand: 'Precor', exerciseTypes: ['Chest Press'], locations: ['Westside', 'Downtown'] };
const CABLE = { id: 'c', name: 'Dual Pulley', brand: 'Unknown', line: 'Pro', equipmentType: 'Cable', exerciseTypes: ['Cable Rows', 'Pec Deck'], locations: ['Downtown'] };
const LOOSE = { id: 'd', name: 'Mystery', locations: ['Downtown'] };
const ALL = [CABLE, PRESS2, PRESS, LOOSE];

describe('the list', () => {
    it('has each machine once, under its main muscle, with its maker and gym', () => {
        const { groups, count } = groupMachines(ALL, opts);
        expect(count).toBe(4);
        expect(groups.map(g => [g.muscle, g.rows.map(r => `${r.name}: ${r.about}`)])).toEqual([
            ['Chest', ['Chest Press: Hoist, Westside', 'Chest Press: Precor, 2 gyms']],
            ['Back', ['Dual Pulley: Downtown']],
            ['No exercise yet', ['Mystery: Downtown']],
        ]);
    });
    it('a muscle shows everything used for it, and the count is what’s shown', () => {
        const { groups, count } = groupMachines(ALL, { ...opts, muscle: 'Chest' });
        expect(groups).toHaveLength(1);
        expect(groups[0].rows.map(r => r.id)).toEqual(['a', 'b', 'c']);
        expect(count).toBe(3);
    });
    it('the line shows only when two would read the same', () => {
        const twin = (id, line) => ({ ...PRESS, id, line });
        const rows = groupMachines([twin('x', 'Roc-It'), twin('y', 'Mi7')], opts).groups[0].rows;
        expect(rows.map(r => r.about)).toEqual(['Hoist, Mi7, Westside', 'Hoist, Roc-It, Westside']);
    });
    it('at a gym, one name from two makers is two machines, and a copy is one', () => {
        expect(machinesAtGym([...ALL, { ...PRESS, id: 'copy' }], { name: 'Westside' }).map(m => m.id)).toEqual(['b', 'a']);
        expect(machinesAtGym([{ ...LOOSE, locations: [], locationIds: ['g1'] }], { name: 'Renamed', id: 'g1' })).toHaveLength(1);
    });
    it('a search finds a machine by exercise, maker, line and type', () => {
        const ids = (t) => searchMachines(ALL, t).map(m => m.id);
        expect(ids('pec deck')).toEqual(['c', 'a']);
        expect(ids('precor')).toEqual(['b']);
        expect(ids('pro')).toEqual(['c']);
        expect(ids('cable')).toEqual(['c']);
    });
});

describe('on the page', () => {
    const $ = (sel) => document.querySelector(sel);
    const rows = () => [...document.querySelectorAll('.machine-line .row-card__title')].map(e => e.textContent);
    beforeEach(async () => {
        store.clear();
        AppState.currentUser = { uid: 'u1' };
        AppState._cachedEquipment = null;
        AppState.exerciseDatabase = Object.entries(MUSCLE).map(([name, bodyPart]) => ({ name, bodyPart }));
        for (const { id, ...m } of ALL) store.set(`users/u1/equipment/${id}`, m);
        document.body.innerHTML = '<div id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></div>';
        window.navigateTo = vi.fn();
        lib.openGymsAndMachines();
        await lib.openEquipmentLibrary();
        lib.setEquipmentTab('library');
    });

    it('lists machines, with the one that has no exercise under Tidy up', () => {
        expect(rows()).toEqual(['Chest Press', 'Chest Press', 'Dual Pulley']);
        expect($('.machine-list__top').textContent).toContain('3 machines');
        expect($('.eq-tidy').textContent).toContain('Mystery');
    });

    it('a muscle and a gym work together and are still set on the way back from a machine', async () => {
        lib.filterEquipmentByMuscle('Chest');
        lib.openMachineGymMenu();
        expect(document.getElementById('gp-sheet').textContent).toContain('All gyms');
        lib.commitGymPick('Downtown');
        const both = () => {
            expect(rows()).toEqual(['Chest Press', 'Dual Pulley']);
            expect($('.machine-list__top').textContent).toContain('2 chest machines');
            expect($('.machine-list__gym').textContent).toContain('Downtown');
            expect($('.machine-muscles .active').textContent).toBe('Chest');
        };
        both();
        await lib.openEquipmentDetail('c');
        expect($('.machine-line')).toBeNull();
        lib.backToEquipmentList();
        both();
        lib.openMachineGymMenu();
        lib.commitGymPick('');
        expect($('.machine-list__top').textContent).toContain('3 chest machines');
    });

    it('a machine opens at its top, and Back returns to the place in the list', async () => {
        const page = document.getElementById('equipment-library-content');
        page.scrollTop = 700;
        await lib.openEquipmentDetail('a');
        expect(page.scrollTop).toBe(0);
        page.scrollTop = 120;
        await lib.openEquipmentDetail('a'); // redrawn after an edit
        expect(page.scrollTop).toBe(120);
        lib.backToEquipmentList();
        expect(page.scrollTop).toBe(700);
    });

    it('a gym’s page has the same rows, without the gym', () => {
        lib.openGymDetail(null, 'Downtown');
        expect(rows()).toEqual(['Chest Press', 'Dual Pulley', 'Mystery']);
        expect($('.machine-list').textContent).not.toContain('Downtown');
        lib.setGymBpFilter('Back');
        expect(rows()).toEqual(['Dual Pulley']);
        expect($('.machine-list__top').textContent).toBe('1 back machine');
        lib.closeGymDetail();
    });
});

// @vitest-environment jsdom
// A machine only ever shows its own footage. The exercise library's default can
// be a different machine: Kevin's Arsenal leg press played the Panatta calf
// machine for Calf Raise Machine (Dec 27).
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return { ...createFirestoreMock(store), arrayUnion: (...v) => v, arrayRemove: (...v) => v, deleteField: () => null };
});

import { AppState } from '../../js/core/utils/app-state.js';
import { machineVideoFor, machineVideos, resolveFormVideo } from '../../js/core/workout/form-video.js';
import { openEquipmentDetail, openEquipmentExerciseSheet } from '../../js/core/ui/equipment-library-ui.js';
import { clearGuideCache } from '../../js/core/features/exercise-guides.js';

const LEG_PRESS = 'https://www.youtube.com/watch?v=yyC_u0jyTEs';
const PANATTA = 'https://www.youtube.com/watch?v=Q1b92Nhw6kw';
const arsenal = {
    name: 'Arsenal Strength Reloaded — Linear Leg Press', equipmentType: 'Plate-Loaded', lastUsed: '2026-12-20',
    exerciseTypes: ['Leg Press', 'Calf Raise Machine'], exerciseVideos: { 'Leg Press': LEG_PRESS }, locations: [],
};
const save = (id, eq) => store.set(`users/u1/equipment/${id}`, eq);

beforeEach(() => {
    store.clear();
    clearGuideCache();
    AppState.currentUser = { uid: 'u1' };
    AppState._cachedEquipment = null;
    AppState.exerciseDatabase = [
        { name: 'Calf Raise Machine', bodyPart: 'Legs', video: PANATTA },
        { name: 'Leg Press', bodyPart: 'Legs', video: 'https://youtu.be/n8TOta_pfr4' },
    ];
    document.body.innerHTML = '<div id="equipment-library-section"><div class="page-header"></div><div id="equipment-library-content"></div></div>';
});

describe('machineVideos', () => {
    it('lists each link once, with every exercise it shows', () => {
        expect(machineVideos({ exerciseVideos: { Row: 'https://a.test/1', Curl: 'https://a.test/1', Press: ' ' } }))
            .toEqual([{ url: 'https://a.test/1', shows: ['Curl', 'Row'] }]);
        expect(machineVideos({ video: 'https://a.test/g' })).toEqual([{ url: 'https://a.test/g', shows: [] }]);
        expect(machineVideos(null)).toEqual([]);
    });
});

describe('machineVideoFor', () => {
    it('uses the only footage of a machine for its other exercises, saying what it shows', () => {
        expect(machineVideoFor(arsenal, 'Calf Raise Machine')).toEqual({ url: LEG_PRESS, shows: ['Leg Press'] });
    });

    it('does not guess between two videos, or lend a barbell or cable video to another lift', () => {
        const two = { ...arsenal, exerciseVideos: { 'Leg Press': LEG_PRESS, 'Hack Squat': 'https://a.test/2' } };
        expect(machineVideoFor(two, 'Calf Raise Machine')).toBeNull();
        for (const equipmentType of ['Barbell', 'Cable', undefined]) {
            expect(machineVideoFor({ ...arsenal, equipmentType }, 'Calf Raise Machine')).toBeNull();
        }
    });

    it('prefers the exercise\'s own video, then a general one', () => {
        const eq = { ...arsenal, video: 'https://a.test/general' };
        expect(machineVideoFor(eq, 'Leg Press').url).toBe(LEG_PRESS);
        expect(machineVideoFor(eq, 'Calf Raise Machine').url).toBe('https://a.test/general');
    });
});

describe('during a workout', () => {
    it('plays the Arsenal\'s own video for calf raises on it, not the Panatta one', async () => {
        save('arsenal', arsenal);
        expect(await resolveFormVideo('Calf Raise Machine', arsenal.name, 'arsenal'))
            .toEqual({ url: LEG_PRESS, source: 'equipment', shows: ['Leg Press'] });
    });

    it('marks the library\'s video as the exercise\'s, not the machine\'s, when the machine has none', async () => {
        save('arsenal', { ...arsenal, exerciseVideos: {} });
        expect(await resolveFormVideo('Calf Raise Machine', arsenal.name, 'arsenal')).toMatchObject({ url: PANATTA, source: 'exercise' });
    });

    it('goes by id when two machines share a name, and does not guess without one', async () => {
        save('a', { ...arsenal, name: 'Leg Press' });
        save('b', { ...arsenal, name: 'Leg Press', exerciseVideos: { 'Leg Press': 'https://a.test/b' } });
        expect((await resolveFormVideo('Leg Press', 'Leg Press', 'b')).url).toBe('https://a.test/b');
        expect((await resolveFormVideo('Leg Press', 'Leg Press')).source).toBe('exercise');
    });
});

describe('the machine\'s page', () => {
    const page = () => document.getElementById('equipment-library-content');

    it('shows its own video once, at the top, and never the library\'s', async () => {
        save('page-1', arsenal);
        await openEquipmentDetail('page-1');
        const plays = [...page().querySelectorAll('[onclick*="awShowFormVideo"]')];
        expect(plays).toHaveLength(1);
        expect(plays[0].getAttribute('onclick')).toContain('yyC_u0jyTEs');
        expect(plays[0].textContent).toContain('Shows Leg Press');
        expect(page().innerHTML).not.toContain('Q1b92Nhw6kw');
        openEquipmentExerciseSheet('page-1', 'Calf Raise Machine');
        expect(document.getElementById('equip-uf-sheet').innerHTML).not.toContain('Q1b92Nhw6kw');
    });

    it('has no video section without footage, and fills in the animation picture when it arrives', async () => {
        store.set('exerciseGuides/_index', { guides: [{ id: 'calf', name: 'Calf Raise Machine', still: 'https://x.test/c.webp', clip: null, names: [] }] });
        save('page-2', { ...arsenal, exerciseVideos: {} });
        await openEquipmentDetail('page-2');
        expect(page().textContent).not.toContain('This machine');
        await vi.waitFor(() => expect(page().querySelectorAll('button.guide-thumb')).toHaveLength(1));
        expect(page().querySelector('button.guide-thumb').getAttribute('onclick')).toContain('stopPropagation');
    });
});

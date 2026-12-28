// @vitest-environment jsdom
// The page for one workout: its exercises first. Arrows and × only when asked
// for, and the day, type, copy, archive and delete in one sheet.

import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const { store } = vi.hoisted(() => ({ store: new Map() }));
vi.mock('../../js/core/data/firebase-config.js', async () => {
    const { createFirestoreMock } = await import('../fixtures/firestore-mock.js');
    return createFirestoreMock(store);
});

const { AppState } = await import('../../js/core/utils/app-state.js');
const page = await import('../../js/core/ui/template-selection.js');
const { closeSheet } = await import('../../js/core/ui/sheet.js');

const EX = [
    { name: 'Leg Press', bodyPart: 'Legs', sets: 3, reps: 10, weight: 200, rotatedFrom: 'Hack Squat Machine' },
    { name: 'Leg Extension', bodyPart: 'Legs', sets: 1, reps: 12, weight: 0, alternates: [{ name: 'Sissy Squat' }] },
    { name: 'Calf Raise Machine', bodyPart: 'Legs', sets: 4, reps: 15 },
];
const saved = (id) => store.get(`users/u1/workoutTemplates/${id}`);
const $ = (sel) => document.querySelector(sel);
const act = (name, root = document) => root.querySelector(`[data-action="${name}"]`);
const names = () => [...document.querySelectorAll('.te-row__name')].map(e => e.textContent);
const soon = (fn) => vi.waitFor(fn, { timeout: 4000 });

async function open(id) {
    page.showWorkoutEditor(id);
    await soon(() => expect($('.we-title-input')?.dataset.templateId).toBe(id));
}

beforeEach(() => {
    closeSheet('workout-settings-sheet', { immediate: true });
    store.clear();
    const html = new DOMParser().parseFromString(readFileSync('index.html', 'utf8'), 'text/html');
    document.body.innerHTML = html.getElementById('workout-editor-section').outerHTML;
    $('#workout-editor-section').classList.remove('hidden');
    window.navigateTo = (v) => { if (v === 'workout-editor') page.renderActiveWorkoutEditor(); };
    const templates = [
        { id: 'legs', name: 'Legs', category: 'legs', isCustom: true, suggestedDays: ['friday'], exercises: EX.map(e => ({ ...e })) },
        { id: 'arms', name: 'Arms', category: 'push', isCustom: true, suggestedDays: ['friday'], exercises: EX.slice(0, 1).map(e => ({ ...e })) },
        { id: 'new', name: 'New one', isCustom: true, exercises: [] },
        { id: 'built', name: 'Built', isCustom: true, planOwned: true, exercises: EX.slice(0, 1).map(e => ({ ...e })) },
    ];
    for (const t of templates) store.set(`users/u1/workoutTemplates/${t.id}`, t);
    Object.assign(AppState, {
        currentUser: { uid: 'u1' }, settings: {}, savedData: {}, _cachedEquipment: [], _templatesStale: false, _activeProgram: null,
        workoutPlans: templates, _weekPlan: { days: { tue: 'legs' }, restDays: [] },
    });
    page.clearSelectorCache();
});

describe('the exercises', () => {
    it('play their animation, large, only in the opened row, through a change to its numbers', async () => {
        const { clearGuideCache, loadGuideIndex } = await import('../../js/core/features/exercise-guides.js');
        HTMLMediaElement.prototype.play = () => Promise.resolve();
        store.set('exerciseGuides/_index', { guides: [{ id: 'press', name: 'Leg Press', still: null, thumb: 'https://x.test/pm.webp', clip: 'https://x.test/p.mp4', names: [] }] });
        clearGuideCache();
        await loadGuideIndex();
        await open('legs');
        expect($('.te-row__pic img').getAttribute('src')).toBe('https://x.test/pm.webp');
        expect(document.querySelectorAll('.te-row__pic i')).toHaveLength(2); // the two with no picture
        expect($('.we-body video')).toBeNull();
        $('.te-row__name').click();
        await soon(() => expect($('.te-row--expanded video')).not.toBeNull());
        const video = $('.te-row--expanded video');
        expect(video.getAttribute('src')).toBe('https://x.test/p.mp4');
        act('stepField', $('.te-row--expanded'))?.click();
        page.renderActiveWorkoutEditor();
        await soon(() => expect($('.te-row--expanded video')).toBe(video));
        // A tap on the clip shrinks it and leaves the row open; the picture brings it back, from a closed row too.
        window.toggleRowClip($('.guide-clip--hero'));
        await soon(() => expect($('.we-body video')).toBeNull());
        expect($('.te-row--expanded .te-row__pic .guide-size')).not.toBeNull();
        expect($('.te-row--expanded .te-row__steppers')).not.toBeNull();
        $('.te-row__name').click();
        await soon(() => expect($('.te-row--expanded')).toBeNull());
        expect($('.te-row__pic .guide-size')).toBeNull();
        window.toggleRowClip($('.te-row__pic button'));
        await soon(() => expect($('.te-row--expanded video')).not.toBeNull());
        $('.te-row__name').click(); // closed again, for the tests after this
        clearGuideCache();
    });

    it('come before the settings, with one plain line each', async () => {
        await open('legs');
        expect(names()).toEqual(EX.map(e => e.name));
        expect($('.te-row__meta').textContent).toBe('3 sets of 10, 200 lb');
        expect(document.querySelectorAll('.te-row__meta')[1].textContent).toBe('1 set of 12');
        expect(document.querySelector('.day-chip, .we-body .chip.cat-legs')).toBeNull();
        expect($('.te-row').compareDocumentPosition(act('openWorkoutSettings')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    it('say the heaviest weight from last time', async () => {
        store.set('users/u1/workouts/w1', {
            version: '3.0', workoutType: 'Legs', templateId: 'legs', date: '2026-01-05', completedAt: '2026-01-05T13:00:00Z', totalDuration: 2400,
            exerciseNames: { exercise_0: 'Leg Press' },
            exercises: { exercise_0: { name: 'Leg Press', sets: [{ reps: 10, weight: 250, originalUnit: 'lbs', completed: true }, { reps: 8, weight: 300, originalUnit: 'lbs', completed: true }] } },
        });
        (await import('../../js/core/data/data-manager.js')).clearAllWorkoutsCache();
        await open('legs');
        await soon(() => expect($('.te-row__meta').textContent).toBe('3 sets of 10, last time 300 lb'));
        expect($('.we-subtitle').textContent).toBe('Tuesday, about 40 min');
    });

    it('keep the way back from a swap and the way to stop alternating', async () => {
        await open('legs');
        expect(act('putBackExercise').textContent).toContain('was Hack Squat Machine');
        expect(act('removeTemplateAlternate')).not.toBeNull();
    });

    it('a new workout has one thing to do', async () => {
        await open('new');
        expect(act('addTemplateExercise').classList.contains('btn-primary')).toBe(true);
        expect(act('toggleReorder')).toBeNull();
    });
});

describe('reorder or remove', () => {
    it('shows arrows and × only when asked, and is off again next time', async () => {
        await open('legs');
        expect(act('moveExerciseUp') || act('removeTemplateExercise')).toBeNull();
        act('toggleReorder').click();
        await soon(() => expect(document.querySelectorAll('[data-action="removeTemplateExercise"]')).toHaveLength(3));
        expect(act('moveExerciseUp').disabled).toBe(true);
        document.querySelectorAll('[data-action="moveExerciseUp"]')[1].click();
        await soon(() => expect(names()[0]).toBe('Leg Extension'));
        expect(saved('legs').exercises.map(e => e.name)[0]).toBe('Leg Extension');
        await open('arms');
        expect(act('removeTemplateExercise')).toBeNull();
    });

    it('keeps a weight typed just before', async () => {
        await open('legs');
        $('.te-row').click();
        await soon(() => expect($('input[data-field="weight"]')).not.toBeNull());
        const input = $('input[data-field="weight"]');
        input.value = '215';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        act('toggleReorder').click();
        await soon(() => expect(act('moveExerciseDown')).not.toBeNull());
        expect(saved('legs').exercises[0].weight).toBe(215);
    });
});

describe('day, type, copy or delete', () => {
    const sheet = () => document.getElementById('workout-settings-sheet');
    const openSettings = async (id) => {
        await open(id);
        act('openWorkoutSettings').click();
        return sheet();
    };

    it('a planned workout names its day and leads to the plan', async () => {
        const el = await openSettings('legs');
        expect(el.textContent).toContain('Tuesday, from your plan');
        expect(el.querySelector('.day-chip')).toBeNull();
        window.openBlockPage = vi.fn();
        act('openPlanFromSettings', el).click();
        expect(window.openBlockPage).toHaveBeenCalled();
    });

    it('any other one can have days picked, and the page says so', async () => {
        const el = await openSettings('arms');
        expect([...el.querySelectorAll('.day-chip.active')].map(b => b.dataset.day)).toEqual(['friday']);
        el.querySelector('[data-day="monday"]').click();
        expect([...sheet().querySelectorAll('.day-chip.active')].map(b => b.dataset.day)).toEqual(['monday', 'friday']);
        await soon(() => expect($('.we-subtitle').textContent).toBe('Monday and Friday, about 8 min'));
        expect(saved('arms').suggestedDays.sort()).toEqual(['friday', 'monday']);
    });

    it('type, archive and delete work from the sheet', async () => {
        let el = await openSettings('arms');
        el.querySelector('[data-cat="pull"]').click();
        await soon(() => expect(saved('arms').category).toBe('pull'));
        window.deleteTemplate = vi.fn();
        act('deleteTemplateInline', sheet()).click();
        expect(window.deleteTemplate).toHaveBeenCalledWith('arms', false);
        el = await openSettings('arms');
        act('archiveTemplate', el).click();
        await soon(() => expect(saved('arms').archived).toBe(true));
    });

    it('only a workout the plan made can be saved to your own', async () => {
        expect(act('savePlanSession', await openSettings('arms'))).toBeNull();
        window.saveSessionToMyWorkouts = vi.fn();
        act('savePlanSession', await openSettings('built')).click();
        expect(window.saveSessionToMyWorkouts).toHaveBeenCalledWith('built');
    });
});

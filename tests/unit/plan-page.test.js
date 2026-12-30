// @vitest-environment jsdom
// The Plan page: one week at a time with a bar for each, notices (turn on /
// continues / paused), "Change something" in one sheet, what's new and what
// stays in another; no "block" and no "week N of M" anywhere on it.

import { readFileSync } from 'node:fs';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({
    plan: null,
    programs: [],
    saved: [],
    promptSheet: vi.fn(),
    refresh: vi.fn(),
    savePlan: vi.fn(async () => true),
    changeNow: vi.fn(async () => ({ week: '2026-10-05', change: { from: 'Cable Fly' } })),
    undoWeekChange: vi.fn(async () => ({ undone: 1, left: 0 })),
    markExercise: vi.fn(async () => true),
    makeWaitingChanges: vi.fn(async () => ({ made: 1, missed: 0 })),
    putDayBack: vi.fn(async () => true),
    week: null,
    AppState: {
        settings: {}, globalUnit: 'lbs', _weekPlan: { days: { mon: 'push', thu: 'legs' } },
        getTodayDateString: () => '2026-10-08',
        currentUser: { uid: 'u1' },
    },
}));

vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: h.AppState }));
// The real set formatter — the page's target lines are its output.
vi.mock('../../js/core/ui/ui-helpers.js', async (importOriginal) => {
    const { formatSet, unitLabel } = await importOriginal();
    return {
        formatSet, unitLabel,
        escapeHtml: (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])),
        escapeAttr: (s) => String(s ?? '').replace(/"/g, '&quot;'),
        escapeJsArg: (s) => (s == null ? '' : String(s)).replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/"/g, '\\"').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
        showNotification: vi.fn(),
    };
});
vi.mock('../../js/core/features/exercise-guides.js', () => ({ workoutTypePicture: (t) => `/pic/${t}.webp` }));
vi.mock('../../js/core/ui/settings-ui.js', () => ({ updateSetting: (k, v) => { h.AppState.settings[k] = v; } }));
vi.mock('../../js/core/ui/navigation.js', () => ({ navigateTo: vi.fn() }));
vi.mock('../../js/core/ui/sheet.js', () => ({
    openSheet: vi.fn((o) => {
        let el = document.getElementById(o.id);
        if (!el) { el = document.createElement('div'); el.id = o.id; document.body.appendChild(el); }
        el.innerHTML = o.bodyHTML || '';
        return { el };
    }),
    closeSheet: vi.fn((id) => document.getElementById(id)?.remove()),
    sheetById: (id) => { const el = document.getElementById(id); return el && { el, body: el, setBody: (html) => { el.innerHTML = html; } }; },
}));
vi.mock('../../js/core/ui/confirm-sheet.js', () => ({ confirmSheet: vi.fn(), promptSheet: h.promptSheet }));
vi.mock('../../js/core/data/firebase-workout-manager.js', () => ({ FirebaseWorkoutManager: class { async saveWorkoutTemplate(t) { h.saved.push(t); } } }));
vi.mock('../../js/core/ui/template-selection.js', () => ({ acceptCoachTemplateRefresh: h.refresh }));
vi.mock('../../js/core/features/plan.js', () => ({
    loadPlan: async () => h.plan,
    loadPrograms: async () => h.programs,
    savePlan: h.savePlan,
}));
vi.mock('../../js/core/features/take-offer.js', () => ({ putDayBack: h.putDayBack }));
vi.mock('../../js/core/features/plan-changes.js', () => ({
    loadWeekChanges: async () => h.week, loadChangeLog: async () => [],
    changeNow: h.changeNow, undoWeekChange: h.undoWeekChange, markExercise: h.markExercise, makeWaitingChanges: h.makeWaitingChanges,
}));
const set = (weight, reps) => ({ weight, reps, originalUnit: 'lbs', type: 'working', completed: true });
const push = { id: 'push', name: 'Push', exercises: [{ machine: 'Bench Press', role: 'primary', defaultReps: 6 }, { machine: 'Cable Fly', defaultReps: 12, rotatedFrom: 'Pec Deck', rotatedAt: '2026-09-15' }] };
const legs = { id: 'legs', name: 'Legs', exercises: [{ machine: 'Hack Squat', role: 'primary', defaultReps: 8 }] };
vi.mock('../../js/core/features/goals.js', () => ({
    loadGoalData: async () => ({
        templates: [push, legs], unit: 'lbs', today: h.AppState.getTodayDateString(), measurements: [], dexa: [],
        workouts: [{ id: 'w1', date: '2026-09-28', completedAt: '2026-09-28T18:00:00Z', workoutType: 'Push', exerciseNames: { exercise_0: 'Bench Press' }, exercises: { exercise_0: { sets: [set(185, 6)] } } }],
    }),
    loadGoals: async () => [{ id: 'g1', type: 'consistency', metric: 'daysPerWeek', unit: 'days/week', direction: 'up', target: 2, status: 'active', baseline: { value: 1, date: '2026-09-01' } }],
    loadEvents: async () => [{ id: 'e1', name: 'Trip', date: '2026-12-19', peakWeeks: 2 }],
}));

const { renderBlockPage, backToThisWeek, planShowWeek, planPutDaysBack, openPlanMenu, blockDiscuss, openBlockSession, saveSessionToMyWorkouts, openPlanSettings, planSettingPick, savePlanSettings, openRotateSheet, rotateApply } = await import('../../js/core/ui/block-ui.js');
const { shapeOf } = await import('../../js/core/features/moved-days.js');
const { openStays, planMark, planPutBack, planPutDayBack, planMakeChanges } = await import('../../js/core/ui/plan-changes-ui.js');
const { showNotification } = await import('../../js/core/ui/ui-helpers.js');

const wave = {
    id: 'p1', name: 'Strength block III', startDate: '2026-09-28', weeks: 4, active: true, split: { mon: 'push', thu: 'legs' },
    weekTargets: [{ week: 3, label: 'Push', rpeTarget: 8.5 }, { week: 4, label: 'Lighter week', weightPct: -35 }],
    rationale: { block: 'Three build weeks then a lighter one', fixed: [{ name: 'Bench Press', why: 'so your strength numbers stay comparable' }] },
};

beforeEach(() => {
    document.body.innerHTML = '<section id="block-section"><div id="block-content"></div></section>';
    backToThisWeek();
    h.plan = { name: 'My plan', cadence: { buildWeeks: 3, lighterWeek: true }, rotationPolicy: 'ask' };
    h.programs = [wave];
});

const text = () => document.getElementById('block-content').textContent.replace(/\s+/g, ' ');

describe('Plan page', () => {
    const bars = () => [...document.querySelectorAll('.plan-bar')];
    const rows = () => [...document.querySelectorAll('.plan-row')].map(r => r.textContent.replace(/\s+/g, ' ').trim());

    it('shows this week, all seven days, with a bar for every week', async () => {
        await renderBlockPage();
        const t = text();
        expect(t).toContain('Your plan');
        expect(document.querySelector('.plan-week__title').textContent).toBe('This week');
        expect(t).toContain('Oct 5 to Oct 11. Build week. A little more than the week before.');
        expect(rows()).toHaveLength(7);
        expect(rows()[1]).toBe('Tue Rest');
        expect(rows()[3]).toMatch(/^Today Legs/);
        expect(document.querySelectorAll('.plan-row .btn-primary')).toHaveLength(1);
        expect([...document.querySelectorAll('.plan-row img')].map(i => i.getAttribute('src'))).toEqual(['/pic/push.webp', '/pic/legs.webp']);
        expect(bars().length).toBeGreaterThan(8);
        expect(bars().filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent.trim())).toEqual(['Now']);
        expect(t).toContain('Trip');
        expect(t).toContain('In 10 weeks');
        expect(t).toContain('Goal: 2 days a week');
        // Plan page copy: no "block" (a user-named wave title is the only exception and isn't shown), no "week 2 of 4".
        expect(t).not.toMatch(/\bblock\b|\bwaves?\b|projected/i);
        expect(t).not.toMatch(/week \d+ of \d+/i);
    });

    it('a tap on a bar shows that week, and opening the page again starts from this one', async () => {
        await renderBlockPage();
        const lighter = bars().findIndex(b => /lighter week/.test(b.getAttribute('aria-label')));
        const height = (b) => parseInt(b.querySelector('.plan-bar__fill').style.height, 10);
        expect(height(bars()[lighter])).toBeLessThan(height(bars()[lighter - 1]));
        planShowWeek(lighter);
        expect(document.querySelector('.plan-week__title').textContent).toBe('Lighter week');
        expect(text()).toContain('so you come back fresher');
        expect(document.querySelector('.plan-row .btn-primary')).toBeNull();
        await renderBlockPage(); // a change drew it again
        expect(document.querySelector('.plan-week__title').textContent).toBe('Lighter week');
        backToThisWeek();
        await renderBlockPage();
        expect(document.querySelector('.plan-week__title').textContent).toBe('This week');
        planShowWeek(0);
        expect(rows()[0]).toContain('Bench Press, 185 lb for 6');
        expect(document.querySelector('.plan-row__done')).not.toBeNull();
    });

    it('no plan doc but a wave: offers to keep it going', async () => {
        h.plan = null;
        await renderBlockPage();
        expect(text()).toContain('Keep it going');
        expect(document.querySelector('[onclick="planEnable()"]')).not.toBeNull();
    });

    it('a rolled wave: the notice, the waiting swaps, and undo before anything is logged', async () => {
        h.programs = [
            { ...wave, active: false, state: 'finished' },
            {
                ...wave, id: 'p2', startDate: '2026-10-26', active: true, createdVia: 'auto-roll', rolledAt: '2026-10-26T00:30:00Z', rolledFrom: 'p1',
                pendingRotations: [{ templateId: 'legs', name: 'Legs', swaps: [{ index: 1, from: 'Seated Leg Curl', to: 'Lying Leg Curl', reason: 'never used' }] }],
            },
        ];
        h.AppState.getTodayDateString = () => '2026-10-27';
        await renderBlockPage();
        const t = text();
        expect(t).toContain('Your plan continues');
        expect(t).toContain('Seated Leg Curl → Lying Leg Curl');
        expect(document.querySelector('[onclick="planApplySwaps()"]')).not.toBeNull();
        expect(document.querySelector('[onclick="planUndoRoll()"]')).not.toBeNull();
        h.AppState.getTodayDateString = () => '2026-10-08';
    });

    it('paused: says so, offers resume, projects nothing', async () => {
        h.plan = { ...h.plan, paused: true };
        await renderBlockPage();
        expect(text()).toContain('Your plan is paused');
        expect(bars()).toHaveLength(4); // the weeks already set up, and none after
    });

    it('save to my workouts: one copy in the list, named as typed; the plan session untouched', async () => {
        const planA = { id: 'push_a', name: 'Push A', planOwned: true, planId: 'current', exercises: [{ machine: 'Incline Press', sets: 4 }] };
        h.AppState.workoutPlans = [planA];
        h.saved.length = 0;
        h.promptSheet.mockResolvedValueOnce('My push');
        await saveSessionToMyWorkouts('push_a');
        expect(h.saved).toHaveLength(1);
        expect(h.saved[0]).toMatchObject({ name: 'My push', kind: 'core', planOwned: false, savedFromPlan: { templateId: 'push_a', planId: 'current' } });
        expect(h.AppState.workoutPlans.map(t => t.name)).toEqual(['Push A', 'My push']);
        expect(planA.planOwned).toBe(true);
        expect(h.refresh).toHaveBeenCalled();
        h.promptSheet.mockResolvedValueOnce(null); // cancelled
        await saveSessionToMyWorkouts('push_a');
        expect(h.saved).toHaveLength(1);
    });

    it('no coach button of its own, and everything that changes the plan is in one sheet', async () => {
        await renderBlockPage();
        const root = document.getElementById('block-content');
        expect(root.textContent).not.toMatch(/coach/i);
        expect(root.querySelector('[onclick="openPlanMenu()"]')).not.toBeNull();
        const choices = () => { openPlanMenu(); return [...document.querySelectorAll('#plan-menu .row-card__title')].map(b => b.textContent); };
        expect(choices()).toEqual(['Swap an exercise', 'Make this week lighter', 'Focus on a muscle', 'Change your days', 'Try a different plan', 'Build your own plan', 'Plan settings']);
        expect(document.getElementById('plan-menu').textContent).toContain('What stays the same and why');
        h.plan = null;
        await renderBlockPage();
        expect(choices()).toEqual(['Swap an exercise', 'Make this week lighter', 'Change your days', 'Try a different plan', 'Build your own plan']);
    });

    it('a lighter week is one tap, from the start of the week, with a way back', async () => {
        await renderBlockPage();
        showNotification.mockClear();
        await blockAdjustWeek();
        expect(h.AppState.settings.weekOverride).toMatchObject({ from: '2026-10-05', weeks: 1, weightPct: -10, setBy: 'plan' });
        const [msg, , , undo] = showNotification.mock.calls.at(-1);
        expect([msg, undo.label]).toEqual(['This week is lighter: 10% less weight', 'Undo']);
        undo.onClick();
        expect(h.AppState.settings.weekOverride).toBeNull();
        delete h.AppState.settings.weekOverride;
    });

    it('today’s workout shows today’s version', async () => {
        await renderBlockPage();
        h.AppState.settings.justToday = { date: '2026-10-08', templateId: 'legs', was: [{ name: 'Hack Squat', sets: 3, reps: 8 }], rows: [{ name: 'Leg Press', sets: 3, reps: 10 }], lines: [] };
        const cells = bars().flatMap((_, i) => { planShowWeek(i); return [...document.querySelectorAll('.plan-row__open')].map(b => b.getAttribute('onclick').match(/\d+/g).map(Number)); });
        const names = [];
        for (const [w, c] of cells) {
            openBlockSession(w, c);
            const el = document.getElementById('block-session-sheet');
            const title = [...el.querySelectorAll('.js-row__name')].map(x => x.textContent.replace('Main lift', '').trim());
            names.push([title.join(), /Just for today/.test(el.textContent)]);
        }
        expect(names).toContainEqual(['Leg Press', true]);
        expect(names).toContainEqual(['Hack Squat', false]);
        delete h.AppState.settings.justToday;
    });

    it('days moved for once say so, and one tap puts them back', async () => {
        const days = { '2026-10-08': 'rest', '2026-10-09': 'legs' };
        h.AppState.settings.movedDays = { at: '2026-10-08T08:00:00.000Z', shape: shapeOf(h.AppState._weekPlan), from: '2026-10-08', until: '2026-10-11', days, gone: {} };
        await renderBlockPage();
        expect(text()).toContain('Days moved, just for this week.');
        expect(text()).toMatch(/Fri\s*Legs\s*Moved from Thursday/);
        bars().forEach((b, i) => { if (b.getAttribute('aria-pressed') !== 'true') { planShowWeek(i); expect(text()).not.toContain('Moved from'); } });
        backToThisWeek();
        await renderBlockPage();
        expect(document.querySelector('.plan-moved .btn').getAttribute('onclick')).toBe('planPutDaysBack()');
        await planPutDaysBack();
        expect(h.AppState.settings.movedDays).toBeNull();
        await renderBlockPage();
        expect(text()).not.toContain('Days moved');
        expect(text()).not.toContain('Moved from');
        showNotification.mock.calls.at(-1)[3].onClick();
        expect(h.AppState.settings.movedDays.days).toEqual(days);
        delete h.AppState.settings.movedDays;
    });

    it('with nothing planned, it offers the questions; a plan taken back counts as nothing', async () => {
        const had = [h.plan, h.programs, h.AppState._weekPlan];
        h.AppState._weekPlan = { mode: 'week', days: {}, restDays: [] };
        for (const [plan, programs] of [[null, []], [{ name: 'Full body', paused: true }, [{ id: 'x', state: 'superseded', startDate: '2026-10-05', weeks: 4 }]]]) {
            h.plan = plan; h.programs = programs;
            await renderBlockPage();
            expect(text()).toContain('No plan yet');
            expect(document.querySelector('#block-content .btn-primary').textContent).toBe('Make me a plan');
            expect(text()).not.toMatch(/coach/i);
        }
        [h.plan, h.programs, h.AppState._weekPlan] = had;
    });

    it('TP-6 a: the swap choice is a setting with a date, not a button that does nothing', async () => {
        await renderBlockPage();
        openPlanSettings();
        const sheet = document.getElementById('plan-settings-sheet');
        expect(sheet.textContent).toContain('Ask me first');
        expect(sheet.textContent).toContain('Just do it');
        expect(sheet.textContent).toContain('You can always put one back.');
        planSettingPick('rotationPolicy', 'auto', null);
        h.savePlan.mockClear();
        showNotification.mockClear();
        await savePlanSettings();
        expect(h.savePlan).toHaveBeenCalledWith({ rotationPolicy: 'auto' });
        expect(showNotification.mock.calls[0][0]).toBe('Got it. Changes are made on Sunday evening');
    });

    // The lists are filled in after the page is on screen.
    const drawn = async () => { document.getElementById('plan-stays-sheet')?.remove(); await openStays(); await vi.waitFor(() => { if (!document.querySelector('.plan-stays .js-row')) throw new Error('not drawn yet'); }); };
    const gear = () => {
        h.AppState._cachedLocations = [{ name: 'Gym' }];
        h.AppState._cachedEquipment = [{ id: 'e1', name: 'Pec Deck Machine', exerciseTypes: ['Pec Deck'], locations: [] }, { id: 'e2', name: 'Cable Crossover Station', exerciseTypes: ['Cable Crossover'], locations: [] }];
        h.AppState.exerciseDatabase = JSON.parse(readFileSync('data/exercises.json', 'utf8'));
        h.AppState.workoutPlans = [push, legs];
    };

    it('change one exercise now: a pick from the gear, never the one it just replaced, with an Undo that sticks to nothing', async () => {
        gear();
        await renderBlockPage();
        await drawn();
        await openRotateSheet('push', 1);
        const sheet = document.getElementById('plan-rotate-sheet');
        const names = [...sheet.querySelectorAll('.js-row__name')].map(n => n.textContent);
        expect(names.length).toBeGreaterThan(0);
        expect(names).not.toContain('Cable Fly');
        expect(names).not.toContain('Pec Deck');
        h.changeNow.mockClear();
        await rotateApply(0);
        expect(h.changeNow).toHaveBeenCalledWith('push', 'Cable Fly', expect.objectContaining({ name: names[0] }), { kind: 'swap' });
        const undo = showNotification.mock.calls.at(-1)[3];
        expect(undo.label).toBe('Undo');
        await undo.onClick();
        expect(h.undoWeekChange).toHaveBeenCalledWith('2026-10-05', { from: 'Cable Fly' }, { hold: false });
    });

    it('says what stays and what changes, in a sheet', async () => {
        gear();
        await renderBlockPage();
        await drawn();
        const stays = document.getElementById('plan-stays-sheet');
        expect(stays.textContent).toContain('Staying, so you can see progress');
        expect(stays.textContent).toContain('Bench Press');
        expect(stays.querySelector('.segmented .active').textContent).toBe('Some');
        expect(text()).not.toMatch(/\b(block|accessor|compound|volume|template)/i);
        h.markExercise.mockClear();
        await planMark('push', 'Cable Fly', 'change');
        expect(h.markExercise).toHaveBeenCalledWith('push', 'Cable Fly', { change: 'asked' });
        expect(showNotification.mock.calls.at(-1)[0]).toBe('Cable Fly changes on Sunday');
        expect(showNotification.mock.calls.at(-1)[3].label).toBe('Pick one now');
    });

    it('no plan saved: the lists show, the choice of how much changes doesn’t', async () => {
        gear();
        h.plan = null;
        await renderBlockPage();
        await drawn();
        expect(document.querySelector('.plan-stays .segmented')).toBeNull();
    });

    it('changes already made say why and go back; waiting ones ask first', async () => {
        gear();
        const c = (state, over = {}) => ({ kind: 'swap', state, templateId: 'push', templateName: 'Push', index: 1, from: 'Pec Deck', to: 'Cable Fly', why: 'it hadn’t gone up in 4 visits', ...over });
        h.week = { week: '2026-10-05', changes: [c('undone', { to: 'Old News' }), c('done')] };
        await renderBlockPage();
        await drawn();
        const cards = () => document.getElementById('plan-changes');
        const row = () => document.getElementById('plan-new').textContent;
        const sheet = () => document.getElementById('plan-stays-sheet').textContent;
        expect(cards().textContent.trim()).toBe('');
        expect(row()).toContain('One exercise is new this week');
        expect(sheet()).toContain('New this week');
        expect(sheet()).toContain('Cable Fly, in for Pec Deck');
        expect(sheet()).toContain('It hadn’t gone up in 4 visits.');
        expect(sheet()).not.toContain('Old News');
        await planPutBack(1);
        expect(h.undoWeekChange).toHaveBeenLastCalledWith('2026-10-05', h.week.changes[1]);

        h.week = { week: '2026-10-12', changes: [c('waiting')] };
        document.getElementById('plan-stays-sheet').remove();
        await renderBlockPage();
        await drawn();
        expect(cards().textContent).toContain('One change is ready for Monday');
        expect(cards().textContent).toContain('Not this week');
        await planMakeChanges();
        expect(h.makeWaitingChanges).toHaveBeenCalledWith('2026-10-12');

        h.week = { week: '2026-09-28', changes: [c('done')] }; // last week's news
        document.getElementById('plan-stays-sheet').remove();
        await renderBlockPage();
        await drawn();
        expect(cards().textContent.trim()).toBe('');
        expect(row().trim()).toBe('');
        expect(sheet()).not.toContain('New this week');
        h.week = null;
    });

    it('a day they changed with their coach is in the same list, and goes back too', async () => {
        gear();
        const day = (over = {}) => ({ templateId: 'legs', templateName: 'Legs', date: '2026-10-07', state: 'done', why: 'you agreed with your coach', what: 'Machine Squat is out. Hack Squat: 4 sets of 8', gone: ['Machine Squat'], ...over });
        h.week = { week: '2026-10-05', days: [day({ state: 'undone', what: 'Old News' }), day()] };
        await renderBlockPage();
        await drawn();
        const cards = document.getElementById('plan-stays-sheet');
        expect(document.getElementById('plan-new').textContent).toContain('One change this week');
        expect(cards.textContent).toContain('New this week');
        expect(cards.textContent).toContain('Machine Squat is out. Hack Squat: 4 sets of 8');
        expect(cards.textContent).toContain('Legs · You agreed with your coach.');
        expect(cards.textContent).not.toContain('Old News');
        expect(cards.textContent).not.toContain('Put them all back');
        await planPutDayBack(1);
        expect(h.putDayBack).toHaveBeenLastCalledWith('2026-10-05', h.week.days[1]);
        expect(showNotification.mock.calls.at(-1)[0]).toBe('Legs is back the way it was');
        await drawn();

        h.putDayBack.mockResolvedValueOnce(false);
        await planPutDayBack(1);
        expect(showNotification.mock.calls.at(-1)[0]).toBe('Legs was changed again since, so it stays');
        h.week = null;
    });

    it('all of them go back at once, the last one first', async () => {
        gear();
        const day = (what) => ({ templateId: 'legs', templateName: 'Legs', date: '2026-10-07', state: 'done', why: 'you agreed with your coach', what, gone: [] });
        h.week = { week: '2026-10-05', changes: [{ kind: 'swap', state: 'done', templateId: 'push', templateName: 'Push', index: 1, from: 'Pec Deck', to: 'Cable Fly', why: 'x' }], days: [day('First'), day('Second')] };
        h.putDayBack.mockClear();
        await renderBlockPage();
        await drawn();
        expect(document.getElementById('plan-stays-sheet').textContent).toContain('Put them all back');
        await planPutBack();
        expect(h.putDayBack.mock.calls.map(([, d]) => d.what)).toEqual(['Second', 'First']);
        expect(showNotification.mock.calls.at(-1)[0]).toBe('All back the way it was');
        await drawn();

        h.undoWeekChange.mockResolvedValue({ undone: 0, left: 1 });
        await planPutBack();
        expect(showNotification.mock.calls.at(-1)[0]).toBe('Some were changed again since, so those stay');
        h.undoWeekChange.mockResolvedValue({ undone: 1, left: 0 });
        h.week = null;
    });
});

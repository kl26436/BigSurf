// A week someone puts together themselves: what a change does, what the page
// and Home say, and who it's for.

import { describe, it, expect, afterEach } from 'vitest';
import { areasOf, countSet, dayNames, daysOf, missedDay, nameFor, openDays, placedLine, weekLine, weekOf, weekTip, withDay, withDays } from '../../js/core/features/own-week.js';
import { currentWeekPlan, isOwnWeek, reflowWeek, satisfiedDays } from '../../js/core/features/week-plan.js';
import { dayAhead } from '../../js/core/features/home-day.js';
import { buildWeekStrip } from '../../js/core/features/home-model.js';
import { workoutsList } from '../../js/core/features/workouts-list.js';
import { AppState } from '../../js/core/utils/app-state.js';

const row = (name, bodyPart, sets = 3) => ({ name, bodyPart, sets, reps: 10 });
const push = { id: 'push', name: 'Push', exercises: [row('Barbell Bench Press', 'Chest', 4), row('Incline Dumbbell Press', 'Chest')] };
const pull = { id: 'pull', name: 'Pull', exercises: [row('Lat Pulldown', 'Back', 4), row('Seated Cable Row', 'Back')] };
const legs = { id: 'legs', name: 'Legs', exercises: [row('Leg Press', 'Legs', 4)] };
const all = [push, pull, legs];
const week = (days, restDays = []) => weekOf({ days, restDays }, all);
const did = (date, id) => ({ id: `w-${date}`, date, templateId: id, workoutType: id, completedAt: `${date}T18:00:00Z`, exercises: {} });
// 2026-12-28 is a Monday.
const at = (date) => new Date(`${date}T12:00:00`);

describe('the week', () => {
    it('leaves a day open when its workout is gone or archived', () => {
        const w = weekOf({ days: { mon: 'push', tue: 'gone', wed: 'pull' }, restDays: ['sun'] }, [push, { ...pull, archived: true }]);
        expect(w.days).toMatchObject({ mon: 'push', tue: null, wed: null, sun: null });
        expect(w.restDays).toEqual(['sun']);
    });

    it('starts from the days picked on workouts, only when there never was a week', () => {
        const meant = [{ ...push, suggestedDays: ['monday', 'friday'] }];
        expect(daysOf(weekOf(null, meant), 'push')).toEqual(['mon', 'fri']);
        expect(countSet(weekOf({ days: {}, restDays: [] }, meant))).toBe(0);
    });

    it('sets, clears and rests a day without touching the others', () => {
        const a = withDay(week({ mon: 'push' }, ['sun']), 'wed', 'pull');
        expect(a.days).toMatchObject({ mon: 'push', wed: 'pull' });
        const b = withDay(a, 'wed', 'rest');
        expect([b.days.wed, b.restDays]).toEqual([null, ['wed', 'sun']]);
        const c = withDay(b, 'sun', 'legs');
        expect([c.days.sun, c.restDays]).toEqual(['legs', ['wed']]);
        expect(withDay(c, 'sun', null).days.sun).toBeNull();
    });

    it('puts a workout on exactly the days picked', () => {
        const w = withDays(week({ mon: 'push', tue: 'pull', fri: 'push' }), 'push', ['tue', 'fri']);
        expect(w.days).toMatchObject({ mon: null, tue: 'push', fri: 'push' });
    });

    it('says it in words', () => {
        expect(dayNames(['mon', 'wed', 'fri'])).toBe('Monday, Wednesday and Friday');
        expect(weekLine(week({}))).toBe('Nothing set yet');
        expect(weekLine(week({ mon: 'push' }, ['sun']))).toBe('1 day set, 5 open');
        expect(openDays(week({ mon: 'push' }, ['sun']))).not.toContain('sun');
        expect(placedLine(week({}), 'mon', 'push', all)).toBe('Push, every Monday');
        expect(placedLine(week({ mon: 'pull' }), 'mon', 'push', all)).toBe('Monday was Pull. Now it’s Push.');
    });
});

describe('names and the one tip', () => {
    it('names a workout by what it trains, never twice the same', () => {
        expect(areasOf(push.exercises)[0]).toBe('Chest');
        expect(nameFor(push.exercises)).toBe('Chest');
        expect(nameFor(push.exercises, [], ['chest', 'Chest 2'])).toBe('Chest with Barbell Bench Press');
        expect(nameFor([...push.exercises, ...pull.exercises])).toBe('Chest and back');
        expect(nameFor([])).toBe('My workout');
    });

    it('waits for two days, then says what is missing and where it fits', () => {
        expect(weekTip(week({ mon: 'push' }), all)).toBeNull();
        expect(weekTip(week({ mon: 'push', tue: 'pull' }), all)).toEqual({ text: 'No legs yet. Wednesday is open.', day: 'wed', part: 'Legs' });
    });

    it('says when the same part leads two days running', () => {
        const t = weekTip(week({ mon: 'push', tue: 'push', thu: 'pull', sat: 'legs' }), all);
        expect(t.text).toBe('Chest leads on both Monday and Tuesday. A day between gives it time to recover.');
        expect(t.day).toBeNull();
        expect(weekTip(week({ mon: 'push', wed: 'pull', fri: 'legs' }), all)).toBeNull();
    });
});

describe('whose week it is', () => {
    afterEach(() => { AppState._weekPlan = undefined; AppState._activeProgram = undefined; });

    it('is not theirs in order, with weeks running, with the app’s workouts, or before looking', () => {
        const days = { days: { mon: 'push' } };
        expect(isOwnWeek(days, null, all)).toBe(true);
        expect(isOwnWeek(null, null, all)).toBe(true);
        expect(isOwnWeek(days, undefined, all)).toBe(false);
        expect(isOwnWeek(days, { id: 'p' }, all)).toBe(false);
        expect(isOwnWeek({ mode: 'order', order: ['push', 'rest'] }, null, all)).toBe(false);
        expect(isOwnWeek(days, null, [{ ...push, planOwned: true }])).toBe(false);
        expect(isOwnWeek(days, null, [push, { ...pull, planOwned: true }])).toBe(true);
    });

    it('marks it on reading, never on the saved record', () => {
        AppState._weekPlan = { days: { mon: 'push' }, restDays: [] };
        AppState._activeProgram = null;
        const read = () => currentWeekPlan({ workouts: [], templates: all, today: '2026-12-28' });
        expect(read().byHand).toBe(true);
        expect(AppState._weekPlan.byHand).toBeUndefined();
        AppState._activeProgram = { id: 'p' };
        expect(read()).toBe(AppState._weekPlan);
    });
});

describe('a missed day', () => {
    const plan = { days: { mon: 'push', wed: 'pull' }, restDays: ['sun'], updatedAt: '2026-12-20T12:00:00Z' };

    it('stays put in their own week, and still moves in a plan the app runs', () => {
        const none = new Set();
        expect(reflowWeek({ ...plan, byHand: true }, none, at('2026-12-29')).effective.tue).toBeNull();
        expect(reflowWeek(plan, none, at('2026-12-29')).effective.tue).toBe('push');
    });

    it('is offered, but not for a day before the week was made', () => {
        expect(missedDay(plan, new Set(), at('2026-12-29'))).toEqual({ day: 'Monday', templateId: 'push' });
        expect(missedDay(plan, new Set(['mon']), at('2026-12-29'))).toBeNull();
        expect(missedDay(plan, new Set(), at('2026-12-28'))).toBeNull();
        expect(missedDay({ ...plan, updatedAt: '2026-12-31T17:00:00Z' }, new Set(), at('2027-01-01'))).toBeNull();
    });

    it('done on Friday, the Monday and Friday workout is Friday’s', () => {
        expect([...satisfiedDays({ days: { mon: 'push', fri: 'push' } }, [did('2027-01-01', 'push')], all)]).toEqual(['fri']);
        expect([...satisfiedDays({ days: { mon: 'push' } }, [did('2026-12-30', 'push')], all)]).toEqual(['mon']);
    });
});

describe('Home and the Workouts page', () => {
    const plan = { days: { mon: 'push' }, restDays: ['sun'], updatedAt: '2026-12-20T12:00:00Z', byHand: true };
    const home = (today, workouts, weekPlan = plan) => dayAhead({ workouts, templates: all, weekPlan, inOrder: null, today, now: at(today) });

    it('Tuesday is open after Monday’s workout, and Monday is next', () => {
        const day = home('2026-12-29', [did('2026-12-28', 'push')]);
        expect(day).toMatchObject({ kind: 'open', missed: null, next: { template: push, when: 'Monday' } });
        const list = workoutsList({ templates: all, workouts: [did('2026-12-28', 'push')], weekPlan: plan, today: '2026-12-29' });
        expect(list.today).toBeNull();
        expect(list.comingUp.map(x => [x.template.id, x.date])).toEqual([['push', '2027-01-04']]);
    });

    it('an open or a rest day offers the one that was missed', () => {
        expect(home('2026-12-29', []).missed).toEqual({ template: push, day: 'Monday' });
        expect(home('2027-01-03', [])).toMatchObject({ kind: 'rest', missed: { day: 'Monday' } });
        expect(home('2026-12-29', [did('2026-12-29', 'legs')]).missed).toBeNull();
    });

    it('the bars start on Monday for their own week only', () => {
        const first = (weekPlan) => buildWeekStrip({ workouts: [], weekPlan, templates: all, today: '2026-12-30' })[0];
        expect(first(plan)).toMatchObject({ dayName: 'Monday', date: '2026-12-28', state: 'plan' });
        expect(first({ ...plan, byHand: undefined })).toMatchObject({ dayName: 'Sunday', date: '2026-12-27' });
        expect(buildWeekStrip({ workouts: [], weekPlan: plan, templates: all, today: '2027-01-03' }).at(-1)).toMatchObject({ dayName: 'Sunday', isToday: true });
    });
});

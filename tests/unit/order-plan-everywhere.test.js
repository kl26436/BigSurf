// A plan that isn't Monday to Sunday, through everything that used to read weekdays.
import { describe, it, expect } from 'vitest';
import { startOrder, weekViewOf } from '../../js/core/features/plan-days.js';
import { buildPlanTimeline, formatPlanContext } from '../../js/core/features/plan-timeline.js';
import { draftNextWave, rolledProgramDoc } from '../../js/core/features/plan-roller.js';
import { planTemplatesToArchive } from '../../js/core/features/plan-sessions.js';
import { todayCard } from '../../js/core/features/week-plan.js';
import { buildWeekStrip } from '../../js/core/features/home-model.js';
import { buildTodayContext } from '../../js/core/features/coach-context.js';
import { pickVerdictExercises } from '../../js/core/features/coach-rules.js';

const T = ['push', 'pull', 'front', 'cb', 'arms', 'back'].map(id => ({ id, name: `${id} day`, planOwned: true, exercises: [{ name: `${id} lift`, sets: 3, reps: 10 }] }));
const ORDER = ['push', 'pull', 'front', 'rest', 'cb', 'arms', 'back', 'rest'];
const START = '2026-12-07';
const TODAY = '2026-12-16'; // a Wednesday, nine days in
const raw = startOrder(ORDER, { today: START, nowIso: `${START}T05:00:00Z` });
const did = (id, date) => ({ id: `${id}${date}`, templateId: id, workoutType: `${id} day`, date, completedAt: `${date}T18:00:00Z`, exercises: {}, exerciseNames: {} });
const workouts = [did('push', '2026-12-07'), did('pull', '2026-12-08'), did('front', '2026-12-09'), did('cb', '2026-12-11'), did('arms', '2026-12-13'), did('back', '2026-12-14')];
const weekPlan = weekViewOf(raw, { workouts, templates: T, today: TODAY });
const program = { id: 'p', name: 'Plan', startDate: START, weeks: 4, weekTargets: [], split: {}, order: ORDER, active: true, state: 'active' };
const plan = { name: 'Plan', cadence: { buildWeeks: 3, lighterWeek: true } };

describe('an eight-day order', () => {
    it('Home: after the rest day, Push comes round again, on a Wednesday', () => {
        expect(todayCard(weekPlan, new Set(), new Date(`${TODAY}T12:00:00`))).toEqual({ kind: 'workout', templateId: 'push' });
    });
    it('the week strip shows what’s coming by date, also on a Sunday when the strip is already next week', () => {
        const states = (today) => buildWeekStrip({ workouts, templates: T, today, weekPlan: weekViewOf(raw, { workouts, templates: T, today }) }).map(d => d.state).join(' ');
        expect(states(TODAY)).toBe('done done rest today plan plan rest');
        // Sunday the 20th, last trained the 14th: push today, then pull, front, rest, chest and back, arms, back.
        expect(states('2026-12-20')).toBe('today plan plan rest plan plan plan');
    });
    it('the Plan page: past days are what was done, later days follow the order across weeks, nothing is missed', () => {
        const t = buildPlanTimeline({ plan, weekPlan, programs: [program], templates: T, workouts, today: TODAY });
        const cells = t.weeks.flatMap(w => w.days);
        expect(cells.filter(c => c.status === 'missed')).toEqual([]);
        expect(cells.filter(c => c.status === 'done').map(c => c.date)).toEqual(workouts.map(w => w.date));
        const next = cells.filter(c => c.date >= TODAY).slice(0, 7).map(c => `${c.date.slice(8)} ${c.templateId}`);
        expect(next).toEqual(['16 push', '17 pull', '18 front', '20 cb', '21 arms', '22 back', '24 push']);
        // Past the last set-up week it keeps going, still in order.
        const later = t.weeks.filter(w => w.projected).flatMap(w => w.days).map(c => c.templateId);
        expect(later.length).toBeGreaterThan(20);
        const all = cells.filter(c => c.date >= TODAY).map(c => c.templateId);
        const ids = ORDER.filter(x => x !== 'rest');
        all.forEach((id, i) => expect(id).toBe(ids[i % 6]));
    });
    it('the Sunday job rolls the order on, not this week’s days', () => {
        const d = draftNextWave({ plan, weekPlan, programs: [program], templates: T, workouts, today: '2027-01-03', start: '2027-01-04' });
        expect(d).toMatchObject({ order: ORDER, split: {} });
        expect(rolledProgramDoc(d, { id: 'x', nowIso: 'n' }).order).toEqual(ORDER);
    });
    it('no workout of the order is archived, even one that doesn’t come up this week', () => {
        expect(planTemplatesToArchive({ templates: [...T, { id: 'old', planOwned: true }], weekPlan, programs: [program], today: TODAY })).toEqual(['old']);
    });
    it('the coach is told what today is and that the plan isn’t tied to weekdays', () => {
        expect(buildTodayContext({ today: TODAY, weekPlan, templates: T, workouts })).toMatch(/planned: push day/);
        expect(formatPlanContext({ plan, weekPlan, templates: T, today: TODAY })).toMatch(/next in line, not tied to weekdays\. 8 days, then repeat: 1 push day/);
        expect(pickVerdictExercises({ templates: T, weekPlan, today: TODAY, workouts })[0]).toMatchObject({ name: 'push lift', today: true });
    });
});

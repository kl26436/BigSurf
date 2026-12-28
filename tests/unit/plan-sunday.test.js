// The Sunday exercise changes, run through the real server modules.
import { describe, it, expect } from 'vitest';
import { loadPlanData } from '../../functions/plan-roll.js';
import { freshenPlanForUser } from '../../functions/plan-freshen.js';
import { undoChanges } from '../../js/core/features/exercise-clock.js';
import { SUN, NOW, NAMES, push, logs, user, names } from '../fixtures/plan-user.js';

const freshen = async (u) => freshenPlanForUser(u.ref, await loadPlanData(u.ref, { today: SUN }), { today: SUN, nowIso: NOW });

describe('Sunday changes', () => {
    it('writes the changes, the record and the sync mark, once', async () => {
        const u = user();
        expect(await freshen(u)).toMatchObject({ status: 'ok', changes: 2 });
        expect(names(u)[0]).toBe(NAMES[0]);
        expect(names(u).filter(n => !NAMES.includes(n))).toHaveLength(2);
        const rec = u.get('planChanges', '2027-01-11');
        expect(rec.changes.every(c => c.state === 'done' && c.why)).toBe(true);
        expect(u.get('meta', 'sync').serverWriteBy).toBe('plan-freshen');
        const after = names(u);
        expect(await freshen(u)).toMatchObject({ status: 'already_done' });
        expect(names(u)).toEqual(after);
    });
    it('undo puts back exactly what was there, but not over a later edit', async () => {
        const u = user(); await freshen(u);
        const rec = u.get('planChanges', '2027-01-11');
        const now = u.get('workoutTemplates', 'push').exercises;
        expect(undoChanges(now, rec.before[0].exercises, rec.changes)).toEqual(push.exercises);
        const edited = now.map((r, i) => (i === rec.changes[0].index ? { name: 'Mine' } : r));
        expect(undoChanges(edited, rec.before[0].exercises, rec.changes)[rec.changes[0].index].name).toBe('Mine');
    });
    it('"Ask me first" records them and changes nothing', async () => {
        const u = user({ plan: { rotationPolicy: 'ask' } });
        expect(await freshen(u)).toMatchObject({ changes: 0, waiting: 2 });
        expect(names(u)).toEqual(NAMES);
        expect(u.get('planChanges', '2027-01-11').changes.every(c => c.state === 'waiting')).toBe(true);
    });
    const lighter = { p: { active: true, state: 'active', startDate: '2026-12-21', weeks: 4, weekTargets: [{ week: 4, label: 'Lighter week', weightPct: -35, setDelta: -1 }] } };
    it.each([
        ['a lighter week', { programs: lighter }],
        ['away for two weeks', { workouts: logs(16) }],
        ['a trip', { events: { e: { kind: 'travel', date: '2027-01-11', endDate: '2027-01-16' } } }],
        ['new to lifting', { plan: { noChangesBefore: '2027-02-15' } }],
        ['paused', { plan: { paused: true } }],
    ])('leaves the plan alone: %s', async (_, o) => {
        const u = user(o); expect((await freshen(u)).status).toBe('nothing_due'); expect(names(u)).toEqual(NAMES);
    });
    it('what they asked for happens anyway, even under "Ask me first"', async () => {
        const template = { ...push, exercises: push.exercises.map((r, i) => (i === 3 ? { ...r, change: 'asked' } : r)) };
        const u = user({ template, programs: lighter, plan: { rotationPolicy: 'ask' } });
        expect(await freshen(u)).toMatchObject({ changes: 1 });
        expect(names(u)[3]).not.toBe('Cable Lateral Raise');
        expect(u.get('workoutTemplates', 'push').exercises[3].change).toBeUndefined();
    });
    it.each([['with a plan', {}], ['with only a week of workouts', { plan: null }]])('an exercise that hurt is never brought in: %s', async (_, o) => {
        const came = (u) => (u.get('planChanges', '2027-01-11')?.changes || []).map(c => c.to);
        const first = user(o);
        await freshen(first);
        const u = user(o);
        await u.ref.collection('plan').doc('notes').set({ avoid: { names: came(first) }, hurts: [] });
        await freshen(u);
        expect(came(first).length).toBeGreaterThan(0);
        for (const n of came(first)) expect(came(u)).not.toContain(n);
    });
    it('the notes reach the plan under the names the rules read', async () => {
        const u = user();
        await u.ref.collection('plan').doc('notes').set({ avoid: { names: ['Dip'] }, hurts: [{ name: 'Dip', score: 7, date: SUN }] });
        const data = await loadPlanData(u.ref, { today: SUN });
        expect(data.plan.avoid.names).toContain('Dip');
        expect(data.plan.hurts).toHaveLength(1);
    });
});

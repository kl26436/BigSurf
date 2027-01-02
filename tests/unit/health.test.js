import { describe, expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { healthFixes, healthTimes, heartLine, savedLine, weighInsToSave } from '../../js/core/features/health.js';
import { HEALTH, goalsWithoutHealth, withoutHealth } from '../../js/core/features/body-stats.js';

const iso = (min) => new Date(Date.UTC(2027, 0, 5, 12, min)).toISOString();
const at = (min) => Date.parse(iso(min));
const workout = (over = {}) => ({ workoutId: 'w1', startedAt: iso(0), completedAt: iso(60), health: 'on', exercises: { exercise_0: { sets: [{ completed: true, doneAt: iso(50) }] } }, ...over });
const inHealth = (over = {}) => ({ id: 'w1', version: 1, startsAt: at(0), endsAt: at(60), ...over });
const now = at(70);

describe('when a workout was', () => {
    it('runs from Start to Finish', () => expect(healthTimes(workout())).toEqual({ startsAt: at(0), endsAt: at(60) }));
    it('stops shortly after the last set when Finish was forgotten', () => {
        expect(healthTimes(workout({ completedAt: iso(300) }))).toEqual({ startsAt: at(0), endsAt: at(52) });
    });
    it('cannot be said for one typed in afterwards, cancelled or still open', () => {
        for (const over of [{ isManual: true }, { cancelledAt: iso(9) }, { completedAt: null }]) expect(healthTimes(workout(over))).toBeNull();
    });
});

describe('making Health match the history', () => {
    it('leaves a matching one alone', () => {
        expect(healthFixes([inHealth()], [workout({ health: 'saved' })], { now })).toEqual({ missing: [], replace: [], save: [], confirm: [] });
    });
    it('reports a deleted one, never the running one', () => {
        expect(healthFixes([inHealth()], [], { now }).missing).toEqual(['w1']);
        expect(healthFixes([inHealth()], [], { now, running: 'w1' }).missing).toEqual([]);
    });
    it('replaces one whose times changed, with a higher version', () => {
        const { replace } = healthFixes([inHealth({ version: 2 })], [workout({ health: 'saved', startedAt: iso(10) })], { now });
        expect(replace).toEqual([{ id: 'w1', version: 3, startsAt: at(10), endsAt: at(60) }]);
    });
    it('saves one that never arrived, but not one they deleted in Health', () => {
        expect(healthFixes([], [workout()], { now }).save).toHaveLength(1);
        for (const health of ['saved', 'other', undefined]) expect(healthFixes([], [workout({ health })], { now }).save).toEqual([]);
    });
});

describe('weigh-ins', () => {
    const noon = new Date(2027, 0, 5, 12).getTime();
    const samples = [{ id: 'A', at: noon, kg: 80, from: 'Scale' }, { id: 'B', at: noon + 3600e3, kg: 81, from: 'Scale' }, { id: 'C', at: noon + 7200e3, kg: 82, from: 'Withings' }];
    it('keeps the last of the day, and skips what Withings brings itself', () => {
        const [only, ...rest] = weighInsToSave(samples, { unit: 'kg', withings: true });
        expect(rest).toEqual([]);
        expect(only).toMatchObject({ id: 'health_B', doc: { date: '2027-01-05', weight: 81, unit: 'kg', source: HEALTH } });
    });
    it('takes Withings weigh-ins when Withings is not connected', () => {
        expect(weighInsToSave(samples, { unit: 'lbs', withings: false })[0]).toMatchObject({ id: 'health_C', doc: { weight: 180.8, unit: 'lbs' } });
    });
});

describe('what the coach may see', () => {
    it('leaves out weigh-ins and starting points from Health, on the server too', () => {
        const server = createRequire(import.meta.url)('../../functions/body-stats.js');
        for (const m of [{ goalsWithoutHealth, withoutHealth }, server]) {
            expect(m.withoutHealth([{ weight: 1, source: HEALTH }, { weight: 2, source: 'manual' }, { weight: 3 }]).map((x) => x.weight)).toEqual([2, 3]);
            expect(m.goalsWithoutHealth([{ id: 'a', baseline: { value: 1 }, baselineFrom: HEALTH }, { id: 'b', baseline: { value: 2 } }]).map((g) => g.baseline)).toEqual([null, { value: 2 }]);
        }
    });
});

describe('the words', () => {
    it('shows what was measured', () => {
        expect(heartLine({ calories: 300 })).toBe('300 calories');
        expect(heartLine({})).toBe('');
        expect(heartLine({ average: 118, highest: 156, calories: 312 })).toBe('Heart rate 118, highest 156 · 312 calories');
    });
    it('never says saved when it was not', () => expect([savedLine({ saved: true }), savedLine({ other: true }), savedLine({})]).toEqual(['Saved to Apple Health', 'Already in Apple Health from another app', 'Not in Apple Health yet. Big Surf will try again.']));
});

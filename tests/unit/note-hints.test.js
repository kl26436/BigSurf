// What a note asks for next time: only what can't be misread.
import { describe, it, expect } from 'vitest';
import { settingsIn, stackIn, startAt, startWeightIn, withSettings } from '../../js/core/features/note-hints.js';
import { fullStackLine, fullStackTarget, pinPlate, stackOf, stepOnStack, withPinned } from '../../js/core/features/stack-max.js';

const conv = (w, from, to) => (from === to ? w : to === 'kg' ? Math.round(w / 2.2046 * 10) / 10 : Math.round(w * 2.2046 * 10) / 10);

describe('the weight to start at', () => {
    it.each([
        ['Next time start at 62', 62, null], ['Start 45 next time', 45, null], ['Start at 30 then go to 40', 30, null],
        ['Start 30kg next time', 30, 'kg'], ['Go to 180 next time', 180, null], ['Try 110 next time', 110, null], ['start at 72.5 lbs', 72.5, 'lbs'],
    ])('%s', (note, weight, unit) => expect(startWeightIn(note)).toEqual({ weight, unit }));
    it.each(['', 'Was starting at 70', 'Started 45 and it felt light', '95lb starting resistance', 'Start 10 reps lower', 'Start 2 sets earlier', 'Start at 40/45', 'Start at 40 or 50', 'Shoulder hurt', 'I was doing 90 and starting at 75'])('nothing in "%s"', (note) => expect(startWeightIn(note)).toBe(null));
});

describe('how the machine is set', () => {
    it('reads seat and pad', () => expect(settingsIn('Next time start at 62. Seat 3, pad at 2')).toEqual([{ label: 'Seat', value: '3' }, { label: 'Pad', value: '2' }]));
    it('keeps "Settings:" as it was written', () => expect(settingsIn('Settings: 5 and out')).toEqual([{ label: 'Settings', value: '5 and out' }]));
    it('a weight is not a setting', () => expect(settingsIn('pin 120 lb, seat felt low')).toEqual([]));
    it('changes the one it names and keeps the rest', () => {
        expect(withSettings([{ label: 'Seat', value: '4' }, { label: 'Grip', value: 'wide' }], [{ label: 'Seat', value: '3' }])).toEqual([{ label: 'Seat', value: '3' }, { label: 'Grip', value: 'wide' }]);
        expect(withSettings([{ label: 'Seat', value: '3' }], [{ label: 'Seat', value: '3' }])).toBe(null);
    });
});

describe('today\'s rows', () => {
    const row = (weight, more = {}) => ({ weight, reps: 10, completed: false, originalUnit: 'lbs', ...more });
    it('start there and keep their climb', () => expect(startAt([row(70), row(80), row(90)], 75, 'lbs', conv).map(s => s.weight)).toEqual([75, 85, 95]));
    it('a logged row and a warmup stay', () => expect(startAt([row(40, { type: 'warmup' }), row(70, { completed: true }), row(80)], 62, 'lbs', conv).map(s => s.weight)).toEqual([40, 70, 62]));
    it('drop our own arrow', () => expect(startAt([row(85, { _suggested: true })], 62, 'lbs', conv)[0]._suggested).toBeUndefined());
});

describe('the top of the stack', () => {
    const eq = (from, over = {}) => ({ stackMax: { weight: 250, unit: 'lbs', from }, ...over });
    it('a note about the machine, not about them', () => {
        expect(stackIn('210 is max for the machine')).toEqual({ weight: 210, unit: null });
        expect(stackIn('The machine maxes out at 120kg')).toEqual({ weight: 120, unit: 'kg' });
        expect(stackIn('300 was max, could not finish')).toBe(null);
    });
    it('only a pin machine has one', () => { expect(stackOf(eq('you'), 'lbs')).toBe(250); expect(stackOf(eq('you', { baseWeight: 20 }), 'lbs')).toBe(null); });
    it('full, nearly full, and above it', () => {
        expect(stepOnStack(250, 250, 10)).toEqual({ full: true, inc: 10 });
        expect(stepOnStack(245, 250, 10)).toEqual({ full: false, inc: 5 });
        expect(stepOnStack(260, 250, 10)).toEqual({ full: false, inc: 10 });
        expect(stepOnStack(200, null, 10)).toEqual({ full: false, inc: 10 });
    });
    it('asks for more reps or a plate', () => {
        const t = fullStackTarget({ topWeight: 250, topReps: 10 }, 10);
        expect(t).toMatchObject({ weight: 250, reps: 12, bumped: false });
        expect(fullStackLine(t)).toBe('That’s the whole stack. Go for 12 reps, or pin a plate on');
    });
    it('pins a plate on, changes it, takes it off', () => {
        const rows = [{ weight: 250, reps: 10, originalUnit: 'lbs', completed: true }, { weight: 250, reps: 10, originalUnit: 'lbs' }, { weight: 200, reps: 10, originalUnit: 'lbs' }];
        const on = pinPlate(rows, 250, 10, 'lbs');
        expect(on.map(s => s.weight)).toEqual([250, 260, 200]);
        expect(pinPlate(on, 250, 25, 'lbs')[1].weight).toBe(275);
        expect(pinPlate(on, 250, 0, 'lbs')[1]).toEqual(rows[1]);
    });
    it('shows a pinned plate only on a stack they told us', () => { expect(withPinned(260, eq('you'), 'lbs')).toBe('250 + 10'); expect(withPinned(260, eq('maker'), 'lbs')).toBe('260'); });
});

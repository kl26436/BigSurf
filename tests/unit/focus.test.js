import { describe, it, expect } from 'vitest';
import { focusSets, focusOn, newFocus, weeksLeft, focusPreview, focusChoices } from '../../js/core/features/focus.js';

describe('focus', () => {
    const rows = [{ name: 'Seated Chest Press', sets: 4 }, { name: 'Cable Lateral Raise', sets: 3 }, { name: 'Triceps Pushdown', sets: 3 }, { name: 'Pec Deck', sets: 3 }];
    it('one more set for the muscle, one fewer at the end, same length', () => {
        const c = focusSets(rows, ['shoulders'], { mains: ['Seated Chest Press'] });
        expect(c).toEqual({ 1: 1, 3: -1 });
        expect(Object.values(c).reduce((a, b) => a + b, 0)).toBe(0);
    });
    it('nothing to add on a day without the muscle, and off in a lighter week or once it ends', () => {
        expect(focusSets(rows, ['calves'])).toEqual({});
        const f = { muscles: ['shoulders'], from: '2026-12-01', until: '2027-01-12' };
        expect(focusOn(f, '2026-12-27')).toBe(true);
        expect(focusOn(f, '2026-12-27', { light: true })).toBe(false);
        expect(focusOn(f, '2027-01-12')).toBe(false);
    });
    it('at most two extra sets, never past five, and never one it can’t take back somewhere', () => {
        const arms = ['Barbell Curl', 'Hammer Curl', 'Cable Curl'].map(name => ({ name, sets: 3 }));
        const rest = ['Triceps Pushdown', 'Pec Deck', 'Seated Chest Press'].map(name => ({ name, sets: 3 }));
        expect(Object.values(focusSets([...arms, ...rest], ['biceps'])).filter(d => d > 0)).toHaveLength(2);
        expect(focusSets(arms, ['biceps'])).toEqual({});
        expect(focusSets([{ name: 'Barbell Curl', sets: 5 }, ...rest], ['biceps'])).toEqual({});
        expect(focusSets([arms[0], { name: 'Pec Deck', sets: 2 }], ['biceps'])).toEqual({});
        expect(focusSets([arms[0], rest[1]], ['biceps'], { full: () => true })).toEqual({});
    });
    it('main lifts keep their sets', () => {
        expect(focusSets([{ name: 'Barbell Curl', sets: 3 }, { name: 'Seated Chest Press', sets: 4 }], ['biceps'], { mains: ['Seated Chest Press'] })).toEqual({});
    });
    it('six weeks, counted down', () => {
        const f = newFocus(['shoulders', 'biceps', 'calves'], '2027-01-04');
        expect(f).toEqual({ muscles: ['shoulders', 'biceps'], from: '2027-01-04', until: '2027-02-15' });
        expect(weeksLeft(f, '2027-01-04')).toBe(6);
        expect(weeksLeft(f, '2027-02-14')).toBe(1);
    });
    it('shows what each workout would do, and only offers muscles it can help', () => {
        const plan = [{ id: 'p', name: 'Push', exercises: rows }, { id: 'l', name: 'Legs', exercises: [{ name: 'Leg Press', sets: 4 }] }];
        expect(focusPreview(plan, ['shoulders'])).toEqual([{ id: 'p', name: 'Push', more: ['Cable Lateral Raise'], fewer: ['Pec Deck'] }]);
        expect(focusChoices(plan)).toContain('shoulders');
        expect(focusChoices(plan)).not.toContain('calves');
    });
});

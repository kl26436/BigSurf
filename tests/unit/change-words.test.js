import { describe, it, expect } from 'vitest';
import { groupSlots, newSinceLast, varietyLine, changeTitle, sentence } from '../../js/core/features/change-words.js';

const today = '2027-01-13';
const slot = (name, over = {}) => ({ templateId: 'push', templateName: 'Push', index: 1, name, main: false, code: 'early', due: false, stay: false, row: { name }, ...over, age: { weeks: 3, visits: 3, gain: 0, stuckVisits: 0, skipped: 0, ...(over.age || {}) } });
const lines = (list) => list.map(r => `${r.name}: ${r.line}`);

describe('what stays, what changes', () => {
    it('each exercise lands in one list with its reason', () => {
        const slots = [
            slot('Bench Press', { main: true, code: 'steady', age: { weeks: 7, visits: 7, gain: 8 } }),
            slot('Bench Press', { main: true, templateId: 'upper', code: 'steady' }), // same lift, other day
            slot('Cable Fly', { code: 'stuck', due: true, age: { stuckVisits: 4 } }),
            slot('Face Pull', { code: 'skipped', due: true, age: { skipped: 3 } }),
            slot('Dips', { code: 'kept', row: { name: 'Dips', keep: true } }),
            slot('Curl', { code: 'kept', row: { name: 'Curl', holdUntil: '2027-02-20' } }),
            slot('Leg Curl', { code: 'improving', age: { weeks: 6, gain: 5 } }),
            slot('Calf Raise', { code: 'asked', due: true }),
            slot('Crunch', { age: { weeks: 1, visits: 1 } }),
        ];
        const g = groupSlots({ slots, changes: [{ templateId: 'push', index: 1 }], variety: 'some', today });
        expect(lines(g.staying)).toEqual(['Bench Press: Up 8% in 7 weeks', 'Dips: You asked to keep it', 'Curl: Staying until Feb 20, because you put it back']);
        expect(lines(g.soon)).toEqual(['Cable Fly: Hasn’t gone up in 4 visits', 'Face Pull: Skipped 3 times running', 'Calf Raise: Changes on Sunday, because you asked']);
        expect(lines(g.improving)).toEqual(['Leg Curl: Up 5% in 6 weeks']);
        expect(lines(g.rest)).toEqual(['Crunch: 1 week']);
    });

    it('the line under the choice matches it', () => {
        expect(varietyLine('steady')).not.toBe(varietyLine('some'));
        expect(varietyLine('lots')).toContain('take turns');
        expect(varietyLine('nonsense')).toBe(varietyLine('some'));
    });

    it('says a change plainly, also when only the machine is different', () => {
        expect(changeTitle({ kind: 'swap', from: 'Row', to: 'Row', equipment: 'Panatta Row' })).toBe('Row, now on Panatta Row');
        expect(changeTitle({ kind: 'turns', from: 'Row', to: 'Pulldown' })).toBe('Row and Pulldown take turns');
        expect(sentence('')).toBe('');
        expect(sentence('it hadn’t gone up')).toBe('It hadn’t gone up.');
    });
});

describe('new since last time', () => {
    const row = { name: 'Cable Fly', rotatedFrom: 'Pec Deck', rotatedAt: '2027-01-11', rotatedWhy: 'you’ve done it for 9 weeks' };
    const t = { id: 'push', name: 'Push', exercises: [{ name: 'Bench Press' }, row] };
    const did = (date, name) => ({ date, completedAt: `${date}T18:00:00Z`, templateId: 'push', exercises: { exercise_0: { name } } });

    it('shows until it has been done once', () => {
        expect(newSinceLast(t, [did('2027-01-08', 'Pec Deck')], today)).toEqual([{ to: 'Cable Fly', title: 'Cable Fly, in for Pec Deck', why: 'You’ve done it for 9 weeks.' }]);
        expect(newSinceLast(t, [did('2027-01-12', 'Cable Fly')], today)).toEqual([]);
    });

    it('put back, or weeks old, there’s nothing to say', () => {
        expect(newSinceLast({ ...t, exercises: [{ name: 'Pec Deck' }] }, [], today)).toEqual([]);
        expect(newSinceLast(t, [did('2027-01-08', 'Pec Deck')], '2027-03-01')).toEqual([]);
        expect(newSinceLast(null, null, today)).toEqual([]);
    });
});

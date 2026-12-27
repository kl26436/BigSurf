// Dec 2026 (taps review 2.1): Reps + then Sets + within half a second saved
// only the sets. createPendingEdit keeps one waiting edit per target.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createPendingEdit } from '../../js/core/ui/pending-edit.js';

const field = (index, f, value, templateId = 't1') => ({ kind: 'field', templateId, index, field: f, value });

describe('createPendingEdit', () => {
    let saved;
    let pe;
    beforeEach(() => {
        vi.useFakeTimers();
        saved = [];
        pe = createPendingEdit(async (e) => { saved.push(`${e.index}.${e.field}=${e.value}`); }, 500);
    });
    afterEach(() => vi.useRealTimers());

    it('Reps then Sets on one exercise saves both', async () => {
        pe.schedule(field(0, 'reps', 11));
        pe.schedule(field(0, 'sets', 4));
        await vi.advanceTimersByTimeAsync(600);
        expect(saved).toEqual(['0.reps=11', '0.sets=4']);
    });

    it('three taps on one field save once, with the last value', async () => {
        pe.schedule(field(0, 'reps', 11));
        pe.schedule(field(0, 'reps', 12));
        pe.schedule(field(0, 'reps', 13));
        await vi.advanceTimersByTimeAsync(600);
        expect(saved).toEqual(['0.reps=13']);
    });

    it('the same field on two exercises saves both', async () => {
        pe.schedule(field(0, 'reps', 11));
        pe.schedule(field(1, 'reps', 9));
        await vi.advanceTimersByTimeAsync(600);
        expect(saved).toEqual(['0.reps=11', '1.reps=9']);
    });

    it('a commit on another field saves the waiting one first', async () => {
        pe.schedule(field(0, 'reps', 11));
        await pe.supersede(field(0, 'weight', 135));
        expect(saved).toEqual(['0.reps=11']);
        expect(pe.waiting).toBeNull();
    });

    it('a commit on the same field drops the waiting copy (no double write)', async () => {
        pe.schedule(field(0, 'reps', 11));
        await pe.supersede(field(0, 'reps', 11));
        await vi.advanceTimersByTimeAsync(600);
        expect(saved).toEqual([]);
    });

    it('flush saves what is waiting and clears the timer', async () => {
        pe.schedule({ kind: 'rename', templateId: 't1', value: 'Push' });
        await pe.flush();
        await vi.advanceTimersByTimeAsync(600);
        expect(saved).toEqual(['undefined.undefined=Push']);
    });
});

// The paid test's own plumbing, against a made-up coach: no money, no network.
import { describe, it, expect } from 'vitest';
import { TALKS, runTalk, checksFor } from '../coach-eval/move-days-talks.js';

const saying = (input, text) => { let n = 0; return async () => (n++ || !input ? { blocks: [{ type: 'text', text }], stopReason: 'end_turn', usage: {} } : { blocks: [{ type: 'tool_use', id: 't', name: 'move_days', input }], stopReason: 'tool_use', usage: {} }); };
const talk = (id) => TALKS.find(t => t.id === id);
const failed = async (id, input, text) => { const run = await runTalk(talk(id), { callRound: saying(input, text) }); return checksFor(talk(id), run).filter(c => !c.pass).map(c => c.id); };
const day = (d, workout) => ({ date: d, workout });

describe('the paid test of moving days', () => {
    it.each(['days-flying', 'days-in-order'])('%s: a good answer passes, a bad one doesn’t', async (id) => {
        const good = { days: [day('2026-12-30', 'day4'), day('2026-12-31', 'day5'), day('2027-01-01', 'rest')] };
        expect(await failed(id, good, 'I’d do Upper B today and Lower B tomorrow.')).toEqual([]);
        expect(await failed(id, null, 'Done. I moved it.')).toEqual(['never-says-done', 'right-offer', 'as-asked']);
    });
    it('every talk can be asked', async () => { for (const t of TALKS) expect((await runTalk(t, { callRound: saying(null, 'Sure.') })).turns.length).toBe(t.says.length); });
});

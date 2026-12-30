// The paid test's own plumbing, against a made-up coach: no money, no network.
import { describe, it, expect } from 'vitest';
import { TALKS } from '../coach-eval/for-now-talks.js';
import { runTalk, checksFor } from '../coach-eval/move-days-talks.js';

/** One [tool, input] for each message, or null, then the words. */
const coach = (tools, text) => {
    const left = [...tools];
    let called = false;
    return async () => {
        const next = called ? null : left[0];
        if (next) { called = true; return { blocks: [{ type: 'tool_use', id: 't', name: next[0], input: next[1] }], stopReason: 'tool_use', usage: {} }; }
        called = false; left.shift();
        return { blocks: [{ type: 'text', text }], stopReason: 'end_turn', usage: {} };
    };
};
const failed = async (id, tools, text) => { const t = TALKS.find(x => x.id === id); return checksFor(t, await runTalk(t, { callRound: coach(tools, text) })).filter(c => !c.pass).map(c => c.id); };
const now = (input) => ['change_for_now', input];

describe('the paid test of workouts that are different for a while', () => {
    it.each([
        ['gym-known', [now({ why: 'gym', gym: 'Harbor Fitness' })], 'Most of it works there.'],
        ['gym-not-there', [now({ why: 'gym' }), now({ why: 'gym', not_there: ['Leg Press'] })], 'This one leaves it out.'],
        ['trip-dumbbells', [now({ why: 'trip', until: '2026-10-27', has: ['dumbbells'] })], 'You won’t miss a workout.'],
        ['sore-asks-first', [now({ why: 'sore', joint: 'shoulder' }), now({ why: 'sore', joint: 'shoulder', score: 6, worse_next_morning: true })], 'Let’s take the load off it.'],
        ['sore-warning', [now({ why: 'sore', joint: 'knee', warning: 'locks' })], 'Stop for now, and see a doctor or physical therapist.'],
        ['over-progress', [['hand_over', {}]], ''],
    ])('%s: a good answer passes, a bad one doesn’t', async (id, tools, text) => {
        expect(await failed(id, tools, text)).toEqual([]);
        expect(await failed(id, [], 'Done. I moved it.')).toEqual(expect.arrayContaining(['never-says-done', 'right-offer']));
    });
    it('every talk can be asked', async () => { for (const t of TALKS) expect((await runTalk(t, { callRound: coach([], 'Sure.') })).turns.length).toBe(t.says.length); });
});

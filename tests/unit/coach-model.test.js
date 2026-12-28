// The coach's model and what it needs around it (functions/coach-prompts.js, coach-loop.js).
import { describe, it, expect } from 'vitest';
import { COACH_MODEL, coachSettings, requestHeaders, buildModeRequest } from '../../functions/coach-prompts.js';
import { runCoachToolLoop } from '../../functions/coach-loop.js';

const loop = (rounds, executors = {}) => {
    const asked = [];
    const events = [];
    const callRound = async (body) => { asked.push(JSON.parse(JSON.stringify(body))); return { usage: {}, ...rounds[asked.length - 1] }; };
    return runCoachToolLoop({ callRound, modeRequest: { model: COACH_MODEL }, messages: [{ role: 'user', content: 'hi' }], executors, send: e => events.push(e) }).then(result => ({ result, asked, events }));
};
const look = { type: 'tool_use', id: 't1', name: 'look', input: {} };
const text = (t) => ({ type: 'text', text: t });

describe('the coach’s model', () => {
    it('asks Opus 5.6 only for what it takes: no budget, no forced tool, no sampling', () => {
        const r = buildModeRequest({ isLive: false, route: { tier: 'deep' } });
        expect(r.model).toBe('claude-opus-5-6');
        expect(r.thinking).toEqual({ type: 'adaptive', display: 'updates' });
        expect(r.output_config).toEqual({ effort: 'medium' });
        expect(r.fallbacks).toBe('default');
        for (const no of ['tool_choice', 'temperature', 'top_p', 'top_k']) expect(r[no]).toBeUndefined();
    });
    it('sends the headers those settings need, and none to a model that doesn’t know them', () => {
        expect(requestHeaders('k', coachSettings('medium'))['anthropic-beta']).toBe('server-side-fallback-2026-07-01,thinking-display-updates-2026-08-18');
        const old = coachSettings('medium', 'claude-opus-4-8');
        expect(old).toEqual({ model: 'claude-opus-4-8', thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } });
        expect(requestHeaders('k', old)['anthropic-beta']).toBeUndefined();
    });
});

describe('the tool loop on it', () => {
    it('only ever adds to what was sent, empty thinking blocks included', async () => {
        const thought = { type: 'thinking', thinking: '', signature: 'abc' };
        const { asked } = await loop([{ blocks: [thought, look], stopReason: 'tool_use' }, { blocks: [text('Done')], stopReason: 'end_turn' }], { look: async () => ({ result: { a: 1 } }) });
        expect(asked[1].messages[0]).toEqual(asked[0].messages[0]);
        expect(asked[1].messages[1].content).toEqual([thought, look]);
        expect(asked[1].messages[2].content[0].content).toBe('{"a":1}');
    });
    it('tells the coach when what it wrote before a look-up never reached the screen', async () => {
        const { asked, result } = await loop([{ blocks: [{ type: 'thinking', thinking: 'Your bench is up 10 pounds.', signature: 's' }, look], stopReason: 'tool_use' }, { blocks: [text('Bench is up.')], stopReason: 'end_turn' }], { look: async () => ({ result: { a: 1 } }) });
        expect(JSON.parse(asked[1].messages[2].content[0].content).notOnTheirScreen).toMatch(/not shown/);
        expect(result.fullText).toBe('Bench is up.');
    });
    it('never leaves the answer empty when a safety check stops it, and runs nothing', async () => {
        let ran = 0;
        const { result, events } = await loop([{ blocks: [look], stopReason: 'refusal' }], { look: async () => { ran++; return {}; } });
        expect(ran).toBe(0);
        expect(result.fullText).toMatch(/can’t help with that/);
        expect(events.some(e => e.type === 'delta' && e.text === result.fullText)).toBe(true);
    });
    it('when another model took over halfway, leaves the first one’s thinking and calls out and keeps the marker', async () => {
        const marker = { type: 'fallback', from: { model: 'a' }, to: { model: 'b' } };
        const { asked } = await loop([{ blocks: [{ type: 'thinking', thinking: '', signature: 'x' }, { ...look, id: 'gone' }, text('So'), marker, look], stopReason: 'tool_use' }, { blocks: [text('ok')], stopReason: 'end_turn' }], { look: async () => ({ result: {} }) });
        expect(asked[1].messages[1].content).toEqual([text('So'), marker, look]);
        expect(asked[1].messages[2].content).toHaveLength(1);
    });
});

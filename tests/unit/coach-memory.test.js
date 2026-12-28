// Coach memory — what's kept from a chat, and what never is (functions/coach-memory.js).

import { describe, it, expect } from 'vitest';
import { mightBeLasting, buildMemoryRequest, readMemoryReply, nextFacts } from '../../functions/coach-memory.js';
import { memoryBlockFor } from '../../functions/coach-prompts.js';

const reply = (out, stop_reason = 'end_turn') => ({ stop_reason, content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(out) }] });
const said = 'Why do you keep repeating the same exercises? I don’t like high reps, we do high weight';

describe('mightBeLasting', () => {
    it('notices likes, complaints, pain, goals and schedules', () => {
        for (const s of [said, 'I hate lunges', 'im bored of leg day', 'My shoulder hurts on overhead press', 'I can only train mornings', 'Let’s keep it at 6 days', 'I want to bring up my arms', 'Isn’t this planning static?']) {
            expect(mightBeLasting(s), s).toBe(true);
        }
    });
    it('leaves the everyday questions alone', () => {
        for (const s of ['What should I do tonight?', 'What is my day by day plan', 'Yes build those', 'Swap the order', 'Weekly review', '', null]) expect(mightBeLasting(s), String(s)).toBe(false);
    });
});

describe('buildMemoryRequest', () => {
    it('sends only what they typed and the notes, and asks for a schema instead of forcing a tool', () => {
        const r = buildMemoryRequest({ said, facts: [{ id: 'f1', text: 'Trains at 6 in the morning.' }] });
        expect(r.messages).toHaveLength(1);
        expect(r.messages[0].content).toContain('[f1] Trains at 6 in the morning.');
        expect(r.output_config.format.type).toBe('json_schema');
        expect(r.tool_choice).toBeUndefined();
        expect(r.thinking).toBeUndefined();
    });
});

describe('readMemoryReply', () => {
    it('keeps a note whose quote is really there, curly quotes or not', () => {
        expect(readMemoryReply(reply({ notes: [{ note: 'Dislikes high reps and prefers heavy weight.', quote: "I don't like high reps" }], outdated: [] }), { said }).add)
            .toEqual(['Dislikes high reps and prefers heavy weight.']);
    });
    it('drops a note it made up, one it already has, and anything past two', () => {
        const notes = [
            { note: 'Has a bad left knee.', quote: 'my left knee is bad' }, { note: 'Dislikes high reps.', quote: 'like high reps' },
            { note: 'Bored of the same exercises.', quote: 'repeating the same exercises' }, { note: 'Prefers high weight.', quote: 'we do high weight' }, { note: 'Asks why.', quote: 'why do you keep' },
        ];
        expect(readMemoryReply(reply({ notes, outdated: [] }), { said, facts: [{ id: 'f1', text: 'dislikes high reps.' }] }).add).toEqual(['Bored of the same exercises.', 'Prefers high weight.']);
    });
    it('replaces an old note only alongside a new one, and only one that exists', () => {
        const facts = [{ id: 'f1', text: 'Likes high reps.' }];
        const good = [{ note: 'Dislikes high reps.', quote: 'I don’t like high reps' }];
        expect(readMemoryReply(reply({ notes: good, outdated: ['f1', 'nope'] }), { said, facts }).forget).toEqual(['f1']);
        expect(readMemoryReply(reply({ notes: [], outdated: ['f1'] }), { said, facts }).forget).toEqual([]);
    });
    it('keeps nothing from a cut-off, refused or odd reply', () => {
        const ok = { notes: [{ note: 'Dislikes high reps.', quote: 'like high reps' }], outdated: [] };
        for (const r of [reply(ok, 'max_tokens'), reply(ok, 'refusal'), reply(ok, 'schema_enforcement_failed'), { stop_reason: 'end_turn', content: [{ type: 'text', text: '{"notes":[' }] }, reply({ notes: 'no' }), null]) {
            expect(readMemoryReply(r, { said })).toEqual({ add: [], forget: [] });
        }
    });
});

describe('nextFacts and what the coach is shown', () => {
    const at = { nowIso: '2026-12-27T20:00:00.000Z' };
    it('adds at the end, drops what is outdated, and stops at 40', () => {
        const facts = Array.from({ length: 40 }, (_, i) => ({ id: `f${i}`, text: `note ${i}` }));
        expect(nextFacts(facts, { add: ['new'], forget: [] }, at)).toHaveLength(40);
        const next = nextFacts(facts, { add: ['new'], forget: ['f3'] }, at);
        expect(next.at(-1)).toMatchObject({ text: 'new', source: 'chat-auto' });
        expect(next.some(f => f.id === 'f3')).toBe(false);
    });
    it('shows the newest 30, not the oldest', () => {
        const block = memoryBlockFor(Array.from({ length: 35 }, (_, i) => ({ id: `f${i}`, text: `note ${i}.` })));
        expect(block).toContain('note 34.');
        expect(block).not.toContain('note 4.');
    });
});

// "Block" and friends never reach the screen, however the coach slips.
import { describe, it, expect } from 'vitest';
import { plainWords, plainStream } from '../../functions/coach-words.js';
import { findJargon } from '../../js/core/features/plain-language.js';

const plain = (t, said) => plainWords(t, { said }).text;

describe('the coach’s words', () => {
    it('the two answers that slipped through now read plainly', () => {
        expect(plain('Stay on it 8–14 weeks; a strength-focused block is the natural next step.')).toBe('Stay on it 8–14 weeks; a strength-focused plan is the natural next step.');
        expect(plain('natural next step is a strength-leaning block once chest and shoulders catch up.')).toBe('natural next step is a strength-leaning plan once chest and shoulders catch up.');
    });
    it.each([
        ['Your next block is lighter. This block is 8 weeks.', 'Your next plan is lighter. This plan is 8 weeks.'],
        ['**Plan on it** 8–14 weeks, then likely a push/pull/legs block.', '**Plan on it** 8–14 weeks, then likely a push/pull/legs plan.'],
        ['Then an upper/lower block, a full-body block or a PPL block.', 'Then an upper/lower plan, a full-body plan or a PPL plan.'],
        ['Then a **Push, pull and legs** block. An **Upper and lower** block works too.', 'Then a **Push, pull and legs** plan. An **Upper and lower** plan works too.'],
        ['Give this block 8 weeks. It is a 9-day block that repeats.', 'Give this plan 8 weeks. It is a 9-day plan that repeats.'],
        ['You’ve finished two blocks of push/pull/legs. The next step is a block of heavier work.', 'You’ve finished two plans of push/pull/legs. The next step is a plan of heavier work.'],
        ['Plan on 8 weeks, then a heavier block.', 'Plan on 8 weeks, then a heavier plan.'],
        ['After that, another block with more arm work is the natural next step.', 'After that, another plan with more arm work is the natural next step.'],
        ['Stay on this block. Your next block builds on it.', 'Stay on this plan. Your next plan builds on it.'],
        ['Run an 8-week block, or two 4-week blocks.', 'Run an 8-week plan, or two 4-week plans.'],
        ['Stay on a strength block, then a block of 6 weeks for size.', 'Stay on a strength plan, then a plan of 6 weeks for size.'],
        ['Training blocks like this one work. Strength block next.', 'Training plans like this one work. Strength plan next.'],
        ['An hypertrophy block suits you. Then a hypertrophy block again.', 'A size plan suits you. Then a size plan again.'],
        ['Work to a RPE of 8, near a 1RM, or an e1RM of 200.', 'Work to an effort of 8, near a one-rep max, or an estimated max of 200.'],
        ['Take a deload week, then a full deload.', 'Take a lighter week, then a full lighter week.'],
        ['**Deload week:** easy.', '**Lighter week:** easy.'],
        ['Good for hypertrophy. Hypertrophy work next.', 'Good for size. Size work next.'],
        ['Your e1RM is 240, both e1RMs are up, and your 1RM is near.', 'Your estimated max is 240, both estimated maxes are up, and your one-rep max is near.'],
        ['Stop at RPE 8. RPE 9 is too far.', 'Stop at effort 8. Effort 9 is too far.'],
        ['Your primaries stay.', 'Your main lifts stay.'],
    ])('%s', (was, now) => {
        expect(plain(was)).toBe(now);
        expect(findJargon(now)).toEqual([]);
    });
    it.each([
        'Do your calf raises with your toes on a block.', 'Put your heels on a block or a plate to squat upright.', 'Put a block under your heels.',
        'Stand on a small block', 'Use a 2-inch block for deficit work', 'Lower until your chest touches the block', 'Pull from blocks', 'Off the blocks, reset each rep',
        'Relax your legs. Blocks go under your heels.', 'Rest your arms, blocks under your hands.',
        'Squat to a block for two weeks so your knee stays happy.', 'Sit back to a block or bench for 4 weeks.', 'Raise your heels on blocks for the next few weeks.', 'Deadlift off low blocks for 3 weeks, then the floor.',
        'With a block, your squat gets deeper in a few weeks.', 'Set aside a block of time each week.', 'After a few weeks, try it without the block.', 'The next step is a lower block, with your toes up.',
        'Mental block?', 'Set aside a block of time.', 'Put this block under your heels.', 'Step onto the next block.', 'Pick the right size block.', 'Use the last block for your heels.',
        'Does this block your view?', 'Stay on the block.', 'Use a block for 2 weeks, then go without.', 'Stay on this block with both heels.',
        'Put a yoga block under your hand.', 'Block pulls from the knee.', 'These are the building blocks.', 'Don’t let it block your bar path.',
        'You finished "Strength block III" in October.', 'You finished “Strength block” in October.', 'Pick a time block that suits you.', 'A blocked lane is fine.',
    ])('leaves it alone: %s', (t) => expect(plainWords(t)).toEqual({ text: t, swapped: [] }));
    it('a word the user used themselves stays', () => {
        expect(plain('A deload week cuts this block short.', 'Should I deload?')).toBe('A deload week cuts this plan short.');
    });
    it('says what it swapped', () => {
        expect(plainWords('A strength block at an RPE of 8.').swapped).toEqual(['block', 'RPE']);
        expect(plainWords(null)).toEqual({ text: '', swapped: [] });
    });
});

describe('while the answer streams in', () => {
    const TEXT = 'Here it is.\n\n**Next:** a strength block, then "Strength block III" again. Block pulls stay.\n- A deload week at RPE 6, a yoga block, and hypertrophy blocks.\nToes on a block. This block is an hypertrophy block, and the next block goes under your heels.';
    const run = (pieces) => {
        const got = [];
        const send = plainStream(ev => got.push(ev));
        for (const p of pieces) send(typeof p === 'string' ? { type: 'delta', text: p } : p);
        send.flush();
        got.push({ type: 'done' });
        return got;
    };
    const textOf = (got) => got.filter(e => e.type === 'delta').map(e => e.text).join('');

    it('comes out the same however it’s cut up', () => {
        const want = plain(TEXT);
        expect(want).toContain('a strength plan, then "Strength block III" again. Block pulls stay.');
        for (let size = 1; size <= 40; size += 1) {
            const pieces = TEXT.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g'));
            expect(textOf(run(pieces)), `pieces of ${size}`).toBe(want);
        }
    });
    it('keeps flowing, and sends what’s waiting before a card or the end', () => {
        const got = run(['I’ll look at how you train and what your gym has, and at what hurts, ', 'then build it.', { type: 'action_card', card: 1 }, 'Here’s the strength block.']);
        expect(got[0].type).toBe('delta');
        expect(got[0].text.length).toBeLessThan(70);     // didn’t wait for the rest
        expect(textOf(got.slice(0, got.findIndex(e => e.type === 'action_card')))).toBe('I’ll look at how you train and what your gym has, and at what hurts, then build it.');
        expect(got.at(-1).type).toBe('done');
        expect(textOf(got)).toBe('I’ll look at how you train and what your gym has, and at what hurts, then build it.Here’s the strength plan.');
    });
});

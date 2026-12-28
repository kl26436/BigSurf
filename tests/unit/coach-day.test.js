// What's kept of the day's talk with the coach, and how the next screen hears it.
import { describe, it, expect } from 'vitest';
import { asTurns, dayOfTalk, dayWords, earlierRow, fromSaved, linesFor, linesOf, lookingBack, savedTalk, talkDoc, talkId } from '../../js/core/features/coach-day.js';
import { askHere, isWeekReview, needsWholeCoach, placeWords } from '../../js/core/features/coach-pick.js';

const NOW = Date.parse('2027-01-06T15:00:00Z');
const at = (mins) => new Date(NOW - mins * 60000).toISOString();
const me = (text, more = {}) => ({ who: 'me', text, at: at(5), on: 'on Home', via: 'own', ...more });
const it2 = (text, more = {}) => ({ who: 'it', text, at: at(5), on: 'on Home', via: 'own', ...more });
const offer = { lines: ['Machine Squat is out.'] };

describe('what is kept', () => {
    it('words and what became of a change, not answers that never came or the review', () => {
        const kept = savedTalk([me('Hi'), it2('That didn’t go through.', { failed: true }), it2('Your week', { review: true }), me('Swap it'), it2('Sure.', { offer, end: 'always' }), it2('', { offer, end: 'no' }), it2('Ok', { offer, end: 'today', undone: true })]);
        expect(kept.map(m => [m.text, m.did, m.changed])).toEqual([['Hi', undefined, undefined], ['Swap it', undefined, undefined],
            ['Sure.', 'Machine Squat is out. From then on.', true], ['', 'Machine Squat is out. You didn’t take it.', undefined], ['Ok', 'Machine Squat is out. You put it back.', undefined]]);
        expect(fromSaved(kept).every(m => m.old)).toBe(true);
        expect(fromSaved('nonsense')).toEqual([]);
    });
    it('nothing until they said something, then one doc for the day', () => {
        expect(talkDoc([it2('Hello')], '2027-01-06', 'now')).toBeNull();
        expect(talkDoc([me('Hi  there'), it2('Hello')], '2027-01-06', 'now')).toMatchObject({ threadId: 'talk_2027-01-06', day: '2027-01-06', question: 'Hi there', response: 'Hello', timestamp: 'now' });
        expect(dayOfTalk(talkId('2027-01-06'))).toBe('2027-01-06');
        expect(dayOfTalk('thread_1_x')).toBeNull();
    });
});

describe('what the next screen hears', () => {
    it('its own lines as they are, the others with when and where', () => {
        const lines = linesFor([me('My knee aches', { via: 'chat', on: 'on History' }), it2('Go easy.', { via: 'chat' }), me('Shorter?')], 'own', null, NOW);
        expect(lines[0].text).toMatch(/^\(\d+:\d\d [AP]M, on History\) My knee aches$/);
        expect(lines[1]).toEqual({ who: 'it', text: 'Go easy.' });
        expect(lines[2].text).toBe('Shorter?');
    });
    it('its own from hours ago says when: the leg press is free by now', () => {
        expect(linesFor([me('The leg press is taken', { at: at(300) })], 'own', null, NOW)[0].text).toMatch(/on Home\) The leg press is taken$/);
    });
    it('a question nobody answered isn’t passed on, and turns start with them', () => {
        const turns = asTurns([it2('Hi'), me('Lost'), it2('x', { failed: true }), me('Kept'), it2('Yes')], 'Now', 'own', NOW);
        expect(turns).toEqual([{ role: 'user', content: 'Kept' }, { role: 'assistant', content: 'Yes' }, { role: 'user', content: 'Now' }]);
    });
    it('an earlier talk goes along when they write under it', () => {
        expect(lookingBack('My knee', 'Monday', [me('My knee aches'), it2('Go easy.')])).toMatch(/talk from Monday, "My knee".*\nThey: My knee aches\nYou: Go easy\./s);
    });
});

describe('earlier talks', () => {
    it('say when, where, what about and what changed', () => {
        const doc = { id: 'talk_2027-01-05', day: '2027-01-05', talk: [{ who: 'me', text: 'Too long today', on: 'on Home' }, { who: 'it', text: 'Ok', did: 'Leg Press is out.', changed: true }] };
        expect(earlierRow(doc, '2027-01-06')).toMatchObject({ when: 'Yesterday, on Home', title: 'Too long today', line: 'Leg Press is out.' });
        expect(earlierRow({ ...doc, talk: doc.talk.slice(0, 1) }, '2027-01-06').line).toBe('Nothing changed');
        expect(earlierRow({ id: 'w', type: 'weekly_review', timestamp: '2027-01-04T17:00:00Z', response: 'Good week. More to say.' }, '2027-01-06')).toMatchObject({ when: 'Monday, from your coach', title: 'How your week went', line: 'Good week.' });
    });
    it('talks from before this still open', () => {
        expect(linesOf({ question: 'Old?', response: 'Yes.', timestamp: 'x' }).map(m => [m.who, m.text])).toEqual([['me', 'Old?'], ['it', 'Yes.']]);
        expect(linesOf({ messages: [{ role: 'user', content: 'Old?' }, { role: 'assistant', content: 'Yes.' }] }).map(m => m.text)).toEqual(['Old?', 'Yes.']);
    });
    it('days read as people say them', () => {
        expect(['2027-01-06', '2027-01-05', '2027-01-02', '2026-12-28'].map(d => dayWords(d, '2027-01-06'))).toEqual(['Today', 'Yesterday', 'Saturday', 'Monday, December 28, 2026']);
    });
});

describe('who answers', () => {
    it('about the plan on the screen the plan part does, the log and the rest the other', () => {
        for (const w of ['The leg press is taken', 'I’ve only got 30 minutes', 'Legs feels the same every week', 'My shoulder hurts', 'What would you change?', 'More arms please']) expect(needsWholeCoach(w), w).toBe(false);
        for (const w of ['What’s my best bench?', 'Why am I stuck on squats', 'I want a different plan', 'Can I train 4 days a week', 'I want to lose body fat', 'How did my week go?', 'I’m traveling next week']) expect(needsWholeCoach(w), w).toBe(true);
        expect(isWeekReview('How did my week go?')).toBe(true);
        expect(isWeekReview('How did my week go with legs')).toBe(false);
    });
    it('suggests three things at most, about the screen', () => {
        expect(askHere({ view: 'exercise-detail-section', exercise: 'Row' })).toEqual(['Am I getting better at Row?', 'What could I do instead of Row?']);
        expect(askHere({ view: 'dashboard' })).toEqual(['Which types of plan would suit me?', 'How do I pick a weight?']);
        expect(askHere({ view: 'dashboard', hasPlan: true, workouts: 9, stalled: 'Row', tired: true, low: 'back' })).toHaveLength(3);
        expect(placeWords('active-workout', { workout: 'Legs' })).toBe('in Legs');
        expect(placeWords('nowhere')).toBe('');
    });
});

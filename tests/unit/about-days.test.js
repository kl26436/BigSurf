// "I'm flying on Friday": what the plan part answers on any screen, and what it leaves alone.
import { describe, it, expect } from 'vitest';
import { aboutDays, aboutNow, needsWholeCoach } from '../../js/core/features/coach-pick.js';

describe('about a few days, this once', () => {
    it.each([
        'I want to redo the rest of my week. I’m flying on Friday so won’t go to the gym so want to do something today and tomorrow and rest Friday',
        'Can I move Upper B to today?', 'I can’t train tomorrow', 'I cant make it Thursday', 'I missed Monday, what now?', 'Swap Thursday and Friday',
        'I’m on a trip from Friday', 'Friday I’m travelling', 'Can you rearrange my week?', 'I’m busy this weekend', 'I want to rest today', 'I thought we redid my week because of travel', 'We changed my week for the flight', 'Do legs tomorrow instead of Friday',
    ])('%s', (w) => { expect(aboutDays(w)).toBe(true); expect(needsWholeCoach(w)).toBe(false); });
    it.each([
        'I want to rest every Friday', 'Move leg day to Monday from now on', 'I’m on vacation for two weeks', 'I’m travelling next week', 'How did my week go?', 'What changed this week?',
        'How much did I bench on Monday?', 'Should I take a lighter week?', 'The leg press is taken', 'I’ve only got 40 minutes today', 'Can I train four days a week?', 'My shoulder hurts today',
    ])('not: %s', (w) => expect(aboutDays(w)).toBe(false));
});

describe('changed for a while', () => {
    it.each(['I’m at a different gym today', "I'm at another gym", 'My gym is closed so I’m somewhere else today', 'I’m traveling until Tuesday and only have dumbbells', 'I only have dumbbells this week', 'All I have is bands and a bench', 'My shoulder’s bugging me', 'my knee hurts', 'My lower back is sore', 'I hurt my wrist', 'We’re at the hotel gym', 'my elbow has been acting up'])('"%s" is the plan’s, wherever they say it', (words) => {
        expect([aboutNow(words), needsWholeCoach(words)]).toEqual([true, false]);
    });
    it.each(['How did my week go?', 'What’s my best bench press?', 'Is my shoulder press getting better?', 'I want bigger shoulders', 'Should I do a lighter week?', 'What’s a good hip exercise?', 'Build me a dumbbell plan', 'Why does my knee click?'])('"%s" isn’t', (words) => {
        expect(aboutNow(words)).toBe(false);
    });
});

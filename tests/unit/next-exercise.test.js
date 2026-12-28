// "Add as I go": what's offered first and next.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import { suggestNext } from '../../js/core/features/next-exercise.js';

const library = JSON.parse(fs.readFileSync('data/exercises.json', 'utf8'));
const partOf = (ex) => ex.bodyPart;
const names = (over) => suggestNext({ library, partOf, ...over }).map(e => e.name);

describe('someone new', () => {
    it('gets five easy ones, all in the library', () => {
        expect(names()).toEqual(['Leg Press', 'Seated Chest Press', 'Lat Pulldown', 'Seated Row Machine', 'Goblet Squats']);
    });
    it('then parts they haven’t trained yet, and never the same one twice', () => {
        const next = names({ inWorkout: ['Leg Press'] });
        expect(next.slice(0, 2)).toEqual(['Seated Chest Press', 'Lat Pulldown']);
        expect(next).not.toContain('Leg Press');
        expect(names({ inWorkout: ['Leg Press', 'Lat Pulldown', 'Seated Chest Press'] })).toContain('Plank');
    });
});

describe('someone with a log', () => {
    const log = new Map([['hack squat machine', { times: 9 }], ['leg extension', { times: 8 }], ['leg press', { times: 7 }],
        ['pec deck', { times: 6 }], ['cable rows', { times: 5 }], ['plank', { times: 1 }]]);
    it('gets their own, most often first, at most two of a part', () => {
        expect(names({ log })).toEqual(['Hack Squat Machine', 'Leg Extension', 'Pec Deck', 'Cable Rows', 'Plank']);
    });
    it('is topped up with easy ones while the log is short', () => {
        expect(names({ log: new Map([['pec deck', { times: 2 }]]) }).slice(0, 2)).toEqual(['Pec Deck', 'Leg Press']);
    });
});

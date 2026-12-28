// The Sunday job looks for swaps at the gym someone usually trains at. It used
// the gym of the last workout, so a Saturday at a gym with a few machines saved
// meant nothing to swap for the next month.

import { describe, it, expect } from 'vitest';
import { fakeAdminDb } from '../fixtures/admin-db-mock.js';
import planRoll from '../../functions/plan-roll.js';

const U = 'users/u1';
const at = (date, location) => [`${U}/workouts/${date}`, { date, location, completedAt: `${date}T18:00:00Z`, workoutType: 'Push', exercises: {} }];
const gymFor = async (...workouts) => {
    const db = fakeAdminDb({ [`${U}/preferences/settings`]: {}, ...Object.fromEntries(workouts) });
    return (await planRoll.loadPlanData(db.collection('users').doc('u1'), { today: '2026-10-25' })).rotation.location;
};

describe('the gym the Sunday job uses', () => {
    it('is where they usually train, not where the last workout was', async () => {
        expect(await gymFor(at('2026-10-12', 'Home Gym'), at('2026-10-19', 'Home Gym'), at('2026-10-24', 'Away Gym'))).toBe('Home Gym');
    });
    it('follows someone who has moved, and is empty when no gym was logged', async () => {
        expect(await gymFor(at('2026-05-01', 'Old Gym'), at('2026-05-08', 'Old Gym'), at('2026-10-24', 'New Gym'))).toBe('New Gym');
        expect(await gymFor(at('2026-10-24', null))).toBeNull();
    });
});

describe('what the Sunday job knows was taken out lately', () => {
    it('counts an exercise that went when a whole day was changed, but not one that came back', async () => {
        const db = fakeAdminDb({
            [`${U}/preferences/settings`]: {},
            [`${U}/planChanges/2026-10-19`]: {
                week: '2026-10-19',
                changes: [{ from: 'Pec Deck', to: 'Cable Fly', state: 'done' }],
                days: [{ templateId: 'legs', state: 'done', gone: ['Machine Squat', 'Leg Press'] }, { templateId: 'push', state: 'undone', gone: ['Dips'] }],
            },
        });
        const { changeLog } = await planRoll.loadPlanData(db.collection('users').doc('u1'), { today: '2026-10-25' });
        expect(changeLog).toEqual(['Pec Deck', 'Machine Squat', 'Leg Press'].map(from => ({ from, fromEquipment: null, date: '2026-10-19' })));
    });
});

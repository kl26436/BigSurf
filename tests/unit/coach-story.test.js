// Coach story — the "who they are and how it's been going" lines (coach-story.js).

import { describe, it, expect } from 'vitest';
import { aboutThem, trainingStory, gymsLine } from '../../js/core/features/coach-story.js';
import { buildChatContext, buildTrainingContext } from '../../js/core/features/coach-context-builder.js';

const TODAY = '2026-11-16';                                    // a Monday
const day = (n) => new Date(Date.parse(`${TODAY}T12:00:00Z`) - n * 86400000).toISOString().slice(0, 10);
const sets = (weight, n = 3) => Array.from({ length: n }, () => ({ reps: 8, weight, originalUnit: 'lbs', completed: true }));
const workout = (daysAgo, name, templateId, lifts, extra = {}) => ({
    date: day(daysAgo), workoutType: name, templateId, startedAt: `${day(daysAgo)}T17:00:00Z`, completedAt: `${day(daysAgo)}T18:00:00Z`,
    exerciseNames: Object.fromEntries(lifts.map((l, i) => [`exercise_${i}`, l[0]])),
    exercises: Object.fromEntries(lifts.map((l, i) => [`exercise_${i}`, { equipment: l[2] || null, sets: sets(l[1]) }])), ...extra,
});
const templates = [
    { id: 'push', name: 'Push', exercises: [{ name: 'Bench Press', sets: 3 }, { name: 'Pec Deck', equipment: 'Gymleco Pec Deck', sets: 3 }] },
    { id: 'legs', name: 'Legs', exercises: [{ name: 'Leg Press', sets: 3 }, { name: 'Leg Curl', sets: 3 }] },
];
const weekPlan = { days: { mon: 'push', tue: 'legs', wed: 'rest', thu: 'push', fri: 'legs', sat: 'rest', sun: 'rest' } };
// Twenty weeks: push twice a week, legs once. Bench climbs, everything else sits still.
const workouts = Array.from({ length: 20 }, (_, w) => [
    workout(w * 7 + 6, 'Push', 'push', [['Bench Press', 300 - w * 5], ['Pec Deck', 150, 'Gymleco Pec Deck']]),
    workout(w * 7 + 3, 'Push', 'push', [['Bench Press', 300 - w * 5], ['Pec Deck', 150, 'Gymleco Pec Deck']]),
    workout(w * 7 + 5, 'Legs', 'legs', [['Leg Press', 400], ['Leg Curl', 90]]),
]).flat();

describe('trainingStory', () => {
    const story = trainingStory({ weekPlan, templates, workouts, today: TODAY });
    it('names what has been there longest, for how long', () => {
        expect(story).toMatch(/Unchanged longest: .*Pec Deck 4 months/);
        expect(story).toContain('of 4 exercises unchanged for 8 weeks or more');
    });
    it('says what goes up and what stopped', () => {
        expect(story).toContain('Going up: Bench Press.');
        expect(story).toMatch(/Stopped going up: .*Pec Deck \(\d+ visits\)/);
    });
    it('says which workout gets missed', () => {
        expect(story).toMatch(/Missed most lately: Legs \(8 of 16\)/);
    });
    it('says when they have never been offered another type of plan, or what came before', () => {
        expect(story).toContain('never been offered another type of plan');
        const on = trainingStory({ plan: { programId: 'eight-workouts', startedOn: day(35), tried: ['push-pull-legs'] }, weekPlan, templates, workouts, today: TODAY });
        expect(on).toContain('On “Eight different workouts” for 5 weeks. Before it: Push, pull, legs.');
    });
    it('tells kept changes from ones they took back', () => {
        const changes = [{ week: day(14), changes: [{ from: 'Dips', to: 'Pec Deck', state: 'done' }, { from: 'Leg Curl', to: 'Nordic Curl', state: 'undone' }] }];
        const s = trainingStory({ weekPlan, templates, workouts, changes, today: TODAY });
        expect(s).toContain('Changed and kept: Dips to Pec Deck.');
        expect(s).toContain('Changed and they took it back: Nordic Curl, to keep Leg Curl.');
        expect(story).toContain('No exercise changes on record');
    });
    it('knows about a long break, past or present', () => {
        const old = workouts.map(w => ({ ...w, date: new Date(Date.parse(`${w.date}T12:00:00Z`) - 30 * 86400000).toISOString().slice(0, 10) }));
        expect(trainingStory({ weekPlan, templates, workouts: old, today: TODAY })).toContain('Hasn’t trained for 33 days.');
        expect(story).not.toContain('time off');
    });
    it('says nothing with no plan or no workouts', () => {
        expect(trainingStory({ weekPlan, templates, workouts: [], today: TODAY })).toBe('');
        expect(trainingStory({ weekPlan: null, templates, workouts, today: TODAY })).toBe('');
        expect(trainingStory()).toBe('');
    });
});

describe('aboutThem', () => {
    it('uses the days they really train, and says when the plan asks for more', () => {
        const s = aboutThem({ weekPlan, templates, workouts, today: TODAY });
        expect(s).toContain('Really trains 3 days a week (last 8 full weeks: 3, 3, 3, 3, 3, 3, 3, 3). The plan asks for 4.');
        expect(s).toContain('Usual workout: 60 minutes.');
    });
    it('says what nobody has asked yet, and stops once they have answered', () => {
        const blank = aboutThem({ settings: { coachGoal: 'strength' }, weekPlan, templates, workouts, today: TODAY });
        expect(blank).toMatch(/Not known yet: what they want most \(the goal in Settings.*how experienced they are; whether anything hurts; what they like and dislike/);
        const told = aboutThem({
            settings: { profileExperience: 'advanced' }, weekPlan, templates, workouts, today: TODAY,
            plan: { answers: { goal: 'both', days: 5, minutes: 60, joints: [], likesAsked: true, bringUp: ['shoulders'], bored: true }, avoid: { names: ['Lunge'] }, hurts: [{ name: 'Leg Press', score: 4, date: day(5) }] },
        });
        expect(told).not.toContain('Not known yet');
        for (const line of ['Wants: muscle and strength.', 'Wants to bring up: shoulders.', 'bored with their workouts', 'Doesn’t want: Lunge.', `Said it hurt: Leg Press (4 out of 10, ${day(5)}).`]) expect(told).toContain(line);
    });
    it('is empty for someone brand new', () => expect(aboutThem({ today: TODAY })).toBe(''));
});

describe('what the app is asking, and a focus', () => {
    const tell = (plan) => trainingStory({ plan, weekPlan, templates, workouts, today: TODAY });
    const asked = { date: day(1), answer: null, code: 'fewer', programId: 'full-body', name: 'Full body', message: 'You train about 3 days a week.' };
    it('the coach knows there’s a suggestion on Home, until it’s answered', () => {
        expect(tell({ suggestion: asked })).toContain('The app is asking them now: You train about 3 days a week. It offers “Full body”, and they haven’t answered.');
        expect(tell({ suggestion: asked })).not.toContain('never been offered');
        expect(tell({ suggestion: { ...asked, answer: 'kept' } })).not.toContain('asking them now');
        expect(tell({})).toContain('never been offered');
    });
    it('and which muscles are getting extra, while it lasts', () => {
        expect(tell({ focus: { muscles: ['shoulders', 'biceps'], from: day(7), until: day(-35) } })).toContain(`Focus on shoulders and biceps until ${day(-35)}`);
        expect(tell({ focus: { muscles: ['shoulders'], from: day(60), until: day(18) } })).not.toContain('Focus on');
    });
});

describe('the first message', () => {
    const equipment = [{ id: 'e1', name: 'Gymleco Pec Deck', locations: ['Big Gym'], lastUsed: null }, { id: 'e2', name: 'Pendulum Squat', locations: ['Big Gym'], lastUsed: '2026-11-01' }];
    it('counts a machine as used from the log, not from the day it was added', () => {
        expect(gymsLine({ equipment, workouts })).toContain('Big Gym: 2 machines, 1 never used in a workout');
    });
    it('puts the person and the story before any numbers, and the machine list behind a look-up', () => {
        const { context, sections } = buildChatContext({ today: TODAY, workouts, templates, weekPlan, equipment, settings: { coachGoal: 'strength' } });
        expect(context.indexOf('How they really train')).toBeLessThan(context.indexOf('Recent workouts'));
        expect(context.indexOf('Unchanged longest')).toBeLessThan(context.indexOf('Recent workouts'));
        expect(context.match(/Training for:/g)).toHaveLength(1);
        expect(sections.training).not.toContain('Available equipment');
        expect(sections.training).not.toContain('Pendulum Squat');
    });
    it('leaves the full list for the one-shot builder, which can’t look anything up', () => {
        const s = buildTrainingContext({ today: TODAY, workouts, templates, weekPlan, equipment, settings: { coachGoal: 'strength' } });
        expect(s).toContain('Pendulum Squat');
        expect(s).toContain('Training for:');
    });
});

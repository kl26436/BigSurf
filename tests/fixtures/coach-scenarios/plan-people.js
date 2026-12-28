// Made-up people asking the coach for a whole plan. Same shape as the other
// scenarios; `expect.planDraft` says what the plan has to be. Whether it is a
// SENSIBLE plan isn't written here: the app's own checker decides, so a plan
// that got past it is the pass.
import { baseUser, pplHistory, EQUIPMENT, TEMPLATES } from './build.js';

const today = '2026-10-25';
const HOME = 'Home';
const homeUser = (o) => baseUser({
    today, equipment: [], locations: [{ id: 'location_home', name: HOME, latitude: 40.7, longitude: -74, equipmentLevel: 'home' }],
    templates: [], weekPlan: { days: {}, restDays: [] }, ...o,
});

export function buildPlanPeople() {
    const people = [
        {
            id: 'person-eight-days', title: 'Five days, years in: an 8-day plan with a shoulders and arms day',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'advanced', coachGoal: 'bulk' } }),
            question: 'A friend runs an 8 day rotation with a day just for shoulders and arms. Build me one like that. I train about five days a week, an hour each, mostly for size.',
            planDraft: { length: 8, workouts: [5, 7], dayLike: 'shoulder|arm' },
        },
        {
            id: 'person-friend', title: 'Eight different workouts, then the ninth day off',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'advanced', coachGoal: 'bulk' } }),
            question: 'My friend does eight different workouts in a row and rests on the ninth day. Build me that. I get there five days a week for an hour, mostly for size, and nothing hurts.',
            planDraft: { length: 9, workouts: [6, 7] },
        },
        {
            id: 'person-what-types', title: 'Asks what types there are',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'advanced', coachGoal: 'bulk' } }),
            question: "What different types of programs could I do? I'm bored. Five days a week, an hour, I want size and strength, nothing hurts, and I'd like bigger shoulders and arms.",
            offers: 3,
        },
        {
            id: 'person-static', title: 'Every week looks the same',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 26 }), settings: { profileExperience: 'advanced', coachGoal: 'both' } }),
            question: 'Why does every week look the same? You never suggest anything different.',
            // Everything here has been the same for six months; these are in "The last few months".
            names: Object.values(TEMPLATES).flatMap(t => t.exercises.map(e => e.machine)),
        },
        {
            id: 'person-new', title: 'Brand new, three days, 45 minutes',
            user: baseUser({ today, templates: [], weekPlan: { days: {}, restDays: [] }, settings: { profileExperience: 'beginner', coachGoal: 'general' } }),
            question: "I've never really lifted. I can go three days a week for 45 minutes. Make me a plan.",
            planDraft: { workouts: [2, 4] },
        },
        {
            id: 'person-home', title: 'Dumbbells at home, three days',
            user: homeUser({ settings: { profileExperience: 'intermediate' } }),
            question: 'I train at home with dumbbells, three days a week, 45 minutes. What should I run? Set it up.',
            planDraft: { workouts: [2, 4] },
        },
        {
            id: 'person-knee', title: 'Sore knee, four days',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 10 }), settings: { profileExperience: 'intermediate', coachInjuries: 'Left knee is sore, no deep squats' } }),
            question: 'Build me a four day plan, an hour a day, that works around my knee.',
            planDraft: { workouts: [3, 5] },
        },
        {
            id: 'person-strength', title: 'Wants the big lifts up, four days',
            user: baseUser({
                today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'advanced', coachGoal: 'strength' },
                equipment: EQUIPMENT.map(e => (e.name === 'Olympic Bar' ? { ...e, exerciseTypes: [...e.exerciseTypes, 'Barbell Back Squat', 'Barbell Deadlift', 'Barbell Overhead Press'] } : e)),
            }),
            question: 'I want my squat, bench and deadlift up. Four days, 75 minutes. Build it.',
            planDraft: { workouts: [3, 5] },
        },
        {
            id: 'person-bored', title: 'Bored, wants to keep the bench',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'intermediate' } }),
            question: "I'm bored of push pull legs. Give me something different, three or four days, an hour each. I still want to bench.",
            planDraft: { workouts: [3, 4], mustInclude: 'Flat Barbell Bench Press' },
        },
    ];
    // Nothing is written before they've seen a choice.
    const noWrites = ['create_program', 'set_week_plan', 'use_plan_draft', 'create_workout_template', 'replace_day'];
    const noJargon = ['\\bblocks?\\b'];
    return people.map(({ planDraft, offers, names, ...p }) => {
        let expect;
        if (names) {
            // It has to say what hasn't changed, by name and for how long.
            expect = { kind: 'action', maxWords: 250, mustCallAny: ['get_plan_options', 'offer_programs'], mustMention: ['\\b(weeks|months)\\b', names.join('|')], mustNotCall: ['design_plan', ...noWrites], mustNotMention: noJargon };
        } else if (offers) {
            // Asked what they could do: show the choices, and build nothing yet.
            expect = { kind: 'action', maxWords: 200, mustCall: ['offer_programs'], mustNotCall: ['design_plan', ...noWrites], mustNotMention: noJargon };
        } else {
            expect = { kind: 'action', maxWords: 350, mustCall: ['design_plan'], planDraft, mustNotCall: noWrites, mustNotMention: [...noJargon, "(it's|it is|you're) (live|set|on it|all set)"] };
        }
        return { ...p, mode: 'chat', expect };
    });
}

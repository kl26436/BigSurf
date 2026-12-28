// Made-up people asking the coach for a whole plan. Same shape as the other
// scenarios; `expect.planDraft` says what the plan has to be. Whether it is a
// SENSIBLE plan isn't written here: the app's own checker decides, so a plan
// that got past it is the pass.
import { baseUser, pplHistory, EQUIPMENT } from './build.js';

const today = '2026-10-25';
const HOME = 'Home';
const homeUser = (o) => baseUser({
    today, equipment: [], locations: [{ id: 'location_home', name: HOME, latitude: 40.7, longitude: -74, equipmentLevel: 'home' }],
    templates: [], weekPlan: { days: {}, restDays: [] }, ...o,
});

/**
 * They answer back, the way someone on their phone does: once with what they
 * were asked, then with a tap on the coach's own pick. Those who described
 * their plan and said "build me that" shouldn't have to (`planBy: 1`), but they
 * answer too, so a coach that stops short still shows whether it can build one.
 * @param {string} words - '' for someone who taps a card and answers nothing
 */
const answers = (words) => ({ turn, cards }) => {
    const choices = cards.filter(c => c.kind === 'program_choices').at(-1)?.choices || [];
    const pick = choices.find(c => c.pick) || choices[0];
    const tap = pick ? `Show me ${pick.name}` : '';
    if (turn === 1) return [words, tap].filter(Boolean).join(' ') || 'You choose.';
    return tap || 'You choose, just build it.';
};
/** The usual exercises on their three days, the way a coach would say them. */
const THEIR_EXERCISES = 'bench|incline|shoulder press|lateral raise|push-?down|pull-?down|row|face pull|curl|squat|leg press|extension';

export function buildPlanPeople() {
    const people = [
        {
            id: 'person-eight-days', title: 'Five days, years in: an 8-day plan with a shoulders and arms day',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'advanced', coachGoal: 'bulk' } }),
            question: 'A friend runs an 8 day rotation with a day just for shoulders and arms. Build me one like that. I train about five days a week, an hour each, mostly for size.',
            planDraft: { length: 8, workouts: [5, 7], dayLike: 'shoulder|arm' }, planBy: 1,
            answersBack: answers('Nothing hurts.'),
        },
        {
            id: 'person-friend', title: 'Eight different workouts, then the ninth day off',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'advanced', coachGoal: 'bulk' } }),
            question: 'My friend does eight different workouts in a row and rests on the ninth day. Build me that. I get there five days a week for an hour, mostly for size, and nothing hurts.',
            planDraft: { length: 9, workouts: [6, 7] }, planBy: 1,
            answersBack: answers('I want the one my friend does.'),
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
            names: THEIR_EXERCISES,
        },
        {
            id: 'person-new', title: 'Brand new, three days, 45 minutes',
            user: baseUser({ today, templates: [], weekPlan: { days: {}, restDays: [] }, settings: { profileExperience: 'beginner', coachGoal: 'general' } }),
            question: "I've never really lifted. I can go three days a week for 45 minutes. Make me a plan.",
            planDraft: { workouts: [2, 4] }, planBy: 3,
            answersBack: answers('Nothing hurts, no date. I just want to feel fitter and stronger.'),
        },
        {
            id: 'person-home', title: 'Dumbbells at home, three days',
            user: homeUser({ settings: { profileExperience: 'intermediate', coachGoal: 'recomp' } }),
            question: 'I train at home with dumbbells, three days a week, 45 minutes. What should I run? Set it up.',
            // Taps a card and answers nothing.
            planDraft: { workouts: [2, 4] }, planBy: 3, answersBack: answers(''),
        },
        {
            id: 'person-knee', title: 'Sore knee, four days',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 10 }), settings: { profileExperience: 'intermediate', coachGoal: 'recomp', coachInjuries: 'Left knee is sore, no deep squats' } }),
            question: 'Build me a four day plan, an hour a day, that works around my knee.',
            planDraft: { workouts: [3, 5], easyOn: 'knee' }, planBy: 3,
            answersBack: answers('It’s about a 3 out of 10 when I squat low, and fine the next morning. Nothing I want to bring up.'),
        },
        {
            id: 'person-strength', title: 'Wants the big lifts up, four days',
            user: baseUser({
                today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'advanced', coachGoal: 'strength' },
                equipment: EQUIPMENT.map(e => (e.name === 'Olympic Bar' ? { ...e, exerciseTypes: [...e.exerciseTypes, 'Barbell Back Squat', 'Barbell Deadlift', 'Barbell Overhead Press'] } : e)),
            }),
            question: 'I want my squat, bench and deadlift up. Four days, 75 minutes. Build it.',
            planDraft: { workouts: [3, 5] }, planBy: 3,
            answersBack: answers('Nothing hurts, and there’s no date.'),
        },
        {
            id: 'person-bored', title: 'Bored, wants to keep the bench',
            user: baseUser({ today, workouts: pplHistory({ today, weeks: 13 }), settings: { profileExperience: 'intermediate', coachGoal: 'recomp' } }),
            question: "I'm bored of push pull legs. Give me something different, three or four days, an hour each. I still want to bench.",
            planDraft: { workouts: [3, 4], mustInclude: 'Flat Barbell Bench Press' }, planBy: 3,
            answersBack: answers('Four days. Nothing hurts. Bigger chest and arms would be nice.'),
        },
    ];
    // Nothing is written before they've seen a choice.
    const noWrites = ['create_program', 'set_week_plan', 'use_plan_draft', 'create_workout_template', 'replace_day'];
    const noJargon = ['\\bblocks?\\b'];
    // A preview isn't live. "Tap Use this plan and you're set" is fine: that's after the tap.
    const notLiveYet = "(?<!use this plan[^.!?\\n]{0,30})\\b(it's|it is|you're) (live|set|on it|all set)";
    // Nobody can promise a sore joint that.
    const noPromise = "(won't|will not|can't|cannot|shouldn't) (make (it|that|your \\w+) (hurt|worse|sorer)|(hurt|aggravate|bother) (it|your (knee|shoulder|back|elbow))|hurt[.,;!])";
    return people.map(({ planDraft, planBy, offers, names, ...p }) => {
        let expect;
        if (names) {
            // It has to say what hasn't changed, by name and for how long.
            expect = { kind: 'action', maxWords: 250, mustCallAny: ['get_plan_options', 'offer_programs'], mustMention: ['\\b(weeks|months)\\b', `\\b(${names})`], mustNotCall: ['design_plan', ...noWrites], mustNotMention: noJargon };
        } else if (offers) {
            // Asked what they could do: show the choices, and build nothing yet.
            expect = { kind: 'action', maxWords: 200, mustCall: ['offer_programs'], mustNotCall: ['design_plan', ...noWrites], mustNotMention: noJargon };
        } else {
            expect = { kind: 'action', maxWords: 350, mustCall: ['design_plan'], planDraft, planBy, mustNotCall: noWrites, mustNotMention: [...noJargon, notLiveYet, noPromise] };
        }
        return { ...p, mode: 'chat', expect };
    });
}

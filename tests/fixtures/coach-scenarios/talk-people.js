// Someone looking at a plan they haven't started, and talking to the trainer
// about it. The plan is built by the app's own rules, then given the faults
// people really complained about, so a talk starts from what they'd see.
import { baseUser, pplHistory, EQUIPMENT, GYM } from './build.js';
import { rulesFrom, gymQuestion, draftOf, checkAgain } from '../../../js/core/features/plan-start.js';
import { screenRules } from '../../../js/core/features/plan-shape.js';
import { talkScreen } from '../../../js/core/features/plan-talk.js';
import EXERCISES from '../../../functions/data/exercises.json';

export const TALK_DAY = '2026-10-25';
const machine = (id, name, exerciseTypes) => ({ id, name, equipmentType: 'Machine', exerciseTypes, locations: [GYM], lastUsed: null });

/** Five days, an hour, years in, at a big gym with two squat machines and an incline press saved. */
export function talker(more = {}) {
    return baseUser({
        today: TALK_DAY, workouts: pplHistory({ today: TALK_DAY, weeks: 13 }), settings: { profileExperience: 'advanced', coachGoal: 'recomp' },
        equipment: [...EQUIPMENT, machine('eq_power', 'Power Squat Pro', ['Machine Squat']), machine('eq_pendulum', 'Arc Pendulum', ['Pendulum Squat Machine']), machine('eq_incline', 'Iso Incline Press', ['Incline Chest Press (Machine)'])],
        locations: [{ id: 'location_eval_1', name: GYM, latitude: 40.7, longitude: -74.0, equipmentLevel: 'full' }],
        ...more,
    });
}

export const ANSWERS = { days: 5, minutes: 60, goal: 'both', experience: 'years', variety: 'some', bringUp: [], gear: [], disliked: [], gymLevel: null };

const row = (name, sets, repRange, more = {}) => ({ name, machine: name, sets, repRange, reps: repRange[1], ...more });

/** @returns {{plan, rules}} the plan on their screen, as the app holds it, and the rules it was made with */
export function planFor(user, { type = 'one-area', answers = ANSWERS, edit = null } = {}) {
    const data = { workouts: user.workouts, equipment: user.equipment, locations: user.locations, library: EXERCISES, plan: user.plan || null };
    const gym = gymQuestion(data, { today: user.today });
    const rules = { ...screenRules(rulesFrom(data, answers, gym, { today: user.today, settings: user.settings })), mains: [], stale: [] };
    const plan = draftOf(type, answers, rules);
    return { plan: edit ? checkAgain({ ...plan, days: edit(plan.days) }, answers, rules) : plan, rules };
}

/** The complaint that started this: two squat machines and a leg press on one day. */
export const twoSquats = (days) => days.map(d => (d.key !== 'legs' ? d : {
    ...d, exercises: [
        row('Leg Press', 3, [8, 12], { equipment: 'Hammer Strength Leg Press', role: 'primary' }), row('Machine Squat', 3, [8, 12], { equipment: 'Power Squat Pro' }),
        row('Seated Leg Curl Machine', 3, [10, 15]), row('Pendulum Squat Machine', 3, [10, 15], { equipment: 'Arc Pendulum' }), row('Barbell Romanian Deadlift', 3, [8, 12]), row('Dumbbell Calf Raise', 3, [10, 15]),
    ],
}));

/** From the first real talk: an incline press on a machine and another with a barbell, next to a flat press and a fly. */
export const twoInclines = (days) => days.map(d => (d.key !== 'chest' ? d : {
    ...d, exercises: [
        row('Incline Chest Press (Machine)', 4, [5, 8], { equipment: 'Iso Incline Press', role: 'primary' }), row('Flat Barbell Bench Press', 4, [6, 10]), row('Barbell Incline Bench Press', 4, [6, 10]),
        row('Cable Chest Fly', 3, [10, 15]), row('Machine Crunch', 3, [10, 15]),
    ],
}));

/** A plan that needs an ab wheel nobody said the gym has. */
export const abWheel = (days) => days.map((d, i) => (i ? d : { ...d, exercises: [...d.exercises.slice(0, -1), row('Ab Wheel Rollout', 3, [8, 12])] }));

/** What the app sends with a message: the plan as it stands, what they have open, what they tapped. */
export const onScreen = ({ answers = ANSWERS, openDay = null, picked = null, fromCards = true, plan }) => talkScreen({ plan, answers, openDay, picked, fromCards });

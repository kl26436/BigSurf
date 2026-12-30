// Someone in the middle of a plan, talking to the trainer about it. The plan is
// their saved workouts and week, read the way the app reads them.
import { baseUser, pplHistory, TEMPLATES, GYM } from './build.js';
import { talker, ANSWERS } from './talk-people.js';
import { ownPlan, whereNow, ownScreen } from '../../../js/core/features/own-plan.js';
import { dayAhead } from '../../../js/core/features/home-day.js';
import { daysAhead } from '../../../js/core/features/move-days.js';
import { withMoved, workoutOn } from '../../../js/core/features/moved-days.js';
import { isOrderPlan } from '../../../js/core/features/plan-days.js';
import { orderView } from '../../../js/core/features/order-view.js';

/** A Friday: leg day, not started, with push and pull done this week. */
export const OWN_DAY = '2026-10-23';

const row = (machine, sets, defaultReps, more = {}) => ({ machine, sets, defaultReps, ...more });
/** Leg day as it was in the first complaint: two squat machines next to a leg press. */
export const LEGS = [
    row('Leg Press', 3, 10, { equipment: 'Hammer Strength Leg Press', role: 'primary' }), row('Machine Squat', 3, 10, { equipment: 'Power Squat Pro' }), row('Pendulum Squat Machine', 3, 12, { equipment: 'Arc Pendulum' }),
    row('Seated Leg Curl Machine', 3, 12, { equipment: 'Life Fitness Seated Leg Curl' }), row('Leg Extension', 3, 12, { equipment: 'Life Fitness Leg Extension' }), row('Dumbbell Calf Raise', 3, 15),
];
const lbs = (weight, ...reps) => reps.map(r => ({ reps: r, weight, originalUnit: 'lbs', type: 'working', completed: true }));
/** Leg press goes up every week; the pendulum hasn't moved in months. */
const LIFTS = {
    'Leg Press': (i) => lbs(200 + i * 10, 10, 10, 9), 'Pendulum Squat Machine': () => lbs(90, 12, 11, 10),
    'Machine Squat': (i) => lbs(140 + i * 5, 10, 10, 8), 'Dumbbell Calf Raise': () => lbs(50, 15, 15, 15),
};

/** Someone on push, pull, legs by weekday, or in an order with `order`. */
export function onAPlan({ legs = LEGS, order = null, more = {} } = {}) {
    const templates = [TEMPLATES.push, TEMPLATES.pull, { ...TEMPLATES.legs, exercises: legs }];
    const old = TEMPLATES.legs.exercises;
    TEMPLATES.legs.exercises = legs; // the log is made from the same workout
    try {
        return talker({
            today: OWN_DAY, templates, workouts: pplHistory({ today: OWN_DAY, weeks: 12, lifts: LIFTS }), plan: { answers: { ...ANSWERS, days: 3 } },
            ...(order ? { weekPlan: { mode: 'order', order, place: null, skips: [] } } : {}), ...more,
        });
    } finally { TEMPLATES.legs.exercises = old; }
}

/** What the app sends: the plan as it stands, and where they are in it. days: with the coming days, as an app that can move them does. */
export function ownTalk(user, { openDay = null, picked = null, running = null, just = null, offer = null, answers = { ...ANSWERS, days: 3 }, days = false } = {}) {
    const { templates, workouts, weekPlan, today, settings = {} } = user;
    const plan = ownPlan({ weekPlan, templates, name: 'Push, pull, legs' });
    const inOrder = orderView(withMoved(weekPlan, settings, today), { workouts, templates, today });
    const day = dayAhead({ workouts, templates, weekPlan, inOrder, today, now: new Date(`${today}T12:00:00`) });
    const where = whereNow(plan, { day, running });
    const ahead = days ? daysAhead({ saved: weekPlan, settings, workouts, templates, today, running: Boolean(running) }) : null;
    if (ahead && !isOrderPlan(weekPlan)) for (const d of ahead.days) d.usual = workoutOn(weekPlan, d.date) || 'rest';
    return { plan, where, ahead, screen: ownScreen({ plan, answers, openDay: openDay || where.today, picked, where, just, offer, ahead }) };
}
export { baseUser, GYM };

// Which part of the coach answers, and what it suggests asking on each screen.
// People see one coach. Behind it, the part that knows the plan answers about
// today and the plan, and the one with the whole log answers the rest.
//
// Pure.

/** Words the plan part can't answer: their log, their body, goals, how many days, another plan. */
const WHOLE = [
    /\b(record|pr|prs|personal best|my best|my max|one rep max|how much (did|do|can|have) i|last (month|week|year)|this (month|year)|history|progress|trend|stall(ed|ing)?|stuck|plateau)\b/i,
    /\b(goals?|weigh|body ?weight|body ?fat|dexa|scan|protein|calories|diet|cut(ting)?|bulk(ing)?|sleep)\b/i,
    /\b(new|different|another|other) (plan|program|split|routine)\b/i,
    /\b(\d+|two|three|four|five|six|seven) (days|workouts|times) (a|per|each) week\b/i,
    /\b(lighter week|week off|travel(l?ing)?|trip|vacation|holiday|review my week|how (did|was|is) my (week|workout|session|training)|report card)\b/i,
    /\bbuild me\b|\bmake me a (plan|workout)\b/i,
];

/** About the plan on the screen, does this need the coach with the whole log? */
export const needsWholeCoach = (words) => WHOLE.some(re => re.test(String(words || '')));

/**
 * What to suggest where there's no plan to talk about. At most three, short,
 * and each is what gets sent.
 * @param {{view: string|null, exercise?: string, stalled?: string|null, hasPlan?: boolean, goals?: number, low?: string|null, tired?: boolean, workouts?: number}} now
 */
export function askHere({ view, exercise = '', stalled = null, hasPlan = false, goals = 0, low = null, tired = false, workouts = 0 }) {
    if (view === 'exercise-detail-section' && exercise) {
        return [stalled ? `Why has my ${exercise} stalled?` : `Am I getting better at ${exercise}?`, `What could I do instead of ${exercise}?`];
    }
    if (view === 'goals-section') return goals ? ['Plan my training around my goals', 'Am I on track?'] : ['Help me set a goal I can track'];
    if (view === 'plan-start') return ['I’d like a different kind of plan', 'Which of these suits me best?'];
    return [
        ...(!hasPlan ? ['Which types of plan would suit me?'] : []),
        ...(workouts ? ['How did my week go?'] : []),
        ...(stalled ? [`Why has my ${stalled} stalled?`] : []),
        ...(tired ? ['Should I take a lighter week?'] : []),
        ...(low ? [`Do I train ${low} enough?`] : []),
        ...(hasPlan ? ['Does my plan still fit how I train?'] : []),
        ...(!workouts ? ['How do I pick a weight?'] : []),
    ].slice(0, 3);
}

/** This one has its own answer: the same review Monday brings. */
export const isWeekReview = (words) => /^(how did my week go|review my week)\??$/i.test(String(words || '').trim());

const PLACES = {
    'dashboard': 'on Home', 'block-section': 'on your plan', 'active-workout': 'in your workout', 'workout-history-section': 'on History', 'goals-section': 'on Goals',
    'progress-section': 'on Progress', 'workout-selector': 'on Workouts', 'reportcard-section': 'on your report card', 'equipment-library-section': 'on Machines', 'gyms-section': 'on Gyms', 'own-week-section': 'on your week', 'plan-start': 'on a new plan',
};
/** Where something was said, as it reads after the time: "12:15 PM, on Home". */
export const placeWords = (view, { exercise = '', workout = '' } = {}) => (view === 'exercise-detail-section' && exercise ? `on ${exercise}`
    : view === 'active-workout' && workout ? `in ${workout}` : PLACES[view] || '');

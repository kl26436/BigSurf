// The exercise people mean when they type its short name, for the add lists.
// Kept out of exercise-taxonomy.js, which the functions have a copy of.

const words = (s) => String(s || '').toLowerCase().replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
    .map(w => ((w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) || w === 'ups' ? w.slice(0, -1) : w)).join(' ');

/** Is this the exercise's name, or one of its other names? "pull up" is Pull-Up. */
export function sameName(exercise, text) {
    const whole = (s) => words(s).replace(/ /g, '');
    const wanted = whole(text);
    return Boolean(wanted) && [exercise?.name || exercise?.machine, ...(exercise?.aka || [])].some(n => whole(n) === wanted);
}

/** What people mean by the short name. Alphabetical order put Close-Grip Bench Press first for "bench press". */
const PLAIN_ANSWERS = new Map([
    ['bench', 'Flat Barbell Bench Press'], ['bench press', 'Flat Barbell Bench Press'], ['chest press', 'Seated Chest Press'],
    ['shoulder press', 'Dumbbell Shoulder Press'], ['lateral raise', 'Dumbbell Lateral Raise'], ['leg curl', 'Leg Curl Machine'],
    ['dip', 'Chest Dip'], ['lunge', 'Walking Lunge'],
]);
export function isPlainAnswer(exercise, search) {
    return PLAIN_ANSWERS.get(words(search)) === (exercise?.name || exercise?.machine);
}

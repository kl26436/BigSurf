// Which muscle an exercise trains, in the user's words.
//
// Read from the exercise's NAME, so one somebody made up gets it too;
// the body part is the fallback. First match wins: the order below is what
// keeps "Leg curl" off biceps and "Rear delt fly" off chest. Pure, no imports.
// Display only: weekly sets still count by body part (exercise-taxonomy.js).

/** key → label */
const MUSCLES = {
    chest: 'Chest',
    shoulders: 'Front delts',
    'side-shoulders': 'Side delts',
    'rear-shoulders': 'Rear delts',
    'upper-back': 'Upper back',
    lats: 'Lats',
    back: 'Back',
    traps: 'Traps',
    'lower-back': 'Lower back',
    biceps: 'Biceps',
    triceps: 'Triceps',
    forearms: 'Forearms',
    abs: 'Abs',
    core: 'Core',
    obliques: 'Obliques',
    glutes: 'Glutes',
    'outer-glutes': 'Outer glutes',
    quads: 'Quads',
    hamstrings: 'Hamstrings',
    'inner-thighs': 'Inner thighs',
    calves: 'Calves',
    shins: 'Shins',
};

const RULES = [
    [/\b(treadmill|bike|cycling|rowing machine|rower|elliptical|stair|jump rope|ski erg|running)\b/, null],
    [/tibialis|toe raise/, 'shins'],
    [/\bcal(f|ves)\b|soleus/, 'calves'],
    [/adduct|copenhagen|inner thigh/, 'inner-thighs'],
    [/abduct|outer thigh|clamshell|monster walk|fire hydrant/, 'outer-glutes'],
    [/tricep|skull ?crusher|push ?down|overhead extension|close grip bench|diamond|tate press|bench dip/, 'triceps'],
    [/^(?!.*assist).*(seated dip|\bdips?\b.*machine)/, 'triceps'], // upright, unlike a chest dip
    [/reverse nordic/, 'quads'],
    [/leg curl|hamstring|glute ham|nordic|romanian|\brdl\b|good morning|stiff leg/, 'hamstrings'],
    [/glute|hip thrust|bridge|frog pump|reverse hyper|pull through|swing|hip extension|deadlift/, 'glutes'],
    [/leg press|leg extension|squat|lunge|step up|wall sit|quad/, 'quads'],
    [/lower back|back extension|superman|hyperextension/, 'lower-back'],
    [/wrist|forearm|farmer|reverse (\w+ )?curl|trap bar carry/, 'forearms'],
    [/rear delt|(rear|bent over) (lateral|side) raise|(reverse|rear) (pec|fly)|face pull|pull ?apart|(external|internal) rotation/, 'rear-shoulders'],
    [/lat(eral)? raise|side raise|upright row|(side|lateral|middle|medial) delt/, 'side-shoulders'],
    [/shrug|\by raise|\btraps?\b(?! bar)/, 'traps'],
    [/shoulder|overhead press|military|arnold|front raise|landmine press|pike push|cuban|\bdelts?\b/, 'shoulders'],
    [/oblique|twist|wood ?chop|chopper|side plank|side bend|rotation|pallof|suitcase/, 'obliques'],
    [/crunch|leg raise|knee (raise|tuck)|plank|sit up|\bv up|dead bug|bird dog|hollow|mountain climber|roll ?out|\babs?\b/, 'abs'],
    [/bicep|curl/, 'biceps'],
    [/(chest supported|t bar|wide grip|pendlay|seal|inverted|high|bent over).*\brows?\b/, 'upper-back'],
    [/pull ?down|pull ?ups?\b|chin ?ups?\b|pull ?over|\brows?\b|\blats?\b/, 'lats'],
    [/chest|bench press|floor press|(in|de)cline.*press|\bpec|\bfly|flye|push ?ups?\b|crossover|\bdips?\b/, 'chest'],
];

/** The library's body parts, each opening into the muscles somebody would look for. */
export const MUSCLE_GROUPS = {
    Chest: ['chest'],
    Back: ['lats', 'upper-back', 'traps', 'lower-back'],
    Shoulders: ['shoulders', 'side-shoulders', 'rear-shoulders'],
    Arms: ['biceps', 'triceps', 'forearms'],
    Legs: ['quads', 'hamstrings', 'calves', 'inner-thighs', 'shins'],
    Glutes: ['glutes', 'outer-glutes'],
    Core: ['abs', 'obliques'],
    Cardio: [],
};

export const muscleName = (key) => MUSCLES[key] || '';

/** The body part a muscle sits under. */
export const groupOfMuscle = (key) => (key === 'back' ? 'Back' : Object.keys(MUSCLE_GROUPS).find(g => MUSCLE_GROUPS[g].includes(key)) || null);

/** muscleFor's key, for sorting and counting: a core exercise that names no muscle goes with abs. */
export function muscleKey(name, bodyPart = '') {
    const key = muscleFor(name, bodyPart)?.key || null;
    return key === 'core' ? 'abs' : key;
}

// Feet up on a push-up is an incline press; hands up is a decline one.
const PARTS_OF_CHEST = [
    [/decline push ?up|\bincline (?!push ?up)|low to high|upper (chest|pec)/, 'Upper chest'],
    [/incline push ?up|decline|high to low|chest dip|lower (chest|pec)/, 'Lower chest'],
];

// The parts of the upper arm, first match wins. A name that says no movement
// stays plain "Biceps" or "Triceps". Pushdowns say all three, though many charts
// say the outer head: measured over twelve weeks (Maeo 2022) the long head grew
// most from them too, only less than from the same lift done overhead.
const PARTS_OF_ARM = {
    biceps: [
        [/hammer|neutral grip|cross body/, 'Brachialis, under the biceps'],
        [/incline|bayesian|behind|drag/, 'Biceps, long head'],
        [/preacher|concentration|spider|scott/, 'Biceps, short head'],
        [/curl/, 'Biceps, both heads'],
    ],
    triceps: [
        [/overhead|french press|skull ?crusher|(dumbbell|db) tri(cep)?s? extension/, 'Triceps, long head'],
        [/push ?down|extension|kickback|\bdips?\b|close grip|diamond|tate press/, 'Triceps, all three heads'],
    ],
};

// Arms and Legs say too little to name one muscle.
const BY_BODY_PART = { chest: 'chest', back: 'back', shoulders: 'shoulders', glutes: 'glutes', core: 'core', calves: 'calves', 'lower back': 'lower-back' };

/**
 * @param {string} name - the exercise's name
 * @param {string} [bodyPart] - its stored body part, used when the name says nothing
 * @returns {{key: string, label: string}|null} null for cardio, or when nobody can tell
 */
export function muscleFor(name, bodyPart = '') {
    const text = String(name || '').toLowerCase().replace(/[-–—/()]+/g, ' ').replace(/\s+/g, ' ');
    const part = String(bodyPart || '').toLowerCase();
    if (part === 'cardio') return null;
    // "Dumbbell kickback": the name alone could be either.
    const rule = /kickback/.test(text) && !/glute/.test(text)
        ? [null, part === 'arms' || /tricep/.test(text) ? 'triceps' : 'glutes']
        : RULES.find(([re]) => re.test(text));
    const key = rule ? rule[1] : BY_BODY_PART[part];
    if (!key) return null;
    // The rotator cuff has no figure of its own: it's filed with the delts, under its own name.
    if (/(external|internal) rotation|cuban/.test(text)) return { key, label: 'Rotator cuff' };
    // Counted with the front, but only a press or a front raise says so.
    if (key === 'shoulders' && !/press|front|military|pike/.test(text)) return { key, label: 'Shoulders' };
    // One picture and one count for the chest; the name says which part of it.
    const chest = key === 'chest' && PARTS_OF_CHEST.find(([re]) => re.test(text));
    const arm = PARTS_OF_ARM[key]?.find(([re]) => re.test(text));
    return { key, label: (chest || arm)?.[1] || MUSCLES[key] };
}

/** The other words people type for a muscle. */
const ALSO_CALLED = {
    'front deltoid': 'shoulders', 'anterior delt': 'shoulders', 'front shoulder': 'shoulders',
    'side deltoid': 'side-shoulders', 'lateral delt': 'side-shoulders', 'middle delt': 'side-shoulders', 'side shoulder': 'side-shoulders',
    'rear deltoid': 'rear-shoulders', 'posterior delt': 'rear-shoulders', 'rear shoulder': 'rear-shoulders',
    quadricep: 'quads', hamstring: 'hamstrings', ham: 'hamstrings', calf: 'calves', adductor: 'inner-thighs', abductor: 'outer-glutes',
    'side glute': 'outer-glutes', 'outer thigh': 'outer-glutes', trap: 'traps', lat: 'lats', ab: 'abs', bicep: 'biceps', tricep: 'triceps',
};
const oneOf = (words) => words.replace(/s$/, '');
// A body part's own name isn't here: each search already handles those.
const CALLED = new Map([
    ...Object.entries(MUSCLES).filter(([key]) => !['chest', 'back', 'core'].includes(key)).map(([key, label]) => [oneOf(label.toLowerCase()), key]),
    ...Object.entries(ALSO_CALLED),
]);

/**
 * A search for a muscle finds every exercise for it. Most don't have the word in
 * their name: Arnold Press is a front delt exercise, Leg Press a quad one.
 * Only a muscle's whole name counts, so no other search changes.
 * @param {object|string} exercise - a library exercise, or a name
 * @param {string} search
 */
export function muscleNameMatches(exercise, search) {
    const text = oneOf(String(search || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim());
    const delts = text === 'delt' || text === 'deltoid';
    const part = { 'rotator cuff': 'Rotator cuff', 'upper chest': 'Upper chest', 'lower chest': 'Lower chest', brachialis: 'Brachialis, under the biceps' }[text];
    const head = /^((bi|tri)ceps? )?(long|short) head$/.exec(text);
    const key = CALLED.get(text);
    if (!key && !delts && !part && !head) return false;
    const ex = typeof exercise === 'string' ? { name: exercise } : exercise || {};
    const muscle = muscleFor(ex.name || ex.machine, ex._view?.bodyPart || ex.bodyPart || ex.category);
    if (!muscle) return false;
    if (part) return muscle.label === part;
    if (head) return muscle.label.endsWith(`, ${head[3]} head`) && (!head[2] || muscle.key === `${head[2]}ceps`);
    if (PARTS_OF_ARM[key]) return muscle.key === key;
    if (delts) return / delts$/.test(muscle.label);
    if (key === 'glutes') return groupOfMuscle(muscle.key) === 'Glutes'; // the outer ones too
    return muscle.key === key && muscle.label === MUSCLES[key];
}

const GUIDE_WORDS = { Adductors: 'Inner thighs', Tibialis: 'Shins', 'Lower Back': 'Lower back' };

/**
 * The muscles in an exercise's guide, in the app's own words. Its guide says
 * "Shoulders" where everything else says "Side delts".
 * @param {string[]} words
 * @param {string} [exerciseName] - swaps a broad word for the muscle this exercise is for
 */
export function guideMuscles(words, exerciseName = '') {
    const muscle = exerciseName ? muscleFor(exerciseName) : null;
    const group = muscle && groupOfMuscle(muscle.key);
    return [...new Set(words.map(w => (w === group || (muscle && w === MUSCLES[muscle.key]) ? muscle.label : GUIDE_WORDS[w] || w)))];
}

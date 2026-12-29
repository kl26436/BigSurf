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
    [/abduct|clamshell|monster walk|fire hydrant/, 'outer-glutes'],
    [/tricep|skull ?crusher|push ?down|close grip bench|diamond|tate press|bench dip/, 'triceps'],
    [/^(?!.*assist).*(seated dip|\bdips?\b.*machine)/, 'triceps'], // upright, unlike a chest dip
    [/reverse nordic/, 'quads'],
    [/leg curl|hamstring|nordic|romanian|\brdl\b|good morning|stiff leg/, 'hamstrings'],
    [/glute|hip thrust|bridge|frog pump|reverse hyper|pull through|swing|hip extension|deadlift/, 'glutes'],
    [/leg press|leg extension|squat|lunge|step up|wall sit|quad/, 'quads'],
    [/lower back|back extension|superman|hyperextension/, 'lower-back'],
    [/wrist|forearm|farmer|reverse curl|trap bar carry/, 'forearms'],
    [/rear delt|(rear|bent over) (lateral|side) raise|reverse (pec|fly)|face pull|external rotation/, 'rear-shoulders'],
    [/lateral raise|side raise|upright row|(side|lateral|middle|medial) delt/, 'side-shoulders'],
    [/shrug|\by raise|\btraps?\b(?! bar)/, 'traps'],
    [/shoulder|overhead press|military|arnold|front raise|landmine press|pike push|cuban|\bdelts?\b/, 'shoulders'],
    [/oblique|twist|wood ?chop|chopper|side plank|side bend|rotation|pallof|suitcase/, 'obliques'],
    [/crunch|leg raise|knee (raise|tuck)|plank|sit up|\bv up|dead bug|bird dog|hollow|mountain climber|roll ?out|\babs?\b/, 'abs'],
    [/bicep|curl/, 'biceps'],
    [/(chest supported|t bar|wide grip|pendlay|seal|inverted|high|neutral grip bent over).*\brows?\b/, 'upper-back'],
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
    if (/external rotation|cuban/.test(text)) return { key, label: 'Rotator cuff' };
    // Counted with the front, but only a press or a front raise says so.
    if (key === 'shoulders' && !/press|front|military|pike/.test(text)) return { key, label: 'Shoulders' };
    return { key, label: MUSCLES[key] };
}

const PART_OF_SHOULDER = /^(?:(front|anterior)|(side|lateral|middle|medial)|(rear|posterior))? ?(del(?:t|ts|toid|toids)?|shoulders?)$/;

/**
 * "Front delts", "delts" and "rotator cuff" name muscles, and most exercises for
 * them don't have the word in their name: Arnold Press is a front delt exercise.
 * Plain "shoulders" is a body part, which each search already handles.
 * @param {object|string} exercise - a library exercise, or a name
 * @param {string} search
 */
export function shoulderPartMatches(exercise, search) {
    const text = String(search || '').toLowerCase().replace(/[^a-z]+/g, ' ').trim();
    const cuff = /^rotator( cuffs?)?$/.test(text);
    const [, front, side, rear, word] = PART_OF_SHOULDER.exec(text) || [];
    const one = front ? 'shoulders' : side ? 'side-shoulders' : rear ? 'rear-shoulders' : null;
    if (!cuff && !one && !/^del/.test(word || '')) return false;
    const ex = typeof exercise === 'string' ? { name: exercise } : exercise || {};
    const muscle = muscleFor(ex.name || ex.machine, ex._view?.bodyPart || ex.bodyPart || ex.category);
    if (cuff) return muscle?.label === 'Rotator cuff';
    return / delts$/.test(muscle?.label || '') && (!one || muscle.key === one);
}

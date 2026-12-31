// How old is this person: under 16, 16 or 17, or an adult? — functions/age.js
//
// Server-only (not mirrored). The app asks everyone once for a month and a year
// (js/core/ui/age-ui.js), and the iPhone app passes on what Apple says. Only the
// group is kept, in users/{uid}/agreements/age, beside what they agreed to:
//
//   { kind: 'age', group: 'adult'|'teen'|'under', turns18: 'YYYY-MM' (teens who gave a month), at }
//
// An adult's month and year are never saved, and neither is Apple's own answer.
// firestore.rules lets nobody write this kind or change an answer, so a teen
// can't make themselves 18: a wrong birthday goes through support.

const UNDER = 16;
const ADULT = 18;

const monthOf = (now) => now.getUTCFullYear() * 12 + now.getUTCMonth();
const months = (text) => { const [y, m] = String(text).split('-').map(Number); return y * 12 + m - 1; };

/** Nobody gives a day, so a birthday counts once its month is over. */
function groupOf({ year, month }, now = new Date()) {
    if (!Number.isInteger(year) || !Number.isInteger(month) || month < 1 || month > 12) return null;
    const age = monthOf(now) - (year * 12 + month - 1);
    if (age < 0 || age > 120 * 12) return null;
    if (age <= UNDER * 12) return { group: 'under' };
    if (age <= ADULT * 12) return { group: 'teen', turns18: `${year + ADULT}-${String(month).padStart(2, '0')}` };
    return { group: 'adult' };
}

/** The group that holds today: a teen whose month has passed is an adult. */
function groupNow(saved, now = new Date()) {
    if (!saved) return null;
    return saved.group === 'teen' && saved.turns18 && monthOf(now) > months(saved.turns18) ? 'adult' : saved.group;
}

const ageRef = (userRef) => userRef.collection('agreements').doc('age');

const RANK = { under: 0, teen: 1, adult: 2 };

/**
 * What to save after an answer. The lower of what's known and what's said counts.
 * Up goes only a teen whose month has passed, or one with no month whom Apple calls an adult.
 */
function nextAge(saved, said, { apple, now = new Date() } = {}) {
    const was = groupNow(saved, now);
    if (!was) return said;
    if (!said) return was === 'adult' ? { group: 'adult' } : saved;
    if (RANK[said.group] < RANK[was]) return said;
    // From Apple alone, with no month: Apple may say adult later, and a month may be filled in.
    if (was === 'teen' && !saved.turns18 && (apple === 'adult' || said.turns18)) return said;
    return was === 'adult' ? { group: 'adult' } : saved;
}

/**
 * Save an answer.
 * @param {{year?: number, month?: number, apple?: 'adult'|'teen'|'under'}} ask - neither: only look again
 * @returns {Promise<null|{group: string, turns18?: string, erase?: boolean}>} null when it makes no sense.
 *   `erase`: under 16 and never been in, so nothing is saved and the account can go.
 */
async function saveAge(userRef, { year, month, apple } = {}, now = new Date()) {
    const typed = year !== undefined || month !== undefined ? groupOf({ year, month }, now) : null;
    if ((year !== undefined || month !== undefined) && !typed) return null;
    if (apple !== undefined && !(apple in RANK)) return null;
    const fromApple = apple ? { group: apple } : null;
    // Apple says 16 or 17 and so do they: theirs has the month.
    const said = typed && fromApple ? (RANK[fromApple.group] < RANK[typed.group] ? fromApple : typed) : typed || fromApple;

    const own = await ageRef(userRef).get();
    const next = nextAge(own.exists ? own.data() : null, said, { apple, now });
    if (!next) return null;
    if (next.group === 'under' && await neverIn(userRef)) return { group: 'under', erase: true };
    await ageRef(userRef).set({ kind: 'age', group: next.group, ...(next.turns18 ? { turns18: next.turns18 } : {}), at: now });
    return { group: next.group, ...(next.turns18 ? { turns18: next.turns18 } : {}) };
}

/** Never agreed to anything and never logged a workout: an account from a minute ago. */
async function neverIn(userRef) {
    const [terms, workouts] = await Promise.all([
        userRef.collection('agreements').where('kind', '==', 'terms').limit(1).get(),
        userRef.collection('workouts').limit(1).get(),
    ]);
    return terms.empty && workouts.empty;
}

/**
 * Is this an adult? With no age saved, only someone who agreed to "I'm 18 or
 * older" (every version before teens could join, and the adult one since) is.
 */
async function isAdult(userRef, now = new Date()) {
    const own = await ageRef(userRef).get();
    if (own.exists && own.data().kind === 'age') return groupNow(own.data(), now) === 'adult';
    const terms = await userRef.collection('agreements').where('kind', '==', 'terms').get();
    return terms.docs.some((d) => d.data().yes === true && !String(d.data().version).startsWith('teen-'));
}

module.exports = { groupOf, groupNow, nextAge, saveAge, isAdult };

// Did this person say yes to the AI? — functions/coach-yes.js
//
// Server-only (not mirrored). Everything the AI does sends something about a
// person to Anthropic, so every function that calls it asks here first, and
// the ones that run by themselves do too. No answer, a no, or an answer that
// can't be read all mean: send nothing.
//
// It's for adults only: someone under 18 counts as a no, whatever they said
// (age.js). So this one question is also the age check for everything the AI does.
//
// The answers are users/{uid}/agreements/{id}: { kind: 'coach'|'terms', yes,
// version, at }. One is added each time someone answers. firestore.rules lets
// nobody change or remove one, and `at` is the server's own time, so the list
// is also the record of who agreed to what, and when.

const { isAdult } = require('./age');

/** The newest answer of this kind, or null. */
async function lastAnswer(userRef, kind) {
    const snap = await userRef.collection('agreements').where('kind', '==', kind).get();
    const at = (d) => (typeof d.at?.toMillis === 'function' ? d.at.toMillis() : Date.parse(d.at) || 0);
    return snap.docs.map(d => d.data()).sort((a, b) => at(b) - at(a))[0] || null;
}

async function saidYesToCoach(userRef) {
    try {
        return (await lastAnswer(userRef, 'coach'))?.yes === true && await isAdult(userRef);
    } catch (e) {
        console.error(`❌ Couldn't read the answer about the coach for ${userRef.id}, so nothing is sent:`, e.message);
        return false;
    }
}

module.exports = { lastAnswer, saidYesToCoach };

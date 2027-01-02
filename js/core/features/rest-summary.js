// How the rests went: the line on the finish screen - core/features/rest-summary.js
//
// Each ticked set has the time it was ticked (doneAt) and how long the rest
// after it was meant to be (restSec). From one tick to the next is the rest and
// the next set together, so the set gets its own time first. Only between sets of
// one exercise: on to the next one there's a walk and a machine to set up. Pure.

const SET_SEC = 60; // one set, with getting into place
const LATE_SEC = 30; // this much over is still on time
const BUNCHED_SEC = 20; // ticked together afterwards: says nothing about the rest
const AWAY_SEC = 20 * 60; // a phone call, not a rest
const ENOUGH = 4;

/** @returns {{rests: number, onTime: number, extraMin: number}|null} null: too little to say */
export function restSummary(workout) {
    let rests = 0;
    let onTime = 0;
    let extra = 0;
    for (const ex of Object.values(workout?.exercises || {})) {
        if (ex?.group) continue; // supersets go back and forth
        const sets = (ex?.sets || []).filter((s) => s?.completed && Date.parse(s.doneAt || '')).sort((a, b) => Date.parse(a.doneAt) - Date.parse(b.doneAt));
        for (let i = 1; i < sets.length; i++) {
            const gap = (Date.parse(sets[i].doneAt) - Date.parse(sets[i - 1].doneAt)) / 1000;
            if (!(sets[i - 1].restSec > 0) || gap < BUNCHED_SEC || gap > AWAY_SEC) continue;
            const over = gap - sets[i - 1].restSec - SET_SEC;
            rests++;
            if (over <= LATE_SEC) onTime++;
            else extra += over;
        }
    }
    return rests >= ENOUGH ? { rests, onTime, extraMin: Math.round(extra / 60) } : null;
}

/**
 * The words for it.
 * @param {object} workout
 * @param {object|null} before - the same workout last time
 * @returns {{title: string, line: string}|null}
 */
export function restWords(workout, before = null) {
    const now = restSummary(workout);
    if (!now) return null;
    const title = now.onTime === now.rests ? `Back on time for all ${now.rests} rests` : `Back on time for ${now.onTime} of ${now.rests} rests`;
    const took = Math.round((workout.totalDuration || 0) / 60);
    const parts = [];
    if (now.extraMin >= 2 && took > now.extraMin) parts.push(`Sticking to your rest timer would have made it ${took - now.extraMin} min.`);
    const then = before && restSummary(before);
    if (then && (then.extraMin >= 2 || now.extraMin >= 2)) parts.push(`Long rests added ${now.extraMin} min, last time ${then.extraMin}.`);
    return { title, line: parts.join(' ') };
}

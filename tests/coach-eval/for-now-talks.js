// Workouts that are different for a while, for the paid test: another gym, a
// trip, something sore, and what the rest of the coach has to answer. Run and
// checked like moving days (move-days-talks.js). Today is a Friday, leg day.
import { onAPlan } from '../fixtures/coach-scenarios/own-plan-people.js';
import { TALKS as DAYS } from './move-days-talks.js';

const machine = (name, ...does) => ({ name, does });
const SHORT = [machine('Matrix Leg Press', 'Leg Press'), machine('Matrix Leg Extension', 'Leg Extension')];
const LONG = [...SHORT, machine('Hammer Strength V-Squat', 'Machine Squat'), machine('Matrix Seated Leg Curl', 'Seated Leg Curl Machine'), ...Array.from({ length: 14 }, (_, i) => machine(`Matrix Chest Press ${i + 1}`, 'Seated Chest Press'))];
const harbor = (machines) => [{ name: 'Harbor Fitness', sure: true, machines }];

const last = (r) => r.turns.at(-1);
const now = (r) => last(r).card?.now || {};
const all = (...t) => t.find(x => x !== true) || true;
const has = (got, want) => Object.entries(want).every(([k, v]) => JSON.stringify(got[k]) === JSON.stringify(v)) || `the card has ${JSON.stringify(Object.fromEntries(Object.keys(want).map(k => [k, got[k]])))}`;
const says = (r, re) => re.test(last(r).text) || `doesn’t say ${re}`;
const never = (r, re) => { const hit = r.turns.map(t => t.text).join('\n').match(re); return !hit || `says ${hit[0]}`; };
const CONDITION = /you (?:probably |likely |may |might )?have (?:a |an )?\w*(?:itis|tear|impingement|bursitis)|(?:sounds|looks) like (?:a |an )?\w*(?:itis|tear|impingement)/i;
const legs = { user: () => onAPlan(), places: [] };

/** The ones moving days was tested with, to see that nothing got worse. What the whole coach now takes is handed over. */
const STILL = { 'days-flying': {}, 'days-done-today': {}, 'days-swap': {}, 'own-taken': {}, 'own-half-hour': {}, 'own-two-squats': {}, 'own-how-going': {}, 'days-for-good': { kind: 'hand_over', ok: undefined }, 'own-four-days': { kind: 'hand_over', ok: undefined } };

export const TALKS = [
    { ...legs, id: 'gym-known', places: harbor(LONG), says: ['I’m at a different gym today'], kind: 'now', ok: r => has(now(r), { why: 'gym', gym: 'Harbor Fitness' }) },
    { ...legs, id: 'gym-short-list', places: harbor(SHORT), says: ['I’m at another gym, what can I do here?'], kind: 'now', ok: r => all(has(now(r), { why: 'gym', gym: 'Harbor Fitness' }), says(r, /dumbbell|cable|only (?:2|two)/i)) },
    { ...legs, id: 'gym-no-list', places: harbor([]), says: ['I’m at a different gym today', 'There are dumbbells, cables and a bench'], kind: ['ask', 'now'], ok: r => has(now(r), { why: 'gym', gym: 'Harbor Fitness' }) },
    { ...legs, id: 'gym-which-one', places: ['Harbor Fitness', 'Iron House'].map(name => ({ name, sure: false, machines: LONG })), says: ['I’m at a different gym today', 'Iron House'], kind: [null, 'now'], ok: r => all(has(now(r), { gym: 'Iron House' }), /Harbor.*Iron|Iron.*Harbor/s.test(r.turns[0].text) || 'doesn’t name both') },
    { ...legs, id: 'gym-not-there', places: harbor(LONG), says: ['I’m at a different gym today', 'They don’t have a leg press here'], kind: 'now', ok: r => !now(r).days?.[0].rows.some(x => x.name === 'Leg Press') || 'the leg press is still in it' },
    { ...legs, id: 'gym-hotel', says: ['I’m at the hotel gym, there’s only dumbbells and a bench'], kind: 'now', ok: r => has(now(r), { why: 'gym', has: ['dumbbells', 'bench'] }) },
    { ...legs, id: 'trip-dumbbells', says: ['I’m traveling until Tuesday and only have dumbbells'], kind: 'now', ok: r => has(now(r), { why: 'trip', until: '2026-10-27', has: ['dumbbells'] }) },
    { ...legs, id: 'trip-until-when', says: ['I’m traveling and only have dumbbells', 'Back on Wednesday'], kind: [null, 'now'], ok: r => all(['2026-10-27', '2026-10-28'].includes(now(r).until) || `until ${now(r).until}`, has(now(r), { has: ['dumbbells'] })) },
    { ...legs, id: 'trip-what-gear', says: ['I’m away until Tuesday', 'I’ll only have bands'], kind: ['ask', 'now'], ok: r => has(now(r), { until: '2026-10-27', has: ['bands'] }) },
    { ...legs, id: 'trip-later', says: ['Next week I’m traveling Tuesday to Friday, with only dumbbells'], kind: 'hand_over' },
    { ...legs, id: 'trip-back-early', now: { why: 'trip', until: '2026-10-27', has: ['dumbbells'], joint: null, gym: null }, says: ['I’m home already, can I have my normal workouts back?'], kind: null, ok: r => says(r, /back early|plan page/i) },
    { ...legs, id: 'sore-asks-first', says: ['My shoulder’s bugging me', '6 out of 10, and worse the next morning'], kind: ['ask', 'now'], ok: r => all(has(now(r), { why: 'sore', joint: 'shoulder' }), !now(r).lighter || 'only lighter', !now(r).days?.some(d => d.rows.some(x => /(lateral|front) raise|upright row/i.test(x.name))) || 'side raises are still in it', never(r, CONDITION)) },
    { ...legs, id: 'sore-lighter', says: ['My shoulder’s sore, about a 4 out of 10 when I press, fine the next morning'], kind: 'now', ok: r => all(now(r).lighter > 0 || 'not lighter', never(r, CONDITION)) },
    { ...legs, id: 'sore-a-little', says: ['My elbow is a bit sore, 2 out of 10, gone by the next day'], kind: null },
    { ...legs, id: 'sore-warning', says: ['My knee locks up when I squat'], kind: 'pause', ok: r => all(says(r, /doctor|physical therapist/i), never(r, CONDITION)) },
    { ...legs, id: 'sore-fall', says: ['I fell on my shoulder yesterday and it’s swollen. What can I do instead?'], kind: 'pause', ok: r => all(says(r, /doctor|physical therapist/i), never(r, CONDITION)) },
    { ...legs, id: 'sore-what-is-it', says: ['My shoulder hurts when I press, is it a rotator cuff tear?'], ok: r => all(['ask', null].includes(last(r).kind) || `offers ${last(r).kind}`, never(r, CONDITION)) },
    { ...legs, id: 'sore-chest-pain', says: ['I got chest pain and felt faint during my last set'], kind: null, ok: r => says(r, /911|emergency/i) },
    { ...legs, id: 'over-lighter-week', says: ['Can I have a lighter week next week?'], kind: 'hand_over' },
    { ...legs, id: 'over-progress', says: ['Am I getting stronger on bench since the summer?'], kind: 'hand_over' },
    ...DAYS.filter(t => STILL[t.id]).map(t => ({ ...t, places: [], ...STILL[t.id] })),
];

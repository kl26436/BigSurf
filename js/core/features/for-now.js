// For now: workouts done differently for a while, agreed with the coach. A trip
// with only some gear, or a joint that's sore. Kept beside the plan in
// settings.forNow, never in a saved workout, and it ends by itself:
//
//   { why: 'trip'|'sore', from, until, has?, joint?, lighter?, askOn?, weeks?,
//     days: [{ templateId, was: [the workout then, short], rows }], lines, under? }
//
// under: the one from before that this one was put on top of. A sore week in a
// longer trip ends, and the trip is still on.
//
// Pure. The coach's side is functions/for-now-talk.js, the card is
// ui/for-now-card.js, and just-today.js finds the version of a day in here.

import { rowName } from './exercise-pool.js';
import { addDaysTo } from './plan-days.js';
import { mondayOn } from './moved-days.js';

const lc = (s) => String(s || '').trim().toLowerCase();
const listed = (words) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] || '');
const upper = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** What a card says about a row, and only the card. */
const CARD_ONLY = ['was', 'on', 'wasOn', 'unsure'];

/** The rows of a card as a workout can start from them. @param {Array} saved - the workout in the plan */
export function rowsWith(saved, rows) {
    return rows.map((r) => {
        const had = r.was ? null : saved.find(x => lc(rowName(x)) === lc(r.name));
        const now = { ...(had || { machine: r.name }), ...r };
        if (r.wasOn !== undefined) { // on another machine, so the old one's id and weight don't go along
            delete now.equipmentId;
            delete now.weight;
            if (!r.equipment) delete now.equipment;
        }
        for (const k of CARD_ONLY) delete now[k];
        return now;
    });
}

/**
 * @param {{forNow?: object}} settings
 * @param {{card: object, plan: object, templates: Array, today: string, lines: string[]}} it - card: what the coach sent
 * @returns {object} for settings.forNow
 */
export function keepForNow(settings, { card, plan, templates, today, lines }) {
    const { why, until, has, joint, lighter, askOn } = card;
    const days = card.days.flatMap((d) => {
        const templateId = plan.days.find(x => x.key === d.key)?.templateId;
        const saved = templates.find(t => t.id === templateId)?.exercises;
        if (!saved) return [];
        const was = saved.map(r => ({ name: rowName(r), sets: Number(r.sets) || 3, reps: Number(r.reps || r.defaultReps) || 10, ...(r.repRange ? { repRange: r.repRange } : {}), equipment: r.equipment || null }));
        return [{ templateId, was, rows: rowsWith(saved, d.rows) }];
    });
    const under = dropForNow(settings?.forNow, why, today);
    return JSON.parse(JSON.stringify({ why, from: today, until, has, joint, lighter, askOn, days, lines, under: under || undefined }));
}

const lastDay = (f) => (f.askOn ? addDaysTo(f.askOn, 6) : f.until);

/** Without the one of this kind, and without what's over. @returns {object|null} */
export function dropForNow(forNow, why, today) {
    if (!forNow) return null;
    const { under, ...it } = forNow;
    const rest = dropForNow(under, why, today);
    return it.why === why || lastDay(it) < today ? rest : { ...it, ...(rest ? { under: rest } : {}) };
}

const chain = (forNow) => (forNow ? [forNow, ...chain(forNow.under)] : []);

/** What counts on that day, or null. */
export const forNowOn = (settings, date) => chain(settings?.forNow).find(f => f.from <= date && date <= f.until) || null;

/** The sore joint to ask about: its days are over, and they haven't said how it is. */
export const askNow = (settings, today) => chain(settings?.forNow).find(f => f.askOn && f.askOn <= today && today <= lastDay(f)) || null;

/** "Still sore": the same again, through Sunday. @param {object} forNow - all of settings.forNow */
export function stillSore(forNow, today) {
    const it = chain(forNow).find(f => f.why === 'sore');
    const { under: _under, ...sore } = it;
    const under = dropForNow(forNow, 'sore', today);
    const until = addDaysTo(mondayOn(today), 6);
    return { ...sore, from: today, until, askOn: addDaysTo(until, 1), weeks: (sore.weeks || 1) + 1, ...(under ? { under } : {}) };
}

/** What it is, in a few words. */
export function forNowTag({ why, has = [], joint }) {
    if (why === 'sore') return `Easier on your ${joint}`;
    if (!has.length || has.length > 2) return 'With what’s there';
    return `${upper(listed(has.map(h => (h === 'bench' ? 'a bench' : h))))} only`;
}

/** The same in the middle of a line, as Home has it. */
export const forNowNote = (f) => { const tag = forNowTag(f); return tag.charAt(0).toLowerCase() + tag.slice(1); };

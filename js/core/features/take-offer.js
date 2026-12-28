// Take an offer — "From now on" on what the trainer offered for the plan
// someone is on (own-plan.js). Every day that changes is written at once, or
// none of them, and kept with the week's other changes on the Plan page: one
// exercise for another as a normal change, anything more as a change to the day.
//
// The saved workouts are read again first. When one isn't what the trainer
// looked at any more, nothing is saved. Workouts that were logged are never
// touched: they keep their own copy of what was in them.

import { db, writeBatch } from '../data/firebase-config.js';
import { AppState } from '../utils/app-state.js';
import { applyChange, HOLD_WEEKS } from './exercise-clock.js';
import { rowName } from './exercise-pool.js';
import { addDaysTo } from './plan-days.js';
import { inferPattern } from './movement-patterns.js';
import { keepAt } from './gym-picks.js';
import { onlySwaps } from './own-plan.js';
import { dayChanges } from './plan-diff.js';
import { setsLine } from './plan-start.js';
import { clearWeekChanges, readRows, readWeek, rowsSaved, templateRef, weekNow, weekRef } from './plan-changes.js';

const WHY = 'you agreed with your trainer';
const lc = (s) => String(s || '').trim().toLowerCase();
const same = (a, b) => lc(rowName(a)) === lc(rowName(b));
const plain = (v) => JSON.parse(JSON.stringify(v)); // no undefined: the database refuses it
const filled = (r) => ({ ...r, sets: Number(r.sets) || 3, reps: Number(r.reps || r.defaultReps) || 10 });
const looksSame = (a, b) => same(a, b) && setsLine(filled(a)) === setsLine(filled(b)) && lc(a.equipment) === lc(b.equipment);
const sameList = (a, b, is) => a.length === b.length && a.every((r, i) => is(r, b[i]));

/** What an offer can change on an exercise that stays. */
const OFFERED = ['sets', 'reps', 'repRange', 'role', 'equipment', 'equipmentId'];
const put = (row, from, keys) => {
    const next = { ...row };
    for (const k of keys) if (from[k] == null) delete next[k]; else next[k] = from[k];
    return next;
};

/** The saved row for an exercise in the offer: the one it had, with only what's new changed, or the new one. */
function rowFor(offered, was, rows) {
    const i = was.findIndex(r => same(r, offered));
    return i < 0 ? { ...offered } : put(rows[i], offered, OFFERED.filter(k => JSON.stringify(offered[k]) !== JSON.stringify(was[i][k])));
}

/**
 * @param {object} was - own-plan.js#ownPlan, as the trainer looked at it
 * @param {object} next - the same plan with the offer in it, from withOffer()
 * @param {{notHere?: string[], otherGyms?: string[]}} [at] - notHere: exercises that go because this gym doesn't have them, so the other gyms keep them
 * @returns {Promise<{ok: true, taken: object}|{ok: false, reason: 'signed-out'|'nothing'|'changed'}>} taken: for undoOffer()
 */
export async function takeOffer(was, next, { notHere = [], otherGyms = [] } = {}) {
    if (!AppState.currentUser?.uid) return { ok: false, reason: 'signed-out' };
    const today = AppState.getTodayDateString();
    const days = next.days.flatMap((d) => {
        const old = was.days.find(x => x.key === d.key);
        return old && !sameList(old.exercises, d.exercises, looksSame) ? [{ ...d, was: old.exercises }] : [];
    });
    if (!days.length) return { ok: false, reason: 'nothing' };

    const changes = [];
    const whole = [];
    const wrote = [];
    for (const d of days) {
        const rows = await readRows(d.templateId);
        if (!rows || !sameList(rows, d.was, looksSame)) return { ok: false, reason: 'changed' };
        const trades = onlySwaps(d.was, d.exercises);
        let now;
        if (trades) {
            now = [...rows];
            for (const { index, to } of trades) {
                const old = rows[index];
                const change = {
                    kind: 'swap', templateId: d.templateId, templateName: d.name, index, main: old.role === 'primary', asked: true,
                    from: rowName(old), fromEquipment: old.equipment || null, to: rowName(to), equipment: to.equipment || null, equipmentId: to.equipmentId || null,
                    bodyPart: to.bodyPart || null, equipmentType: to.equipmentType || null, code: 'picked', why: WHY, state: 'done', old, came: { sets: to.sets, reps: to.reps },
                };
                // Its own movement and numbers: it may do another job than the one it's in for.
                const pattern = to.pattern || inferPattern(to, { equipment: to.equipment });
                const row = put(applyChange(old, change, { today }), { ...to, pattern }, ['sets', 'reps', 'repRange', 'progression', 'pattern']);
                now[index] = notHere.some(n => lc(n) === lc(change.from)) ? keepAt(old, row, otherGyms) : row;
                changes.push(change);
            }
        } else {
            now = d.exercises.map(r => rowFor(r, d.was, rows));
            whole.push({
                templateId: d.templateId, templateName: d.name, date: today, state: 'done', why: WHY, old: rows, now,
                what: dayChanges({ exercises: d.was }, d).join('. '), gone: d.was.filter(r => !d.exercises.some(x => same(x, r))).map(rowName),
            });
        }
        wrote.push(plain({ templateId: d.templateId, old: rows, now }));
    }

    const week = await weekNow();
    const rec = await readWeek(week);
    const at = new Date().toISOString();
    const batch = writeBatch(db);
    for (const w of wrote) batch.set(templateRef(w.templateId), { exercises: w.now, lastUpdated: at }, { merge: true });
    batch.set(weekRef(week), plain({
        week, createdAt: rec?.createdAt || at, before: rec?.before || [], lastUpdated: at,
        changes: [...(rec?.changes || []), ...changes], days: [...(rec?.days || []), ...whole],
    }), { merge: true });
    await batch.commit();
    for (const w of wrote) rowsSaved(w.templateId, w.now);
    clearWeekChanges();
    return { ok: true, taken: { week, wrote } };
}

/**
 * A workout as it was before the change. What they did to an exercise since,
 * like a new weight, stays. Null when other exercises are in it by now.
 */
function goBack(rows, { old, now }, holdUntil = null) {
    if (!rows || !sameList(rows, now, same)) return null;
    return old.map((was) => {
        const i = now.findIndex(r => same(r, was));
        if (i >= 0) return put(rows[i], was, OFFERED.filter(k => JSON.stringify(was[k]) !== JSON.stringify(now[i][k])));
        const back = { ...was, ...(holdUntil ? { holdUntil } : {}) };
        delete back.change;
        return back;
    });
}

const undone = (list, mine) => (list || []).map(c => (c.state === 'done' && mine(c) ? { ...c, state: 'undone' } : c));

/**
 * Undo, right after taking it. A workout edited since keeps the edit.
 * @param {{week: string, wrote: Array}} taken - from takeOffer()
 * @returns {Promise<{undone: number, left: number}>} in workouts
 */
export async function undoOffer({ week, wrote }) {
    const back = [];
    for (const w of wrote) {
        const rows = goBack(await readRows(w.templateId), w);
        if (rows) back.push({ ...w, rows });
    }
    if (back.length) {
        const rec = await readWeek(week);
        const at = new Date().toISOString();
        const madeBy = (c) => back.find(w => w.templateId === c.templateId);
        const batch = writeBatch(db);
        for (const w of back) batch.set(templateRef(w.templateId), { exercises: w.rows, lastUpdated: at }, { merge: true });
        batch.set(weekRef(week), {
            lastUpdated: at,
            // The trades this offer made: in for something that's back now.
            changes: undone(rec?.changes, c => c.kind === 'swap' && c.came && madeBy(c)?.now.some(r => lc(rowName(r)) === lc(c.to)) && madeBy(c).old.some(r => lc(rowName(r)) === lc(c.from))),
            days: undone(rec?.days, c => madeBy(c) && sameList(c.now, madeBy(c).now, looksSame) && sameList(c.old, madeBy(c).old, looksSame)),
        }, { merge: true });
        await batch.commit();
        for (const w of back) rowsSaved(w.templateId, w.rows);
        clearWeekChanges();
    }
    return { undone: back.length, left: wrote.length - back.length };
}

/** "Put it back" on the Plan page, for a change to a day. @returns {Promise<boolean>} false when the workout was changed again since */
export async function putDayBack(week, day) {
    const rec = await readWeek(week);
    const at = (rec?.days || []).findIndex(d => d.state === 'done' && d.templateId === day.templateId && d.what === day.what && d.date === day.date);
    if (at < 0) return false;
    const rows = goBack(await readRows(day.templateId), rec.days[at], addDaysTo(AppState.getTodayDateString(), HOLD_WEEKS * 7));
    if (!rows) return false;
    const now = new Date().toISOString();
    const batch = writeBatch(db);
    batch.set(templateRef(day.templateId), { exercises: rows, lastUpdated: now }, { merge: true });
    batch.set(weekRef(week), { days: rec.days.map((d, i) => (i === at ? { ...d, state: 'undone' } : d)), lastUpdated: now }, { merge: true });
    await batch.commit();
    rowsSaved(day.templateId, rows);
    clearWeekChanges();
    return true;
}

// Plan changes — what the Sunday job changed in the workouts, and what someone
// does about it: put one back, say yes to the ones waiting, keep an exercise,
// or ask for a different one.
//
// users/{uid}/planChanges/{Monday} is written by functions/plan-freshen.js:
//   { week, createdAt, changes: [{…, state}], before: [{templateId, exercises}], days: [{…, state}] }
//   state: 'done' | 'waiting' | 'skipped' | 'undone' | 'missed'
//   days: more than one exercise for another, agreed with the trainer (take-offer.js)
// Every write here re-reads the saved workout first and finds the exercise by
// name, because the workout may have been edited since the page was drawn.

import { db, doc, getDoc, setDoc, getDocs, collection, query, orderBy, limit } from '../data/firebase-config.js';
import { AppState } from '../utils/app-state.js';
import { makeSessionCache } from '../data/session-cache.js';
import { holdChange, applyChange, undoChanges, HOLD_WEEKS } from './exercise-clock.js';
import { rowName } from './exercise-pool.js';
import { addDaysTo } from './plan-days.js';
import { mondayOf } from './plan-timeline.js';
import { savePlan, clearPlanCache } from './plan.js';

const _cache = makeSessionCache();
export function clearWeekChanges() { _cache.clear(); }

const RECENT_WEEKS = 13;
const uid = () => AppState.currentUser?.uid || null;
const lc = (s) => String(s || '').trim().toLowerCase();
export const weekRef = (week) => doc(db, 'users', uid(), 'planChanges', week);
export const templateRef = (id) => doc(db, 'users', uid(), 'workoutTemplates', id);

async function recentWeeks() {
    if (!uid()) return [];
    return _cache.get('weeks', uid(), async () => {
        const snap = await getDocs(query(collection(db, 'users', uid(), 'planChanges'), orderBy('week', 'desc'), limit(RECENT_WEEKS)));
        const out = [];
        snap.forEach(d => out.push(d.data()));
        return out;
    });
}

/** One week's record, by its Monday, or the newest. Null when there's none. */
export async function loadWeekChanges(week = null) {
    try {
        const weeks = await recentWeeks();
        return (week ? weeks.find(w => w.week === week) : weeks[0]) || null;
    } catch (e) {
        console.error('❌ Failed to load plan changes:', e);
        return null;
    }
}

/** Earlier changes, the shape planChanges() wants, so nothing is offered straight back. */
export async function loadChangeLog() {
    try {
        return (await recentWeeks()).flatMap(w => [
            ...(w.changes || []).filter(c => c.state === 'done').map(c => ({ from: c.from, fromEquipment: c.fromEquipment || null, date: w.week })),
            ...(w.days || []).filter(d => d.state === 'done').flatMap(d => (d.gone || []).map(from => ({ from, fromEquipment: null, date: w.week }))),
        ]);
    } catch { return []; }
}

export async function readWeek(week) {
    const snap = await getDoc(weekRef(week));
    return snap.exists() ? snap.data() : null;
}

export async function readRows(templateId) {
    const snap = await getDoc(templateRef(templateId));
    const rows = snap.exists() ? snap.data().exercises : null;
    return Array.isArray(rows) ? rows : null;
}

/** Save rows and keep the copies in memory the same. */
export async function writeRows(templateId, exercises) {
    await setDoc(templateRef(templateId), { exercises, lastUpdated: new Date().toISOString() }, { merge: true });
    rowsSaved(templateId, exercises);
}

/** They're saved: the copies in memory follow. */
export function rowsSaved(templateId, exercises) {
    for (const list of [AppState.workoutPlans, AppState.templates]) {
        const t = (list || []).find(x => x.id === templateId);
        if (t) t.exercises = exercises;
    }
    clearPlanCache();
}

const sameChange = (a, b) => a.templateId === b.templateId && a.index === b.index && a.from === b.from && a.to === b.to && (a.kind || 'swap') === (b.kind || 'swap');

/** Where a change's exercise is now: its old place first, else wherever it was moved to. */
function placeOf(rows, name, equipment, index) {
    const is = (r) => lc(rowName(r)) === lc(name) && (equipment === undefined || lc(r?.equipment) === lc(equipment));
    return is(rows[index]) ? index : rows.findIndex(is);
}

/**
 * Put changes back: one, or every one made that week. An exercise that was
 * edited or changed again since stays as it is. Sets and reps stay as they
 * are now. `hold` keeps what comes back in place for a while; an Undo right
 * after someone's own pick doesn't need that.
 * @returns {Promise<{undone:number, left:number}>}
 */
export async function undoWeekChange(week, change = null, { hold = true } = {}) {
    if (!uid()) return { undone: 0, left: 0 };
    const rec = await readWeek(week);
    const todo = (rec?.changes || []).filter(c => c.state === 'done' && (!change || sameChange(c, change)));
    const today = AppState.getTodayDateString();
    const back = new Set();
    for (const templateId of new Set(todo.map(c => c.templateId))) {
        let rows = await readRows(templateId);
        if (!rows) continue;
        const before = rec.before?.find(b => b.templateId === templateId)?.exercises || [];
        let touched = false;
        for (const c of todo.filter(x => x.templateId === templateId)) {
            const turns = c.kind === 'turns';
            // The same exercise on another machine is only still ours on that machine.
            const at = placeOf(rows, turns ? c.from : c.to, !turns && lc(c.from) === lc(c.to) ? c.equipment : undefined, c.index);
            const old = c.old || before[c.index];
            if (at < 0 || !old) continue;
            const aligned = [];
            // Unless they came with the change: then they go with it.
            const theirs = (k) => rows[at][k] && rows[at][k] !== c.came?.[k];
            aligned[at] = { ...old, ...(theirs('sets') ? { sets: rows[at].sets } : {}), ...(theirs('reps') ? { reps: rows[at].reps } : {}) };
            const next = undoChanges(rows, aligned, [{ ...c, index: at }], { today: hold ? today : null });
            if (next[at] === rows[at]) continue;
            rows = next;
            touched = true;
            back.add(c);
        }
        if (touched) await writeRows(templateId, rows);
    }
    if (back.size) {
        const changes = rec.changes.map(c => (back.has(c) ? { ...c, state: 'undone' } : c));
        await setDoc(weekRef(week), { changes, lastUpdated: new Date().toISOString() }, { merge: true });
    }
    clearWeekChanges();
    return { undone: back.size, left: todo.length - back.size };
}

/**
 * Put one exercise back from the workout editor. Changes made before these
 * records existed only left the old name on the row, so that is used then.
 */
export async function putBack(templateId, name) {
    if (!uid()) return false;
    const weeks = await recentWeeks().catch(() => []);
    for (const w of weeks) {
        const c = (w.changes || []).find(x => x.state === 'done' && x.kind !== 'turns' && x.templateId === templateId && lc(x.to) === lc(name));
        if (c && (await undoWeekChange(w.week, c)).undone) return true;
    }
    const rows = await readRows(templateId);
    const at = rows ? rows.findIndex(r => lc(rowName(r)) === lc(name) && r.rotatedFrom) : -1;
    if (at < 0) return false;
    const row = rows[at];
    const known = (AppState.exerciseDatabase || []).find(e => lc(e?.name) === lc(row.rotatedFrom)) || {};
    const old = {
        name: row.rotatedFrom, machine: row.rotatedFrom, sets: row.sets, reps: row.reps,
        ...(row.rotatedFromEquipment ? { equipment: row.rotatedFromEquipment } : {}),
        ...(row.pattern ? { pattern: row.pattern } : {}), ...(row.role ? { role: row.role } : {}),
        ...(known.bodyPart || row.bodyPart ? { bodyPart: known.bodyPart || row.bodyPart } : {}),
        ...(known.equipmentType ? { equipmentType: known.equipmentType } : {}),
        holdUntil: addDaysTo(AppState.getTodayDateString(), HOLD_WEEKS * 7),
    };
    await writeRows(templateId, rows.map((r, i) => (i === at ? old : r)));
    return true;
}

/**
 * Say yes to waiting changes: the ones picked, or all of them. A workout that
 * was edited since keeps the edit, and that change is marked as missed.
 * @returns {Promise<{made:number, missed:number}>}
 */
export async function makeWaitingChanges(week, picked = null) {
    if (!uid()) return { made: 0, missed: 0 };
    const rec = await readWeek(week);
    const todo = (rec?.changes || []).filter(c => c.state === 'waiting' && (!picked || picked.some(p => sameChange(p, c) || (p.from === c.from && p.to === c.to && p.workout === c.templateName))));
    const today = AppState.getTodayDateString();
    const done = new Map();
    for (const templateId of new Set(todo.map(c => c.templateId))) {
        const rows = await readRows(templateId);
        if (!rows) continue;
        const next = [...rows];
        for (const c of todo.filter(x => x.templateId === templateId)) {
            const at = placeOf(next, c.from, c.fromEquipment ? c.fromEquipment : undefined, c.index);
            if (at < 0) continue;
            done.set(c, { index: at, old: next[at] });
            next[at] = applyChange(next[at], c, { today });
        }
        if (next.some((r, i) => r !== rows[i])) await writeRows(templateId, next);
    }
    if (todo.length) {
        const changes = rec.changes.map(c => (done.has(c) ? { ...c, ...done.get(c), state: 'done' } : todo.includes(c) ? { ...c, state: 'missed' } : c));
        await setDoc(weekRef(week), { changes, lastUpdated: new Date().toISOString() }, { merge: true });
    }
    clearWeekChanges();
    return { made: done.size, missed: todo.length - done.size };
}

/** The week a change made now belongs to. From Sunday evening the newest record is next week's, and that's the one on the Plan page. */
export async function weekNow() {
    const today = AppState.getTodayDateString();
    const newest = (await recentWeeks().catch(() => []))[0]?.week || '';
    return newest > today ? newest : mondayOf(today);
}

/**
 * One change someone picked themselves, made now and kept with the week's
 * record, so it shows with the others and can be put back the same way.
 *
 * @param {string} templateId
 * @param {string} name - the exercise it takes over from (or takes turns with)
 * @param {object} to - from standIns(): { name, equipment, equipmentId, bodyPart, equipmentType }
 * @param {{kind?: 'swap'|'turns', code?: string, why?: string, main?: boolean}} [opts]
 * @returns {Promise<{week: string, change: object}|null>}
 */
export async function changeNow(templateId, name, to, { kind = 'swap', code = 'picked', why = 'you picked it', main = false } = {}) {
    if (!uid() || !to?.name) return null;
    const rows = await readRows(templateId);
    const index = rows ? rows.findIndex(r => lc(rowName(r)) === lc(name)) : -1;
    if (index < 0) return null;
    const old = rows[index];
    const today = AppState.getTodayDateString();
    const week = await weekNow();
    const t = (AppState.workoutPlans || []).find(x => x.id === templateId);
    const change = {
        kind, templateId, templateName: t?.name || templateId, index, main, asked: true,
        from: rowName(old), fromEquipment: old.equipment || null, to: to.name, equipment: to.equipment || null, equipmentId: to.equipmentId || null,
        bodyPart: to.bodyPart || null, equipmentType: to.equipmentType || null, code, why, state: 'done', old, ...(kind === 'swap' ? holdChange(old, to, AppState.exerciseDatabase || []) : {}),
    };
    await writeRows(templateId, rows.map((r, i) => (i === index ? applyChange(old, change, { today }) : r)));
    const rec = await readWeek(week);
    const now = new Date().toISOString();
    await setDoc(weekRef(week), { week, createdAt: rec?.createdAt || now, changes: [...(rec?.changes || []), change], before: rec?.before || [], lastUpdated: now }, { merge: true });
    clearWeekChanges();
    return { week, change };
}

/** "Not this week": nothing changes, and next Sunday looks again. */
export async function skipWaitingChanges(week) {
    if (!uid()) return false;
    const rec = await readWeek(week);
    if (!rec) return false;
    await setDoc(weekRef(week), { changes: (rec.changes || []).map(c => (c.state === 'waiting' ? { ...c, state: 'skipped' } : c)), lastUpdated: new Date().toISOString() }, { merge: true });
    clearWeekChanges();
    return true;
}

/**
 * Keep an exercise, ask for a different one, or clear either.
 * @param {string} templateId
 * @param {string} name
 * @param {{keep: true}|{change: 'asked'|'hurts'}|null} mark
 */
export async function markExercise(templateId, name, mark) {
    if (!uid()) return false;
    const rows = await readRows(templateId);
    const at = rows ? rows.findIndex(r => lc(rowName(r)) === lc(name)) : -1;
    if (at < 0) return false;
    const next = { ...rows[at] };
    for (const k of ['keep', 'change', 'holdUntil']) delete next[k];
    Object.assign(next, mark || {});
    await writeRows(templateId, rows.map((r, i) => (i === at ? next : r)));
    return true;
}

/** Who a row takes turns with; null = nobody any more, when the other half of a pair hurts. */
export async function setTurns(templateId, name, alternates = null) {
    if (!uid()) return false;
    const rows = await readRows(templateId);
    const at = rows ? rows.findIndex(r => lc(rowName(r)) === lc(name)) : -1;
    if (at < 0) return false;
    const next = { ...rows[at] };
    if (alternates?.length) next.alternates = alternates;
    else delete next.alternates;
    await writeRows(templateId, rows.map((r, i) => (i === at ? next : r)));
    return true;
}

/** How much changes, in one setting. A lot also makes pairs take turns weekly. */
export function setVariety(value) {
    return savePlan({ variety: value, varietyCadence: value === 'lots' ? 'weekly' : 'biweekly' });
}

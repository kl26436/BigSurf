// Week plan (Phase 5.5) — the lightest possible scheduling layer.
//
// One template per weekday, rest days explicit, no dates: a repeating weekly
// shape stored at users/{uid}/preferences/weekPlan. The reflow rules are
// DETERMINISTIC and boring on purpose (no AI call): missed day → next open
// day this week, never double-booked, silently. The coach only gets involved
// when asked. Pure logic lives here (unit-tested); Firestore access uses
// dynamic imports so tests can import this module without firebase.

import { addDaysTo, isOrderPlan, weekViewOf } from './plan-days.js';
import { thisWeekOf, withMoved, workoutOn } from './moved-days.js';
import { AppState } from '../utils/app-state.js';

export const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
export const DAY_LABELS = {
    mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday',
    fri: 'Friday', sat: 'Saturday', sun: 'Sunday',
};

export function emptyWeekPlan() {
    const days = {};
    for (const d of DAY_KEYS) days[d] = null;
    return { days, restDays: [], updatedAt: null };
}

/** Day key ('mon'…'sun') for a Date. */
export function dayKeyOf(date = new Date()) {
    return DAY_KEYS[(date.getDay() + 6) % 7]; // JS: 0=Sun → our week starts Mon
}

/** YYYY-MM-DD strings for each day of the week containing `date` (Mon-first). */
export function weekDates(date = new Date()) {
    const monday = new Date(date);
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const out = {};
    DAY_KEYS.forEach((key, i) => {
        const d = new Date(monday);
        d.setDate(monday.getDate() + i);
        out[key] = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    });
    return out;
}

/**
 * Which planned days already count as done this week? A completed workout
 * counts for a planned day when it matches that day's template (by id, else
 * name) — regardless of WHICH day it was done on ("wrong day" is fine, the
 * plan never nags). Each workout can satisfy at most one planned day.
 *
 * @param {object} plan - {days:{mon:templateId|null,…}}
 * @param {Array} weekWorkouts - completed workouts from THIS week:
 *   [{date, templateId?, workoutType}]
 * @param {Array} templates - [{id, name}] to resolve names
 * @returns {Set<string>} day keys satisfied
 */
export function satisfiedDays(plan, weekWorkouts = [], templates = []) {
    const nameOf = (id) => (templates.find(t => t.id === id)?.name || '').toLowerCase();
    const used = new Set(); // workout indices already consumed
    const satisfied = new Set();
    const match = (fits) => {
        for (const day of DAY_KEYS) {
            const tid = plan?.days?.[day];
            if (!tid || satisfied.has(day)) continue;
            const tName = nameOf(tid);
            const idx = weekWorkouts.findIndex((w, i) => !used.has(i) && fits(w, day)
                && (w.templateId === tid
                    || (tName && (w.workoutType || '').toLowerCase() === tName)));
            if (idx !== -1) {
                used.add(idx);
                satisfied.add(day);
            }
        }
    };
    // Its own day first: the same workout on Monday and Friday, done only on
    // Friday, is Friday's. Then any day.
    match((w, day) => !!w.date && dayKeyOf(new Date(`${w.date}T12:00:00`)) === day);
    match(() => true);
    return satisfied;
}

/**
 * THE reflow: effective plan for the rest of the week.
 * - Days before today that were planned but not satisfied are MISSED: each
 *   missed workout shifts to the next OPEN day (no planned template, not a
 *   rest day, not already consumed) at or after today; if none exists it
 *   drops (weekly review mentions it once — nothing here notifies).
 * - A day before the plan began (`daysFrom`) wasn't missed.
 * - Never double-books: one template per effective day.
 * - A week someone set themselves (`byHand`, from currentWeekPlan) moves
 *   nothing: Home offers the missed one instead (own-week.js#missedDay).
 *
 * @returns {{effective: Object<string,string|null>, dropped: string[]}}
 *   effective: dayKey → templateId for today..sunday; dropped: templateIds
 *   that couldn't be placed.
 */
export function reflowWeek(plan, satisfied, today = new Date()) {
    const todayIdx = DAY_KEYS.indexOf(dayKeyOf(today));
    const days = plan?.days || {};
    const restDays = new Set(plan?.restDays || []);

    // Start with the as-planned remainder of the week.
    const effective = {};
    for (let i = todayIdx; i < DAY_KEYS.length; i++) {
        const key = DAY_KEYS[i];
        effective[key] = satisfied.has(key) ? null : (days[key] || null);
    }

    // Collect missed (before today, planned, unsatisfied), in day order.
    const missed = [];
    const dates = weekDates(today);
    for (let i = 0; i < todayIdx; i++) {
        const key = DAY_KEYS[i];
        if (plan?.daysFrom && dates[key] < plan.daysFrom) continue;
        if (days[key] && !satisfied.has(key)) missed.push(days[key]);
    }

    if (plan?.byHand) return { effective, dropped: missed };

    // Shift each missed workout to the next open day.
    const dropped = [];
    for (const tid of missed) {
        // Already scheduled later this week (or satisfied elsewhere)? Skip.
        if (Object.values(effective).includes(tid)) continue;
        let placed = false;
        for (let i = todayIdx; i < DAY_KEYS.length; i++) {
            const key = DAY_KEYS[i];
            if (!effective[key] && !restDays.has(key) && !days[key]) {
                effective[key] = tid;
                placed = true;
                break;
            }
        }
        if (!placed) dropped.push(tid);
    }

    return { effective, dropped };
}

/**
 * What should the dashboard's Today card show?
 * @returns {{kind:'workout', templateId:string} | {kind:'rest'} | {kind:'done'}
 *   | {kind:'open'} | {kind:'none'}}
 *   none = no plan configured at all.
 */
export function todayCard(plan, satisfied, today = new Date()) {
    if (isOrderPlan(plan) && plan.ahead) return plan.ahead.today.kind === 'workout' ? { kind: 'workout', templateId: plan.ahead.today.templateId } : { kind: plan.ahead.today.kind };
    const hasAny = plan && DAY_KEYS.some(d => plan.days?.[d]) ;
    if (!hasAny && !(plan?.restDays || []).length) return { kind: 'none' };
    const key = dayKeyOf(today);
    if (satisfied.has(key)) return { kind: 'done' };
    const { effective } = reflowWeek(plan, satisfied, today);
    if (effective[key]) return { kind: 'workout', templateId: effective[key] };
    if ((plan.restDays || []).includes(key)) return { kind: 'rest' };
    return { kind: 'open' };
}

/** One-line week summary for action cards / context: "Mon push · Wed pull · rest Sun". */
export function summarizeWeekPlan(plan, templates = []) {
    const nameOf = (id) => templates.find(t => t.id === id)?.name || id;
    const parts = [];
    for (const d of DAY_KEYS) {
        if (plan?.days?.[d]) parts.push(`${DAY_LABELS[d].slice(0, 3)} ${nameOf(plan.days[d])}`);
    }
    const rest = (plan?.restDays || []).map(d => DAY_LABELS[d]?.slice(0, 3)).filter(Boolean);
    if (rest.length) parts.push(`rest ${rest.join('/')}`);
    return parts.join(' · ') || 'No days planned';
}

/**
 * Are the days theirs to set? Not when the plan runs in order, when a program
 * is running on them, or when they still hold workouts the app wrote for one.
 * @param {object|null} saved - the week plan, or null when there is none
 * @param {object|null|undefined} program - AppState._activeProgram; undefined = not looked yet, so no
 */
export function isOwnWeek(saved, program, templates = []) {
    if (program !== null || isOrderPlan(saved)) return false;
    return !templates.some(t => t?.planOwned && DAY_KEYS.some(d => saved?.days?.[d] === t.id));
}

/** The saved plan with any days that were moved for once beside it (moved-days.js). */
export const planNow = (today = null) => withMoved(AppState._weekPlan || null, AppState.settings, today || AppState.getTodayDateString());

/**
 * The saved plan as this week's days — what every screen should read. A plan
 * that runs in order comes back as the days it lands on this week, with
 * `ahead` for what's next; a weekday plan comes back as saved, marked `byHand`
 * (never saved) when those days are theirs (isOwnWeek). Days that were moved
 * for once are in it, with the plan's own under `usual`. Read
 * `AppState._weekPlan` itself only to save or to test for `undefined`.
 */
export function currentWeekPlan({ workouts = null, templates = null, today = null } = {}) {
    const all = templates || AppState.workoutPlans || AppState.templates || [];
    const day = today || AppState.getTodayDateString();
    const view = thisWeekOf(weekViewOf(planNow(day), { workouts: workouts || AppState.workouts || [], templates: all, today: day }), day);
    return view && isOwnWeek(view, AppState._activeProgram, all) ? { ...view, byHand: true } : view;
}

/**
 * The first workout after today that isn't the one already on screen.
 * With nothing left this week it's next week as planned: what was done or
 * moved this week says nothing about that one.
 * `known`: ids that still exist, so a deleted workout is passed over.
 * @returns {{templateId: string, label: string}|null} label: 'Thursday'
 */
export function nextPlanned(plan, satisfied, { today = new Date(), skipId = null, known = null } = {}) {
    const fits = (id) => id && id !== skipId && (!known || known.has(id));
    if (isOrderPlan(plan) && plan.ahead) {
        const now = weekDates(today)[dayKeyOf(today)];
        const d = [...plan.ahead.days, plan.ahead.next].find(x => x.index != null && x.date > now && fits(x.templateId));
        return d ? { templateId: d.templateId, date: d.date, label: DAY_LABELS[dayKeyOf(new Date(`${d.date}T12:00:00`))] } : null;
    }
    const { effective } = reflowWeek(plan, satisfied, today);
    const todayIdx = DAY_KEYS.indexOf(dayKeyOf(today));
    for (const key of DAY_KEYS.slice(todayIdx + 1)) {
        if (fits(effective[key])) return { templateId: effective[key], date: weekDates(today)[key], label: DAY_LABELS[key] };
    }
    for (const [i, key] of DAY_KEYS.entries()) {
        const id = workoutOn(plan, addDaysTo(weekDates(today)[key], 7));
        // On a Tuesday, a bare "Friday" would read as this week's.
        if (fits(id) && id !== 'rest') return { templateId: id, date: addDaysTo(weekDates(today)[key], 7), label: i < todayIdx ? DAY_LABELS[key] : `Next ${DAY_LABELS[key]}` };
    }
    return null;
}

// ── Firestore access (dynamic imports keep the module test-importable) ──

export async function loadWeekPlan() {
    if (!AppState.currentUser) return null;
    try {
        const { db, doc, getDoc } = await import('../data/firebase-config.js');
        const snap = await getDoc(doc(db, 'users', AppState.currentUser.uid, 'preferences', 'weekPlan'));
        // null (vs undefined) = fetched and absent — callers use that to skip refetching.
        const data = snap.exists() ? snap.data() : null;
        AppState._weekPlan = data;
        return data;
    } catch (e) {
        console.error('❌ Week plan load failed:', e);
        return null;
    }
}

/** The plan, and the weeks running on it when there are any: one write, so they can't disagree. */
async function writePlan(fb, saved, programId, shape) {
    const uid = AppState.currentUser.uid;
    const ref = fb.doc(fb.db, 'users', uid, 'preferences', 'weekPlan');
    if (!programId) return fb.setDoc(ref, saved);
    const batch = fb.writeBatch(fb.db);
    batch.set(ref, saved);
    batch.update(fb.doc(fb.db, 'users', uid, 'programs', programId), { ...shape, lastUpdated: saved.updatedAt });
    return batch.commit();
}

/**
 * Save Monday to Sunday. This writes the whole record, so it refuses when the
 * saved plan runs in order: a phone that opened before the order was made
 * would wipe it. The saved record is read first, not trusted from memory.
 * `replaceOrder` is someone choosing fixed days over their order. Only then is
 * the record marked `mode: 'week'`, which is how firestore.rules tells that
 * choice from an old copy of the app writing over an order it can't see.
 */
export async function saveWeekPlan(days, restDays = [], { replaceOrder = false, programId = null } = {}) {
    if (!AppState.currentUser) return false;
    try {
        const fb = await import('../data/firebase-config.js');
        const { db, doc, getDoc } = fb;
        const ref = doc(db, 'users', AppState.currentUser.uid, 'preferences', 'weekPlan');
        let saved = AppState._weekPlan || null;
        try {
            const snap = await getDoc(ref);
            saved = snap.exists() ? snap.data() : null;
        } catch { /* offline and never read here: what's in memory is all there is */ }
        if (isOrderPlan(saved) && !replaceOrder) {
            AppState._weekPlan = saved;
            return false;
        }
        const plan = { ...(replaceOrder ? { mode: 'week' } : {}), days, restDays, ...(saved?.daysFrom && !isOrderPlan(saved) ? { daysFrom: saved.daysFrom } : {}), updatedAt: new Date().toISOString() };
        const split = Object.fromEntries(DAY_KEYS.map(d => [d, days[d] || null]));
        await writePlan(fb, plan, replaceOrder ? programId : null, { split, order: null });
        AppState._weekPlan = plan;
        return true;
    } catch (e) {
        console.error('❌ Week plan save failed:', e);
        return false;
    }
}

/** Save a plan that runs in order (made by startOrder / orderFromWeekdays in plan-days.js). */
export async function saveOrder(plan, { programId = null } = {}) {
    if (!AppState.currentUser || !isOrderPlan(plan)) return false;
    try {
        const fb = await import('../data/firebase-config.js');
        // Only what's stored: never the week view's own fields.
        const { mode, order, place, skips = [], restedOn = null } = plan;
        const saved = { mode, order, place, skips, restedOn, updatedAt: new Date().toISOString() };
        await writePlan(fb, saved, programId, { order, split: {} });
        AppState._weekPlan = saved;
        return true;
    } catch (e) {
        console.error('❌ Plan save failed:', e);
        return false;
    }
}

/** Change only `skips` or `restedOn` of an order, so nothing else can go back to an older copy. */
export async function patchOrder(patch) {
    if (!AppState.currentUser || !isOrderPlan(AppState._weekPlan)) return false;
    try {
        const { db, doc, updateDoc } = await import('../data/firebase-config.js');
        const change = { ...patch, updatedAt: new Date().toISOString() };
        await updateDoc(doc(db, 'users', AppState.currentUser.uid, 'preferences', 'weekPlan'), change);
        AppState._weekPlan = { ...AppState._weekPlan, ...change };
        return true;
    } catch (e) {
        console.error('❌ Plan save failed:', e);
        return false;
    }
}

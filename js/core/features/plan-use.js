// Using a plan, and going back to the one before it. What gets written is
// worked out in plan-apply.js; here it's read, saved as one batch, and the
// copies in memory brought up to date. One batch, because half a plan (new
// days, old workouts) is worse than none.

import { db, doc, getDoc, getDocs, setDoc, collection, query, orderBy, limit, writeBatch } from '../data/firebase-config.js';
import { AppState } from '../utils/app-state.js';
import { planWrites, goBackWrites, GO_BACK_DAYS } from './plan-apply.js';
import { planTemplateIds, addDaysTo } from './plan-days.js';
import { trainedOn } from './plan-start.js';
import { clearPlanCache } from './plan.js';

const uid = () => AppState.currentUser?.uid || null;
const at = (...path) => doc(db, 'users', uid(), ...path);
const dataOf = (snap) => (snap.exists() ? snap.data() : null);
/** Replace each of these fields whole. Plain merge mixes maps, so an old answer would stay among the new ones. */
const whole = (data) => ({ mergeFields: Object.keys(data) });

/** Something is being logged right now; swapping the plan under it would lose its place. */
export const workoutRunning = () => Boolean(AppState.currentWorkout || (typeof window !== 'undefined' && window.inProgressWorkout));

/** Read fresh, and let a failed read stop everything: writing over a plan that didn't load would lose it. */
async function planNow() {
    const list = async (name) => { const out = []; (await getDocs(collection(db, 'users', uid(), name))).forEach(d => out.push({ id: d.id, ...d.data() })); return out; };
    const [weekPlan, plan, programs, events] = await Promise.all([
        getDoc(at('preferences', 'weekPlan')).then(dataOf), getDoc(at('plan', 'current')).then(dataOf), list('programs'), list('events'),
    ]);
    return { weekPlan, plan, events, active: programs.filter(p => p.active === true), programs };
}

/** A plan the coach made and saved for them to look over, or null. */
export async function readDraft(id) {
    if (!uid() || !id) return null;
    const d = dataOf(await getDoc(at('planDrafts', id)));
    return d ? { ...d, id } : null;
}

/** The newest one. */
export async function latestDraft() {
    if (!uid()) return null;
    const snap = await getDocs(query(collection(db, 'users', uid(), 'planDrafts'), orderBy('createdAt', 'desc'), limit(1)));
    const d = snap.docs[0];
    return d ? { ...d.data(), id: d.id } : null;
}

/** The plan they're building by hand, used or not; null when there is none. */
export async function readHandPlan() {
    return uid() ? dataOf(await getDoc(at('preferences', 'handPlan'))) : null;
}

export const saveHandPlan = (plan) => setDoc(at('preferences', 'handPlan'), { ...plan, updatedAt: new Date().toISOString() });

/** Something changed while looking it over, so "yes, use it" in the chat means this version. */
export const saveDraftDays = (id, days, order) => setDoc(at('planDrafts', id), { days, order }, { mergeFields: ['days', 'order'] });

function tellScreens() {
    AppState._activeProgram = undefined;
    clearPlanCache();
    if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'plan', why: 'plan-used' } }));
}

/** Keep the workouts in memory the same as the saved ones. */
function setTemplates(change) {
    const next = change(AppState.workoutPlans || []);
    AppState.workoutPlans = next;
    if (AppState.templates) AppState.templates = next;
}

/**
 * @param {object} draft - planWrites()' draft. One the coach saved has an id, and can only be used once
 * @param {{workouts?: Array, gym?: {locationId:string, level:string}|null, weeklyGoal?: number|null}} [opts] -
 *   gym: a size they just told us · weeklyGoal: the one they have now, to put back later
 * @returns {Promise<{ok:true, beforeId:string, startsTomorrow:boolean}|{ok:false, reason:'running'|'signed-out'|'used'}>}
 */
export async function usePlan(draft, { workouts = [], gym = null, weeklyGoal = null } = {}) {
    if (!uid()) return { ok: false, reason: 'signed-out' };
    if (workoutRunning()) return { ok: false, reason: 'running' };
    const [now, saved] = await Promise.all([planNow(), readDraft(draft.id)]);
    if (saved?.usedAt) return { ok: false, reason: 'used' };
    const today = AppState.getTodayDateString();
    const nowIso = new Date().toISOString();
    const trainedToday = trainedOn(workouts, today);
    const w = planWrites({ draft, now: { ...now, program: now.active[0] || null }, today, nowIso, stamp: Date.now().toString(36), trainedToday });
    const batch = writeBatch(db);
    for (const t of w.templates) batch.set(at('workoutTemplates', t.id), t.data);
    batch.set(at('preferences', 'weekPlan'), w.weekPlan);
    batch.set(at('plan', 'current'), w.plan, whole(w.plan));
    batch.set(at('programs', w.program.id), w.program.data);
    for (const p of now.active) batch.update(at('programs', p.id), { active: false, state: 'superseded', endedOn: today, lastUpdated: nowIso });
    batch.set(at('planBefore', w.before.id), { ...w.before.data, weeklyGoal, ...(saved ? { draftId: draft.id } : {}), ...(draft.byHand ? { byHand: true } : {}) });
    if (draft.byHand) batch.set(at('preferences', 'handPlan'), { usedAt: nowIso }, { merge: true });
    if (saved) batch.set(at('planDrafts', draft.id), { usedAt: nowIso, beforeId: w.before.id }, { merge: true });
    if (gym?.locationId) batch.set(at('locations', gym.locationId), { equipmentLevel: gym.level }, { merge: true });
    await batch.commit();

    AppState._weekPlan = w.weekPlan;
    setTemplates(list => [...list, ...w.templates.map(t => t.data)]);
    const place = gym && (AppState._cachedLocations || []).find(l => l.id === gym.locationId);
    if (place) place.equipmentLevel = gym.level;
    tellScreens();
    return { ok: true, beforeId: w.before.id, startsTomorrow: trainedToday && !draft.weekdays };
}

/** The plan this one took over from, while it can still be brought back; else null. */
export async function oldPlan(plan, today = AppState.getTodayDateString()) {
    if (!uid() || !plan?.beforeId) return null;
    const before = dataOf(await getDoc(at('planBefore', plan.beforeId)));
    if (!before || addDaysTo(String(before.at).slice(0, 10), GO_BACK_DAYS) < today) return null;
    return before.hadPlan || planTemplateIds(before.weekPlan).length ? { ...before, id: plan.beforeId } : null;
}

/**
 * Back to the plan before. Its days, settings and workouts return; the new
 * plan's workouts are archived, so what was logged with them stays in History.
 * @returns {Promise<{ok:boolean, reason?:string, name?:string, weeklyGoal?:number|null}>}
 */
export async function goBackToOldPlan(beforeId) {
    if (!uid()) return { ok: false, reason: 'signed-out' };
    if (workoutRunning()) return { ok: false, reason: 'running' };
    const [before, now] = await Promise.all([getDoc(at('planBefore', beforeId)).then(dataOf), planNow()]);
    if (!before) return { ok: false, reason: 'gone' };
    const nowIso = new Date().toISOString();
    const b = goBackWrites(before, { nowIso });
    const saved = new Set((AppState.workoutPlans || []).map(t => t.id));
    const known = new Set(now.programs.map(p => p.id));
    const mark = new Map([
        ...b.archive.map(id => [id, { archived: true, archivedAt: nowIso, archivedBy: 'go-back', lastUpdated: nowIso }]),
        ...b.unarchive.map(id => [id, { archived: false, lastUpdated: nowIso }]),
    ].filter(([id]) => saved.has(id))); // one they've deleted since stays deleted
    const batch = writeBatch(db);
    batch.set(at('preferences', 'weekPlan'), b.weekPlan);
    batch.set(at('plan', 'current'), b.plan, whole(b.plan));
    for (const p of now.active) if (p.id !== b.activate) batch.update(at('programs', p.id), { active: false, state: 'superseded', endedOn: AppState.getTodayDateString(), lastUpdated: nowIso });
    if (known.has(b.activate)) batch.update(at('programs', b.activate), { active: true, state: 'active', endedOn: null, lastUpdated: nowIso });
    for (const [id, change] of mark) batch.update(at('workoutTemplates', id), change);
    if (before.draftId) batch.set(at('planDrafts', before.draftId), { usedAt: null, beforeId: null }, { merge: true }); // they can still change their mind again
    if (before.byHand) batch.set(at('preferences', 'handPlan'), { usedAt: null }, { merge: true }); // still there to go on with
    await batch.commit();

    AppState._weekPlan = b.weekPlan;
    setTemplates(list => list.map(t => (mark.has(t.id) ? { ...t, ...mark.get(t.id) } : t)));
    tellScreens();
    return { ok: true, name: before.name, draftId: before.draftId || null, weeklyGoal: before.weeklyGoal ?? null };
}
